/**
 * Live data → NativeOfficeScene. The same pipeline <office-3d-view> runs
 * (pinned ∪ running agents, role rooms, run phases, the comms director's audit
 * and report journeys, wall-screen sources) without Lit or the DOM.
 */
import { bindOfficeAgents, type AgentRowLike, type LiveRun, type OfficeAgentData, type OfficeStatus } from "../agent-binding";
import { normalizeCliCharacters, type CliCharacters } from "../../agent-ops/cli-characters";
import { CommsDirector, normalizeFrame, resolveParticipant, signalsFromRecords, type CommsSignal } from "../comms-model";
import { classicAgencyLayout } from "../default-layout";
import type { JourneyCue } from "../journey-points";
import { liveOfficeInputs } from "../live-agents";
import type { ReviewRow } from "../office-comms";
import { applyPreset, ensurePresetRoleRooms, getPreset } from "../presets/index";
import { isTeamLead, resolveRoleRooms, roomCandidates } from "../role-rooms";
import { ACTIVE_PHASES, TOOL_HEX, derivePhase, toolFamily, type OfficePhase } from "../run-phase";
import { OFFICE_RPC, type MeshMapCustomization, type OfficeLayout } from "../types";
import { withWallScreens } from "../wall-screens/placement";
import { SOURCES, fetchSource, loadingModel } from "../wall-screens/sources";
import type { PanelModel, WallScreenSourceId } from "../wall-screens/types";
import type { NativeOfficeScene } from "./scene";

type Request = (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

/** Structural subset of MeshWorldModel. */
export interface WorldModelLike {
  agents: Map<string, unknown>;
  tools: Map<string, { kind?: string; label: string; at: number }>;
  lastEffectId: number;
  effectsSince(id: number): Array<Record<string, any> & { id: number; kind: string; at: number }>;
}

export interface Roster { agents?: AgentRowLike[]; defaultId?: string; mainKey?: string }

const PHASE_STATUS: Record<OfficePhase, OfficeStatus> = { idle: "idle", thinking: "thinking", working: "working", tool: "working", approval: "waiting", blocked: "error", failed: "error", audit: "waiting", done: "idle" };

/** Gateway events the office listens to. */
export const OFFICE_EVENTS = ["subagent.spawned", "subagent.complete", "subagent.error", "subagent.timeout", "verification.completion", "subagent.message", "agent.mail", "session.message", "mesh.message", "review.message", "subagent.checkpoint", "office.layout.changed", "mesh.customization.changed"] as const;

export const MAX_OCCUPANTS = 20;

/** Saved layout, or a preset marker expanded with the preset builder; null when it is neither. */
export function expandLayout(raw: unknown, agents: Array<{ id: string; name?: string }> = []): OfficeLayout | null {
  const l = ((raw as { layout?: unknown })?.layout ?? raw) as Partial<OfficeLayout> | null;
  if (!l || typeof l !== "object" || !Array.isArray(l.rooms)) return null;
  if (l.rooms.length) return l as OfficeLayout;
  if (typeof l.preset !== "string" || !getPreset(l.preset)) return null;
  return applyPreset(l.preset, {
    agents,
    keepSkins: Array.isArray(l.agents) ? l.agents : undefined,
    layoutId: typeof l.id === "string" ? l.id : undefined,
    name: typeof l.name === "string" ? l.name : undefined,
    lighting: l.lighting,
    backgroundUrl: l.backgroundUrl,
    updatedBy: l.updatedBy,
    now: typeof l.updatedAt === "number" && l.updatedAt > 0 ? l.updatedAt : undefined,
  });
}

/** Layout as the office draws it: every role room present, wall screens placed. */
export const finishLayout = (l: OfficeLayout): OfficeLayout => withWallScreens(ensurePresetRoleRooms(l));
export const builtInLayout = (): OfficeLayout => finishLayout(classicAgencyLayout());

const MAX_RECORDS = 40;
/** More changed runs than this in one poll: read the list instead. */
const MAX_CHANGED = 8;

export class OfficeLive {
  readonly director = new CommsDirector({ resolve: () => undefined });
  list: OfficeAgentData[] = [];
  layout: OfficeLayout;
  reviews: ReviewRow[] = [];
  readonly models = new Map<WallScreenSourceId, PanelModel>();
  onAgents: ((list: OfficeAgentData[]) => void) | null = null;
  onReviews: ((rows: ReviewRow[]) => void) | null = null;
  onModel: ((m: PanelModel) => void) | null = null;
  roster: Roster | null = null;
  private pinned: string[] | null = null;
  private model: WorldModelLike | null = null;
  private images: Record<string, string> = {};
  private characters: CliCharacters | null = null;
  private verMap = new Map<string, { state?: string; verdict?: string | null }>();
  private checkins = new Set<string>();
  private lastRuns = new Map<string, LiveRun>();
  private ids = new Set<string>();
  private runToId = new Map<string, string>();
  private idToKey = new Map<string, string>();
  private lastFx = -1;
  private sig = "";
  private fetched = new Map<WallScreenSourceId, { at: number; busy: boolean }>();
  private verCursor = 0;
  private verRecords: Array<Record<string, any>> = [];
  private verBusy = false;
  private timers: Array<ReturnType<typeof setInterval>> = [];
  private scene: NativeOfficeScene | null = null;
  private layoutKey = "";

  constructor(private request: Request) {
    this.layout = builtInLayout();
    this.director.setResolver((k) => this.resolve(k));
  }

  attach(scene: NativeOfficeScene): void {
    this.scene = scene;
    scene.setLayout(this.layout);
    if (this.list.length) scene.setAgents(this.list);
    for (const m of this.models.values()) scene.setScreenModel(m);
    scene.setReviewRows(this.reviews);
  }
  detach(): void {
    this.scene = null;
  }

  /** Polling runs only while the office is on screen. */
  start(): void {
    if (this.timers.length) return;
    void this.loadLayout();
    void this.loadImages();
    void this.pollVerification();
    this.timers = [
      setInterval(() => this.rebind(), 2000),
      setInterval(() => this.tick(), 250),
      setInterval(() => void this.pollVerification(), 6000),
      setInterval(() => this.pollScreens(), 1000),
    ];
    this.rebind();
  }
  stop(): void {
    this.timers.forEach(clearInterval);
    this.timers = [];
  }

  setRoster(r: Roster | null): void {
    this.roster = r;
    this.rebind();
  }
  setPinned(ids: string[] | null): void {
    this.pinned = ids;
    this.rebind();
  }
  setModel(m: WorldModelLike | null): void {
    this.model = m;
    this.rebind();
  }

  async loadLayout(): Promise<void> {
    try {
      const raw = await this.request(OFFICE_RPC.layoutGet, {}, 8000);
      const seats = (this.roster?.agents ?? []).filter((a) => a?.id).map((a) => ({ id: a.id, name: a.identity?.name || a.name || a.id }));
      const l = expandLayout(raw, seats);
      if (!l) return;
      // Re-expanding a preset gives the same office: don't rebuild the world for nothing.
      const key = JSON.stringify([l.id, l.preset, l.lighting, l.exterior, l.rooms, (l as { wallScreens?: unknown }).wallScreens]);
      if (key === this.layoutKey) return;
      this.layoutKey = key;
      this.layout = finishLayout(l);
      this.scene?.setLayout(this.layout);
      this.rebind();
    } catch {
      /* gateway without office layouts → the built-in office stays */
    }
  }
  private async loadImages(): Promise<void> {
    try {
      const r = (await this.request(OFFICE_RPC.meshGet, {}, 8000)) as MeshMapCustomization | null;
      this.images = r?.agentImages && typeof r.agentImages === "object" ? { ...r.agentImages } : {};
      this.characters = r?.cliCharacters ? normalizeCliCharacters(r.cliCharacters) : null;
      this.rebind();
    } catch {
      /* optional */
    }
  }

  onFrame(evt: { event?: string; payload?: unknown }, now = Date.now()): void {
    if (evt.event === "office.layout.changed") return void this.loadLayout();
    if (evt.event === "mesh.customization.changed") return void this.loadImages();
    const p = (evt.payload ?? {}) as Record<string, any>;
    if (evt.event === "subagent.checkpoint") {
      if (p.sessionKey) p.pending ? this.checkins.add(p.sessionKey) : this.checkins.delete(p.sessionKey);
      this.rebind();
      return;
    }
    if (evt.event === "verification.completion" && p.childSessionKey) this.verMap.set(p.childSessionKey, { state: p.state, verdict: p.verdict });
    const sigs = normalizeFrame(evt, now);
    if (sigs.length) this.ingest(sigs, now);
  }
  arrived(id: string): void {
    this.director.arrived(this.idToKey.get(id) ?? id, Date.now());
    this.tick(true);
  }

  private ingest(sigs: CommsSignal[], now: number): void {
    if (sigs.some((s) => s.kind === "spawn")) this.rebind();
    this.director.ingest(sigs, now);
    this.tick(true);
  }
  /**
   * Review records, newest first. The list is about 1 MB, and parsing it drops
   * frames on a phone, so it is read once; after that only the runs that
   * changed are. An older gateway without the event feed re-reads the list.
   */
  private async readVerification(): Promise<Array<Record<string, any>>> {
    if (this.verCursor) {
      try {
        const r = (await this.request("verification.events", { cursor: this.verCursor, limit: 60 }, 8000)) as { events?: Array<{ runId?: string }>; cursor?: number };
        if (Array.isArray(r?.events)) {
          const ids = [...new Set(r.events.map((e) => e.runId).filter((x): x is string => !!x))];
          if (ids.length <= MAX_CHANGED) {
            const got: Array<Record<string, any>> = [];
            for (const runId of ids) {
              const one = (await this.request("verification.get", { runId }, 8000)) as { record?: Record<string, any> };
              if (one?.record) got.push(one.record);
            }
            this.verCursor = Number(r.cursor) || this.verCursor;
            this.verRecords = [...got, ...this.verRecords.filter((x) => !ids.includes(x.runId))].slice(0, MAX_RECORDS);
            return got;
          }
        }
      } catch {
        /* fall through to the list */
      }
    }
    const r = (await this.request("verification.list", { limit: MAX_RECORDS }, 8000)) as { records?: Array<Record<string, any>>; cursor?: number };
    this.verCursor = Number(r?.cursor) || 0;
    this.verRecords = Array.isArray(r?.records) ? r.records : [];
    return this.verRecords;
  }
  private async pollVerification(): Promise<void> {
    if (this.verBusy) return;
    this.verBusy = true;
    try {
      const recs = await this.readVerification();
      for (const x of recs) if (typeof x.childSessionKey === "string") this.verMap.set(x.childSessionKey, { state: x.state, verdict: x.review?.verdict ?? null });
      const sigs = signalsFromRecords(recs);
      if (sigs.length) this.ingest(sigs, Date.now());
    } catch {
      /* runs still pass through the Auditor room on completion */
    } finally {
      this.verBusy = false;
    }
  }
  /** Wall screens read the review records held here instead of fetching them again. */
  private sourceRequest: Request = (method, params, timeoutMs) =>
    method === "verification.list" && this.verCursor ? Promise.resolve({ records: this.verRecords, cursor: this.verCursor }) : this.request(method, params, timeoutMs);

  /** Refresh only the sources whose screens can be seen. */
  private pollScreens(): void {
    const now = Date.now();
    for (const id of this.scene?.visibleSources() ?? []) void this.refreshSource(id, false, now);
  }
  async refreshSource(id: WallScreenSourceId, force = true, now = Date.now()): Promise<PanelModel> {
    const e = this.fetched.get(id) ?? { at: 0, busy: false };
    this.fetched.set(id, e);
    const cur = this.models.get(id) ?? loadingModel(id, now);
    if (e.busy || (!force && now - e.at < SOURCES[id].intervalMs)) return cur;
    e.busy = true;
    try {
      const m = await fetchSource(id, this.sourceRequest);
      this.models.set(id, m);
      this.scene?.setScreenModel(m);
      this.onModel?.(m);
      return m;
    } catch {
      return cur;
    } finally {
      e.busy = false;
      e.at = Date.now();
    }
  }

  private resolve(key: string | undefined): string | undefined {
    const operatorId = this.ids.has("main") ? "main" : [...this.ids].find((id) => !id.includes(":"));
    const auditorId = ["qa", "overseer", "monitor", "ops-monitor"].find((id) => this.ids.has(id)) ?? "__auditor";
    return resolveParticipant(key, this.ids, this.runToId, { operatorId, auditorId, runIdToKey: this.director.runIdToKey });
  }

  private tick(force = false): void {
    const now = Date.now();
    this.director.tick(now);
    for (const [k, j] of this.director.journeys) {
      if (j.stage !== "gone") continue;
      this.director.journeys.delete(k);
      this.lastRuns.delete(k);
    }
    const sig = [...this.director.journeys.values()].map((j) => `${j.key}:${j.stage}`).join("|");
    if (sig !== this.sig || force) {
      this.sig = sig;
      this.rebind();
    }
    for (const b of this.director.takeBeats()) this.scene?.playBeat(b);
    const rows: ReviewRow[] = this.director.underReview().slice(0, 12).map((j) => ({
      key: j.key,
      label: j.label || this.lastRuns.get(j.key)?.label || j.key,
      stage: j.stage,
      verdict: j.stage === "to-audit" || j.stage === "audit" ? null : (j.verdict ?? null),
      since: j.since,
      agent: this.lastRuns.get(j.key)?.agentId,
    }));
    const key = (r: ReviewRow[]) => r.map((x) => `${x.key}${x.stage}${x.verdict}`).join();
    if (key(rows) !== key(this.reviews)) {
      this.reviews = rows;
      this.scene?.setReviewRows(rows);
      this.onReviews?.(rows);
    }
  }

  private consumeEffects(now: number): void {
    const m = this.model;
    if (!m) return;
    if (this.lastFx < 0) {
      this.lastFx = m.lastEffectId; // history isn't news
      return;
    }
    const fx = m.effectsSince(this.lastFx);
    if (!fx.length) return;
    this.lastFx = fx[fx.length - 1]!.id;
    const sigs: CommsSignal[] = [];
    for (const e of fx) {
      if (e.kind === "tool") {
        const id = this.runToId.get(e.key) ?? (this.ids.has(e.key) ? e.key : undefined);
        if (id) this.scene?.pulse(id, TOOL_HEX[toolFamily(e.tool || e.label)]);
      } else if (e.kind === "complete") sigs.push({ kind: "complete", key: e.key, success: e.success, at: e.at });
      else if (e.kind === "spawn") {
        const a = m.agents.get(e.key) as (LiveRun & { parent?: string }) | undefined;
        const st = String(a?.status ?? "").toLowerCase();
        if (a && st !== "completed" && st !== "failed" && st !== "idle") sigs.push({ kind: "spawn", key: e.key, parentKey: a.parent, label: a.label, text: a.currentTask, runId: a.runId, at: e.at });
      } else if (e.kind === "message") sigs.push({ kind: "message", from: e.from, to: e.to, text: e.type, via: "session.message", at: e.at });
    }
    if (sigs.length) this.director.ingest(sigs, now);
  }

  rebind(): void {
    const src = this.roster;
    const now = Date.now();
    const runs = this.model ? ([...this.model.agents.values()] as LiveRun[]) : [];
    for (const r of runs) {
      if (!r?.sessionKey) continue;
      this.lastRuns.set(r.sessionKey, r);
      const st = String(r.status || "").toLowerCase();
      if (st && st !== "idle" && st !== "completed" && st !== "failed") this.director.track(r.sessionKey, { label: r.label, parentKey: (r as { parent?: string }).parent, runId: r.runId }, now);
    }
    this.consumeEffects(now);
    const lingering: LiveRun[] = [];
    for (const j of this.director.lingering()) {
      const r = this.lastRuns.get(j.key);
      if (r) lingering.push({ ...r, status: "completed" });
    }
    const live = liveOfficeInputs({ rows: src?.agents ?? [], pinnedIds: this.pinned ?? [], runs, defaultId: src?.defaultId, demo: true });
    const list = bindOfficeAgents({
      rows: src?.agents ?? [],
      defaultId: src?.defaultId,
      mainKey: src?.mainKey,
      runs: live.runs,
      tools: this.model?.tools as never,
      layout: this.layout,
      agentImages: this.images,
      characters: this.characters,
      max: MAX_OCCUPANTS,
      pinned: this.pinned ?? [],
      lingering,
    });
    const asg = resolveRoleRooms({ layout: this.layout, agents: list.map((a) => ({ id: a.id, role: a.role ?? null })) });
    this.ids = new Set(list.map((a) => a.id));
    this.runToId.clear();
    this.idToKey.clear();
    for (const a of list) {
      const r = asg.get(a.id);
      if (r) a.roomId = r.roomId;
      a.rooms = roomCandidates(this.layout, a.role ?? null, a.roomId);
      a.lead = !a.worker && isTeamLead(a.id);
      const key = a.run?.sessionKey ?? a.sessionKey;
      if (a.run) this.runToId.set(a.run.sessionKey, a.id);
      this.idToKey.set(a.id, key);
      const journey = this.director.journeyOf(key);
      a.phase = derivePhase({
        run: a.lingering ? null : a.run,
        tool: (a.run && !a.lingering ? this.model?.tools.get(a.run.sessionKey) : undefined) ?? null,
        checkpointPending: this.checkins.has(key),
        verification: this.verMap.get(key) ?? null,
        journey: journey && journey.stage !== "work" && journey.stage !== "gone" ? journey : null,
        now,
      });
      a.status = PHASE_STATUS[a.phase.phase];
      if (ACTIVE_PHASES.has(a.phase.phase) && !a.task) a.task = a.phase.label;
      const row = src?.agents?.find((x) => x.id === (a.worker ? a.agentId : a.id));
      a.avatarUrl = row?.identity?.avatarUrl || a.skin.imageUrl || undefined;
    }
    this.list = list;
    this.scene?.setAgents(list);
    this.onAgents?.(list);
    const cues: JourneyCue[] = [];
    for (const j of this.director.journeys.values()) {
      if (j.stage === "work" || j.stage === "gone") continue;
      const id = this.runToId.get(j.key) ?? (this.ids.has(j.key) ? j.key : undefined);
      if (id) cues.push({ id, stage: j.stage, spawnerId: this.resolve(j.parentKey), verdict: j.verdict ?? null });
    }
    this.scene?.setJourneys(cues);
  }
}
