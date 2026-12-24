/**
 * Live sessions for the Terminals page (web + mobile): every running subagent
 * on a CLI, every InfiniBot terminal, and the other tmux sessions on this
 * machine, kept in step with tmux by one shared check (src/terminal/live).
 *
 *   terminal.live.list   {}                → { rev, entries, serverTime } and starts pushing changes
 *   terminal.live.watch  { ids, cursors? } → { outputs } and starts pushing output for exactly `ids`
 *   terminal.live.read   { session, cursor? } → one read, no subscription (joined devices)
 *   terminal.live.raw    { session, maxChars? } → masked raw log / screen
 *   terminal.live.leave  {}
 *
 * Events, sent only to the connections that asked:
 *   terminal.live.changed { rev, upsert, remove }
 *   terminal.live.output  { session, cursor, items? | screen?, reset? }
 *
 * Read-only: no tmux client is attached and no pane is resized or written to.
 * Like every terminal.* method these need operator.admin.
 */

import { readFileSync, statSync } from "node:fs";
import path from "node:path";

import { listDurableRunIds, durableRunDir } from "../../agents/coder-backend/durable-spawn.js";
import { getProgress, listCheckpoints } from "../../agents/subagent-progress.js";
import { listAllSubagentRuns } from "../../agents/subagent-registry.js";
import { resolveStateDir } from "../../config/paths.js";
import { forwardGatewayCallToNode } from "../../federation/hub-forward.js";
import { getFederationHub } from "../../federation/hub.js";
import { LiveSync, type RemoteNodeSessions } from "../../terminal/live/live-sync.js";
import type { LiveOutput } from "../../terminal/live/output.js";
import {
  backendFromCommand,
  type DurableFacts,
  type LiveSession,
  type RecordLite,
} from "../../terminal/live/sessions.js";
import { OTHER_SOCKETS, captureScreen, listSessions } from "../../terminal/live/tmux-read.js";
import { sanitizeTerminalId } from "../../terminal/reattachable.js";
import { getRecord, listRecords, onCompletionEvent } from "../../verification/store.js";
import { getTerminalManager } from "./terminal.js";
import type { GatewayRequestContext, GatewayRequestHandlers } from "./types.js";

const RAW_DEFAULT = 48 * 1024;
const RAW_MAX = 256 * 1024;

// ── Facts from a run's folder ───────────────────────────────────────────

function readJson(file: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}
const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** Codex, Grok and OpenCode never print their model; the launcher's arguments name it. */
export function modelFromLauncher(script: string): string | undefined {
  return /'(?:--model|-m)' '([\w./:@+-]{2,80})'/.exec(script)?.[1];
}

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

const staticFacts = new Map<string, DurableFacts>();

/** Facts that never change are read once; the log's write time on every check. */
export function durableFacts(key: string, dir: string = durableRunDir(key)): DurableFacts {
  let known = staticFacts.get(key);
  if (!known) {
    const meta = readJson(path.join(dir, "meta.json"));
    known = {
      backend: backendFromCommand(text(meta.command)),
      cwd: text(meta.cwd),
      model: modelFromLauncher(readText(path.join(dir, "launch.sh"))),
      startedAt: typeof meta.startedAt === "number" ? meta.startedAt : undefined,
      label: text(readJson(path.join(dir, "accept.json")).label),
    };
    if (meta.command) staticFacts.set(key, known);
    if (staticFacts.size > 500) staticFacts.delete(staticFacts.keys().next().value!);
  }
  let activityAt: number | undefined;
  try {
    activityAt = statSync(path.join(dir, "stdout.log")).mtimeMs;
  } catch {
    /* not started, or cleaned up */
  }
  let exitCode: number | null = null;
  try {
    const raw = readFileSync(path.join(dir, "exit.code"), "utf8").trim();
    if (raw && Number.isFinite(Number(raw))) exitCode = Number(raw);
  } catch {
    /* still running */
  }
  return { ...known, activityAt, exitCode };
}

/** Run ids on disk (thousands): re-read only when the folder changed. */
let keyCache: { dir: string; mtime: number; keys: Map<string, string> } | null = null;
function durableKeys(): Map<string, string> {
  const dir = path.join(resolveStateDir(), "subagents", "durable");
  let mtime = 0;
  try {
    mtime = statSync(dir).mtimeMs;
  } catch {
    return new Map();
  }
  if (keyCache?.dir !== dir || keyCache.mtime !== mtime)
    keyCache = {
      dir,
      mtime,
      keys: new Map(listDurableRunIds().map((id) => [sanitizeTerminalId(id), id])),
    };
  return keyCache.keys;
}

const branches = new Map<string, { at: number; branch?: string }>();

/** Branch from .git/HEAD (worktrees included), without starting git. */
export function branchOf(cwd: string, now = Date.now()): string | undefined {
  const hit = branches.get(cwd);
  if (hit && now - hit.at < 15_000) return hit.branch;
  let branch: string | undefined;
  let dir = cwd;
  for (let i = 0; i < 12 && dir; i++) {
    const git = path.join(dir, ".git");
    try {
      const gitDir = statSync(git).isDirectory()
        ? git
        : path.resolve(
            dir,
            readFileSync(git, "utf8")
              .replace(/^gitdir:\s*/, "")
              .trim(),
          );
      const head = readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
      branch = head.startsWith("ref: refs/heads/") ? head.slice(16) : head.slice(0, 9);
      break;
    } catch {
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  if (branches.size > 300) branches.clear();
  branches.set(cwd, { at: now, branch });
  return branch;
}

/** Records are scanned rarely (there are up to 2000); the live ones are looked up by id. */
let recent: { at: number; records: RecordLite[] } = { at: 0, records: [] };
function recentRecords(): RecordLite[] {
  const now = Date.now();
  if (now - recent.at > 5000) {
    const records = listRecords({ limit: 60 }).filter(
      (r) => !r.terminalAt || now - r.terminalAt < 60 * 60_000,
    );
    recent = { at: now, records };
  }
  return recent.records;
}

function waitingOn(runId: string): string | undefined {
  const cp = listCheckpoints(runId).find((c) => c.pending);
  if (cp) return `Waiting for your OK: ${cp.next || cp.summary}`.slice(0, 240);
  const p = getProgress(runId);
  if (p?.status === "blocked") return p.updates[p.updates.length - 1]?.message ?? "";
  return undefined;
}

function sources() {
  const manager = getTerminalManager();
  return {
    runs: listAllSubagentRuns(),
    record: getRecord,
    recentRecords: recentRecords(),
    terminals: (manager?.list() ?? []).map((t) => ({
      id: t.id,
      title: t.title,
      cliType: (t as { cliType?: string }).cliType ?? (t.isClaudeMode ? "claude" : undefined),
      cwd: t.cwd,
      createdAt: t.createdAt ? new Date(t.createdAt).getTime() : undefined,
      sessionKey: (t as { sessionKey?: string }).sessionKey,
    })),
    durableKeys: durableKeys(),
    facts: (key: string) => durableFacts(key),
    waitingOn,
    branch: (cwd: string) => branchOf(cwd),
  };
}

// ── Joined devices ──────────────────────────────────────────────────────

/** Devices that could not answer (older version, not shared): asked again later. */
const quietUntil = new Map<string, number>();

async function askNode<T>(nodeId: string, method: string, params: unknown): Promise<T | null> {
  if ((quietUntil.get(nodeId) ?? 0) > Date.now()) return null;
  const res = await forwardGatewayCallToNode<T>(nodeId, method, params, 8000);
  if (res.success) return res.payload ?? null;
  quietUntil.set(nodeId, Date.now() + 5 * 60_000);
  return null;
}

async function listRemote(): Promise<RemoteNodeSessions[]> {
  const nodes = getFederationHub()?.getConnectedNodes?.() ?? [];
  const out = await Promise.all(
    nodes
      .filter((n) => n.state === "registered")
      .map(async (n): Promise<RemoteNodeSessions | null> => {
        const res = await askNode<{ entries?: LiveSession[] }>(n.id, "terminal.live.list", {
          once: true,
        });
        if (!Array.isArray(res?.entries)) return null;
        return {
          nodeId: n.id,
          nodeName: n.manifest?.name ?? n.id,
          entries: res.entries.filter((e) => !e.nodeId && e.group !== "other"),
        };
      }),
  );
  return out.filter((n): n is RemoteNodeSessions => n !== null);
}

// ── Service ─────────────────────────────────────────────────────────────

let sync: LiveSync | null = null;
let broadcast: GatewayRequestContext["broadcast"] | null = null;

export function getLiveSync(context?: GatewayRequestContext): LiveSync {
  if (context) broadcast = context.broadcast;
  if (sync) return sync;
  sync = new LiveSync({
    listTmux: listSessions,
    otherSockets: OTHER_SOCKETS,
    capture: captureScreen,
    sources,
    runDir: durableRunDir,
    broadcast: (event, payload, connIds) =>
      broadcast?.(event, payload, { connIds, dropIfSlow: false }),
    remote: {
      list: listRemote,
      read: (nodeId, session, cursor) =>
        askNode<LiveOutput>(nodeId, "terminal.live.read", { session, cursor }),
    },
  });
  // A run that ends or is reviewed shows up at once instead of on the next check.
  onCompletionEvent(() => {
    recent.at = 0;
    sync?.poke();
  });
  return sync;
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x) : [];

const fail = (err: unknown) => ({
  code: "INTERNAL_ERROR",
  message: err instanceof Error ? err.message : "Could not read the live sessions",
});

export const terminalLiveHandlers: GatewayRequestHandlers = {
  "terminal.live.list": async ({ params, respond, client, context }) => {
    try {
      const once = (params as { once?: unknown } | undefined)?.once === true;
      respond(true, await getLiveSync(context).list(once ? undefined : client?.connId));
    } catch (err) {
      respond(false, undefined, fail(err));
    }
  },

  "terminal.live.watch": async ({ params, respond, client, context }) => {
    const p = (params ?? {}) as { ids?: unknown; cursors?: unknown };
    if (!client?.connId) {
      respond(false, undefined, {
        code: "INVALID_REQUEST",
        message: "A live connection is required",
      });
      return;
    }
    try {
      const cursors: Record<string, number> = {};
      if (p.cursors && typeof p.cursors === "object")
        for (const [id, c] of Object.entries(p.cursors)) if (typeof c === "number") cursors[id] = c;
      const outputs = await getLiveSync(context).watch(client.connId, strings(p.ids), cursors);
      respond(true, { outputs });
    } catch (err) {
      respond(false, undefined, fail(err));
    }
  },

  "terminal.live.read": async ({ params, respond, context }) => {
    const p = (params ?? {}) as { session?: unknown; cursor?: unknown };
    if (typeof p.session !== "string" || !p.session) {
      respond(false, undefined, { code: "INVALID_REQUEST", message: "session is required" });
      return;
    }
    try {
      const cursor = typeof p.cursor === "number" ? p.cursor : 0;
      respond(true, await getLiveSync(context).read(p.session, cursor));
    } catch (err) {
      respond(false, undefined, fail(err));
    }
  },

  "terminal.live.raw": async ({ params, respond, context }) => {
    const p = (params ?? {}) as { session?: unknown; maxChars?: unknown };
    if (typeof p.session !== "string" || !p.session) {
      respond(false, undefined, { code: "INVALID_REQUEST", message: "session is required" });
      return;
    }
    const max =
      typeof p.maxChars === "number" && p.maxChars > 0
        ? Math.min(p.maxChars, RAW_MAX)
        : RAW_DEFAULT;
    try {
      respond(true, await getLiveSync(context).raw(p.session, max));
    } catch (err) {
      respond(false, undefined, fail(err));
    }
  },

  "terminal.live.leave": ({ respond, client }) => {
    if (client?.connId) sync?.leave(client.connId);
    respond(true, { ok: true });
  },
};
