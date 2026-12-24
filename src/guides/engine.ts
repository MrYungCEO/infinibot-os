/**
 * Guided walkthrough engine.
 *
 * One session per guide run. The gateway is the source of truth: it holds the
 * current step, evaluates server checks (plugin on, key stored, channel
 * connected, any RPC), records the history, persists to disk (a reload or a
 * gateway restart resumes on the same step) and pushes the step to the user's
 * tab, where the browser spotlights the element, shows the callout with
 * Back / Skip / Exit / Next and reports client checks (clicked, field filled,
 * element visible, route) back through `guides.event`.
 *
 * Agents drive it with guide_start / guide_advance / guide_status (long-poll:
 * "stay until the step completes"). Roadblocks (missing key, OAuth error,
 * broker login, permission, plan gate, plugin off) become a blocked state with
 * the exact fix and actions (request_secret, enable plugin, plans, retry).
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { InfinibotState } from "../infinibot-knowledge/live-state.js";
import { searchGuides, type GuideCatalog } from "./catalog.js";
import { diagnoseRoadblock, type Diagnosis } from "./roadblocks.js";
import {
  defaultCheck,
  isClientCheck,
  type GuideDef,
  type GuideEventKind,
  type GuideSession,
  type GuideStep,
  type GuideStepView,
  type RoadblockAction,
  type RoadblockCode,
  type StateProbe,
} from "./types.js";

export type ProbeResult = { ok: boolean | null; detail?: string };

export type PushResult = {
  ok: boolean;
  delivered?: unknown;
  connId?: string;
  error?: string;
  /** Older UI bundle: shown as a plain highlight (no session buttons). */
  fallback?: boolean;
};

export type GuideEngineDeps = {
  catalog: () => Promise<GuideCatalog>;
  state: (opts: { force: boolean }) => Promise<InfinibotState | null>;
  rpc?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  config?: () => Record<string, unknown>;
  /** Show a step in the user's tab (null view = clear). */
  push: (session: GuideSession, view: GuideStepView | null) => Promise<PushResult>;
  /** Open the secure secret modal (request_secret) — returns its request id. */
  requestSecret?: (input: {
    session: GuideSession;
    action: RoadblockAction;
    reason: string;
  }) => Promise<{ requestId?: string; error?: string }>;
  storePath?: () => string | null;
  /** Current tenant namespace (cloud) — sessions never cross it. */
  ns?: () => string | undefined;
  now?: () => number;
  /** Poll interval for server checks while an agent waits (ms). */
  pollMs?: number;
};

export type AdvanceAction =
  | "next"
  | "back"
  | "skip"
  | "exit"
  | "complete"
  | "goto"
  | "retry"
  | "roadblock"
  | "action";

export type AdvanceInput = {
  sessionId?: string;
  sessionKey?: string;
  action: AdvanceAction;
  by?: "agent" | "user" | "system";
  /** goto: step id or 1-based number. */
  step?: string | number;
  /** roadblock: the error text / status the step hit. */
  error?: string;
  code?: RoadblockCode;
  /** action: which roadblock action the user pressed. */
  actionId?: string;
  /** next: move on even though the step's check isn't satisfied. */
  force?: boolean;
  /** Browser tab that sent the event. */
  connId?: string;
  /** complete: the step index the browser saw (stale events are ignored). */
  index?: number;
};

const MAX_SESSIONS = 200;
const MAX_HISTORY = 80;
const STALE_MS = 6 * 60 * 60_000;

function trimText(s: string | undefined, max: number): string | undefined {
  if (!s) return undefined;
  const t = s.trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const k of path.split(".").filter(Boolean)) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

const SECRETISH = /(token|secret|password|api[-_]?key|apikey|private|mnemonic|seed|cookie)/i;

/** Evaluate a server probe against the live state (pure given its inputs). */
export async function evaluateProbe(
  probe: StateProbe,
  ctx: {
    state: InfinibotState | null;
    rpc?: GuideEngineDeps["rpc"];
    config?: GuideEngineDeps["config"];
  },
): Promise<ProbeResult> {
  const s = ctx.state;
  switch (probe.kind) {
    case "plugin-enabled": {
      if (!s) return { ok: null, detail: "live state unavailable" };
      const p = s.plugins.find((x) => x.id === probe.plugin);
      if (!p) return { ok: false, detail: `${probe.plugin} is not installed` };
      if (!p.enabled)
        return { ok: false, detail: p.error ? `${p.name} is off: ${p.error}` : `${p.name} is off` };
      if (p.status !== "loaded")
        return { ok: false, detail: `${p.name} is ${p.status}${p.error ? `: ${p.error}` : ""}` };
      return { ok: true, detail: `${p.name} is on` };
    }
    case "model-ready":
    case "setup-ready": {
      if (!s) return { ok: null, detail: "live state unavailable" };
      const id = probe.kind === "model-ready" ? "models" : probe.check;
      if (s.unavailable?.setup)
        return { ok: null, detail: `setup status unavailable: ${s.unavailable.setup}` };
      const open = s.setup.find(
        (c) => c.id === id || c.id === `core.${id}` || c.id.endsWith(`.${id}`),
      );
      if (open) return { ok: false, detail: open.reason || `${open.title}: ${open.state}` };
      if (
        probe.kind === "model-ready" &&
        !s.models.primary &&
        s.models.providerCheck &&
        !/ok|ready/i.test(s.models.providerCheck)
      )
        return { ok: false, detail: s.models.providerCheck };
      return {
        ok: true,
        detail:
          probe.kind === "model-ready"
            ? `model ready${s.models.primary ? ` (${s.models.primary})` : ""}`
            : `${id} is ready`,
      };
    }
    case "channel-configured": {
      if (!s) return { ok: null, detail: "live state unavailable" };
      const on = s.channels.configured.includes(probe.channel);
      return {
        ok: on,
        detail: on ? `${probe.channel} is configured` : `${probe.channel} isn't configured yet`,
      };
    }
    case "config": {
      if (SECRETISH.test(probe.path)) return { ok: null, detail: "secret paths aren't readable" };
      const v = getPath(ctx.config?.() ?? {}, probe.path);
      const ok = probe.equals !== undefined ? v === probe.equals : Boolean(v);
      return { ok, detail: ok ? `${probe.path} is set` : `${probe.path} isn't set` };
    }
    case "rpc": {
      if (!ctx.rpc) return { ok: null, detail: "rpc unavailable" };
      try {
        const res = await ctx.rpc(probe.method, probe.params ?? {});
        const v = getPath(res, probe.path);
        const ok = probe.equals !== undefined ? v === probe.equals : Boolean(v);
        return {
          ok,
          detail: `${probe.method} → ${probe.path} = ${typeof v === "object" ? JSON.stringify(v)?.slice(0, 60) : String(v)}`,
        };
      } catch (err) {
        return { ok: false, detail: err instanceof Error ? err.message : String(err) };
      }
    }
  }
}

export class GuideEngine {
  private sessions = new Map<string, GuideSession>();
  private waiters = new Map<string, Set<() => void>>();
  private loaded = false;
  private stateAt = 0;
  private stateCache: InfinibotState | null = null;

  constructor(private deps: GuideEngineDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  // ── persistence ───────────────────────────────────────────────────────

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    const p = this.deps.storePath?.();
    if (!p || !existsSync(p)) return;
    try {
      const raw = JSON.parse(readFileSync(p, "utf8")) as { sessions?: GuideSession[] };
      for (const s of raw.sessions ?? []) if (s?.id && s.guideId) this.sessions.set(s.id, s);
    } catch {
      /* corrupt store → start fresh */
    }
  }

  private save(): void {
    const p = this.deps.storePath?.();
    if (!p) return;
    const list = [...this.sessions.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SESSIONS);
    try {
      mkdirSync(dirname(p), { recursive: true });
      const tmp = `${p}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 1, sessions: list }));
      renameSync(tmp, p);
    } catch {
      /* best effort */
    }
  }

  private touch(
    s: GuideSession,
    event: GuideEventKind,
    by: "agent" | "user" | "system",
    note?: string,
  ): void {
    s.updatedAt = this.now();
    s.rev += 1;
    s.history.push({
      at: s.updatedAt,
      event,
      step: s.index,
      by,
      ...(note ? { note: trimText(note, 200) } : {}),
    });
    if (s.history.length > MAX_HISTORY) s.history.splice(0, s.history.length - MAX_HISTORY);
    this.save();
    for (const fn of [...(this.waiters.get(s.id) ?? [])]) fn();
  }

  // ── lookups ───────────────────────────────────────────────────────────

  private inScope(s: GuideSession): boolean {
    const ns = this.deps.ns?.();
    return (s.ns ?? undefined) === (ns ?? undefined);
  }

  /** The session an agent / tab means: explicit id → this agent's running one → the latest running one. */
  find(opts: {
    sessionId?: string;
    sessionKey?: string;
    anyRunning?: boolean;
  }): GuideSession | null {
    this.load();
    if (opts.sessionId) {
      const s = this.sessions.get(opts.sessionId);
      return s && this.inScope(s) ? s : null;
    }
    const live = [...this.sessions.values()]
      .filter((s) => this.inScope(s) && (s.status === "running" || s.status === "blocked"))
      .filter((s) => this.now() - s.updatedAt < STALE_MS)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    if (opts.sessionKey) {
      const mine = live.find((s) => s.sessionKey === opts.sessionKey);
      if (mine) return mine;
    }
    return opts.anyRunning || !opts.sessionKey ? (live[0] ?? null) : null;
  }

  list(): GuideSession[] {
    this.load();
    return [...this.sessions.values()].filter((s) => this.inScope(s));
  }

  async guideFor(input: { guideId?: string; feature?: string }): Promise<
    | { ok: true; guide: GuideDef; alternatives: Array<{ id: string; title: string }> }
    | {
        ok: false;
        error: string;
        candidates: Array<{ id: string; title: string; summary: string }>;
      }
  > {
    const cat = await this.deps.catalog();
    if (input.guideId) {
      const g = cat.byId.get(input.guideId);
      if (g) return { ok: true, guide: g, alternatives: [] };
    }
    const q = input.feature ?? input.guideId ?? "";
    const hits = searchGuides(cat.guides, q, 6);
    if (!hits.length)
      return {
        ok: false,
        error: `No guide matches "${q}". Call guide_list to see every guide, or ui_locate to find the place.`,
        candidates: [],
      };
    const [top, second] = hits;
    if (second && top!.score < 8 && second.score > top!.score * 0.85)
      return {
        ok: false,
        error:
          "More than one guide fits — ask the user which one (or pick) and call guide_start with guideId.",
        candidates: hits.map((h) => ({
          id: h.guide.id,
          title: h.guide.title,
          summary: h.guide.summary,
        })),
      };
    return {
      ok: true,
      guide: top!.guide,
      alternatives: hits.slice(1, 4).map((h) => ({ id: h.guide.id, title: h.guide.title })),
    };
  }

  private async liveState(force: boolean): Promise<InfinibotState | null> {
    if (!force && this.stateCache && this.now() - this.stateAt < 3_000) return this.stateCache;
    try {
      this.stateCache = await this.deps.state({ force });
      this.stateAt = this.now();
    } catch {
      this.stateCache = null;
    }
    return this.stateCache;
  }

  private probe(probe: StateProbe, force = true): Promise<ProbeResult> {
    return this.liveState(force).then((state) =>
      evaluateProbe(probe, { state, rpc: this.deps.rpc, config: this.deps.config }),
    );
  }

  // ── views ─────────────────────────────────────────────────────────────

  view(s: GuideSession, g: GuideDef): GuideStepView | null {
    const step = g.steps[s.index];
    if (!step) return null;
    const rb = s.roadblock && s.roadblock.step === s.index ? s.roadblock : undefined;
    return {
      sessionId: s.id,
      guideId: g.id,
      guideTitle: g.title,
      index: s.index,
      total: g.steps.length,
      stepId: step.id,
      title: step.title,
      text: step.text,
      ...(step.enter ? { enter: step.enter } : {}),
      ...(step.why ? { why: step.why } : {}),
      check: defaultCheck(step),
      optional: step.optional === true,
      sensitive: step.sensitive === true,
      style: step.style ?? (rb ? "outline" : "spotlight"),
      status: s.status,
      ...(rb
        ? { roadblock: { code: rb.code, title: rb.title, fix: rb.fix, actions: rb.actions ?? [] } }
        : {}),
      ...(step.target ? { target: step.target } : {}),
      ...(step.route ? { route: step.route } : {}),
      ...(step.selector ? { selector: step.selector } : {}),
    };
  }

  private async show(
    s: GuideSession,
    g: GuideDef,
    viewOverride?: GuideStepView | null,
  ): Promise<PushResult> {
    const v =
      viewOverride === undefined
        ? s.status === "running" || s.status === "blocked"
          ? this.view(s, g)
          : null
        : viewOverride;
    try {
      const r = await this.deps.push(s, v);
      if (r.connId) s.connId = r.connId;
      return r;
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private block(s: GuideSession, d: Diagnosis, index = s.index): void {
    s.status = "blocked";
    s.roadblock = {
      code: d.code,
      title: d.title,
      fix: d.fix,
      actions: d.actions,
      step: index,
      ...(d.detail ? { detail: d.detail } : {}),
    };
  }

  /** Unmet prerequisites → the first one's roadblock. */
  private async prerequisiteBlock(g: GuideDef): Promise<Diagnosis | null> {
    for (const pre of g.prerequisites ?? []) {
      const r = await this.probe(pre.probe);
      // A paid plugin that isn't purchased: the fix is the purchase, not the switch.
      if (r.ok === false && r.detail && diagnoseRoadblock({ error: r.detail }).code === "plan-gate")
        return {
          code: "plan-gate",
          title: "This plugin needs a purchase",
          fix: `${r.detail} Link your KinglyVault account here and the purchase unlocks it — nothing is charged from InfiniBot.`,
          actions: [
            {
              id: "open:control:plugins/kinglyvault-link",
              kind: "open_target",
              label: "Link KinglyVault / restore purchase",
              target: "control:plugins/kinglyvault-link",
              tool: { name: "guide_start", args: { guideId: "kinglyvault-link" } },
            },
            ...(pre.roadblock.actions ?? []),
          ],
          detail: r.detail,
        };
      if (r.ok === false)
        return {
          code: pre.roadblock.code,
          title: pre.roadblock.title,
          fix: pre.roadblock.fix,
          actions: pre.roadblock.actions ?? [],
          ...(r.detail ? { detail: r.detail } : {}),
        };
    }
    return null;
  }

  // ── public API ────────────────────────────────────────────────────────

  async start(input: {
    guideId?: string;
    feature?: string;
    sessionKey?: string;
    agentName?: string;
    connId?: string;
    step?: string | number;
  }): Promise<Record<string, unknown>> {
    this.load();
    const r = await this.guideFor(input);
    if (!r.ok) return { ok: false, error: r.error, candidates: r.candidates };
    const g = r.guide;
    // One running guide per agent session: a new start replaces it.
    for (const old of this.sessions.values()) {
      if (
        old.sessionKey &&
        old.sessionKey === input.sessionKey &&
        (old.status === "running" || old.status === "blocked") &&
        this.inScope(old)
      ) {
        old.status = "exited";
        this.touch(old, "exit", "system", `replaced by ${g.id}`);
      }
    }
    const now = this.now();
    const s: GuideSession = {
      id: `g_${randomUUID().slice(0, 12)}`,
      guideId: g.id,
      ...(input.sessionKey ? { sessionKey: input.sessionKey } : {}),
      ...(input.agentName ? { agentName: input.agentName } : {}),
      ...(this.deps.ns?.() ? { ns: this.deps.ns!() } : {}),
      ...(input.connId ? { connId: input.connId } : {}),
      index: Math.max(0, Math.min(g.steps.length - 1, this.stepIndex(g, input.step) ?? 0)),
      status: "running",
      completed: [],
      skipped: [],
      history: [],
      startedAt: now,
      updatedAt: now,
      rev: 0,
    };
    this.sessions.set(s.id, s);
    const pre = await this.prerequisiteBlock(g);
    if (pre) this.block(s, pre);
    this.touch(s, "start", "agent", g.id);
    const pushed = await this.show(s, g);
    return this.result(s, g, { pushed, alternatives: r.alternatives });
  }

  private stepIndex(g: GuideDef, step: string | number | undefined): number | undefined {
    if (step === undefined || step === null || step === "") return undefined;
    if (typeof step === "number") return step - 1;
    const n = Number(step);
    if (Number.isInteger(n) && String(n) === step.trim()) return n - 1;
    const i = g.steps.findIndex((s) => s.id === step);
    return i >= 0 ? i : undefined;
  }

  async advance(input: AdvanceInput): Promise<Record<string, unknown>> {
    const s = this.find({
      sessionId: input.sessionId,
      sessionKey: input.sessionKey,
      anyRunning: true,
    });
    if (!s)
      return {
        ok: false,
        code: "NO_GUIDE",
        error: "No guide is running. Start one with guide_start.",
      };
    const cat = await this.deps.catalog();
    const g = cat.byId.get(s.guideId);
    if (!g) return { ok: false, error: `guide ${s.guideId} no longer exists` };
    const by = input.by ?? "agent";
    if (input.connId) s.connId = input.connId;
    if (s.status === "done" || s.status === "exited") {
      if (input.action !== "goto" && input.action !== "retry")
        return this.result(s, g, {
          note: `This guide already ${s.status === "done" ? "finished" : "was exited"}.`,
        });
      s.status = "running";
    }
    const step = g.steps[s.index];
    switch (input.action) {
      case "exit": {
        s.status = "exited";
        delete s.roadblock;
        this.touch(s, "exit", by);
        const pushed = await this.show(s, g, null);
        return this.result(s, g, { pushed });
      }
      case "back": {
        if (s.index > 0) s.index -= 1;
        this.clearRoadblock(s);
        this.touch(s, "back", by);
        return this.result(s, g, { pushed: await this.show(s, g) });
      }
      case "goto": {
        const i = this.stepIndex(g, input.step);
        if (i === undefined || i < 0 || i >= g.steps.length)
          return { ok: false, error: `no step ${String(input.step)} (1–${g.steps.length})` };
        s.index = i;
        this.clearRoadblock(s);
        this.touch(s, "goto", by, String(input.step));
        return this.result(s, g, { pushed: await this.show(s, g) });
      }
      case "skip": {
        if (step && !s.skipped.includes(step.id)) s.skipped.push(step.id);
        this.clearRoadblock(s);
        this.touch(s, "skip", by, step?.id);
        return this.moveOn(s, g, by);
      }
      case "roadblock": {
        const d = diagnoseRoadblock({ error: input.error, code: input.code, guide: g, step });
        this.block(s, d);
        this.touch(s, "roadblock", by, `${d.code}: ${input.error ?? ""}`);
        return this.result(s, g, { pushed: await this.show(s, g) });
      }
      case "retry": {
        this.clearRoadblock(s);
        const pre = await this.prerequisiteBlock(g);
        if (pre) this.block(s, pre);
        this.touch(s, "retry", by);
        if (!pre && step) {
          const chk = defaultCheck(step);
          if (chk.kind === "state") {
            const r = await this.probe(chk.probe);
            if (r.ok) return this.complete(s, g, step, by, r.detail);
          }
        }
        return this.result(s, g, { pushed: await this.show(s, g) });
      }
      case "action":
        return this.runAction(s, g, input.actionId, by);
      case "complete": {
        if (input.index !== undefined && input.index !== s.index)
          return this.result(s, g, { note: "stale completion ignored" });
        if (!step) return this.moveOn(s, g, by);
        const chk = defaultCheck(step);
        if (chk.kind === "state") {
          const r = await this.probe(chk.probe);
          if (r.ok === false && !input.force) return this.result(s, g, { waiting: true, check: r });
        }
        return this.complete(s, g, step, by);
      }
      case "next": {
        if (!step) return this.moveOn(s, g, by);
        if (s.status === "blocked" && !input.force) {
          // Re-check: maybe the user fixed it.
          const pre = await this.prerequisiteBlock(g);
          if (pre && s.roadblock?.code === pre.code)
            return this.result(s, g, {
              waiting: true,
              note: "Still blocked — clear the roadblock first (or pass force:true).",
            });
          this.clearRoadblock(s);
        }
        const chk = defaultCheck(step);
        if (chk.kind === "state" && !input.force) {
          const r = await this.probe(chk.probe);
          if (r.ok === false)
            return this.result(s, g, {
              waiting: true,
              check: r,
              note: "This step isn't done yet (the gateway can see it). Wait with guide_status {wait:60}, or pass force:true if the user says it's done.",
            });
        }
        return this.complete(s, g, step, by);
      }
    }
  }

  private clearRoadblock(s: GuideSession): void {
    if (s.roadblock) delete s.roadblock;
    if (s.status === "blocked") s.status = "running";
  }

  private async complete(
    s: GuideSession,
    g: GuideDef,
    step: GuideStep,
    by: "agent" | "user" | "system",
    note?: string,
  ) {
    if (!s.completed.includes(step.id)) s.completed.push(step.id);
    this.clearRoadblock(s);
    this.touch(s, "complete", by, note ?? step.id);
    return this.moveOn(s, g, by);
  }

  private async moveOn(s: GuideSession, g: GuideDef, by: "agent" | "user" | "system") {
    if (s.index + 1 >= g.steps.length) {
      let finalCheck: ProbeResult | undefined;
      if (g.completion) finalCheck = await this.probe(g.completion);
      s.status = "done";
      this.touch(s, "next", by, "finished");
      const pushed = await this.show(s, g, null);
      return this.result(s, g, {
        pushed,
        finished: true,
        ...(finalCheck ? { completion: finalCheck } : {}),
      });
    }
    s.index += 1;
    this.touch(s, "next", by);
    return this.result(s, g, { pushed: await this.show(s, g) });
  }

  private async runAction(
    s: GuideSession,
    g: GuideDef,
    actionId: string | undefined,
    by: "agent" | "user" | "system",
  ) {
    const a = s.roadblock?.actions?.find((x) => x.id === actionId);
    if (!a) return this.result(s, g, { note: `no roadblock action ${actionId ?? "(none)"}` });
    this.touch(s, "action", by, a.id);
    switch (a.kind) {
      case "retry":
        return this.advance({ sessionId: s.id, action: "retry", by });
      case "request_secret": {
        if (!this.deps.requestSecret)
          return this.result(s, g, {
            note: "secret form unavailable — call request_secret",
            tool: a.tool,
          });
        const r = await this.deps.requestSecret({
          session: s,
          action: a,
          reason: s.roadblock?.fix ?? a.label,
        });
        // Step aside so the secure form isn't covered; the callout comes back on retry.
        const parkedView = this.view(s, g);
        const pushed =
          !r.error && parkedView
            ? await this.show(s, g, { ...parkedView, parked: "secret" })
            : undefined;
        return this.result(s, g, {
          secretRequest: r,
          ...(pushed ? { pushed } : {}),
          note:
            r.error ??
            "The secure key form is open. Once it's stored, call guide_advance {action:'retry'} (or the user presses Try again).",
        });
      }
      case "enable_plugin":
      case "open_target":
      case "open_plans": {
        // Spotlight the fix in place of the step (the step stays current).
        const step = g.steps[s.index];
        const base = this.view(s, g) as GuideStepView;
        const { enter: _e, why: _w, ...rest } = base;
        const fixView: GuideStepView = {
          ...rest,
          title: a.label,
          text: "Fix this first — then I'll carry on with the guide right where we were.",
          sensitive: false,
          target: a.target,
          route: a.target ? undefined : (a.tool?.args.route as string | undefined),
          selector: undefined,
          check: { kind: "manual" },
          style: "pulse",
          stepId: `${step?.id ?? "step"}:fix`,
        };
        return this.result(s, g, { pushed: await this.show(s, g, fixView), fixing: a.id });
      }
      case "ask_user":
      case "open_url":
        return this.result(s, g, {
          note: a.kind === "open_url" ? `Opened ${a.url}` : "Ask the user",
          tool: a.tool,
        });
    }
  }

  /** Current state; with `waitSec`, blocks until the session changes or its server check passes. */
  async status(input: {
    sessionId?: string;
    sessionKey?: string;
    waitSec?: number;
  }): Promise<Record<string, unknown>> {
    const s = this.find({
      sessionId: input.sessionId,
      sessionKey: input.sessionKey,
      anyRunning: true,
    });
    if (!s)
      return { ok: false, code: "NO_GUIDE", error: "No guide is running for this conversation." };
    const cat = await this.deps.catalog();
    const g = cat.byId.get(s.guideId);
    if (!g) return { ok: false, error: `guide ${s.guideId} no longer exists` };
    const wait = Math.max(0, Math.min(300, input.waitSec ?? 0)) * 1000;
    const rev = s.rev;
    const autoCheck = async (): Promise<ProbeResult | undefined> => {
      if (s.status !== "running") return undefined;
      const step = g.steps[s.index];
      const chk = step ? defaultCheck(step) : undefined;
      if (!step || chk?.kind !== "state") return undefined;
      const r = await this.probe(chk.probe);
      if (r.ok) await this.complete(s, g, step, "system", r.detail);
      return r;
    };
    let check = await autoCheck();
    if (wait > 0 && s.rev === rev && (s.status === "running" || s.status === "blocked")) {
      await new Promise<void>((resolve) => {
        const set = this.waiters.get(s.id) ?? new Set();
        this.waiters.set(s.id, set);
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          set.delete(finish);
          clearTimeout(timer);
          clearInterval(poll);
          resolve();
        };
        set.add(finish);
        const timer = setTimeout(finish, wait);
        const poll = setInterval(() => {
          void autoCheck().then((r) => {
            check = r ?? check;
          });
        }, this.deps.pollMs ?? 2_500);
        timer.unref?.();
        poll.unref?.();
      });
    }
    return this.result(s, g, { changed: s.rev !== rev, ...(check ? { check } : {}) });
  }

  /** Re-show the current step (reload / reconnect / new tab). */
  async resume(input: {
    sessionId?: string;
    connId?: string;
  }): Promise<{ session: GuideSession; view: GuideStepView | null } | null> {
    const s = this.find({ sessionId: input.sessionId, anyRunning: true });
    if (!s || (s.status !== "running" && s.status !== "blocked")) return null;
    const cat = await this.deps.catalog();
    const g = cat.byId.get(s.guideId);
    if (!g) return null;
    if (input.connId) s.connId = input.connId;
    return { session: s, view: this.view(s, g) };
  }

  /** Push the current step again to a (re)connected tab. */
  async reshow(input: { sessionId?: string; connId?: string }): Promise<Record<string, unknown>> {
    const r = await this.resume(input);
    if (!r) return { ok: true, active: false };
    const cat = await this.deps.catalog();
    const g = cat.byId.get(r.session.guideId)!;
    this.touch(r.session, "resume", "user");
    const pushed = await this.show(r.session, g);
    return { ...this.result(r.session, g, { pushed }), active: true };
  }

  private result(
    s: GuideSession,
    g: GuideDef,
    extra: Record<string, unknown>,
  ): Record<string, unknown> {
    const step = g.steps[s.index];
    const v = s.status === "running" || s.status === "blocked" ? this.view(s, g) : null;
    const pushed = extra.pushed as PushResult | undefined;
    const say = this.say(s, g, step);
    return {
      ok: true,
      session: {
        id: s.id,
        guideId: g.id,
        guide: g.title,
        status: s.status,
        step: s.index + 1,
        total: g.steps.length,
        completed: s.completed,
        skipped: s.skipped,
        lastUserEvent: [...s.history].reverse().find((h) => h.by === "user") ?? null,
      },
      ...(v
        ? {
            current: {
              ...v,
              checkSide: isClientCheck(v.check)
                ? "browser"
                : v.check.kind === "state"
                  ? "gateway"
                  : "user",
            },
          }
        : {}),
      ...(s.roadblock && s.status === "blocked"
        ? {
            roadblock: {
              code: s.roadblock.code,
              title: s.roadblock.title,
              fix: s.roadblock.fix,
              ...(s.roadblock.detail ? { detail: s.roadblock.detail } : {}),
              actions: (s.roadblock.actions ?? []).map((a) => ({
                id: a.id,
                kind: a.kind,
                label: a.label,
                ...(a.tool ? { tool: a.tool } : {}),
                ...(a.url ? { url: a.url } : {}),
              })),
            },
          }
        : {}),
      ...extra,
      ...(pushed
        ? {
            pushed: {
              ok: pushed.ok,
              ...(pushed.fallback
                ? { fallback: "older UI bundle — plain highlight, no buttons" }
                : {}),
              ...(pushed.error ? { error: pushed.error } : {}),
            },
          }
        : {}),
      say,
      next: this.nextHint(s, g, pushed),
    };
  }

  private say(s: GuideSession, g: GuideDef, step: GuideStep | undefined): string {
    if (s.status === "done") return `That's everything for "${g.title}" — you're set up.`;
    if (s.status === "exited")
      return `Okay, I stopped the "${g.title}" walkthrough. Say the word and we pick up where we left off.`;
    if (s.status === "blocked" && s.roadblock) return `${s.roadblock.title}. ${s.roadblock.fix}`;
    if (!step) return "";
    return [
      `Step ${s.index + 1} of ${g.steps.length} — ${step.title}: ${step.text.replace(/\*\*/g, "")}`,
      step.enter ? `What to enter: ${step.enter}` : "",
      step.why ? `Why: ${step.why}` : "",
    ]
      .filter(Boolean)
      .join(" ");
  }

  private nextHint(s: GuideSession, g: GuideDef, pushed?: PushResult): string {
    if (pushed && !pushed.ok)
      return `The step couldn't be shown on screen (${pushed.error ?? "no tab"}). Ask the user to open InfiniBot in their browser, then call guide_advance {action:"retry"}.`;
    if (s.status === "done")
      return "Confirm the result to the user (check completion), then offer the next guide if one fits.";
    if (s.status === "exited")
      return "Nothing to do unless the user wants to resume (guide_start with step).";
    if (s.status === "blocked")
      return "Tell the user the fix in one sentence and DO the matching action now (call roadblock.actions[0].tool, e.g. request_secret or ui_control highlight). Then guide_advance {action:'retry'}.";
    const step = g.steps[s.index];
    const chk = step ? defaultCheck(step) : { kind: "manual" as const };
    const how =
      chk.kind === "manual"
        ? "the user presses Next (or tells you it's done → guide_advance {action:'next'})"
        : chk.kind === "state"
          ? "the gateway sees it done"
          : "the browser sees it done";
    return `Say the step out loud (one or two sentences), then STAY: call guide_status {wait:60} until it advances (${how}). If the user reports an error, call guide_advance {action:'roadblock', error:'<their words>'}.`;
  }
}
