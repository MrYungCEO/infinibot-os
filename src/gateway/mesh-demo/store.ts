/**
 * Mesh demo puppets: fake agents that exist only to be drawn on the agent
 * mesh map for orchestration demos and screen recordings.
 *
 * Hard rules (tested in store.test.ts / mesh-demo.test.ts):
 *  - Puppets live ONLY in this in-memory store. They are never written to the
 *    sub-agent registry, sessions, kanban, usage/billing or any stats file, and
 *    they never run a model, a tool or a task.
 *  - Every puppet is flagged `demo: true` and keyed `agent:demo:puppet:<id>`,
 *    so a client can tell them apart from real runs at a glance.
 *  - Every puppet has a TTL (default 15 min, max 2 h). The sweep removes
 *    expired puppets; `clear` removes all of them at once.
 *
 * The store is transport-free: callers pass an `emit` function (the gateway
 * broadcasts it as the `mesh.demo` event) so it unit-tests without a gateway.
 */

export const MESH_DEMO_EVENT = "mesh.demo";
export const DEMO_KEY_PREFIX = "agent:demo:puppet:";

export const DEMO_BRAINS = [
  "claude",
  "chatgpt",
  "codex",
  "local",
  "gemini",
  "grok",
  "infinibot",
] as const;
export type DemoBrain = (typeof DEMO_BRAINS)[number];

export const DEMO_STATES = ["idle", "thinking", "working", "handoff", "verifying", "done"] as const;
export type DemoState = (typeof DEMO_STATES)[number];

export const DEMO_FX = [
  "spawnBurst",
  "brainPlug",
  "packets",
  "thinking",
  "progress",
  "verified",
  "focus",
  "assemble",
  "resetCamera",
] as const;
export type DemoFx = (typeof DEMO_FX)[number];

export const DEFAULT_TTL_SEC = 15 * 60;
export const MAX_TTL_SEC = 2 * 60 * 60;
export const MAX_PUPPETS = 40;
export const MAX_LINKS = 120;
const MAX_LOG = 8;
const MAX_TEXT = 240;

export type DemoAgent = {
  id: string;
  sessionKey: string;
  demo: true;
  name: string;
  role: string;
  brain: DemoBrain;
  state: DemoState;
  progress: number;
  say?: string;
  log: string[];
  node: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
};

export type DemoLink = {
  id: string;
  from: string;
  to: string;
  label?: string;
  demo: true;
  createdAt: number;
};

export type DemoFxCommand = {
  fx: DemoFx;
  /** Primary puppet id (focus, burst, verified, thinking, progress, brainPlug). */
  target?: string;
  /** packets: from → to (puppet ids). */
  from?: string;
  to?: string;
  /** assemble: the team (defaults to every puppet). */
  ids?: string[];
  /** Free-form tuning (count, ms, zoom, color, brain…), clamped by the client. */
  opts?: Record<string, unknown>;
  at: number;
};

export type DemoStage = { hideReal: boolean };

export type MeshDemoEventPayload = {
  demo: true;
  seq: number;
  ts: number;
  op: "snapshot" | "spawn" | "update" | "link" | "unlink" | "remove" | "clear" | "fx" | "stage";
  agents?: DemoAgent[];
  links?: DemoLink[];
  removed?: string[];
  removedLinks?: string[];
  fx?: DemoFxCommand;
  stage?: DemoStage;
  reason?: string;
};

export class MeshDemoError extends Error {
  constructor(
    message: string,
    readonly code: "INVALID_REQUEST" | "NOT_FOUND" | "LIMIT" = "INVALID_REQUEST",
  ) {
    super(message);
  }
}

type Emit = (payload: MeshDemoEventPayload) => void;

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;

function text(v: unknown, field: string, max = MAX_TEXT): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new MeshDemoError(`${field} must be a string`);
  const t = v.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function clampNum(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
}

/** brain aliases → canonical brain (openai/gpt → chatgpt, ollama/qwen/llama → local). */
export function normalizeBrain(v: unknown): DemoBrain {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (!s) return "infinibot";
  if ((DEMO_BRAINS as readonly string[]).includes(s)) return s as DemoBrain;
  if (/^(claude|anthropic|claude-code|opus|sonnet|haiku)/.test(s)) return "claude";
  if (/^(openai|gpt|chat-?gpt|o\d)/.test(s)) return "chatgpt";
  if (/^codex/.test(s)) return "codex";
  if (/^(ollama|qwen|llama|local|gpt-oss|mistral|deepseek)/.test(s)) return "local";
  if (/^gemini/.test(s)) return "gemini";
  if (/^(grok|xai)/.test(s)) return "grok";
  throw new MeshDemoError(`unknown brain "${s}" (use ${DEMO_BRAINS.join(" | ")})`);
}

export function normalizeState(v: unknown, fallback: DemoState = "idle"): DemoState {
  if (v === undefined || v === null || v === "") return fallback;
  const s = String(v).trim().toLowerCase();
  if ((DEMO_STATES as readonly string[]).includes(s)) return s as DemoState;
  throw new MeshDemoError(`unknown state "${s}" (use ${DEMO_STATES.join(" | ")})`);
}

export class MeshDemoStore {
  private agents = new Map<string, DemoAgent>();
  private links = new Map<string, DemoLink>();
  private stage: DemoStage = { hideReal: false };
  private seq = 0;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly emit: Emit,
    private readonly now: () => number = Date.now,
  ) {}

  /** Start the TTL sweep (unref'd, so it never holds the process open). */
  startSweep(everyMs = 15_000): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => this.sweep(), everyMs);
    (this.sweepTimer as { unref?: () => void }).unref?.();
  }

  stopSweep(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
  }

  private send(p: Omit<MeshDemoEventPayload, "demo" | "seq" | "ts">): MeshDemoEventPayload {
    const payload: MeshDemoEventPayload = { demo: true, seq: ++this.seq, ts: this.now(), ...p };
    try {
      this.emit(payload);
    } catch {
      /* a broadcast failure must never break the caller */
    }
    return payload;
  }

  snapshot(): {
    demo: true;
    seq: number;
    agents: DemoAgent[];
    links: DemoLink[];
    stage: DemoStage;
  } {
    this.sweep();
    return {
      demo: true,
      seq: this.seq,
      agents: [...this.agents.values()],
      links: [...this.links.values()],
      stage: { ...this.stage },
    };
  }

  get size(): number {
    return this.agents.size;
  }

  private ttlFrom(v: unknown, prev?: number): number {
    if (v === undefined && prev !== undefined) return prev;
    const sec = clampNum(v, 5, MAX_TTL_SEC, DEFAULT_TTL_SEC);
    return this.now() + sec * 1000;
  }

  private requireId(v: unknown, field = "id"): string {
    if (typeof v !== "string" || !ID_RE.test(v)) {
      throw new MeshDemoError(`${field} must be 1-40 chars of letters, digits, - or _`);
    }
    return v;
  }

  private get(id: unknown): DemoAgent {
    const key = this.requireId(id);
    const a = this.agents.get(key);
    if (!a) throw new MeshDemoError(`no demo agent "${key}"`, "NOT_FOUND");
    return a;
  }

  /** Spawn one or many puppets. Re-spawning an existing id replaces it. */
  spawn(input: unknown): DemoAgent[] {
    const list = Array.isArray((input as { agents?: unknown })?.agents)
      ? (input as { agents: unknown[] }).agents
      : [input];
    if (!list.length) throw new MeshDemoError("nothing to spawn");
    const out: DemoAgent[] = [];
    const t = this.now();
    for (const raw of list) {
      const r = (raw ?? {}) as Record<string, unknown>;
      const id = this.requireId(r.id);
      if (!this.agents.has(id) && this.agents.size >= MAX_PUPPETS) {
        throw new MeshDemoError(`at most ${MAX_PUPPETS} demo agents at once`, "LIMIT");
      }
      const agent: DemoAgent = {
        id,
        sessionKey: DEMO_KEY_PREFIX + id,
        demo: true,
        name: text(r.name, "name", 40) || id,
        role: text(r.role, "role", 40) || "agent",
        brain: normalizeBrain(r.brain),
        state: normalizeState(r.state, "idle"),
        progress: clampNum(r.progress, 0, 100, 0),
        say: text(r.say, "say"),
        log: [],
        node: text(r.node, "node", 40) || "local",
        createdAt: t,
        updatedAt: t,
        expiresAt: this.ttlFrom(r.ttlSec),
      };
      const line = text(r.log, "log");
      if (line) agent.log.push(line);
      this.agents.set(id, agent);
      out.push(agent);
    }
    this.send({ op: "spawn", agents: out });
    return out;
  }

  /** Patch a puppet: name, role, brain, state, progress, say, log (appends), ttlSec. */
  update(input: unknown): DemoAgent {
    const r = (input ?? {}) as Record<string, unknown>;
    const prev = this.get(r.id);
    const next: DemoAgent = { ...prev, log: [...prev.log], updatedAt: this.now() };
    if (r.name !== undefined) next.name = text(r.name, "name", 40) || prev.name;
    if (r.role !== undefined) next.role = text(r.role, "role", 40) || prev.role;
    if (r.brain !== undefined) next.brain = normalizeBrain(r.brain);
    if (r.state !== undefined) next.state = normalizeState(r.state, prev.state);
    if (r.progress !== undefined) next.progress = clampNum(r.progress, 0, 100, prev.progress);
    if (r.say !== undefined) next.say = text(r.say, "say") || undefined;
    if (r.log !== undefined) {
      const lines = Array.isArray(r.log) ? r.log : [r.log];
      for (const l of lines) {
        const s = text(l, "log");
        if (s) next.log.push(s);
      }
      if (next.log.length > MAX_LOG) next.log = next.log.slice(-MAX_LOG);
    }
    if (next.state === "done" && r.progress === undefined) next.progress = 100;
    if (r.ttlSec !== undefined) next.expiresAt = this.ttlFrom(r.ttlSec);
    this.agents.set(next.id, next);
    this.send({ op: "update", agents: [next] });
    return next;
  }

  link(input: unknown): DemoLink {
    const r = (input ?? {}) as Record<string, unknown>;
    const from = this.get(r.from).id;
    const to = this.get(r.to).id;
    if (from === to) throw new MeshDemoError("a link needs two different agents");
    const id = typeof r.id === "string" && ID_RE.test(r.id) ? r.id : `${from}--${to}`;
    if (!this.links.has(id) && this.links.size >= MAX_LINKS) {
      throw new MeshDemoError(`at most ${MAX_LINKS} demo links`, "LIMIT");
    }
    const link: DemoLink = {
      id,
      from,
      to,
      label: text(r.label, "label", 60),
      demo: true,
      createdAt: this.now(),
    };
    this.links.set(id, link);
    this.send({ op: "link", links: [link] });
    return link;
  }

  unlink(input: unknown): string[] {
    const r = (input ?? {}) as Record<string, unknown>;
    const ids: string[] = [];
    if (typeof r.id === "string" && this.links.has(r.id)) ids.push(r.id);
    else if (typeof r.from === "string" && typeof r.to === "string") {
      for (const l of this.links.values()) {
        if ((l.from === r.from && l.to === r.to) || (l.from === r.to && l.to === r.from))
          ids.push(l.id);
      }
    }
    for (const id of ids) this.links.delete(id);
    if (ids.length) this.send({ op: "unlink", removedLinks: ids });
    return ids;
  }

  remove(input: unknown, reason = "remove"): string[] {
    const r = (input ?? {}) as Record<string, unknown>;
    const ids = Array.isArray(r.ids) ? r.ids : [r.id];
    const removed: string[] = [];
    for (const raw of ids) {
      if (typeof raw === "string" && this.agents.delete(raw)) removed.push(raw);
    }
    const removedLinks: string[] = [];
    for (const l of this.links.values()) {
      if (removed.includes(l.from) || removed.includes(l.to)) removedLinks.push(l.id);
    }
    for (const id of removedLinks) this.links.delete(id);
    if (removed.length) this.send({ op: "remove", removed, removedLinks, reason });
    return removed;
  }

  clear(reason = "clear"): number {
    const n = this.agents.size;
    this.agents.clear();
    this.links.clear();
    this.stage = { hideReal: false };
    this.send({ op: "clear", reason, stage: { ...this.stage } });
    return n;
  }

  setStage(input: unknown): DemoStage {
    const r = (input ?? {}) as Record<string, unknown>;
    this.stage = { hideReal: r.hideReal === true };
    this.send({ op: "stage", stage: { ...this.stage } });
    return { ...this.stage };
  }

  fx(input: unknown): DemoFxCommand {
    const r = (input ?? {}) as Record<string, unknown>;
    const fx = typeof r.fx === "string" ? (r.fx as DemoFx) : undefined;
    if (!fx || !(DEMO_FX as readonly string[]).includes(fx)) {
      throw new MeshDemoError(`unknown fx (use ${DEMO_FX.join(" | ")})`);
    }
    const cmd: DemoFxCommand = { fx, at: this.now() };
    if (fx === "packets") {
      cmd.from = this.get(r.from).id;
      cmd.to = this.get(r.to).id;
    } else if (fx === "assemble") {
      const ids = Array.isArray(r.ids) ? r.ids.map((x) => this.get(x).id) : [...this.agents.keys()];
      if (ids.length < 2) throw new MeshDemoError("assemble needs at least 2 demo agents");
      cmd.ids = ids;
    } else if (fx !== "resetCamera") {
      cmd.target = this.get(r.target ?? r.id).id;
    }
    if (r.opts && typeof r.opts === "object" && !Array.isArray(r.opts)) {
      // Only plain scalars travel to clients.
      const opts: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(r.opts as Record<string, unknown>).slice(0, 16)) {
        if (typeof v === "number" && Number.isFinite(v)) opts[k] = v;
        else if (typeof v === "boolean") opts[k] = v;
        else if (typeof v === "string") opts[k] = v.slice(0, 60);
      }
      cmd.opts = opts;
    }
    this.send({ op: "fx", fx: cmd });
    return cmd;
  }

  /** Remove expired puppets. Returns the removed ids. */
  sweep(): string[] {
    const t = this.now();
    const dead = [...this.agents.values()].filter((a) => a.expiresAt <= t).map((a) => a.id);
    if (!dead.length) return [];
    return this.remove({ ids: dead }, "ttl");
  }
}

/** True for a session key that belongs to a demo puppet. */
export function isDemoSessionKey(key: unknown): boolean {
  return typeof key === "string" && key.startsWith(DEMO_KEY_PREFIX);
}
