/**
 * Office communications + audit choreography. Pure (no three.js / DOM), unit-tested.
 *
 *   normalizeFrame(evt)   gateway WS frame → CommsSignal[] (spawn, complete,
 *                         reviewing, verdict, continue, message)
 *   CommsDirector         folds signals into
 *       • per-run Journeys: work → to-audit → audit → verdict →
 *           VERIFIED: to-spawner → report → leave
 *           else:     to-desk → resting → leave   (auto-continue → work)
 *       • Beats for the renderer: assignment packet on spawn, report packet on
 *         hand-off, message arcs for cross messages, verdict stamps, bursts.
 *     Beats are throttled (MAX_BEATS_PER_SEC, MAX_LIVE_BEATS) so 20 concurrent
 *     runs stay readable; the renderer reports `arrived(key)` when a walk ends.
 *
 * Gateway sources (all real, see src/):
 *   subagent.spawned / complete / error / timeout   {sessionKey, requesterSessionKey, label, task, runId}
 *   verification.completion                          {runId, childSessionKey, requesterSessionKey, state, verdict, summary}
 *   verification.list (poll)                         records in state "reviewing" / terminal
 *   subagent.message                                 {runId, sessionKey, text, from, status}  (operator → run)
 *   agent.mail                                       {fromAgentId|fromSessionKey, toAgentId|toSessionKey, text, via}
 *   session.message / mesh.message                   {from, to, type, preview}
 *   review.message                                   {message:{runId, from, fromAgent, title, text}} (auditor ↔ worker)
 */
import { isGoodVerdict, verdictOf, type Verdict } from "./run-phase";

export type CommsSignal =
  | { kind: "spawn"; key: string; parentKey?: string; label?: string; text?: string; runId?: string; at: number }
  | { kind: "complete"; key: string; parentKey?: string; success: boolean; label?: string; text?: string; runId?: string; at: number }
  | { kind: "reviewing"; key: string; parentKey?: string; label?: string; runId?: string; at: number }
  | { kind: "verdict"; key: string; parentKey?: string; verdict: Verdict; summary?: string; label?: string; runId?: string; at: number }
  | { kind: "continue"; key: string; at: number }
  | { kind: "message"; from: string; to: string; text: string; via: string; at: number; runId?: string };

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const clip = (s: string, n = 280) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** One gateway event frame → zero or more office signals. */
export function normalizeFrame(evt: { event?: string; payload?: unknown }, now = Date.now()): CommsSignal[] {
  const p = (evt?.payload ?? {}) as Record<string, any>;
  const at = num(p.ts, now);
  switch (evt?.event) {
    case "subagent.spawned": {
      const key = str(p.sessionKey || p.childSessionKey);
      if (!key) return [];
      return [{ kind: "spawn", key, parentKey: str(p.requesterSessionKey || p.parentSessionKey) || undefined, label: str(p.label) || undefined, text: str(p.task) ? clip(str(p.task)) : undefined, runId: str(p.runId) || undefined, at: num(p.startedAt, at) }];
    }
    case "subagent.complete":
    case "subagent.error":
    case "subagent.timeout": {
      const key = str(p.sessionKey || p.childSessionKey);
      if (!key) return [];
      const ok = evt.event === "subagent.complete" && (p.outcome?.status ?? "ok") !== "error";
      return [{ kind: "complete", key, parentKey: str(p.requesterSessionKey) || undefined, success: ok, label: str(p.label) || undefined, text: str(p.outcome?.error) || undefined, runId: str(p.runId) || undefined, at: num(p.endedAt, at) }];
    }
    case "verification.completion": {
      const key = str(p.childSessionKey || p.sessionKey);
      if (!key) return [];
      const state = str(p.state).toLowerCase();
      if (state === "running" || state === "continuing") return [{ kind: "continue", key, at }];
      if (state === "reviewing") return [{ kind: "reviewing", key, parentKey: str(p.requesterSessionKey) || undefined, label: str(p.label) || undefined, runId: str(p.runId) || undefined, at }];
      const v = verdictOf(state, p.verdict);
      if (!v) return [];
      return [{ kind: "verdict", key, parentKey: str(p.requesterSessionKey) || undefined, verdict: v, summary: str(p.summary) ? clip(str(p.summary)) : undefined, label: str(p.label) || undefined, runId: str(p.runId) || undefined, at }];
    }
    case "subagent.message": {
      const to = str(p.sessionKey);
      const text = str(p.text);
      // One arc per message: the queued phase (delivered / acked repeat it).
      if (!to || !text || (p.status && p.status !== "queued")) return [];
      return [{ kind: "message", from: str(p.from) || "operator", to, text: clip(text), via: "subagent_message", at: num(p.queuedAt, at), runId: str(p.runId) || undefined }];
    }
    case "agent.mail": {
      const from = str(p.fromSessionKey) || (str(p.fromAgentId) ? `agent:${str(p.fromAgentId)}:main` : "");
      const to = str(p.toSessionKey) || (str(p.toAgentId) ? `agent:${str(p.toAgentId)}:main` : "");
      if (!from || !to || from === to) return [];
      return [{ kind: "message", from, to, text: clip(str(p.text) || str(p.preview) || str(p.type) || "message"), via: str(p.via) || "agent_bus", at }];
    }
    case "session.message":
    case "mesh.message": {
      const from = str(p.from || p.fromSessionKey || p.source);
      const to = str(p.to || p.toSessionKey || p.target);
      if (!from || !to || from === to) return [];
      return [{ kind: "message", from, to, text: clip(str(p.preview) || str(p.text) || str(p.message) || str(p.type) || "message"), via: evt.event, at }];
    }
    case "review.message": {
      const m = (p.message ?? {}) as Record<string, any>;
      const runId = str(m.runId);
      if (!runId) return [];
      const fromAuditor = str(m.from) === "auditor" || /audit/i.test(str(m.fromAgent));
      const text = clip([str(m.title), str(m.text)].filter(Boolean).join(" — ") || "review");
      return [{ kind: "message", from: fromAuditor ? "auditor" : `run:${runId}`, to: fromAuditor ? `run:${runId}` : "auditor", text, via: "review", at: num(m.ts, at), runId }];
    }
    default:
      return [];
  }
}

/** verification.list records → reviewing / verdict signals (poll; deduped by the director). */
export function signalsFromRecords(records: ReadonlyArray<Record<string, any>>, now = Date.now()): CommsSignal[] {
  const out: CommsSignal[] = [];
  for (const r of records ?? []) {
    const key = str(r.childSessionKey);
    if (!key) continue;
    const state = str(r.state).toLowerCase();
    const base = { key, parentKey: str(r.requesterSessionKey) || undefined, label: str(r.label) || undefined, runId: str(r.runId) || undefined };
    if (state === "reviewing") out.push({ kind: "reviewing", ...base, at: num(r.updatedAt, now) });
    else {
      const v = verdictOf(state, r.review?.verdict);
      if (v) out.push({ kind: "verdict", ...base, verdict: v, summary: str(r.result?.summary) ? clip(str(r.result.summary)) : undefined, at: num(r.terminalAt ?? r.updatedAt, now) });
    }
  }
  return out;
}

// ── Parent / participant resolution ──────────────────────────────────────

/** `agent:<id>:…` → id. */
export function agentIdOfKey(key: string | undefined): string | undefined {
  const m = /^agent:([^:]+):/.exec(key ?? "");
  return m?.[1];
}

export const OPERATOR_KEYS = new Set(["operator", "ui", "user", "owner", "you", "telegram"]);

/**
 * Who in the office stands for a session key: an occupant whose id IS the key
 * (run workers), an occupant whose live run has that key, else the agent the
 * key belongs to (agent:main:mcp-… → "main"). Operator senders map to
 * `operatorId` (the command desk); sessions of agents nobody shows (Telegram,
 * MCP, voice) also land on the operator desk.
 */
export function resolveParticipant(
  key: string | undefined,
  occupants: { has(id: string): boolean },
  runKeyToOccupant: ReadonlyMap<string, string>,
  opts: { operatorId?: string; runIdToKey?: ReadonlyMap<string, string>; auditorId?: string } = {},
): string | undefined {
  if (!key) return undefined;
  const k = key.trim();
  if (OPERATOR_KEYS.has(k.toLowerCase())) return opts.operatorId;
  if (k === "auditor") return opts.auditorId;
  if (k.startsWith("run:")) return resolveParticipant(opts.runIdToKey?.get(k.slice(4)), occupants, runKeyToOccupant, opts);
  if (occupants.has(k)) return k;
  const viaRun = runKeyToOccupant.get(k);
  if (viaRun) return viaRun;
  const agentId = agentIdOfKey(k);
  if (agentId && occupants.has(agentId)) return agentId;
  return agentId ? opts.operatorId : undefined;
}

// ── Journeys ──────────────────────────────────────────────────────────────

export type JourneyStage = "work" | "to-audit" | "audit" | "verdict" | "to-spawner" | "report" | "to-desk" | "resting" | "leave" | "gone";

export interface Journey {
  key: string;
  stage: JourneyStage;
  since: number;
  label?: string;
  runId?: string;
  parentKey?: string;
  success?: boolean;
  verdict?: Verdict | null;
  summary?: string;
  /** Verdict arrived while still walking to the Auditor room. */
  pendingVerdict?: Verdict | null;
}

export type Beat =
  | { id: number; kind: "assign"; from: string; to: string; label: string; text: string; at: number }
  | { id: number; kind: "report"; from: string; to: string; label: string; text: string; at: number; verdict: Verdict | null }
  | { id: number; kind: "message"; from: string; to: string; label: string; text: string; at: number; via: string }
  | { id: number; kind: "verdict"; key: string; verdict: Verdict; label: string; at: number }
  | { id: number; kind: "burst"; key: string; success: boolean; at: number };

export type ArcBeat = Extract<Beat, { kind: "assign" | "report" | "message" }>;
type BeatInit = Beat extends infer B ? (B extends Beat ? Omit<B, "id"> : never) : never;

export const VERDICT_MS = 3_200;
export const REPORT_MS = 2_600;
export const RESTING_MS = 14_000;
/** No verdict arrives (run outside the verification pipeline) → leave the Auditor room after this. */
export const AUDIT_TIMEOUT_MS = 90_000;
/** Walks that never report arrival (unreachable / desk walks) settle after this. */
export const WALK_TIMEOUT_MS = 20_000;
/** Walking back to the desk is not an errand: it counts as arrived after this. */
export const DESK_WALK_MS = 8_000;
export const MAX_BEATS_PER_SEC = 6;
export const MAX_LIVE_BEATS = 24;
const MAX_JOURNEYS = 64;

export interface DirectorOptions {
  /** Map a session key (or "operator" / "auditor" / run:<id>) to an occupant id, or undefined. */
  resolve: (key: string | undefined) => string | undefined;
}

/**
 * The office's choreography state. The view calls `ingest()` with signals,
 * `arrived()` when a walk ends, `tick()` on a timer, and drains `takeBeats()`.
 * `journeyOf(key)` drives each occupant's phase + target.
 */
export class CommsDirector {
  readonly journeys = new Map<string, Journey>();
  private beats: Beat[] = [];
  private beatId = 0;
  private windowStart = 0;
  private windowCount = 0;
  private seenVerdicts = new Set<string>();
  private seenMessages = new Set<string>();
  readonly runIdToKey = new Map<string, string>();
  /** Message log (newest last) for click-through details. */
  readonly log: ArcBeat[] = [];

  constructor(private opts: DirectorOptions) {}

  setResolver(resolve: DirectorOptions["resolve"]): void {
    this.opts.resolve = resolve;
  }

  private push(b: BeatInit, now: number): void {
    // Throttle: at most MAX_BEATS_PER_SEC message/assignment arcs per second; verdicts, bursts and reports always play.
    if (b.kind === "message" || b.kind === "assign") {
      if (now - this.windowStart >= 1000) {
        this.windowStart = now;
        this.windowCount = 0;
      }
      if (this.windowCount >= MAX_BEATS_PER_SEC) return;
      this.windowCount++;
    }
    const beat = { ...b, id: ++this.beatId } as Beat;
    this.beats.push(beat);
    if (this.beats.length > MAX_LIVE_BEATS) this.beats.splice(0, this.beats.length - MAX_LIVE_BEATS);
    if (beat.kind === "message" || beat.kind === "report" || beat.kind === "assign") {
      this.log.push(beat);
      if (this.log.length > 60) this.log.splice(0, this.log.length - 60);
    }
  }

  takeBeats(): Beat[] {
    const b = this.beats;
    this.beats = [];
    return b;
  }

  journeyOf(key: string): Journey | undefined {
    return this.journeys.get(key);
  }

  private set(key: string, patch: Partial<Journey> & { stage: JourneyStage }, now: number): Journey {
    const cur = this.journeys.get(key) ?? { key, stage: "work" as JourneyStage, since: now };
    const next: Journey = { ...cur, ...patch, since: patch.stage !== cur.stage ? now : cur.since };
    this.journeys.set(key, next);
    if (this.journeys.size > MAX_JOURNEYS) {
      for (const [k, j] of this.journeys) {
        if (j.stage === "gone" || j.stage === "work") this.journeys.delete(k);
        if (this.journeys.size <= MAX_JOURNEYS) break;
      }
    }
    return next;
  }

  /** A run that was already working when the office opened: journey without the spawn beat. */
  track(key: string, info: { label?: string; parentKey?: string; runId?: string }, now: number): void {
    if (this.journeys.has(key)) return;
    this.set(key, { stage: "work", ...info }, now);
    if (info.runId) this.runIdToKey.set(info.runId, key);
  }

  ingest(signals: readonly CommsSignal[], now: number): void {
    for (const s of signals) this.one(s, now);
  }

  private one(s: CommsSignal, now: number): void {
    if ("runId" in s && s.runId && "key" in s) this.runIdToKey.set(s.runId, s.key);
    switch (s.kind) {
      case "spawn": {
        const cur = this.journeys.get(s.key);
        if (cur && cur.stage !== "gone" && cur.stage !== "work") return;
        const fresh = !cur || cur.stage === "gone";
        this.set(s.key, { stage: "work", label: s.label ?? cur?.label, parentKey: s.parentKey ?? cur?.parentKey, runId: s.runId ?? cur?.runId, verdict: null, pendingVerdict: null, success: undefined }, now);
        if (!fresh) return;
        const from = this.opts.resolve(s.parentKey);
        const to = this.opts.resolve(s.key);
        if (from && to && from !== to) this.push({ kind: "assign", from, to, label: s.label || "New task", text: s.text || s.label || "New assignment", at: s.at }, now);
        return;
      }
      case "complete": {
        const cur = this.journeys.get(s.key);
        if (cur && cur.stage !== "work") return; // already in audit / done
        this.set(s.key, { stage: "to-audit", success: s.success, label: s.label ?? cur?.label, parentKey: s.parentKey ?? cur?.parentKey }, now);
        this.push({ kind: "burst", key: s.key, success: s.success, at: s.at }, now);
        return;
      }
      case "reviewing": {
        const cur = this.journeys.get(s.key);
        if (!cur || cur.stage !== "work") return; // only runs we saw working walk in
        this.set(s.key, { stage: "to-audit", label: s.label ?? cur.label, parentKey: s.parentKey ?? cur.parentKey }, now);
        return;
      }
      case "verdict": {
        const dedupe = `${s.key}|${s.verdict}|${s.runId ?? ""}`;
        if (this.seenVerdicts.has(dedupe)) return;
        const cur = this.journeys.get(s.key);
        // Old verdicts of runs we never saw working stay off the map.
        if (!cur || cur.stage === "gone") return;
        this.seenVerdicts.add(dedupe);
        const patch = { label: s.label ?? cur.label, parentKey: s.parentKey ?? cur.parentKey, summary: s.summary ?? cur.summary };
        if (cur.stage === "work" || cur.stage === "to-audit") {
          // Every run passes through the Auditor room before its verdict shows.
          this.set(s.key, { ...patch, stage: "to-audit", pendingVerdict: s.verdict }, now);
          return;
        }
        if (cur.stage === "audit") {
          this.set(s.key, { ...patch, stage: "verdict", verdict: s.verdict }, now);
          this.push({ kind: "verdict", key: s.key, verdict: s.verdict, label: patch.label || "Run", at: s.at }, now);
        }
        return;
      }
      case "continue": {
        const cur = this.journeys.get(s.key);
        if (!cur || cur.stage === "gone" || cur.stage === "work") return;
        // Auto-continuation after UNVERIFIED: back to the desk and to work.
        this.set(s.key, { stage: "work", verdict: null, pendingVerdict: null }, now);
        for (const k of [...this.seenVerdicts]) if (k.startsWith(`${s.key}|`)) this.seenVerdicts.delete(k);
        return;
      }
      case "message": {
        const dedupe = `${s.from}|${s.to}|${s.text}|${Math.round(s.at / 2000)}`;
        if (this.seenMessages.has(dedupe)) return;
        this.seenMessages.add(dedupe);
        if (this.seenMessages.size > 400) this.seenMessages = new Set([...this.seenMessages].slice(-200));
        const from = this.opts.resolve(s.from);
        const to = this.opts.resolve(s.to);
        if (!from || !to || from === to) return;
        this.push({ kind: "message", from, to, label: viaLabel(s.via), text: s.text, at: s.at, via: s.via }, now);
        return;
      }
    }
  }

  /** The renderer finished walking `key` to its current stage's target. */
  arrived(key: string, now: number): void {
    const j = this.journeys.get(key);
    if (!j) return;
    switch (j.stage) {
      case "to-audit": {
        if (j.pendingVerdict) {
          const v = j.pendingVerdict;
          this.set(key, { stage: "verdict", verdict: v, pendingVerdict: null }, now);
          this.push({ kind: "verdict", key, verdict: v, label: j.label || "Run", at: now }, now);
        } else this.set(key, { stage: "audit" }, now);
        return;
      }
      case "to-spawner": {
        // Hand-off: the report packet already flew (see tick); the arrival pops a burst at the spawner.
        this.set(key, { stage: "report" }, now);
        this.push({ kind: "burst", key, success: true, at: now }, now);
        return;
      }
      case "to-desk":
        this.set(key, { stage: "resting" }, now);
        return;
      case "leave":
        this.set(key, { stage: "gone" }, now);
        return;
      default:
        return;
    }
  }

  /** Time-based transitions. */
  tick(now: number): void {
    for (const j of [...this.journeys.values()]) {
      const age = now - j.since;
      if (j.stage === "to-desk" && age > DESK_WALK_MS) this.arrived(j.key, now);
      else if ((j.stage === "to-audit" || j.stage === "to-spawner" || j.stage === "leave") && age > WALK_TIMEOUT_MS) this.arrived(j.key, now);
      else if (j.stage === "audit" && age > AUDIT_TIMEOUT_MS) {
        const v: Verdict = j.success === false ? "FAILED" : "DONE";
        this.set(j.key, { stage: "verdict", verdict: v }, now);
        this.push({ kind: "verdict", key: j.key, verdict: v, label: j.label || "Run", at: now }, now);
      } else if (j.stage === "verdict" && age > VERDICT_MS) {
        const spawner = this.opts.resolve(j.parentKey);
        const self = this.opts.resolve(j.key);
        if (isGoodVerdict(j.verdict) && spawner && spawner !== self) {
          this.set(j.key, { stage: "to-spawner" }, now);
          // The report travels to the agent that spawned the run as the run walks over to hand it off.
          if (self) this.push({ kind: "report", from: self, to: spawner, label: "Report", text: j.summary || `${j.label || "Run"} — ${j.verdict ? j.verdict.toLowerCase() : "done"}`, at: now, verdict: j.verdict ?? null }, now);
        }
        else if (isGoodVerdict(j.verdict)) this.set(j.key, { stage: "leave" }, now);
        else this.set(j.key, { stage: "to-desk" }, now);
      } else if (j.stage === "report" && age > REPORT_MS) this.set(j.key, { stage: "leave" }, now);
      else if (j.stage === "resting" && age > RESTING_MS) this.set(j.key, { stage: "leave" }, now);
    }
  }

  /** Keys still on stage after their run ended (the view keeps their avatars). */
  lingering(): Journey[] {
    return [...this.journeys.values()].filter((j) => j.stage !== "work" && j.stage !== "gone");
  }

  /** Runs in / heading to the Auditor room or carrying a verdict, newest first. */
  underReview(): Journey[] {
    return [...this.journeys.values()]
      .filter((j) => j.stage === "to-audit" || j.stage === "audit" || j.stage === "verdict" || (j.verdict && j.stage !== "work" && j.stage !== "gone"))
      .sort((a, b) => b.since - a.since);
  }
}

function viaLabel(via: string): string {
  switch (via) {
    case "subagent_message":
      return "Operator message";
    case "sessions_send":
      return "sessions_send";
    case "agent_bus":
      return "Agent mail";
    case "review":
      return "Auditor review";
    default:
      return "Message";
  }
}
