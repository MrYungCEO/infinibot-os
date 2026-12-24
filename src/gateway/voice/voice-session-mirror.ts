/**
 * A voice call bound to a chat session: turns the fast step answered (no agent
 * run, so nothing wrote the transcript) are appended to that session's
 * transcript and broadcast like chat.inject does, so the caller's words and
 * the spoken reply show up in the chat they started the call from.
 *
 * Full-agent turns need none of this: agentCommand runs ON the bound session
 * key and records them itself.
 *
 * A chat that has never been written to (a freshly pinned contact, a new
 * chat) has no session entry or transcript file yet: both are created here,
 * so the first call into it is never dropped.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { VoiceTurnMessage } from "./voice-llm-turn.js";

type Broadcast = (event: string, payload: unknown) => void;

/** Gateway event: the caller's words of a voice turn, live, for the chat bound to the call. */
export const CHAT_VOICE_EVENT = "chat.voice";

/** The model-facing line runGatewayVoiceTurn puts in front of the caller's words. */
const VOICE_NOTE_PREFIX = /^\[Live voice call[^\]\n]*\]\s*\n?/;

/** The caller's words without the model-facing voice-call note. */
export function stripVoiceTurnNote(text: string): string {
  return text.replace(VOICE_NOTE_PREFIX, "");
}

/** True when a stored user message is a voice-call turn (agent path note or mirror tag). */
export function isVoiceTurnText(text: string): boolean {
  return VOICE_NOTE_PREFIX.test(text);
}

type Resolved = { transcriptPath: string; sessionId: string } | null;

/** The bound session's transcript file — created (entry + header) when the chat has none yet. */
async function ensureSessionTranscript(sessionKey: string): Promise<Resolved> {
  const [{ loadSessionEntry }, { updateSessionStore }, { CURRENT_SESSION_VERSION }] =
    await Promise.all([
      import("../session-utils.js"),
      import("../../config/sessions/store.js"),
      import("@mariozechner/pi-coding-agent"),
    ]);
  const { storePath, entry, canonicalKey } = loadSessionEntry(sessionKey);
  if (!storePath) return null;
  let sessionId = entry?.sessionId;
  let sessionFile = entry?.sessionFile;
  if (!sessionId) {
    const created = await updateSessionStore(storePath, (store) => {
      const cur = store[canonicalKey];
      if (cur?.sessionId) return cur;
      const next = { ...cur, sessionId: randomUUID(), updatedAt: Date.now() };
      store[canonicalKey] = next as (typeof store)[string];
      return next;
    });
    sessionId = created.sessionId;
    sessionFile = (created as { sessionFile?: string }).sessionFile;
  }
  if (!sessionId) return null;
  const transcriptPath = sessionFile
    ? sessionFile
    : path.join(path.dirname(storePath), `${sessionId}.jsonl`);
  if (!fs.existsSync(transcriptPath)) {
    await fs.promises.mkdir(path.dirname(transcriptPath), { recursive: true });
    const header = {
      type: "session",
      version: CURRENT_SESSION_VERSION,
      id: sessionId,
      timestamp: new Date().toISOString(),
      cwd: process.cwd(),
    };
    await fs.promises
      .writeFile(transcriptPath, `${JSON.stringify(header)}\n`, {
        encoding: "utf-8",
        flag: "wx",
      })
      .catch((err: NodeJS.ErrnoException) => {
        if (err?.code !== "EEXIST") throw err;
      });
  }
  return { transcriptPath, sessionId };
}

/** Bump the chat's updatedAt so it sorts as the most recent conversation. */
async function touchSession(sessionKey: string): Promise<void> {
  const [{ loadSessionEntry }, { updateSessionStoreEntry }] = await Promise.all([
    import("../session-utils.js"),
    import("../../config/sessions/store.js"),
  ]);
  const { storePath, canonicalKey } = loadSessionEntry(sessionKey);
  if (!storePath) return;
  await updateSessionStoreEntry({
    storePath,
    sessionKey: canonicalKey,
    update: async () => ({ updatedAt: Date.now() }),
  }).catch(() => undefined);
}

export type VoiceMirrorDeps = {
  broadcast?: Broadcast | null;
  /** Tools the fast step used for this reply (shown as chips under it). */
  tools?: string[];
  /** Which brain wrote the reply (e.g. `voice-cli/codex`), for conversation hand-offs. */
  origin?: string;
  /** Test seam: where the transcript lives (skips the session store). */
  resolveTranscript?: (sessionKey: string) => Promise<Resolved>;
  now?: () => number;
};

export async function mirrorVoiceTurnToSession(
  sessionKey: string,
  userText: string,
  assistantText: string,
  deps: VoiceMirrorDeps = {},
): Promise<boolean> {
  const user = stripVoiceTurnNote(userText).trim();
  const reply = assistantText.trim();
  if (!user && !reply) return false;
  const resolved = await (deps.resolveTranscript ?? ensureSessionTranscript)(sessionKey);
  if (!resolved) return false;
  const now = deps.now?.() ?? Date.now();
  const lines: Array<{
    type: string;
    id: string;
    timestamp: string;
    message: Record<string, unknown>;
  }> = [];
  if (user) {
    lines.push({
      type: "message",
      id: randomUUID().slice(0, 8),
      timestamp: new Date(now).toISOString(),
      message: {
        role: "user",
        content: [{ type: "text", text: user }],
        timestamp: now,
        source: "voice",
      },
    });
  }
  if (reply) {
    lines.push({
      type: "message",
      id: randomUUID().slice(0, 8),
      timestamp: new Date(now + 1).toISOString(),
      message: {
        role: "assistant",
        content: [{ type: "text", text: reply }],
        timestamp: now + 1,
        stopReason: "voice",
        source: "voice",
        ...(deps.tools?.length ? { voiceTools: deps.tools.slice(0, 20) } : {}),
        ...(deps.origin ? { voiceOrigin: deps.origin } : {}),
        usage: { input: 0, output: 0, totalTokens: 0 },
      },
    });
  }
  await fs.promises.appendFile(
    resolved.transcriptPath,
    lines.map((l) => JSON.stringify(l)).join("\n") + "\n",
    "utf-8",
  );
  if (!deps.resolveTranscript) await touchSession(sessionKey);
  let broadcast = deps.broadcast;
  if (broadcast === undefined) {
    const { getGatewayBroadcaster } =
      await import("../../agents/coder-runtime/subagent-broadcast.js");
    broadcast = getGatewayBroadcaster();
  }
  // ONE terminal event per turn: the open chat re-reads its history and gets
  // both lines in order (two finals made it reload twice and flash the
  // caller's words as a reply).
  const last = lines[lines.length - 1];
  broadcast?.("chat", {
    runId: `voice-${last.id}`,
    sessionKey,
    seq: 0,
    state: "final",
    // Only a reply is committed as one; a caller-only turn just reloads.
    ...(last.message.role === "assistant" ? { message: last.message } : {}),
  });
  return true;
}

/** Tell an open chat the caller just said something (the turn's reply follows as chat events). */
export function announceVoiceUtterance(
  sessionKey: string,
  text: string,
  broadcast: Broadcast | null,
  now = Date.now(),
): void {
  const t = stripVoiceTurnNote(text).trim();
  if (!t || !broadcast) return;
  broadcast(CHAT_VOICE_EVENT, { sessionKey, role: "user", text: t, ts: now });
}

function messageText(message: Record<string, unknown>): string {
  const c = message.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return typeof message.text === "string" ? message.text : "";
  return c
    .map((p) =>
      p && typeof p === "object" && (p as { type?: unknown }).type === "text"
        ? String((p as { text?: unknown }).text ?? "")
        : "",
    )
    .filter(Boolean)
    .join("\n");
}

/**
 * The bound chat's last `max` user/assistant text turns (oldest first), so the
 * fast voice step answers with the chat's context, not just this call's.
 */
export function readTranscriptTail(transcriptPath: string, max = 12): VoiceTurnMessage[] {
  let raw = "";
  try {
    const st = fs.statSync(transcriptPath);
    const len = Math.min(st.size, 256_000);
    const fd = fs.openSync(transcriptPath, "r");
    try {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, st.size - len);
      raw = buf.toString("utf-8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const out: VoiceTurnMessage[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    let rec: { type?: string; message?: Record<string, unknown> };
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    const m = rec?.message;
    if (rec?.type !== "message" || !m) continue;
    const role = m.role;
    if (role !== "user" && role !== "assistant") continue;
    const text = stripVoiceTurnNote(messageText(m)).trim();
    if (!text) continue;
    out.push({ role, content: text.slice(0, 2000) });
  }
  return out.slice(-max);
}

/** readTranscriptTail for a session key ([] when the chat has no transcript yet). */
export async function readSessionTail(sessionKey: string, max = 12): Promise<VoiceTurnMessage[]> {
  const { loadSessionEntryReadonly } = await import("../session-utils.js");
  const { storePath, entry } = loadSessionEntryReadonly(sessionKey);
  if (!entry?.sessionId || !storePath) return [];
  const file = entry.sessionFile ?? path.join(path.dirname(storePath), `${entry.sessionId}.jsonl`);
  return readTranscriptTail(file, max);
}

/**
 * The chat's tail plus the call's own last turns the transcript may not have
 * yet (a mirror write still in flight), without repeating any.
 */
export function mergeCallHistory(
  tail: VoiceTurnMessage[],
  call: VoiceTurnMessage[] | undefined,
  max = 12,
): VoiceTurnMessage[] {
  if (!tail.length) return (call ?? []).slice(-max);
  const seen = new Set(tail.slice(-6).map((m) => `${m.role}\u0000${m.content.trim()}`));
  const extra = (call ?? [])
    .slice(-2)
    .filter((m) => !seen.has(`${m.role}\u0000${m.content.trim()}`));
  return [...tail, ...extra].slice(-max);
}
