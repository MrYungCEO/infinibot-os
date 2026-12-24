/**
 * CLI session index RPCs — every resumable session of every coding CLI on
 * this machine (the same ones each CLI's own `/resume` lists), for the chat
 * composer's backend dropdown.
 *
 *   cli.resume.list     { backend?, query?, cwd?, openOnly?, limit?, offset? }
 *                         → { sessions, total, nextOffset, backends, projects }
 *   cli.resume.get      { backend, id } → { session }
 *   cli.resume.history  { backend, id, limit?, beforeIndex? }
 *                         → { session, messages, total, startIndex, hasMore }
 *   cli.resume.watch    { ms? } lease the live watcher; changes arrive as
 *                         `cli.resume.changed` { sessions: [...] } events
 *   cli.resume.bind     { sessionKey, backend, id } bind a chat thread to a
 *                         session: its history shows in the thread and the next
 *                         message resumes it (native --resume) in its own folder
 *   cli.resume.unbind   { sessionKey }
 *
 * Reads only this gateway machine's own stores (on a cloud tenant: that
 * Machine's), read-only. They expose local transcripts, so like chat.cli.*
 * these are operator.admin methods (not in READ/WRITE_METHODS).
 */

import { randomUUID } from "node:crypto";
import path from "node:path";

import { updateSessionStore } from "../../config/sessions.js";
import type { CliChatState, SessionEntry } from "../../config/sessions/types.js";
import { resolveStateDir } from "../../config/paths.js";
import { CLI_CHAT_LABELS, normalizeCliChatBackend } from "../cli-chat/runner.js";
import { CliSessionIndex, type CliHistoryMessage } from "../cli-sessions/index.js";
import { CliTitleStore } from "../cli-sessions/titles.js";
import type { CliSessionOrigin } from "../cli-sessions/types.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import { loadSessionEntry } from "../session-utils.js";
import { activeCliChatSessions } from "./chat-cli.js";
import type { GatewayRequestContext, GatewayRequestHandlers } from "./types.js";

export const CLI_SESSIONS_METHODS = [
  "cli.resume.list",
  "cli.resume.get",
  "cli.resume.history",
  "cli.resume.watch",
  "cli.resume.bind",
  "cli.resume.unbind",
  "cli.resume.rename",
] as const;

export const CLI_SESSIONS_EVENT = "cli.resume.changed";

let index: CliSessionIndex | null = null;
let broadcaster: GatewayRequestContext["broadcast"] | null = null;

/** Chat threads + coder runs that point at CLI sessions (best effort, cached briefly). */
let originsCache: { at: number; value: Map<string, CliSessionOrigin[]> } | null = null;

async function collectOrigins(): Promise<Map<string, CliSessionOrigin[]>> {
  if (originsCache && Date.now() - originsCache.at < 5_000) return originsCache.value;
  const out = new Map<string, CliSessionOrigin[]>();
  const push = (k: string, o: CliSessionOrigin) => {
    const arr = out.get(k) ?? [];
    arr.push(o);
    out.set(k, arr);
  };
  try {
    const [{ loadConfig }, { loadCombinedSessionStoreForGateway }] = await Promise.all([
      import("../../config/config.js"),
      import("../session-utils.js"),
    ]);
    const { store } = loadCombinedSessionStoreForGateway(loadConfig());
    for (const [sessionKey, entry] of Object.entries(store)) {
      const cli = entry?.cliChat;
      if (!cli?.sessions) continue;
      const label = entry.label ?? entry.displayName ?? entry.subject;
      for (const [backend, id] of Object.entries(cli.sessions)) {
        if (id) push(`${backend}:${id}`, { kind: "chat", sessionKey, ...(label ? { label } : {}) });
      }
    }
  } catch {
    /* no session store */
  }
  try {
    const { listAllSubagentRuns } = await import("../../agents/subagent-registry.js");
    for (const r of listAllSubagentRuns()) {
      if (!r.claudeSessionId) continue;
      const backend = normalizeCliChatBackend(r.coderBackend ?? "claude-code") ?? "claude-code";
      const running = !r.endedAt;
      push(`${backend}:${r.claudeSessionId}`, {
        kind: "coder",
        runId: r.runId,
        label: r.label ?? "Coder run",
        running,
        ...(r.tmuxSession ? { tmux: r.tmuxSession } : {}),
      });
    }
  } catch {
    /* registry unavailable */
  }
  originsCache = { at: Date.now(), value: out };
  return out;
}

let titles: CliTitleStore | null = null;

/** Readable titles + the user's renames for picker rows. */
export function getCliTitleStore(): CliTitleStore {
  if (!titles) {
    let file: string | null = null;
    try {
      file = path.join(resolveStateDir(), "cli-resume-index", "titles.json");
    } catch {
      file = null;
    }
    titles = new CliTitleStore(file);
  }
  return titles;
}

function titled<T extends { backend: string; id: string; title: string }>(rows: T[]): T[] {
  const store = getCliTitleStore();
  return rows.map((r) => store.apply(r));
}

/** The process-wide index (lazily created; reads os.homedir()'s stores). */
export function getCliSessionIndex(): CliSessionIndex {
  if (!index) {
    let cacheFile: string | undefined;
    try {
      cacheFile = path.join(resolveStateDir(), "cli-resume-index", "cache.json");
    } catch {
      cacheFile = undefined;
    }
    index = new CliSessionIndex({ cacheFile });
    let origins = new Map<string, CliSessionOrigin[]>();
    index.originsProvider = () => {
      void collectOrigins().then((o) => (origins = o));
      return { origins, active: new Set(activeCliChatSessions().keys()) };
    };
    index.onChange = (sessions) =>
      broadcaster?.(CLI_SESSIONS_EVENT, { sessions: titled(sessions) }, { dropIfSlow: true });
  }
  return index;
}

/** Test seam. */
export function __setCliSessionIndexForTest(next: CliSessionIndex | null): void {
  index?.stopWatching();
  index = next;
  originsCache = null;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/** A normalized CLI turn as a chat transcript message (what chat.history returns). */
export function cliMessageToChat(
  m: CliHistoryMessage,
  meta: { backend: string; cwd?: string; sessionId: string },
): Record<string, unknown> {
  return {
    role: m.role,
    content: [{ type: "text", text: m.text }],
    ...(m.timestamp ? { timestamp: m.timestamp } : {}),
    ...(m.role === "assistant"
      ? { stopReason: "stop", usage: { input: 0, output: 0, totalTokens: 0 } }
      : {}),
    cli: {
      backend: meta.backend,
      ...(meta.cwd ? { cwd: meta.cwd } : {}),
      ...(m.model ? { model: m.model } : {}),
      session: meta.sessionId,
      fromStore: true,
    },
    ...(m.tools?.length ? { cliTools: m.tools } : {}),
    id: `cli:${meta.sessionId}:${m.id}`,
  };
}

/**
 * chat.history for a thread bound to a CLI session: the session's own
 * transcript (from the CLI store), plus the thread's turns made after binding
 * with other targets (agent / another CLI). Null when not bound or the
 * session can't be read (the caller then uses the thread transcript).
 */
export async function linkedHistoryMessages(
  entry: SessionEntry | undefined,
  threadMessages: unknown[],
): Promise<unknown[] | null> {
  const link = entry?.cliChat?.link;
  if (!link) return null;
  const backend = normalizeCliChatBackend(link.backend);
  if (!backend) return null;
  let res: Awaited<ReturnType<CliSessionIndex["transcript"]>> = null;
  try {
    res = await getCliSessionIndex().transcript(backend, link.id);
  } catch {
    res = null;
  }
  if (!res) return null;
  const cwd = res.session.cwd ?? link.cwd;
  const fromCli = res.messages.map((m) =>
    cliMessageToChat(m, { backend, cwd, sessionId: link.id }),
  );
  const extra = threadMessages.filter((raw) => {
    const m = raw as { timestamp?: number; cli?: { backend?: string } } | null;
    if (!m || typeof m !== "object") return false;
    if ((m.timestamp ?? 0) < link.boundAt) return false;
    return m.cli?.backend !== backend;
  });
  if (!extra.length) return fromCli;
  const ts = (m: unknown) => (m as { timestamp?: number }).timestamp ?? 0;
  return [...fromCli, ...extra].sort((a, b) => ts(a) - ts(b));
}

async function upsertLink(
  sessionKey: string,
  patch: (prev: CliChatState | undefined) => CliChatState,
): Promise<CliChatState> {
  const { storePath, canonicalKey } = loadSessionEntry(sessionKey);
  let saved: CliChatState | undefined;
  await updateSessionStore(storePath, (store) => {
    const prev = store[canonicalKey];
    const now = Date.now();
    const next: SessionEntry = prev
      ? { ...prev, updatedAt: now }
      : { sessionId: randomUUID(), updatedAt: now, channel: "webchat" };
    next.cliChat = patch(prev?.cliChat);
    store[canonicalKey] = next;
    saved = next.cliChat;
  });
  return saved!;
}

function backendOrError(
  raw: unknown,
  respond: Parameters<GatewayRequestHandlers[string]>[0]["respond"],
) {
  const backend = normalizeCliChatBackend(raw);
  if (!backend)
    respond(
      false,
      undefined,
      errorShape(ErrorCodes.INVALID_REQUEST, `Unknown CLI: ${String(raw)}`),
    );
  return backend;
}

export const cliSessionsHandlers: GatewayRequestHandlers = {
  "cli.resume.list": async ({ params, respond, context }) => {
    broadcaster = context.broadcast;
    const p = (params ?? {}) as Record<string, unknown>;
    const backend =
      p.backend === undefined || p.backend === null || p.backend === ""
        ? null
        : normalizeCliChatBackend(p.backend);
    if (p.backend && !backend) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, `Unknown CLI: ${String(p.backend)}`),
      );
      return;
    }
    try {
      const idx = getCliSessionIndex();
      if (p.watch !== false) idx.watch();
      const res = await idx.list({
        backend,
        query: str(p.query) || undefined,
        cwd: str(p.cwd) || undefined,
        openOnly: p.openOnly === true,
        limit: num(p.limit),
        offset: num(p.offset),
      });
      respond(true, { ...res, sessions: titled(res.sessions), labels: CLI_CHAT_LABELS });
    } catch (err) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.UNAVAILABLE, `Could not read CLI sessions: ${String(err)}`),
      );
    }
  },

  "cli.resume.get": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const backend = backendOrError(p.backend, respond);
    if (!backend) return;
    const id = str(p.id);
    const session = id ? await getCliSessionIndex().get(backend, id) : null;
    if (!session) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, `No ${CLI_CHAT_LABELS[backend]} session ${id}`),
      );
      return;
    }
    respond(true, { session: getCliTitleStore().apply(session) });
  },

  /** Rename a CLI session in the picker (stored by the gateway; "" restores the auto title). */
  "cli.resume.rename": async ({ params, respond, context }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const backend = backendOrError(p.backend, respond);
    if (!backend) return;
    const id = str(p.id);
    if (!id) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "id is required"));
      return;
    }
    const title = typeof p.title === "string" ? p.title : "";
    try {
      getCliTitleStore().set(backend, id, title);
      const session = await getCliSessionIndex().get(backend, id);
      const row = session ? getCliTitleStore().apply(session) : null;
      if (row) context.broadcast(CLI_SESSIONS_EVENT, { sessions: [row] }, { dropIfSlow: true });
      respond(true, { ok: true, title: row?.title ?? title.trim(), session: row });
    } catch (err) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.UNAVAILABLE, `Could not rename the session: ${String(err)}`),
      );
    }
  },

  "cli.resume.history": async ({ params, respond, context }) => {
    broadcaster = context.broadcast;
    const p = (params ?? {}) as Record<string, unknown>;
    const backend = backendOrError(p.backend, respond);
    if (!backend) return;
    const id = str(p.id);
    try {
      const idx = getCliSessionIndex();
      const res = id
        ? await idx.history(backend, id, { limit: num(p.limit), beforeIndex: num(p.beforeIndex) })
        : null;
      if (!res) {
        respond(
          false,
          undefined,
          errorShape(ErrorCodes.INVALID_REQUEST, `No ${CLI_CHAT_LABELS[backend]} session ${id}`),
        );
        return;
      }
      if (p.watch !== false) idx.watch();
      respond(true, res);
    } catch (err) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.UNAVAILABLE, `Could not read the session: ${String(err)}`),
      );
    }
  },

  "cli.resume.watch": ({ params, respond, context }) => {
    broadcaster = context.broadcast;
    const p = (params ?? {}) as Record<string, unknown>;
    const ms = Math.max(30_000, Math.min(60 * 60_000, num(p.ms) ?? 10 * 60_000));
    const res = getCliSessionIndex().watch(ms);
    respond(true, { watching: true, until: res.until, dirs: res.dirs, event: CLI_SESSIONS_EVENT });
  },

  "cli.resume.bind": async ({ params, respond }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    const sessionKey = str(p.sessionKey);
    if (!sessionKey) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "sessionKey is required"));
      return;
    }
    const backend = backendOrError(p.backend, respond);
    if (!backend) return;
    const id = str(p.id);
    const session = id ? await getCliSessionIndex().get(backend, id) : null;
    if (!session) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, `No ${CLI_CHAT_LABELS[backend]} session ${id}`),
      );
      return;
    }
    try {
      const state = await upsertLink(sessionKey, (prev) => ({
        ...prev,
        mode: "cli",
        backend,
        ...(session.cwd ? { cwd: session.cwd } : {}),
        sessions: { ...prev?.sessions, [backend]: session.id },
        link: {
          backend,
          id: session.id,
          ...(session.cwd ? { cwd: session.cwd } : {}),
          title: session.title,
          boundAt: Date.now(),
        },
        updatedAt: Date.now(),
      }));
      // Give the thread the session's title so the sidebar reads well.
      const { storePath, canonicalKey } = loadSessionEntry(sessionKey);
      await updateSessionStore(storePath, (store) => {
        const e = store[canonicalKey];
        if (e && !e.label) e.label = `${CLI_CHAT_LABELS[backend]} · ${session.title}`.slice(0, 120);
      }).catch(() => undefined);
      originsCache = null;
      respond(true, { sessionKey, state, session });
    } catch (err) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.UNAVAILABLE, `Could not save the chat: ${String(err)}`),
      );
    }
  },

  "cli.resume.unbind": async ({ params, respond }) => {
    const sessionKey = str((params as Record<string, unknown> | undefined)?.sessionKey);
    if (!sessionKey) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "sessionKey is required"));
      return;
    }
    try {
      const state = await upsertLink(sessionKey, (prev) => {
        const { link: _link, ...rest } = prev ?? { mode: "agent" as const, updatedAt: 0 };
        return { ...rest, updatedAt: Date.now() };
      });
      originsCache = null;
      respond(true, { sessionKey, state });
    } catch (err) {
      respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, String(err)));
    }
  },
};
