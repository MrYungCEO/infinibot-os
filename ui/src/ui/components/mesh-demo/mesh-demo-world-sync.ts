/**
 * Mesh demo → real map bridge.
 *
 * The Director's demo agents (puppets from the `mesh.demo` gateway API) used to
 * be drawn only as overlay cards over a darkened map. This bridge feeds them
 * into the REAL map instead, through the same data path the video simulator
 * (kit/ui-demo/sim.js) uses: `agency-world-viz.injectWorldEvents`, which
 * updates the shared MeshWorldModel behind the 2D map, the 3D world and the
 * Office. Puppets walk to rooms, type, think, hand off along the real conduits
 * and rest when done, with the renderers' own animation.
 *
 * Rules:
 *  - Real agents first. If any real (non-demo) agent is working when a demo
 *    session starts, nothing is injected: the map shows the real activity.
 *  - Simulated mode: no real agent is working. Real agents that are resting
 *    on the map (finished runs whose labels can name private projects) are put
 *    aside for the length of the demo and restored afterwards, so the frame
 *    only shows the neutral demo team.
 *  - Display only. Everything is a local WorldEvent: no RPC, no run, no
 *    message, no spend. Session keys are `agent:demo:puppet:<id>`.
 *  - Clears itself: when the puppets are cleared (script end, Stop & reset,
 *    TTL sweep) every demo agent leaves and the real ones come back.
 *
 * Pure apart from the injected callbacks, so it unit-tests without a DOM.
 */
import type { MeshAgent } from "../../views/agent-ops/activity-map";
import type { DemoAgentView, DemoBrain, DemoFxView, MeshDemoState } from "./mesh-demo-model";

export type WorldEventLike =
  | { kind: "node.upsert"; node: { id: string; name: string; role: string; status: string; agentCount: number } }
  | { kind: "agent.spawn"; agent: MeshAgent }
  | { kind: "agent.progress"; sessionKey: string; patch: Partial<MeshAgent> }
  | { kind: "agent.tool"; sessionKey: string; tool: { kind: string; label: string } }
  | { kind: "agent.message"; from: string; to: string; type: string }
  | { kind: "agent.complete"; sessionKey: string; success: boolean; message?: string }
  | { kind: "agent.leave"; sessionKey: string };

export type WorldSyncHost = {
  /** Push events into the live map (agency-world-viz.injectWorldEvents). */
  inject: (events: WorldEventLike[]) => void;
  /** Agents the shared world model currently holds (real + demo). */
  agents: () => Iterable<MeshAgent>;
  /** Optional camera: follow one agent, or null = back to the overview. */
  follow?: (sessionKey: string | null) => void;
  /**
   * Optional: the map has its first live snapshot (so "is a real agent
   * working?" can be answered). Until then the real-vs-simulated decision waits
   * (max `readyWaitMs`).
   */
  ready?: () => boolean;
  /** Optional: warm up heavy views (3D / Office chunks) when a demo starts. */
  prefetch?: () => void;
  /** Optional: hide real-run layers + drop real agent updates while simulating. */
  clean?: (on: boolean) => void;
};

export type WorldSyncMode = "off" | "sim" | "live";

export const DEMO_KEY_PREFIX = "agent:demo:puppet:";
export const isDemoKey = (k: string | undefined | null): boolean => !!k && k.startsWith(DEMO_KEY_PREFIX);
const keyOf = (id: string) => `${DEMO_KEY_PREFIX}${id}`;

const TERMINAL = new Set(["completed", "failed", "done", "error"]);
const RESTING = new Set(["", "idle", "completed", "failed", "done"]);

/** A real agent that is doing something right now (not resting, not a demo puppet). */
export function isRealWorking(a: MeshAgent): boolean {
  return !isDemoKey(a.sessionKey) && !RESTING.has(String(a.status ?? "").toLowerCase());
}

const BRAIN_BADGE: Partial<Record<DemoBrain, MeshAgent["coderBackend"]>> = {
  claude: "claude-code",
  codex: "codex",
  gemini: "gemini",
  grok: "grok",
};
const BRAIN_MODEL: Record<DemoBrain, string> = {
  claude: "claude",
  chatgpt: "gpt",
  codex: "codex",
  local: "local (your GPU)",
  gemini: "gemini",
  grok: "grok",
  infinibot: "infinibot",
};

type Tool = [kind: string, label: string];

/**
 * Tool cycle for a puppet, from its name + role. The tool kind is what routes
 * the agent to a room (web → Observatory, write/read → the Vault, bash/test →
 * Engineering Bay, image/video → Broadcast Studio, message → Comms Deck,
 * spawn → Command Atrium, plan → Mission Control) and picks its animation.
 */
export function toolsFor(a: Pick<DemoAgentView, "name" | "role" | "brain">): Tool[] {
  const t = `${a.name} ${a.role}`.toLowerCase();
  if (/lead|infini|orchestr|account/.test(t) && !/brief/.test(t)) return [["sessions_spawn", "Assigning the team"], ["plan", "Planning next steps"]];
  if (/scout|research|youtube|outlier|search|web|read/.test(t)) return [["web_search", "Searching the web"], ["web_fetch", "Reading sources"]];
  if (/review|check|verif|qa/.test(t)) return [["exec", "Running checks"], ["read", "Reviewing the work"]];
  if (/code|build|codex|claude code|opencode|engineer|architect|system/.test(t)) return [["edit", "Editing files"], ["exec", "Running tests"]];
  if (/design|board|image|video|reel|render|visual/.test(t)) return [["image_generate", "Designing"], ["write", "Laying out the board"]];
  if (/publish|post|draft|schedul/.test(t)) return [["write", "Preparing drafts"], ["plan", "Queueing drafts"]];
  if (/bill|invoice|finance/.test(t)) return [["write", "Drafting the invoice"], ["read", "Checking the proposal"]];
  if (/hook|script|writ|edit|copy|brief|email|voice/.test(t)) return [["write", "Writing"], ["read", "Reading notes"]];
  return [["plan", "Thinking it through"], ["write", "Writing"]];
}

/** Puppet → the MeshAgent the renderers draw. */
export function meshAgentOf(a: DemoAgentView, node: string, now: number): MeshAgent {
  const status = statusOf(a.state);
  const task = a.log[a.log.length - 1] || a.say || a.role || a.name;
  return {
    sessionKey: keyOf(a.id),
    agentId: "demo",
    label: a.name,
    nodeId: node,
    status,
    progress: a.state === "done" ? 100 : Math.max(0, Math.min(100, a.progress || 0)),
    currentTask: task,
    coderBackend: BRAIN_BADGE[a.brain],
    model: BRAIN_MODEL[a.brain] ?? a.brain,
    startedAt: a.createdAt || now,
    lastUpdateAt: now,
    lastActivityAt: now,
    ...(status === "completed" ? { endedAt: now } : {}),
  };
}

/** Puppet state → run status. Idle puppets wait at a desk instead of lying on a bed. */
export function statusOf(s: DemoAgentView["state"]): string {
  switch (s) {
    case "done":
      return "completed";
    case "idle":
      return "waiting";
    default:
      return "working";
  }
}

type Tracked = { state: DemoAgentView["state"]; progress: number; label: string; tick: number; lastTool: number };

export class MeshDemoWorldSync {
  mode: WorldSyncMode = "off";
  /** Real resting agents put aside for the demo (restored on clear). */
  private stash: MeshAgent[] = [];
  private tracked = new Map<string, Tracked>();
  private nodeSent = false;
  private firstSeenAt = 0;
  private waiting = false;
  /** Longest wait for the map's first snapshot before deciding anyway. */
  readyWaitMs = 8000;
  /** Seconds between tool beats per working puppet (keeps them moving between rooms). */
  toolEveryMs = 3200;

  constructor(
    private readonly host: WorldSyncHost,
    private readonly opts: { node?: string; clock?: () => number; force?: "sim" | "live" | null } = {},
  ) {}

  private get node(): string {
    return this.opts.node ?? "local";
  }

  private now(): number {
    return (this.opts.clock ?? Date.now)();
  }

  /** Puppets are waiting for the map's first snapshot before the real-vs-simulated decision. */
  get pending(): boolean {
    return this.mode === "off" && this.waiting;
  }

  /** How many puppets are on the real map right now. */
  get size(): number {
    return this.tracked.size;
  }

  /**
   * Fold the current puppet state into the map. Call after every `mesh.demo`
   * payload (with the fx it carried, if any).
   */
  sync(model: MeshDemoState, fx?: DemoFxView): void {
    const agents = [...model.agents.values()];
    if (!agents.length) {
      this.end();
      return;
    }
    if (this.mode === "off") {
      const now0 = this.now();
      if (!this.waiting) {
        this.waiting = true;
        this.firstSeenAt = now0;
        try {
          this.host.prefetch?.();
        } catch {
          /* optional */
        }
      }
      if (this.host.ready && !this.host.ready() && now0 - this.firstSeenAt < this.readyWaitMs) return; // pending
      this.waiting = false;
      this.begin();
    }
    if (this.mode !== "sim") return;
    const now = this.now();
    const out: WorldEventLike[] = [];
    const seen = new Set<string>();
    for (const a of agents) {
      seen.add(a.id);
      const key = keyOf(a.id);
      const prev = this.tracked.get(a.id);
      const label = a.log[a.log.length - 1] || a.say || "";
      if (!prev) {
        out.push({ kind: "agent.spawn", agent: meshAgentOf(a, this.node, now) });
        const tools = toolsFor(a);
        if (a.state !== "idle" && a.state !== "done") out.push({ kind: "agent.tool", sessionKey: key, tool: { kind: tools[0][0], label: label || tools[0][1] } });
        this.tracked.set(a.id, { state: a.state, progress: a.progress, label, tick: 0, lastTool: now });
        continue;
      }
      if (prev.state !== a.state || prev.progress !== a.progress || prev.label !== label) {
        if (a.state === "done" && prev.state !== "done") {
          out.push({ kind: "agent.progress", sessionKey: key, patch: { progress: 100 } });
          out.push({ kind: "agent.complete", sessionKey: key, success: true, message: "VERIFIED" });
        } else {
          const m = meshAgentOf(a, this.node, now);
          out.push({ kind: "agent.progress", sessionKey: key, patch: { status: m.status, progress: m.progress, currentTask: m.currentTask, lastActivityAt: now } });
          if (prev.state !== a.state || prev.label !== label) out.push(...this.beat(a, now, label));
        }
        prev.state = a.state;
        prev.progress = a.progress;
        prev.label = label;
      }
    }
    for (const id of [...this.tracked.keys()]) {
      if (seen.has(id)) continue;
      out.push({ kind: "agent.leave", sessionKey: keyOf(id) });
      this.tracked.delete(id);
    }
    if (fx) out.push(...this.fxEvents(fx, model));
    if (out.length) this.host.inject(out);
  }

  /** Keep working puppets busy: a new tool beat every `toolEveryMs`. Call ~1×/s. */
  tick(model: MeshDemoState): void {
    if (this.mode !== "sim") return;
    const now = this.now();
    const out: WorldEventLike[] = [];
    // Resting real agents that arrived after the demo started (the map's first
    // snapshot can land late): put them aside too. Working real agents stay.
    // The map can also swap its world model (the live map remounts after
    // "Show live map" / a GPU-mode change, or a fresh snapshot lands): real agents
    // that were already put aside come back and the demo team is gone. So this
    // re-checks the CURRENT world every tick instead of trusting what was sent.
    const stashed = new Set(this.stash.map((a) => a.sessionKey));
    const forced = this.opts.force === "sim";
    const present = new Set<string>();
    for (const a of this.host.agents()) {
      if (isDemoKey(a.sessionKey)) {
        present.add(a.sessionKey);
        continue;
      }
      // Forced simulation (?demo=sim) clears the frame of real working agents too.
      if (!forced && isRealWorking(a)) continue;
      if (!stashed.has(a.sessionKey)) this.stash.push({ ...a });
      out.push({ kind: "agent.leave", sessionKey: a.sessionKey });
    }
    // Demo agents missing from the current world (it was replaced): put them back.
    const missing = [...this.tracked.keys()].filter((id) => !present.has(keyOf(id)) && model.agents.has(id));
    if (missing.length) {
      out.unshift({ kind: "node.upsert", node: { id: this.node, name: "Local", role: "hub", status: "online", agentCount: 0 } });
      try {
        this.host.clean?.(true); // the new viz instance starts without the clean frame
      } catch {
        /* optional */
      }
      for (const id of missing) {
        const a = model.agents.get(id)!;
        out.push({ kind: "agent.spawn", agent: meshAgentOf(a, this.node, now) });
        if (a.state !== "idle" && a.state !== "done") out.push(...this.beat(a, now, ""));
      }
    }
    for (const a of model.agents.values()) {
      const t = this.tracked.get(a.id);
      if (!t || a.state === "done" || a.state === "idle") continue;
      if (now - t.lastTool < this.toolEveryMs) continue;
      t.tick++;
      out.push(...this.beat(a, now, ""));
    }
    if (out.length) this.host.inject(out);
  }

  /** One activity beat for a puppet: the tool it is using now (drives room + animation). */
  private beat(a: DemoAgentView, now: number, label: string): WorldEventLike[] {
    const t = this.tracked.get(a.id);
    const key = keyOf(a.id);
    if (t) t.lastTool = now;
    if (a.state === "thinking") return [{ kind: "agent.tool", sessionKey: key, tool: { kind: "plan", label: label || "Thinking" } }];
    if (a.state === "verifying") return [{ kind: "agent.tool", sessionKey: key, tool: { kind: "exec", label: label || "Checking the work" } }];
    if (a.state === "handoff") return [{ kind: "agent.tool", sessionKey: key, tool: { kind: "sessions_send", label: label || "Handing off" } }];
    const tools = toolsFor(a);
    const [kind, def] = tools[(t?.tick ?? 0) % tools.length];
    return [{ kind: "agent.tool", sessionKey: key, tool: { kind, label: label || def } }];
  }

  /** Map overlay FX onto what the real renderers can show. */
  private fxEvents(fx: DemoFxView, model: MeshDemoState): WorldEventLike[] {
    const has = (id?: string) => !!id && model.agents.has(id);
    switch (fx.fx) {
      case "packets":
        // A visible hand-off along the real conduit (the renderers animate agent.message).
        return has(fx.from) && has(fx.to) ? [{ kind: "agent.message", from: keyOf(fx.from!), to: keyOf(fx.to!), type: "handoff" }] : [];
      case "thinking": {
        const a = fx.target ? model.agents.get(fx.target) : undefined;
        return a && a.state !== "done" ? [{ kind: "agent.tool", sessionKey: keyOf(a.id), tool: { kind: "plan", label: "Thinking" } }] : [];
      }
      case "focus":
        if (has(fx.target)) this.host.follow?.(keyOf(fx.target!));
        return [];
      case "resetCamera":
      case "assemble":
        this.host.follow?.(null);
        return [];
      default:
        return [];
    }
  }

  /** A demo session starts: decide real vs simulated, and clear the frame for the demo team. */
  private begin(): void {
    const all = [...this.host.agents()];
    const force = this.opts.force ?? null;
    if (force === "live" || (force !== "sim" && all.some(isRealWorking))) {
      this.mode = "live";
      return;
    }
    this.mode = "sim";
    this.host.clean?.(true);
    const out: WorldEventLike[] = [];
    if (!this.nodeSent) {
      out.push({ kind: "node.upsert", node: { id: this.node, name: "Local", role: "hub", status: "online", agentCount: 0 } });
      this.nodeSent = true;
    }
    // Auto: only resting real agents are here (none is working). Forced: everyone real steps aside.
    this.stash = all.filter((a) => !isDemoKey(a.sessionKey)).map((a) => ({ ...a }));
    for (const a of this.stash) out.push({ kind: "agent.leave", sessionKey: a.sessionKey });
    this.host.inject(out);
  }

  /** All puppets gone: remove the demo agents and bring the real resting ones back. */
  end(): void {
    if (this.mode === "off") {
      this.waiting = false;
      return;
    }
    const out: WorldEventLike[] = [];
    for (const id of this.tracked.keys()) out.push({ kind: "agent.leave", sessionKey: keyOf(id) });
    this.tracked.clear();
    // Restore resting real agents (finished runs go straight back onto their beds).
    for (const a of this.stash) {
      const st = String(a.status ?? "").toLowerCase();
      out.push({ kind: "agent.spawn", agent: TERMINAL.has(st) ? a : { ...a } });
    }
    this.stash = [];
    const wasSim = this.mode === "sim";
    this.waiting = false;
    this.mode = "off";
    this.host.follow?.(null);
    if (out.length) this.host.inject(out);
    if (wasSim) this.host.clean?.(false);
  }
}
