/**
 * Keeps every open Terminals page in step with the real tmux sessions.
 *
 * One shared check per second for the whole gateway, and only while a client
 * is looking: it lists the sessions, works out what each one is, and pushes
 * just the changes. Output is read once per watched session, no matter how
 * many clients watch it. With nobody looking, nothing runs.
 *
 * A client holds a lease (renewed by any call), so a closed tab or a dropped
 * phone stops costing anything without a disconnect hook.
 */

import { LogStream, ScreenStream, readRawLog, type LiveOutput } from "./output.js";
import { maskSecrets } from "./mask.js";
import {
  buildLiveSessions,
  sameEntry,
  toWire,
  type BuildInput,
  type LiveSession,
  type LiveSessionInternal,
  type TmuxSessionRow,
} from "./sessions.js";

export const LIST_INTERVAL_MS = 1000;
export const OUTPUT_INTERVAL_MS = 400;
const SCREEN_INTERVAL_MS = 1000;
const OTHER_EVERY = 5;
const LEASE_MS = 70_000;
const READ_LEASE_MS = 20_000;
export const MAX_WATCHED = 24;

export interface RemoteNodeSessions {
  nodeId: string;
  nodeName: string;
  entries: LiveSession[];
}

export interface LiveSyncDeps {
  listTmux: (socket: string) => Promise<TmuxSessionRow[] | null>;
  otherSockets: readonly string[];
  capture: (target: { socket: string; name: string }, lines?: number) => Promise<string>;
  /** Registry + records + terminals, read fresh for every check. */
  sources: () => Omit<BuildInput, "now" | "tmux" | "previous">;
  runDir: (durableKey: string) => string;
  broadcast: (event: string, payload: unknown, connIds: ReadonlySet<string>) => void;
  /** Sessions on joined devices, and their output. Omitted without federation. */
  remote?: {
    list: () => Promise<RemoteNodeSessions[]>;
    read: (nodeId: string, id: string, cursor: number) => Promise<LiveOutput | null>;
  };
  now?: () => number;
}

interface Client {
  until: number;
  /** watched id → cursor already sent */
  watch: Map<string, number>;
}

interface Stream {
  /**
   * Added to every cursor this stream hands out. Time-based, so a cursor from
   * an earlier stream (tile closed and reopened, gateway restarted) is below
   * it and the client gets a fresh copy instead of a wrong merge.
   */
  base: number;
  log?: LogStream;
  screen?: ScreenStream;
  remote?: { nodeId: string; id: string; pending: boolean };
  lastPoll: number;
  readUntil: number;
}

export interface LiveSnapshot {
  rev: number;
  entries: LiveSession[];
  serverTime: number;
}

const REMOTE_PREFIX = "node:";

export class LiveSync {
  private clients = new Map<string, Client>();
  private entries = new Map<string, LiveSessionInternal>();
  private sent = new Map<string, LiveSession>();
  private remoteEntries = new Map<string, LiveSession>();
  private streams = new Map<string, Stream>();
  private rows = new Map<string, TmuxSessionRow[]>();
  private rev = 0;
  private checks = 0;
  private listTimer: ReturnType<typeof setTimeout> | null = null;
  private outputTimer: ReturnType<typeof setTimeout> | null = null;
  private checking: Promise<void> | null = null;
  private again = false;
  private remoteBusy = false;
  private checkedAt = 0;

  constructor(private readonly deps: LiveSyncDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  // ── Clients ───────────────────────────────────────────────────────────

  /** The current list. With a connection id it also starts pushing changes to it. */
  async list(connId?: string): Promise<LiveSnapshot> {
    const fresh = this.now() - this.checkedAt < LIST_INTERVAL_MS && this.clients.size > 0;
    if (connId) this.lease(connId);
    if (!fresh) await this.check();
    return {
      rev: this.rev,
      entries: [...this.entries.values()].map(publicEntry).concat([...this.remoteEntries.values()]),
      serverTime: this.now(),
    };
  }

  /** Set exactly which sessions this connection wants output from. */
  async watch(
    connId: string,
    ids: readonly string[],
    cursors: Record<string, number> = {},
  ): Promise<Record<string, LiveOutput>> {
    const client = this.lease(connId);
    const wanted = ids.slice(0, MAX_WATCHED);
    for (const id of client.watch.keys()) if (!wanted.includes(id)) client.watch.delete(id);
    if (wanted.some((id) => !this.has(id))) await this.check();
    const out: Record<string, LiveOutput> = {};
    await Promise.all(
      wanted.map(async (id) => {
        const cursor = cursors[id] ?? 0;
        const output = await this.output(id, cursor);
        if (!output) return;
        client.watch.set(id, output.cursor);
        if (output.reset || output.items?.length || output.screen !== undefined) out[id] = output;
      }),
    );
    this.schedule();
    return out;
  }

  /** One-off read (joined devices ask their own gateway this way). */
  async read(id: string, cursor = 0): Promise<LiveOutput | null> {
    if (!this.has(id)) await this.check();
    const output = await this.output(id, cursor);
    const stream = this.streams.get(id);
    if (stream) {
      stream.readUntil = this.now() + READ_LEASE_MS;
      this.schedule();
    }
    return output;
  }

  async raw(
    id: string,
    maxChars: number,
  ): Promise<{ text: string; source: "log" | "pane" | "none" }> {
    if (!this.has(id)) await this.check();
    const entry = this.entries.get(id);
    if (!entry || entry.source === "none") return { text: "", source: "none" };
    if (entry.durableKey)
      return {
        text: await readRawLog(this.deps.runDir(entry.durableKey), maxChars),
        source: "log",
      };
    const stream = this.streamFor(id);
    await stream?.screen?.poll();
    return { text: (stream?.screen?.screen ?? "").slice(-maxChars), source: "pane" };
  }

  leave(connId: string): void {
    this.clients.delete(connId);
    this.prune();
  }

  /** Something changed (a run ended, a terminal opened): check now, not in a second. */
  poke(): void {
    if (this.clients.size === 0) return;
    void this.check();
  }

  stop(): void {
    this.clients.clear();
    this.prune();
  }

  stats(): { clients: number; streams: number; checks: number; running: boolean } {
    return {
      clients: this.clients.size,
      streams: this.streams.size,
      checks: this.checks,
      running: !!this.listTimer || !!this.outputTimer,
    };
  }

  private lease(connId: string): Client {
    let c = this.clients.get(connId);
    if (!c) {
      c = { until: 0, watch: new Map() };
      this.clients.set(connId, c);
    }
    c.until = this.now() + LEASE_MS;
    this.schedule();
    return c;
  }

  private has(id: string): boolean {
    return this.entries.has(id) || this.remoteEntries.has(id);
  }

  /** Drop expired leases and unwatched streams; stop the timers when idle. */
  private prune(): void {
    const now = this.now();
    for (const [id, c] of this.clients) if (c.until < now) this.clients.delete(id);
    const watched = new Set<string>();
    for (const c of this.clients.values()) for (const id of c.watch.keys()) watched.add(id);
    for (const [id, s] of this.streams)
      if (!watched.has(id) && s.readUntil < now) this.streams.delete(id);
    if (this.clients.size === 0 && this.listTimer) {
      clearTimeout(this.listTimer);
      this.listTimer = null;
    }
    if (this.streams.size === 0 && this.outputTimer) {
      clearTimeout(this.outputTimer);
      this.outputTimer = null;
    }
  }

  private schedule(): void {
    if (!this.listTimer && this.clients.size > 0) {
      this.listTimer = setTimeout(() => {
        this.listTimer = null;
        this.prune();
        if (this.clients.size === 0) return;
        void this.check().finally(() => this.schedule());
      }, LIST_INTERVAL_MS);
      this.listTimer.unref?.();
    }
    if (!this.outputTimer && this.streams.size > 0) {
      this.outputTimer = setTimeout(() => {
        this.outputTimer = null;
        this.prune();
        if (this.streams.size === 0) return;
        void this.pumpOutput().finally(() => this.schedule());
      }, OUTPUT_INTERVAL_MS);
      this.outputTimer.unref?.();
    }
  }

  // ── The list ──────────────────────────────────────────────────────────

  check(): Promise<void> {
    if (this.checking) {
      this.again = true; // it may have listed tmux before the change we were told about
      return this.checking;
    }
    this.checking = (async () => {
      do {
        this.again = false;
        await this.checkOnce();
      } while (this.again);
    })()
      .catch(() => {})
      .finally(() => {
        this.checking = null;
      });
    return this.checking;
  }

  private async checkOnce(): Promise<void> {
    const n = this.checks++;
    const sockets = ["own", ...(n % OTHER_EVERY === 0 ? this.deps.otherSockets : [])];
    await Promise.all(
      sockets.map(async (socket) => {
        const rows = await this.deps.listTmux(socket);
        if (rows) this.rows.set(socket, rows);
      }),
    );
    const next = buildLiveSessions({
      ...this.deps.sources(),
      now: this.now(),
      tmux: [...this.rows.values()].flat(),
      previous: this.entries,
    });
    this.entries = new Map(next.map((e) => [e.id, e]));
    this.checkedAt = this.now();
    if (n % OTHER_EVERY === 0) this.refreshRemote();
    this.pushChanges();
  }

  private pushChanges(): void {
    const upsert: LiveSession[] = [];
    const current = new Map<string, LiveSession>();
    for (const e of this.entries.values()) current.set(e.id, publicEntry(e));
    for (const e of this.remoteEntries.values()) current.set(e.id, e);
    for (const [id, e] of current) {
      const old = this.sent.get(id);
      if (old && sameEntry(old, e)) current.set(id, old);
      else upsert.push(e);
    }
    const remove = [...this.sent.keys()].filter((id) => !current.has(id));
    this.sent = current;
    if (!upsert.length && !remove.length) return;
    this.rev++;
    if (this.clients.size > 0)
      this.deps.broadcast(
        "terminal.live.changed",
        { rev: this.rev, upsert, remove, serverTime: this.now() },
        new Set(this.clients.keys()),
      );
  }

  /** Never awaited: a slow device must not delay this machine's list. */
  private refreshRemote(): void {
    if (!this.deps.remote || this.remoteBusy) return;
    this.remoteBusy = true;
    void this.deps.remote
      .list()
      .then((nodes) => {
        this.remoteEntries = new Map(
          nodes.flatMap((n) =>
            n.entries.map((e) => {
              const id = `${REMOTE_PREFIX}${n.nodeId}:${e.id}`;
              return [id, { ...e, id, nodeId: n.nodeId, nodeName: n.nodeName }] as const;
            }),
          ),
        );
        this.pushChanges();
      })
      .catch(() => {})
      .finally(() => {
        this.remoteBusy = false;
      });
  }

  // ── Output ────────────────────────────────────────────────────────────

  private streamFor(id: string): Stream | null {
    const entry = this.entries.get(id);
    const remote = this.remoteEntries.get(id);
    let s = this.streams.get(id);
    const base = this.now() * 1000;
    if (!s) {
      if (remote?.nodeId && remote.source !== "none") {
        const own = id.slice(REMOTE_PREFIX.length + remote.nodeId.length + 1);
        s = {
          base,
          remote: { nodeId: remote.nodeId, id: own, pending: false },
          lastPoll: 0,
          readUntil: 0,
        };
      } else if (entry?.durableKey) {
        s = {
          base,
          log: new LogStream(this.deps.runDir(entry.durableKey)),
          lastPoll: 0,
          readUntil: 0,
        };
      } else if (entry?.tmux && entry.source === "pane") {
        const target = entry.tmux;
        s = {
          base,
          screen: new ScreenStream(() => this.deps.capture(target)),
          lastPoll: 0,
          readUntil: 0,
        };
      } else return null;
      this.streams.set(id, s);
    } else if (s.log && entry?.durableKey) {
      s.log.switchTo(
        this.deps.runDir(entry.durableKey),
        `Continued · attempt ${entry.attempt ?? 2}`,
      );
    }
    return s;
  }

  private async output(id: string, cursor: number): Promise<LiveOutput | null> {
    const s = this.streamFor(id);
    if (!s) return null;
    if (s.remote) {
      const res = await this.deps.remote
        ?.read(s.remote.nodeId, s.remote.id, cursor)
        .catch(() => null);
      return res ?? null;
    }
    await (s.log ?? s.screen)?.poll();
    return this.delta(s, cursor);
  }

  private delta(s: Stream, cursor: number): LiveOutput | null {
    const at = (s.log?.parser.cursor ?? s.screen?.cursor ?? 0) + s.base;
    const reset = cursor < s.base || cursor > at;
    if (s.log) {
      const { parser } = s.log;
      return {
        cursor: at,
        items: parser.since(reset ? 0 : cursor - s.base),
        ...(reset ? { reset: true } : {}),
        ...(parser.model ? { model: parser.model } : {}),
      };
    }
    if (s.screen)
      return {
        cursor: at,
        ...(reset || cursor !== at ? { screen: s.screen.screen, reset: true } : {}),
      };
    return null;
  }

  private async pumpOutput(): Promise<void> {
    const now = this.now();
    await Promise.all(
      [...this.streams].map(async ([id, s]) => {
        if (s.remote) return this.pumpRemote(id, s);
        if (s.screen && now - s.lastPoll < SCREEN_INTERVAL_MS) return;
        s.lastPoll = now;
        this.streamFor(id); // follows a resumed run to its new log
        await (s.log ?? s.screen)?.poll();
        this.send(
          id,
          (cursor) => this.delta(s, cursor),
          s.base + (s.log?.parser.cursor ?? s.screen?.cursor ?? 0),
        );
      }),
    );
  }

  /** Group clients by cursor, so the same delta is built and encoded once. */
  private send(id: string, delta: (cursor: number) => LiveOutput | null, cursor: number): void {
    const groups = new Map<number, Set<string>>();
    for (const [connId, c] of this.clients) {
      const at = c.watch.get(id);
      if (at === undefined || at === cursor) continue;
      const set = groups.get(at) ?? new Set();
      set.add(connId);
      groups.set(at, set);
    }
    for (const [at, conns] of groups) {
      const out = delta(at);
      if (!out) continue;
      for (const connId of conns) this.clients.get(connId)?.watch.set(id, out.cursor);
      this.deps.broadcast("terminal.live.output", { session: id, ...out }, conns);
    }
  }

  private pumpRemote(id: string, s: Stream): void {
    const r = s.remote;
    if (!r || r.pending || this.now() - s.lastPoll < 2000) return;
    s.lastPoll = this.now();
    r.pending = true;
    const cursors = [...this.clients.values()]
      .map((c) => c.watch.get(id))
      .filter((c) => c !== undefined);
    const from = cursors.length ? Math.min(...cursors) : 0;
    void this.deps.remote
      ?.read(r.nodeId, r.id, from)
      .then((out) => {
        if (out) this.send(id, () => out, out.cursor);
      })
      .catch(() => {})
      .finally(() => {
        r.pending = false;
      });
  }
}

function publicEntry(e: LiveSessionInternal): LiveSession {
  const wire = toWire(e);
  return {
    ...wire,
    label: maskSecrets(wire.label),
    ...(wire.reason ? { reason: maskSecrets(wire.reason) } : {}),
  };
}
