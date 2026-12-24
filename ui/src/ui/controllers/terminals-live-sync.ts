/**
 * Connects the Terminals page to the live session list: keeps the terminal
 * tiles matching the real tmux sessions, however a session started or ended.
 *
 * Subagent runs never become xterm tiles here. Attaching a terminal to a run
 * resizes its pane and lets a stray key (or the page's own start-up command)
 * reach it; they show as read-only live tiles instead.
 */

import type { AppViewState } from "../app-view-state";
import { liveSessions, type LiveSession } from "./live-sessions";
import { canonicalPtyId, ptyIdOf, restoreLiveTerminals, type TerminalSession } from "./terminals";

export function usesLiveSessions(state: Pick<AppViewState, "client">): boolean {
  return state.client?.supports?.("terminal.live.list") === true;
}

export interface TerminalSyncPlan {
  /** Running terminals the page has no tile for. */
  missing: string[];
  /** Tiles whose session is gone. */
  ended: string[];
}

/** Pure: compare tiles with the real sessions. `seen` = ids that were live before. */
export function planTerminalSync(
  tiles: ReadonlyArray<Pick<TerminalSession, "id" | "ptyId" | "status" | "nodeId">>,
  live: readonly LiveSession[],
  seen: ReadonlySet<string>,
): TerminalSyncPlan {
  const ids = new Set(live.filter((e) => e.group === "terminal" && !e.nodeId).map((e) => e.id.slice("term:".length)));
  const local = tiles.filter((t) => !t.nodeId || t.nodeId === "local");
  const shown = new Set(local.map((t) => canonicalPtyId(ptyIdOf(t))));
  return {
    missing: [...ids].filter((id) => !shown.has(id)),
    ended: local
      .filter((t) => t.status !== "exited" && seen.has(canonicalPtyId(ptyIdOf(t))) && !ids.has(canonicalPtyId(ptyIdOf(t))))
      .map((t) => t.id),
  };
}

let off: (() => void) | null = null;
let seen = new Set<string>();
const asked = new Set<string>();
let restoring = false;

export function watchLiveSessions(state: AppViewState): void {
  if (!usesLiveSessions(state)) return;
  liveSessions.attach(state.client);
  if (off) return;
  off = liveSessions.subscribe(() => {
    sync(state);
    state.requestUpdate?.();
  });
}

export function unwatchLiveSessions(): void {
  off?.();
  off = null;
  seen = new Set();
  asked.clear();
}

function sync(state: AppViewState): void {
  const ts = state.terminalsState;
  if (!ts || ts.loading || liveSessions.status !== "ready") return;
  const live = [...liveSessions.entries.values()];
  const plan = planTerminalSync(ts.sessions, live, seen);
  for (const t of ts.sessions) if (plan.ended.includes(t.id)) t.status = "exited";
  seen = new Set(live.filter((e) => e.group === "terminal" && !e.nodeId).map((e) => e.id.slice("term:".length)));
  for (const id of asked) if (!seen.has(id)) asked.delete(id);
  // One try per session: a tile the page cannot build must not loop.
  const fresh = plan.missing.filter((id) => !asked.has(id));
  if (!fresh.length || restoring) return;
  restoring = true;
  // A terminal this page is creating right now announces itself first.
  setTimeout(() => {
    for (const id of fresh) asked.add(id);
    void restoreLiveTerminals(state).finally(() => {
      restoring = false;
    });
  }, 400);
}

/** Explicit choice from a tile's menu: control an interactive CLI by hand. */
export function attachLiveTerminal(state: AppViewState, s: LiveSession): void {
  const ts = state.terminalsState;
  if (!ts || !s.terminalId) return;
  const shown = ts.sessions.find((t) => canonicalPtyId(ptyIdOf(t)) === canonicalPtyId(s.terminalId!));
  if (!shown)
    ts.sessions.push({
      id: s.terminalId,
      title: s.label,
      cli: s.backend === "claude-code" || !s.backend ? "claude" : (s.backend as TerminalSession["cli"]),
      status: "running",
      sessionKey: s.sessionKey,
      cwd: s.cwd || ".",
      createdAt: new Date(s.startedAt ?? Date.now()).toISOString(),
      expandedView: false,
      isSubagent: true,
      runId: s.runId,
      agentId: s.agentId,
      nodeId: "local",
      reattach: {
        method: "terminal.reattachSpawnAgent",
        params: { terminalId: s.terminalId, runId: s.runId, sessionKey: s.sessionKey ?? "", agentId: s.agentId ?? "agent", label: s.label, cwd: s.cwd },
      },
    });
  ts.activeSessionId = shown?.id ?? s.terminalId;
}
