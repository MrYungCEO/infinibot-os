import { abortChatRun, loadChatHistory, sendChatMessage } from "./controllers/chat";
import { loadSessions } from "./controllers/sessions";
import { generateUUID } from "./uuid";
import { resetToolStream } from "./app-tool-stream";
import { scheduleChatScroll } from "./app-scroll";
import { setLastActiveSessionKey } from "./app-settings";
import { normalizeBasePath } from "./navigation";
import type { GatewayHelloOk } from "./gateway";
import { parseAgentSessionKey } from "../../../src/sessions/session-key-utils.js";
import type { InfiniBotApp } from "./app";
import type { ChatAttachment, ChatQueueItem } from "./ui-types";
import {
  applyChatQueueEvent,
  enqueueChatMessage as enqueueOnGateway,
  gatewayHasQueue,
  type ChatQueueEventPayload,
  type ChatQueueState,
  type GatewayQueueItem,
} from "./controllers/chat-queue";
import type { ChatState } from "./controllers/chat";

type ChatHost = {
  connected: boolean;
  chatMessage: string;
  chatAttachments: ChatAttachment[];
  chatQueue: ChatQueueItem[];
  chatRunId: string | null;
  chatSending: boolean;
  sessionKey: string;
  basePath: string;
  hello: GatewayHelloOk | null;
  chatAvatarUrl: string | null;
};

export function isChatBusy(host: ChatHost) {
  return host.chatSending || Boolean(host.chatRunId);
}

export { isChatStopCommand } from "./controllers/chat-queue";
import { isChatStopCommand } from "./controllers/chat-queue";

// ── Gateway message queue (src/gateway/chat-queue.ts) ─────────────────────
// With a queue-capable gateway, `chatQueue` mirrors the gateway queue (plus an
// optimistic echo); older gateways keep the client-only queue below.

function toLegacyItem(item: GatewayQueueItem): ChatQueueItem {
  return { id: item.id, text: item.message, createdAt: item.createdAt, pending: item.pending };
}

function gatewayQueueOf(host: ChatHost): ChatQueueState {
  return {
    paused: Boolean((host as { chatQueuePaused?: boolean }).chatQueuePaused),
    items: host.chatQueue.map((i) => ({
      id: i.id,
      sessionKey: host.sessionKey,
      message: i.text,
      mode: "queue",
      createdAt: i.createdAt,
      pending: i.pending,
    })),
  };
}

function setGatewayQueue(host: ChatHost, q: ChatQueueState) {
  host.chatQueue = q.items.map(toLegacyItem);
  (host as { chatQueuePaused?: boolean }).chatQueuePaused = q.paused;
}

/** `chat.queue` event → the legacy chat tab's queue (+ adopt a started item). */
export function handleChatQueueEvent(host: ChatHost, payload: unknown): boolean {
  const next = applyChatQueueEvent(
    host as unknown as ChatState,
    gatewayQueueOf(host),
    payload as ChatQueueEventPayload,
  );
  if (!next) return false;
  if ((payload as ChatQueueEventPayload).dispatched) {
    resetToolStream(host as unknown as Parameters<typeof resetToolStream>[0]);
    scheduleChatScroll(host as unknown as Parameters<typeof scheduleChatScroll>[0]);
  }
  setGatewayQueue(host, next);
  return true;
}

export async function loadGatewayChatQueue(host: ChatHost) {
  const app = host as unknown as InfiniBotApp;
  if (!app.client || !host.connected || !gatewayHasQueue(app as unknown as ChatState)) return;
  try {
    const res = (await app.client.request("chat.queue.list", {
      sessionKey: host.sessionKey,
    })) as ChatQueueEventPayload;
    if (res?.sessionKey === host.sessionKey || !res?.sessionKey) {
      setGatewayQueue(host, { items: res?.items ?? [], paused: Boolean(res?.paused) });
    }
  } catch {
    // older gateway / offline — keep what we have
  }
}

export async function handleAbortChat(host: ChatHost) {
  if (!host.connected) return;
  host.chatMessage = "";
  await abortChatRun(host as unknown as InfiniBotApp);
}

function enqueueChatMessage(host: ChatHost, text: string, attachments?: ChatAttachment[]) {
  const trimmed = text.trim();
  const hasAttachments = Boolean(attachments && attachments.length > 0);
  if (!trimmed && !hasAttachments) return;
  host.chatQueue = [
    ...host.chatQueue,
    {
      id: generateUUID(),
      text: trimmed,
      createdAt: Date.now(),
      attachments: hasAttachments ? attachments?.map((att) => ({ ...att })) : undefined,
    },
  ];
}

async function sendChatMessageNow(
  host: ChatHost,
  message: string,
  opts?: {
    previousDraft?: string;
    restoreDraft?: boolean;
    attachments?: ChatAttachment[];
    previousAttachments?: ChatAttachment[];
    restoreAttachments?: boolean;
  },
) {
  resetToolStream(host as unknown as Parameters<typeof resetToolStream>[0]);
  const ok = await sendChatMessage(host as unknown as InfiniBotApp, message, opts?.attachments);
  if (!ok && opts?.previousDraft != null) {
    host.chatMessage = opts.previousDraft;
  }
  if (!ok && opts?.previousAttachments) {
    host.chatAttachments = opts.previousAttachments;
  }
  if (ok) {
    setLastActiveSessionKey(host as unknown as Parameters<typeof setLastActiveSessionKey>[0], host.sessionKey);
  }
  if (ok && opts?.restoreDraft && opts.previousDraft?.trim()) {
    host.chatMessage = opts.previousDraft;
  }
  if (ok && opts?.restoreAttachments && opts.previousAttachments?.length) {
    host.chatAttachments = opts.previousAttachments;
  }
  scheduleChatScroll(host as unknown as Parameters<typeof scheduleChatScroll>[0]);
  if (ok && !host.chatRunId) {
    void flushChatQueue(host);
  }
  return ok;
}

async function flushChatQueue(host: ChatHost) {
  // The gateway drains its own queue (and tells us via `chat.queue`).
  if (gatewayHasQueue(host as unknown as ChatState)) return;
  if (!host.connected || isChatBusy(host)) return;
  const [next, ...rest] = host.chatQueue;
  if (!next) return;
  host.chatQueue = rest;
  const ok = await sendChatMessageNow(host, next.text, { attachments: next.attachments });
  if (!ok) {
    host.chatQueue = [next, ...host.chatQueue];
  }
}

export function removeQueuedMessage(host: ChatHost, id: string) {
  host.chatQueue = host.chatQueue.filter((item) => item.id !== id);
  const app = host as unknown as InfiniBotApp;
  if (app.client && gatewayHasQueue(app as unknown as ChatState)) {
    void app.client
      .request("chat.queue.remove", { sessionKey: host.sessionKey, id })
      .catch(() => undefined);
  }
}

export async function handleSendChat(
  host: ChatHost,
  messageOverride?: string,
  opts?: { restoreDraft?: boolean },
) {
  if (!host.connected) return;
  const previousDraft = host.chatMessage;
  const message = (messageOverride ?? host.chatMessage).trim();
  const attachments = host.chatAttachments ?? [];
  const attachmentsToSend = messageOverride == null ? attachments : [];
  const hasAttachments = attachmentsToSend.length > 0;

  // Allow sending with just attachments (no message text required)
  if (!message && !hasAttachments) return;

  if (isChatStopCommand(message)) {
    await handleAbortChat(host);
    return;
  }

  // Intercept /new — create new session tab without destroying current
  if (message === "/new" || message === "/reset") {
    const newKey = `agent:main:webchat-${Date.now().toString(36)}`;
    host.chatMessage = "";
    host.chatAttachments = [];
    // Use the app's onNewSession-style switch
    const app = host as unknown as InfiniBotApp;
    app.sessionKey = newKey;
    app.chatStream = null;
    (app as any).chatStreamStartedAt = null;
    app.chatRunId = null;
    (app as any).chatQueue = [];
    (app as any).chatMessages = [];
    (app as any).chatToolMessages = [];
    app.resetToolStream();
    app.resetChatScroll();
    app.applySettings({
      ...app.settings,
      sessionKey: newKey,
      lastActiveSessionKey: newKey,
    });
    void app.loadAssistantIdentity();
    void loadChatHistory(app);
    void refreshChatAvatar(host);
    return;
  }

  if (messageOverride == null) {
    host.chatMessage = "";
    // Clear attachments when sending
    host.chatAttachments = [];
  }

  if (isChatBusy(host)) {
    if (gatewayHasQueue(host as unknown as ChatState)) {
      // Mid-turn: the gateway queues it (persisted, shared with every surface).
      const res = await enqueueOnGateway(
        host as unknown as ChatState,
        gatewayQueueOf(host),
        message,
        {
          attachments: attachmentsToSend,
          onEcho: (q) => setGatewayQueue(host, q),
        },
      );
      // Keep anything a chat.queue event added meanwhile; drop a failed echo.
      if (res.status === "error") {
        host.chatQueue = host.chatQueue.filter((i) => !(i.pending && !res.queue.items.some((x) => x.id === i.id)));
        (host as unknown as InfiniBotApp).lastError = res.error;
      } else {
        host.chatQueue = host.chatQueue.map((i) =>
          i.id === res.runId ? { ...i, pending: res.status === "queued" ? false : i.pending } : i,
        ).filter((i) => !(i.id === res.runId && res.status !== "queued"));
      }
      return;
    }
    enqueueChatMessage(host, message, attachmentsToSend);
    return;
  }

  await sendChatMessageNow(host, message, {
    previousDraft: messageOverride == null ? previousDraft : undefined,
    restoreDraft: Boolean(messageOverride && opts?.restoreDraft),
    attachments: hasAttachments ? attachmentsToSend : undefined,
    previousAttachments: messageOverride == null ? attachments : undefined,
    restoreAttachments: Boolean(messageOverride && opts?.restoreDraft),
  });
}

export async function refreshChat(host: ChatHost) {
  const app = host as unknown as InfiniBotApp;
  // Skip loading chat history if it was already loaded on connect (prevents double-load flicker)
  const skipChatHistory = (app as any)._chatLoadedOnConnect === true;
  if (skipChatHistory) {
    console.log("[Chat] refreshChat: Skipping loadChatHistory (already loaded on connect)");
  }
  await Promise.all([
    skipChatHistory ? Promise.resolve() : loadChatHistory(app),
    loadSessions(app),
    refreshChatAvatar(host),
    loadGatewayChatQueue(host),
  ]);
  scheduleChatScroll(host as unknown as Parameters<typeof scheduleChatScroll>[0], true);
}

export const flushChatQueueForEvent = flushChatQueue;

type SessionDefaultsSnapshot = {
  defaultAgentId?: string;
};

function resolveAgentIdForSession(host: ChatHost): string | null {
  const parsed = parseAgentSessionKey(host.sessionKey);
  if (parsed?.agentId) return parsed.agentId;
  const snapshot = host.hello?.snapshot as { sessionDefaults?: SessionDefaultsSnapshot } | undefined;
  const fallback = snapshot?.sessionDefaults?.defaultAgentId?.trim();
  return fallback || "main";
}

function buildAvatarMetaUrl(basePath: string, agentId: string): string {
  const base = normalizeBasePath(basePath);
  const encoded = encodeURIComponent(agentId);
  return base ? `${base}/avatar/${encoded}?meta=1` : `/avatar/${encoded}?meta=1`;
}

export async function refreshChatAvatar(host: ChatHost) {
  if (!host.connected) {
    host.chatAvatarUrl = null;
    return;
  }
  const agentId = resolveAgentIdForSession(host);
  if (!agentId) {
    host.chatAvatarUrl = null;
    return;
  }
  host.chatAvatarUrl = null;
  const url = buildAvatarMetaUrl(host.basePath, agentId);
  try {
    const res = await fetch(url, { method: "GET" });
    if (!res.ok) {
      host.chatAvatarUrl = null;
      return;
    }
    const data = (await res.json()) as { avatarUrl?: unknown };
    const avatarUrl = typeof data.avatarUrl === "string" ? data.avatarUrl.trim() : "";
    host.chatAvatarUrl = avatarUrl || null;
  } catch {
    host.chatAvatarUrl = null;
  }
}
