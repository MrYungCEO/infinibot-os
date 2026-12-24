/**
 * Who drives a browser profile right now: the agent or the user.
 *
 * The live panel (Browser page or a chat browser panel) lets the user take
 * over at any moment. While the user is in control, every agent browser
 * action for that profile waits here (runtime.ts → AgentBrowserSession), and
 * resumes once the user hands control back, closes the panel, or goes idle.
 *
 * Process-wide and dependency-free so the agent runtime and the viewer RPCs
 * share it without importing each other.
 */
import { EventEmitter } from "node:events";

export type BrowserController = "agent" | "user";

export type BrowserControlState = {
  profile: string;
  by: BrowserController;
  /** Connection that took control (user mode only). */
  connId: string | null;
  since: number;
  /** Last user input while in control (idle release uses it). */
  lastInputAt: number;
};

/** User in control but no input for this long → control goes back to the agent. */
export const USER_CONTROL_IDLE_MS = 5 * 60_000;
/** How long an agent action waits for the user before giving up. */
export const AGENT_WAIT_MAX_MS = 10 * 60_000;

const states = new Map<string, BrowserControlState>();
const events = new EventEmitter();
events.setMaxListeners(200);
let idleTimer: NodeJS.Timeout | null = null;
let clock: () => number = Date.now;

/** Test hook. */
export function setControlClock(fn: () => number): void {
  clock = fn;
}

function key(profile: string): string {
  return (profile || "default").trim().toLowerCase() || "default";
}

export function getBrowserControl(profile: string): BrowserControlState {
  return (
    states.get(key(profile)) ?? {
      profile: key(profile),
      by: "agent",
      connId: null,
      since: 0,
      lastInputAt: 0,
    }
  );
}

export function isUserInControl(profile: string): boolean {
  return getBrowserControl(profile).by === "user";
}

export function onBrowserControlChange(fn: (s: BrowserControlState) => void): () => void {
  events.on("change", fn);
  return () => events.off("change", fn);
}

function set(next: BrowserControlState): void {
  const prev = states.get(next.profile);
  if (next.by === "agent") states.delete(next.profile);
  else states.set(next.profile, next);
  if (prev?.by !== next.by || prev?.connId !== next.connId) events.emit("change", next);
  ensureIdleTimer();
}

/** The user takes the wheel (Take over button, or a click/keypress in the panel). */
export function takeBrowserControl(profile: string, connId: string): BrowserControlState {
  const now = clock();
  const cur = getBrowserControl(profile);
  const next: BrowserControlState = {
    profile: key(profile),
    by: "user",
    connId,
    since: cur.by === "user" ? cur.since : now,
    lastInputAt: now,
  };
  set(next);
  return next;
}

/** A user input event: keeps control fresh (and takes it when `take`). */
export function noteUserInput(profile: string, connId: string, take: boolean): void {
  const cur = getBrowserControl(profile);
  if (cur.by === "user") {
    cur.lastInputAt = clock();
    if (cur.connId !== connId) takeBrowserControl(profile, connId);
    return;
  }
  if (take) takeBrowserControl(profile, connId);
}

/** Give control back to the agent. `connId` limits it to the connection that holds it. */
export function releaseBrowserControl(profile: string, connId?: string): boolean {
  const cur = getBrowserControl(profile);
  if (cur.by !== "user") return false;
  if (connId && cur.connId && cur.connId !== connId) return false;
  set({ profile: key(profile), by: "agent", connId: null, since: clock(), lastInputAt: 0 });
  return true;
}

/** A connection went away (panel closed, socket dropped): release what it held. */
export function releaseControlForConnection(connId: string): void {
  for (const s of [...states.values()]) {
    if (s.connId === connId) releaseBrowserControl(s.profile, connId);
  }
}

/** Release controls whose user went idle. Exported for tests. */
export function sweepIdleControl(): void {
  const cutoff = clock() - USER_CONTROL_IDLE_MS;
  for (const s of [...states.values()]) {
    if (s.lastInputAt < cutoff) releaseBrowserControl(s.profile);
  }
}

function ensureIdleTimer(): void {
  if (states.size === 0) {
    if (idleTimer) clearInterval(idleTimer);
    idleTimer = null;
    return;
  }
  if (idleTimer) return;
  idleTimer = setInterval(sweepIdleControl, 15_000);
  idleTimer.unref?.();
}

export type AgentTurnResult = { waitedMs: number; timedOut: boolean };

/**
 * Resolve when the agent may act in `profile`. Returns at once while the agent
 * has control; otherwise waits for a hand-back (or `maxMs`, or an abort).
 */
export function waitForAgentTurn(
  profile: string,
  opts: { maxMs?: number; signal?: AbortSignal } = {},
): Promise<AgentTurnResult> {
  if (!isUserInControl(profile)) return Promise.resolve({ waitedMs: 0, timedOut: false });
  const started = clock();
  const maxMs = opts.maxMs ?? AGENT_WAIT_MAX_MS;
  return new Promise((resolve) => {
    let done = false;
    const finish = (timedOut: boolean) => {
      if (done) return;
      done = true;
      off();
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({ waitedMs: Math.max(0, clock() - started), timedOut });
    };
    const off = onBrowserControlChange(() => {
      if (!isUserInControl(profile)) finish(false);
    });
    const timer = setTimeout(() => finish(true), maxMs);
    timer.unref?.();
    const onAbort = () => finish(true);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export const USER_IN_CONTROL_TEXT =
  "The user is controlling this browser in the live panel and hasn't handed it back yet. " +
  "Don't retry right away: tell the user what you still need to do, or wait and try again later.";

/**
 * The agent browser tool's gate. `blocked` → return that text instead of
 * acting; `note` → prepend it to the action's reply (the user had the wheel).
 */
export async function agentBrowserGate(
  profile: string,
  opts: { maxMs?: number; signal?: AbortSignal } = {},
): Promise<{ blocked: string | null; note: string }> {
  const turn = await waitForAgentTurn(profile, opts);
  if (turn.timedOut) return { blocked: USER_IN_CONTROL_TEXT, note: "" };
  if (turn.waitedMs <= 0) return { blocked: null, note: "" };
  return {
    blocked: null,
    note:
      `(The user had control of the browser for ${Math.max(1, Math.round(turn.waitedMs / 1000))} s and ` +
      "may have changed the page; it's yours again. Re-read the page before relying on earlier refs.)\n",
  };
}

/** Test hook: forget everything. */
export function resetBrowserControlForTests(): void {
  states.clear();
  events.removeAllListeners();
  if (idleTimer) clearInterval(idleTimer);
  idleTimer = null;
  clock = Date.now;
}
