/**
 * Live sessions store: the browser's copy of what the gateway's live sync
 * (src/terminal/live) pushes. One store per page, shared by the toolbar counts
 * and the tiles. It never polls for changes: the gateway pushes them, and one
 * small call every 25 s keeps the subscription alive.
 */

import type { GatewayBrowserClient } from "../gateway";

export type LiveGroup = "subagent" | "terminal" | "other";
export type LiveState =
  | "working"
  | "waiting"
  | "stalled"
  | "reviewing"
  | "verified"
  | "unverified"
  | "finished"
  | "failed"
  | "stopped"
  | "open";

export interface LiveSession {
  id: string;
  group: LiveGroup;
  label: string;
  state: LiveState;
  reason?: string;
  finished: boolean;
  live: boolean;
  backend?: string;
  model?: string;
  runId?: string;
  agentId?: string;
  sessionKey?: string;
  taskId?: string;
  /** Interactive CLI panes only: can be opened as a terminal on request. */
  terminalId?: string;
  attempt?: number;
  cwd?: string;
  branch?: string;
  startedAt?: number;
  endedAt?: number;
  lastActivityAt?: number;
  attached?: number;
  source: "log" | "pane" | "none";
  nodeId?: string;
  nodeName?: string;
}

export interface ActivityItem {
  n: number;
  kind: "message" | "tool" | "thinking" | "note" | "output" | "error" | "result";
  at?: number;
  text?: string;
  tool?: string;
  group?: string;
  status?: "running" | "done" | "error";
  output?: string;
  added?: number;
  removed?: number;
  elapsed?: number;
}

export interface LiveOutputView {
  items: ActivityItem[];
  screen?: string;
  model?: string;
  cursor: number;
}

interface OutputDelta {
  cursor: number;
  items?: ActivityItem[];
  screen?: string;
  reset?: boolean;
  model?: string;
}

/** Changed items carry the number they had; new ones go to the end. Pure. */
export function mergeOutput(prev: LiveOutputView | undefined, d: OutputDelta, max = 240): LiveOutputView {
  const base = d.reset ? undefined : prev;
  let items = base?.items ?? [];
  if (d.items?.length) {
    const changed = new Map(d.items.map((i) => [i.n, i]));
    items = items.map((i) => {
      const next = changed.get(i.n);
      if (next) changed.delete(i.n);
      return next ?? i;
    });
    const last = items[items.length - 1]?.n ?? 0;
    items = [...items, ...[...changed.values()].filter((i) => i.n > last)].slice(-max);
  }
  return { cursor: d.cursor, items, screen: d.screen ?? base?.screen, model: d.model ?? base?.model };
}

const ORDER: Record<LiveState, number> = {
  waiting: 0, stalled: 1, working: 2, reviewing: 3, open: 4,
  failed: 5, unverified: 5, stopped: 5, verified: 5, finished: 5,
};

/** Runs that need the owner first, then oldest first so tiles never jump around. */
export function sortSessions(list: readonly LiveSession[]): LiveSession[] {
  return [...list].sort((a, b) => {
    const need = Number(ORDER[a.state] > 0) - Number(ORDER[b.state] > 0);
    if (a.finished && b.finished) return (b.endedAt ?? 0) - (a.endedAt ?? 0);
    return need || (a.startedAt ?? 0) - (b.startedAt ?? 0) || a.id.localeCompare(b.id);
  });
}

const KEEPALIVE_MS = 25_000;
type Listener = () => void;

export class LiveSessionsStore {
  entries = new Map<string, LiveSession>();
  status: "loading" | "ready" | "offline" | "unsupported" = "loading";
  /** Gateway clock minus this device's clock. */
  clockOffset = 0;

  private outputs = new Map<string, LiveOutputView>();
  private watched = new Map<string, number>();
  private listeners = new Set<Listener>();
  private outputListeners = new Map<string, Set<Listener>>();
  private client: GatewayBrowserClient | null = null;
  private off: (() => void) | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private watchTimer: ReturnType<typeof setTimeout> | null = null;
  private wasConnected = false;
  private lastCall = 0;
  private loading = false;
  private rev = 0;

  now(): number {
    return Date.now() + this.clockOffset;
  }

  /** Start (or move to another client). Stops by itself when nobody listens. */
  attach(client: GatewayBrowserClient | null): void {
    if (client === this.client) return;
    this.off?.();
    this.client = client;
    this.off = client?.subscribe((evt) => this.onEvent(evt.event ?? "", evt.payload)) ?? null;
    this.wasConnected = false;
    this.step();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    this.tick ??= setInterval(() => this.step(), 1000);
    if (!this.hooked) {
      this.hooked = true;
      document.addEventListener("visibilitychange", this.onVisible);
    }
    this.step();
    return () => {
      this.listeners.delete(fn);
      if (this.listeners.size > 0) return;
      if (this.tick) clearInterval(this.tick);
      this.tick = null;
      this.hooked = false;
      document.removeEventListener("visibilitychange", this.onVisible);
      this.wasConnected = false;
      if (this.client?.connected) void this.client.request("terminal.live.leave", {}).catch(() => {});
    };
  }
  private hooked = false;

  output(id: string): LiveOutputView | undefined {
    return this.outputs.get(id);
  }

  /** Stream a session's output while at least one tile shows it. */
  watch(id: string, fn: Listener): () => void {
    this.watched.set(id, (this.watched.get(id) ?? 0) + 1);
    const set = this.outputListeners.get(id) ?? new Set();
    set.add(fn);
    this.outputListeners.set(id, set);
    this.queueWatch();
    return () => {
      set.delete(fn);
      const left = (this.watched.get(id) ?? 1) - 1;
      if (left > 0) this.watched.set(id, left);
      else this.watched.delete(id);
      this.queueWatch();
    };
  }

  list(group: LiveGroup, opts: { finished?: boolean; nodeId?: string | null } = {}): LiveSession[] {
    return sortSessions(
      [...this.entries.values()].filter(
        (e) =>
          e.group === group &&
          (opts.finished === undefined || e.finished === opts.finished) &&
          (!opts.nodeId || (e.nodeId ?? "local") === opts.nodeId),
      ),
    );
  }

  // ── Wire ──────────────────────────────────────────────────────────────

  private onVisible = () => {
    if (!document.hidden) {
      this.wasConnected = false; // a throttled tab may have missed its keep-alive
      this.step();
    } else this.queueWatch();
  };

  /** Notices connects and drops, and renews the subscription. */
  private step(): void {
    const connected = !!this.client?.connected;
    if (!connected) {
      if (this.status === "ready") this.setStatus("offline");
      this.wasConnected = false;
      return;
    }
    if (!this.wasConnected) {
      this.wasConnected = true;
      void this.load();
    } else if (Date.now() - this.lastCall > KEEPALIVE_MS) void this.sendWatch();
  }

  async load(): Promise<void> {
    const client = this.client;
    if (!client || this.loading) return;
    if (!client.supports("terminal.live.list")) {
      this.setStatus("unsupported");
      return;
    }
    this.loading = true;
    this.lastCall = Date.now();
    try {
      const res = await client.request<{ rev: number; entries: LiveSession[]; serverTime: number }>("terminal.live.list", {});
      if (client !== this.client) return;
      this.rev = res.rev;
      this.entries = new Map(res.entries.map((e) => [e.id, e]));
      this.clockOffset = res.serverTime - Date.now();
      this.setStatus("ready");
      this.queueWatch(0);
    } catch {
      this.wasConnected = false; // step() tries again
      if (this.status !== "ready") this.setStatus("offline");
    } finally {
      this.loading = false;
    }
  }

  private setStatus(s: LiveSessionsStore["status"]): void {
    this.status = s;
    this.emit();
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn();
  }

  private queueWatch(ms = 60): void {
    if (this.watchTimer) clearTimeout(this.watchTimer);
    this.watchTimer = setTimeout(() => {
      this.watchTimer = null;
      void this.sendWatch();
    }, ms);
  }

  private async sendWatch(): Promise<void> {
    const client = this.client;
    if (!client?.connected || this.status === "unsupported" || this.listeners.size === 0) return;
    // A hidden tab keeps its list but stops paying for output.
    const ids = document.hidden ? [] : [...this.watched.keys()];
    const cursors: Record<string, number> = {};
    for (const id of ids) {
      const c = this.outputs.get(id)?.cursor;
      if (c) cursors[id] = c;
    }
    this.lastCall = Date.now();
    try {
      const res = await client.request<{ outputs: Record<string, OutputDelta> }>("terminal.live.watch", { ids, cursors });
      for (const [id, d] of Object.entries(res.outputs)) this.applyOutput(id, d);
    } catch {
      /* the next keep-alive or reconnect repeats it */
    }
  }

  onEvent(event: string, payload: unknown): void {
    if (event === "terminal.live.output") {
      const p = payload as OutputDelta & { session: string };
      if (this.watched.has(p.session)) this.applyOutput(p.session, p);
      return;
    }
    if (event !== "terminal.live.changed") return;
    const p = payload as { rev: number; upsert: LiveSession[]; remove: string[]; serverTime: number };
    if (p.rev <= this.rev) return; // already in the list we loaded
    // A missed push: take the whole list again instead of drifting.
    if (this.rev && p.rev > this.rev + 1) void this.load();
    this.rev = p.rev;
    this.clockOffset = p.serverTime - Date.now();
    for (const e of p.upsert) this.entries.set(e.id, e);
    for (const id of p.remove) {
      this.entries.delete(id);
      this.outputs.delete(id);
    }
    this.emit();
  }

  private applyOutput(id: string, d: OutputDelta): void {
    const prev = this.outputs.get(id);
    if (!d.reset && prev && d.cursor <= prev.cursor) return;
    this.outputs.set(id, mergeOutput(prev, d));
    for (const fn of this.outputListeners.get(id) ?? []) fn();
  }

  // ── Actions ───────────────────────────────────────────────────────────

  private async call<T>(e: LiveSession, method: string, params: Record<string, unknown>): Promise<T> {
    if (!this.client) throw new Error("Not connected");
    if (!e.nodeId) return this.client.request<T>(method, params);
    const res = await this.client.request<{ status?: string; payload?: T; error?: string }>(
      "federation.node.invoke", { nodeId: e.nodeId, method, params },
    );
    if (res?.status !== "ok") throw new Error(res?.error || `${e.nodeName ?? "That device"} did not answer`);
    return res.payload as T;
  }

  /** Queued in the run's inbox and delivered at its next step. Never typed into the pane. */
  async message(e: LiveSession, message: string): Promise<string> {
    const r = await this.call<{ ok?: boolean; status?: string; error?: string; message?: string }>(
      e, "subagents.message", { runId: e.runId, message, waitMs: 1500 },
    );
    if (r.status === "delivered" || r.status === "acknowledged") return "Delivered";
    if (r.status === "queued") return "Queued. It reads this at its next step.";
    if (r.status === "not_running") throw new Error("This run has already ended.");
    if (r.status === "unsupported_backend") throw new Error("This CLI can't take messages while it runs.");
    throw new Error(r.error || "The message could not be sent.");
  }

  async stop(e: LiveSession): Promise<void> {
    const r = await this.call<{ ok?: boolean; error?: string }>(e, "subagents.stop", { runId: e.runId });
    if (!r?.ok) throw new Error(r?.error || "The run could not be stopped.");
  }

  async raw(e: LiveSession): Promise<string> {
    const session = e.nodeId ? e.id.slice(`node:${e.nodeId}:`.length) : e.id;
    return (await this.call<{ text: string }>(e, "terminal.live.raw", { session })).text;
  }
}

export const liveSessions = new LiveSessionsStore();

// ── View choice ─────────────────────────────────────────────────────────

export type TerminalsView = "terminals" | "subagents" | "all";
export const TERMINALS_VIEW_KEY = "infinibot.terminals.view.v1";

export function getTerminalsView(): TerminalsView {
  try {
    const v = localStorage.getItem(TERMINALS_VIEW_KEY);
    return v === "subagents" || v === "all" ? v : "terminals";
  } catch {
    return "terminals";
  }
}

export function setTerminalsView(v: TerminalsView): void {
  try {
    localStorage.setItem(TERMINALS_VIEW_KEY, v);
  } catch {
    /* private mode: applies until reload */
  }
}

// ── Formatting ──────────────────────────────────────────────────────────

export const STATE_LABEL: Record<LiveState, string> = {
  working: "Working", waiting: "Waiting for you", stalled: "Stalled", reviewing: "Reviewing",
  verified: "Verified", unverified: "Not verified", finished: "Finished", failed: "Failed",
  stopped: "Stopped", open: "Open",
};

export const CLI_NAME: Record<string, string> = {
  "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", gemini: "Gemini CLI", grok: "Grok Build",
};

export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export function formatAgo(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 5) return "now";
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`;
}

/** `claude-opus-5-5` → `Opus 5.5`; provider prefixes and dates dropped. */
export function formatModel(model: string | undefined): string {
  if (!model) return "";
  const id = model.split("/").pop()!.replace(/\[.*\]$/, "").replace(/-\d{8}$/, "");
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id);
  if (m) return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
  return id;
}
