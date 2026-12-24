import { beforeEach, describe, expect, it } from "vitest";
import { dropHistoryCache, getHistoryCache, historyIndexOf } from "../chat/history-cache";
import {
  chatHistoryHasMore,
  expandTruncatedMessage,
  loadChatHistory,
  loadOlderChatHistory,
  noteChatEventForCache,
  prefetchChatHistory,
  switchChatSession,
  type ChatState,
} from "./chat";

type Msg = { role: string; content: string; timestamp: number; id?: string };

/** A fake gateway with chat.history cursor + compact semantics, per session. */
function fakeGateway(sessions: Record<string, { sessionId: string; msgs: Msg[] }>, opts: { compact?: boolean } = {}) {
  const calls: Array<Record<string, unknown>> = [];
  const client = {
    request: async (method: string, params: Record<string, unknown>) => {
      if (method !== "chat.history") return {};
      calls.push(params);
      if (params.compact && opts.compact === false) {
        throw new Error("invalid chat.history params: at root: unexpected property 'compact'");
      }
      const s = sessions[params.sessionKey as string] ?? { sessionId: "none", msgs: [] };
      const total = s.msgs.length;
      const end = typeof params.beforeIndex === "number" ? Math.min(total, params.beforeIndex) : total;
      const start = Math.max(0, end - (params.limit as number));
      const messages = s.msgs.slice(start, end).map((m, i) => {
        if (params.compact && m.content.length > 50) {
          return { ...m, content: m.content.slice(0, 50), __truncated: { chars: m.content.length, index: start + i } };
        }
        return { ...m };
      });
      return { messages, startIndex: start, total, hasMore: start > 0, sessionId: s.sessionId };
    },
  };
  return { client: client as unknown as ChatState["client"], calls };
}

function transcript(n: number, prefix = "m"): Msg[] {
  return Array.from({ length: n }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    // Repeated text on purpose: content-dedupe must never eat older rows.
    content: i % 10 === 0 ? "ok" : `${prefix} ${i}`,
    timestamp: 1_000 + i,
    id: `${prefix}-${i}`,
  }));
}

function state(client: ChatState["client"], sessionKey = "a"): ChatState {
  return {
    client,
    connected: true,
    sessionKey,
    chatLoading: false,
    chatMessages: [],
    chatThinkingLevel: null,
    chatSending: false,
    chatMessage: "",
    chatAttachments: [],
    chatRunId: null,
    chatStream: null,
    chatStreamStartedAt: null,
    lastError: null,
  };
}

const ids = (s: ChatState) => s.chatMessages.map((m) => (m as Msg).id);

beforeEach(() => dropHistoryCache());

describe("page-first chat history", () => {
  it("opens with only the newest page, then scroll-back stitches every older page with no dup/loss", async () => {
    const msgs = transcript(1000);
    const gw = fakeGateway({ a: { sessionId: "s1", msgs } });
    const st = state(gw.client);
    await loadChatHistory(st);
    expect(st.chatMessages).toHaveLength(80);
    expect(gw.calls[0]).toMatchObject({ limit: 80, compact: true });
    expect(historyIndexOf(st.chatMessages[0])).toBe(920);
    expect(chatHistoryHasMore(st)).toBe(true);
    let guard = 0;
    while (chatHistoryHasMore(st) && guard++ < 50) await loadOlderChatHistory(st);
    expect(ids(st)).toEqual(msgs.map((m) => m.id));
    expect(chatHistoryHasMore(st)).toBe(false);
    expect(await loadOlderChatHistory(st)).toBe(0);
  });

  it("a reload after new messages keeps scrolled-back pages, replaces the overlap, appends the new", async () => {
    const msgs = transcript(300);
    const gw = fakeGateway({ a: { sessionId: "s1", msgs } });
    const st = state(gw.client);
    await loadChatHistory(st);
    await loadOlderChatHistory(st);
    msgs.push(...transcript(5, "new").map((m, i) => ({ ...m, timestamp: 5_000 + i })));
    await loadChatHistory(st, { force: true });
    expect(ids(st)).toEqual(msgs.slice(300 - 80 - 120).map((m) => m.id));
  });

  it("a gap (more new messages than one page) or a reset drops stale rows instead of mixing", async () => {
    const msgs = transcript(100);
    const sessions = { a: { sessionId: "s1", msgs } };
    const gw = fakeGateway(sessions);
    const st = state(gw.client);
    await loadChatHistory(st);
    msgs.push(...transcript(200, "late").map((m, i) => ({ ...m, timestamp: 9_000 + i })));
    await loadChatHistory(st, { force: true });
    expect(ids(st)).toEqual(msgs.slice(-80).map((m) => m.id));
    // /new: same key, new transcript.
    sessions.a = { sessionId: "s2", msgs: transcript(3, "fresh") };
    await loadChatHistory(st, { force: true });
    expect(ids(st)).toEqual(["fresh-0", "fresh-1", "fresh-2"]);
  });

  it("local (unpersisted) rows survive a reload", async () => {
    const gw = fakeGateway({ a: { sessionId: "s1", msgs: transcript(10) } });
    const st = state(gw.client);
    await loadChatHistory(st);
    st.chatMessages = [...st.chatMessages, { role: "user", content: "typing now", timestamp: 99_999, clientMsgId: "local-1" }];
    await loadChatHistory(st, { force: true });
    expect(st.chatMessages.at(-1)).toMatchObject({ clientMsgId: "local-1" });
    expect(st.chatMessages).toHaveLength(11);
  });
});

describe("session-switch cache", () => {
  it("re-opening a session paints the cached view before the network answers", async () => {
    const gw = fakeGateway({ a: { sessionId: "s1", msgs: transcript(200) }, b: { sessionId: "s2", msgs: transcript(5, "b") } });
    const st = state(gw.client);
    await loadChatHistory(st);
    switchChatSession(st, "b");
    await Promise.resolve();
    // Switch back: synchronous paint from cache (the fetch is still pending).
    switchChatSession(st, "a");
    expect(st.chatMessages).toHaveLength(80);
    expect(st.chatLoading).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(st.chatLoading).toBe(false);
    expect(st.chatMessages).toHaveLength(80);
  });

  it("hover prefetch warms the cache; a live event marks it stale so the next prefetch refetches", async () => {
    const msgs = transcript(30, "p");
    const gw = fakeGateway({ p: { sessionId: "sp", msgs } });
    await prefetchChatHistory(gw.client, "p");
    expect(getHistoryCache("p")?.messages).toHaveLength(30);
    await prefetchChatHistory(gw.client, "p");
    expect(gw.calls).toHaveLength(1); // fresh → no refetch
    const st = state(gw.client, "other");
    noteChatEventForCache(st, "p");
    expect(getHistoryCache("p")?.stale).toBe(true);
    msgs.push({ role: "assistant", content: "live reply", timestamp: 9_999, id: "p-live" });
    await prefetchChatHistory(gw.client, "p");
    expect(gw.calls).toHaveLength(2);
    expect(getHistoryCache("p")?.messages.map((m) => (m as Msg).id).at(-1)).toBe("p-live");
    expect(getHistoryCache("p")?.stale).toBeUndefined();
  });
});

describe("compact tool results", () => {
  it("a truncated message expands in place from one full-message fetch", async () => {
    const msgs = transcript(5);
    msgs[2] = { role: "toolResult", content: "x".repeat(500), timestamp: 1_002, id: "big" };
    const gw = fakeGateway({ a: { sessionId: "s1", msgs } });
    const st = state(gw.client);
    await loadChatHistory(st);
    const row = st.chatMessages[2] as Record<string, unknown>;
    expect(row.__truncated).toEqual({ chars: 500, index: 2 });
    expect(await expandTruncatedMessage(st, 2)).toBe(true);
    const full = st.chatMessages[2] as Record<string, unknown>;
    expect(full.content).toBe("x".repeat(500));
    expect(full.__truncated).toBeUndefined();
    expect(gw.calls.at(-1)).toEqual({ sessionKey: "a", beforeIndex: 3, limit: 1 });
    expect(ids(st)).toEqual(msgs.map((m) => m.id));
  });

  it("an older gateway that rejects compact is retried without it (once)", async () => {
    const gw = fakeGateway({ a: { sessionId: "s1", msgs: transcript(10) } }, { compact: false });
    const st = state(gw.client);
    await loadChatHistory(st);
    expect(st.chatMessages).toHaveLength(10);
    expect(gw.calls.map((c) => Boolean(c.compact))).toEqual([true, false]);
  });

  it("a gateway whose advertised methods lack chat.history.message never gets compact (no rejected call)", async () => {
    const gw = fakeGateway({ a: { sessionId: "s1", msgs: transcript(10) } }, { compact: false });
    (gw.client as unknown as { serverMethods: Set<string> }).serverMethods = new Set(["chat.history"]);
    const st = state(gw.client);
    await loadChatHistory(st);
    expect(st.chatMessages).toHaveLength(10);
    expect(gw.calls.map((c) => Boolean(c.compact))).toEqual([false]);
  });

  it("an advertising gateway gets compact and expands through chat.history.message", async () => {
    const msgs = transcript(5);
    msgs[2] = { role: "toolResult", content: "y".repeat(500), timestamp: 1_002, id: "big" };
    const gw = fakeGateway({ a: { sessionId: "s1", msgs } });
    const methods: string[] = [];
    const base = gw.client as unknown as { request: (m: string, p: Record<string, unknown>) => Promise<unknown> };
    const inner = base.request;
    const client = {
      serverMethods: new Set(["chat.history", "chat.history.message"]),
      request: async (m: string, p: Record<string, unknown>) => {
        methods.push(m);
        if (m === "chat.history.message") return { message: { ...msgs[p.index as number] } };
        return inner(m, p);
      },
    } as unknown as ChatState["client"];
    const st = state(client);
    await loadChatHistory(st);
    expect(gw.calls[0]).toMatchObject({ compact: true });
    expect(await expandTruncatedMessage(st, 2)).toBe(true);
    expect((st.chatMessages[2] as Record<string, unknown>).content).toBe("y".repeat(500));
    expect(methods.at(-1)).toBe("chat.history.message");
  });
});
