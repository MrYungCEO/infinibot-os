/**
 * <office-3d-view> — the "Office" mode of the Agent Mesh page.
 *
 * Mounts the OfficeScene engine, loads the active layout (office.layout.get,
 * falling back to the built-in classic-agency office until the gateway RPC
 * exists), hot-reloads on `office.layout.changed`, and binds LIVE agent data:
 * configured agents (agents.list) + the MeshWorldModel the 2D/3D mesh views
 * already maintain (runs, sessions, checkpoints, tools).
 *
 * Click / tap an agent or their desk (agent-control/picking.ts) → a card beside
 * the view with their task, progress and actions; the office stays usable.
 * Double-click, Enter or a card action → the FULL agent control modal
 * (agent-control/agent-control-modal.ts: Chat · Call · Docs · Activity ·
 * Control · Settings). Walk mode opens the crosshair agent directly. Open from
 * anywhere with `openAgentControl(id, tab)` (agent-control/api.ts) or the deep
 * link /mesh?view=office&agent=<id>&tab=chat|call|docs|run|control|settings.
 */
import { normalizeCliCharacters, type CliCharacters } from "../agent-ops/cli-characters";
import { LitElement, html, nothing, type PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import type { MeshWorldModel } from "../agent-ops/mesh-world-model";
import { AGENT_CONTROL_EVENT, registerAgentControlHost } from "./agent-control/api";
import "./agent-control/agent-control-modal";
import { cycleAgent } from "./agent-control/picking";
import { isTypingEvent, normalizeTab, parseDeepLink, withDeepLink, type AgentControlTab } from "./agent-control/tabs";
import { type AgentRowLike, type LiveRun, type OfficeAgentData, type OfficeStatus, bindOfficeAgents } from "./agent-binding";
import { icons } from "../../icons";
import type { OfficeEditor } from "./editor/office-editor";
import { editorIcons } from "./editor/editor-icons";
import { initialsOf, inkOn, phaseIcon, statusText } from "./labels";
import { officeHudStyles } from "./office-hud-styles";
import { GROUP_LABEL, elapsedShort, filterTeam, groupOf, nextNeedsYou, taskLine, teamCounts, type TeamFilter } from "./roster";
import { agentContacts } from "../../chat/agent-contacts-store";
import { CommsDirector, normalizeFrame, resolveParticipant, signalsFromRecords, type ArcBeat, type CommsSignal, type Journey } from "./comms-model";
import type { ReviewRow } from "./office-comms";
import type { JourneyCue } from "./office-scene";
import { ensurePresetRoleRooms } from "./presets/index";
import { isTeamLead, resolveRoleRooms, roomCandidates } from "./role-rooms";
import { ACTIVE_PHASES, PHASE_CSS, TOOL_HEX, VERDICT_CSS, VERDICT_TEXT, derivePhase, formatElapsed, toolFamily, type OfficePhase } from "./run-phase";
import { classicAgencyLayout } from "./default-layout";
import { liveOfficeInputs, officeDemoEnabled } from "./live-agents";
import { registerBuiltinFurniture, registerFurniture } from "./furniture/index";
import "../../components/office-asset-picker";
import "./editor/office-editor";
import { rpcPortFromClient, type OfficeRpcPort } from "./editor/rpc-port";
import { bindFurnitureRegistry, bindScene } from "./editor/scene-port";
import { registerPresetFurniture } from "./presets/furniture";
import { applyPreset, getPreset } from "./presets/index";
import type { OfficeQuality, QualitySetting } from "./post";
import { OfficeScene, mountOffice3D, type FrameInfo } from "./office-scene";
import { attachWallScreens, withWallScreens, type WallScreens } from "./wall-screens";
import { OFFICE_RPC, type LightingMode, type MeshMapCustomization, type OfficeLayout } from "./types";
import "./voice/office-voice-layer";
import type { OfficeVoiceLayer } from "./voice/office-voice-layer";

type Client = {
  request: (method: string, params?: unknown) => Promise<unknown>;
  subscribe?: (fn: (evt: { event?: string; payload?: unknown }) => void) => () => void;
  connected?: boolean;
} | null;

/** Avatar pose status for a run phase. */
const PHASE_STATUS: Record<OfficePhase, OfficeStatus> = { idle: "idle", thinking: "thinking", working: "working", tool: "working", approval: "waiting", blocked: "error", failed: "error", audit: "waiting", done: "idle" };

/** Gateway WS topics the office animates (see comms-model.ts). */
const COMMS_TOPICS = new Set(["subagent.spawned", "subagent.complete", "subagent.error", "subagent.timeout", "verification.completion", "subagent.message", "agent.mail", "session.message", "mesh.message", "review.message", "subagent.checkpoint"]);

const LIGHT_KEY = "infinibot.office3d.lighting";
const QUALITY_KEY = "infinibot.office3d.quality";
const TEAM_KEY = "infinibot.office3d.team";
const LABEL_KEY = "infinibot.office3d.labels";
/** Panel widths the 3D view makes room for (CSS px, see office-hud-styles). */
const TEAM_W = 304;
const CARD_W = 340;
const DESIGNER_W = 404;
const VOICE_W = 344;
/** Window event the app gateway handler re-broadcasts office.* gateway events on. */
export const OFFICE_EVENT = "infinibot:office-event";

function readLS<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}
function writeLS(key: string, v: string): void {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* ignore */
  }
}

function isLayout(v: unknown): v is OfficeLayout {
  const l = v as OfficeLayout | null;
  return !!l && typeof l === "object" && Array.isArray(l.rooms) && l.rooms.length > 0;
}

/**
 * A preset marker (`office` agent tool `apply_preset`, or the gateway default
 * before anything is saved) names a preset but has no rooms — expand it here
 * with the preset builder, keeping the marker's id/name/lighting/background
 * and any agent skins it carries.
 */
export function expandPresetMarker(v: unknown, agents: Array<{ id: string; name?: string }> = []): OfficeLayout | null {
  if (isLayout(v)) return v;
  const l = v as Partial<OfficeLayout> | null;
  if (!l || typeof l !== "object" || !Array.isArray(l.rooms) || typeof l.preset !== "string") return null;
  if (!getPreset(l.preset)) return null;
  const full = applyPreset(l.preset, {
    agents,
    keepSkins: Array.isArray(l.agents) ? l.agents : undefined,
    layoutId: typeof l.id === "string" ? l.id : undefined,
    name: typeof l.name === "string" ? l.name : undefined,
    lighting: l.lighting,
    backgroundUrl: l.backgroundUrl,
    updatedBy: l.updatedBy,
    now: typeof l.updatedAt === "number" && l.updatedAt > 0 ? l.updatedAt : undefined,
  });
  return full;
}

/** House headline: the last word in the brand gradient. */
function houseTitle(name: string) {
  const at = name.lastIndexOf(" ") + 1;
  return html`<span>${name.slice(0, at)}<em>${name.slice(at)}</em></span>`;
}

@customElement("office-3d-view")
export class Office3DView extends LitElement {
  @property({ attribute: false }) client: Client = null;
  /** Live world model from <agency-world-viz> (same one the 2D / 3D mesh use). */
  @property({ attribute: false }) model: MeshWorldModel | null = null;
  /** agents.list result when the app already has it. */
  @property({ attribute: false }) agentsList: { agents?: AgentRowLike[]; defaultId?: string; mainKey?: string } | null = null;
  @property({ type: Boolean }) mobile = false;
  /** Harness / tests: use this layout instead of calling the RPC. */
  @property({ attribute: false }) layoutOverride: OfficeLayout | null = null;
  /**
   * Pinned agent ids override (harness / replay). Default: the sidebar
   * contacts store — the office shows ONLY pinned agents ∪ running agents/runs.
   */
  @property({ attribute: false }) pinnedOverride: string[] | null = null;
  /** Demo / harness only: seat every configured agent (ignores the pinned ∪ running rule). */
  @property({ type: Boolean }) demoTeam = false;

  @state() private layout: OfficeLayout | null = null;
  @state() private layoutSource: "gateway" | "built-in" = "built-in";
  @state() private agents: OfficeAgentData[] = [];
  @state() private lighting: LightingMode = readLS<LightingMode>(LIGHT_KEY, ["day", "sunset", "night"], "night");
  @state() private quality: QualitySetting = readLS<QualitySetting>(QUALITY_KEY, ["auto", "high", "medium", "low"], "auto");
  @state() private activeQuality: OfficeQuality = "high";
  @state() private mode: "overview" | "room" | "follow" | "walk" = "overview";
  /** Walk sub-state: "look" = pointer locked (crosshair), "free" = mouse visible (Ctrl / popover). */
  @state() private walkPhase: "off" | "free" | "look" = "off";
  @state() private selected: string | null = null;
  /** Agent shown in the card beside the view. */
  @state() private inspected: string | null = null;
  @state() private filter: TeamFilter = "all";
  @state() private search = "";
  @state() private pop: "rooms" | "settings" | null = null;
  /** Piece picked in the designer (null = none) + history state for the bar. */
  @state() private piece: { label: string | null; canUndo: boolean; canRedo: boolean } = { label: null, canUndo: false, canRedo: false };
  @state() private labelsOn = readLS(LABEL_KEY, ["1", "0"], "1") === "1";
  @state() private topDown = false;
  /** Live data had a chance to arrive (so "nobody here" is true, not "still loading"). */
  @state() private settled = false;
  @state() private controlTab: AgentControlTab = "chat";
  /** Hovered / keyboard-focused agent (tooltip); crosshair target in walk mode. */
  @state() private hovered: string | null = null;
  @state() private teamOpen = readLS(TEAM_KEY, ["1", "0"], "1") === "1";
  @state() private fps = 0;
  @state() private focusedRoom: string | null = null;
  @state() private failed: string | null = null;
  /** Office designer (<office-editor>) docked beside the 3D view. */
  @state() private editing = false;
  @state() private editorLayout: OfficeLayout | null = null;
  private editorDirty = false;
  private rpcPort: OfficeRpcPort | null = null;
  private agentImages: Record<string, string> = {};
  // ── live comms / audit ───────────────────────────────────────────────
  @state() private pinned: string[] = [];
  @state() private arcDetail: ArcBeat | null = null;
  @state() private auditOpen = false;
  @state() private reviewRows: ReviewRow[] = [];
  private reviewAt = 0;
  readonly director = new CommsDirector({ resolve: () => undefined });
  private verMap = new Map<string, { state?: string; verdict?: string | null }>();
  private pendingCheckins = new Set<string>();
  /** Last-known run data per session key (lingering avatars after a run ends). */
  private lastRuns = new Map<string, LiveRun>();
  private occupantIds = new Set<string>();
  private runKeyToOccupant = new Map<string, string>();
  private occupantToKey = new Map<string, string>();
  private lastEffectId = -1;
  private commsTimer: ReturnType<typeof setInterval> | null = null;
  private verTimer: ReturnType<typeof setInterval> | null = null;
  private gwUnsub: (() => void) | null = null;
  private contactsUnsub: (() => void) | null = null;
  /** Sidebar agent catalog profile photos (agentId → avatarUrl). */
  private contactAvatars = new Map<string, string>();
  private journeySig = "";
  /** Harness / replay: inject a gateway frame as if it came from the socket. */
  injectFrame(evt: { event?: string; payload?: unknown }, now = Date.now()): void {
    this.onGatewayFrame(evt, now);
  }
  /** Harness: what is on stage (count + per-occupant room/phase) — evidence of the pinned ∪ running rule. */
  officeState() {
    return { pinned: this.pinnedOverride ?? this.pinned, occupants: this.agents.map((a) => ({ id: a.id, name: a.name, pinned: !!a.pinned, worker: !!a.worker, lingering: !!a.lingering, roomId: a.roomId, phase: a.phase?.phase, label: a.phase?.label })), journeys: [...this.director.journeys.values()].map((j) => ({ key: j.key, stage: j.stage, verdict: j.verdict ?? null })) };
  }
  /** CLI agent characters (MeshMapCustomization.cliCharacters) — contractors wear them. */
  private cliCharacters: CliCharacters | null = null;

  @query(".stage") private stage!: HTMLDivElement;
  @query("office-voice-layer") private voiceLayer?: OfficeVoiceLayer;
  /** Mounted scene for <office-voice-layer> (set once WebGL is up). */
  @state() private sceneRef: OfficeScene | null = null;
  private scene: OfficeScene | null = null;
  /** Live data wall screens (wall-screens/): hover preview + full control modal. */
  private wallScreens: WallScreens | null = null;
  private unsubs: Array<() => void> = [];
  private modelUnsub: (() => void) | null = null;
  private bindTimer: ReturnType<typeof setTimeout> | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private fetchedAgents: { agents?: AgentRowLike[]; defaultId?: string; mainKey?: string } | null = null;
  /** Sidebar-pinned agent ids (agentContacts); null until the store loads. */
  private pinnedIds: string[] | null = null;
  private unregisterHost: (() => void) | null = null;
  /** Deep link waiting for its agent to take a desk: {agent, tab, until}. */
  private pendingLink: { agent: string; tab: AgentControlTab; until: number } | null = null;
  private crossAt = 0;
  private lastFpsAt = 0;

  static override styles = officeHudStyles;

  override connectedCallback(): void {
    super.connectedCallback();
    // Engine builtins first, then branch B's themed preset pieces on top.
    bindFurnitureRegistry(registerFurniture, registerBuiltinFurniture());
    registerPresetFurniture();
    window.addEventListener(OFFICE_EVENT, this.onOfficeEvent as EventListener);
    window.addEventListener("popstate", this.onPopState);
    window.addEventListener("keydown", this.onWindowKey);
    this.addEventListener("keydown", this.onHostKey);
    // Live population: new runs appear / finished ones leave within ~2 s even
    // when the model's subscribe() is quiet (status-only polls).
    this.tick = setInterval(() => {
      this.ensureContacts();
      this.rebind();
    }, 2000);
    this.contactsUnsub = agentContacts.subscribe((st) => {
      this.pinnedIds = st.loaded || st.contacts.length ? st.contacts.map((c) => c.agentId) : null;
      this.contactAvatars = new Map((st.catalog ?? []).filter((c) => c.avatarUrl).map((c) => [c.id, c.avatarUrl!] as [string, string]));
      const ids = st.contacts.map((c) => c.agentId);
      if (ids.join(",") !== this.pinned.join(",")) this.pinned = ids;
      this.scheduleBind();
    });
    this.director.setResolver((k) => this.resolveKey(k));
    this.commsTimer = setInterval(() => this.commsTick(), 250);
    this.verTimer = setInterval(() => void this.pollVerification(), 5000);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(OFFICE_EVENT, this.onOfficeEvent as EventListener);
    if (this.tick) clearInterval(this.tick);
    if (this.commsTimer) clearInterval(this.commsTimer);
    if (this.verTimer) clearInterval(this.verTimer);
    this.gwUnsub?.();
    this.gwUnsub = null;
    this.contactsUnsub?.();
    this.contactsUnsub = null;
    if (this.bindTimer) clearTimeout(this.bindTimer);
    this.unregisterHost?.();
    this.unregisterHost = null;
    window.removeEventListener("popstate", this.onPopState);
    window.removeEventListener("keydown", this.onWindowKey);
    this.removeEventListener("keydown", this.onHostKey);
    this.modelUnsub?.();
    this.modelUnsub = null;
    for (const u of this.unsubs) u();
    this.unsubs = [];
    bindScene(null);
    this.wallScreens?.dispose();
    this.wallScreens = null;
    this.sceneRef = null;
    this.scene?.dispose();
    this.scene = null;
  }

  protected override firstUpdated(): void {
    // Phones: the team sheet starts collapsed unless the user opened it before.
    try {
      if (this.mobile && localStorage.getItem(TEAM_KEY) == null) this.teamOpen = false;
    } catch {
      /* ignore */
    }
    try {
      this.scene = mountOffice3D(this.stage, { quality: this.quality, lighting: this.lighting, mobile: this.mobile, layout: ensurePresetRoleRooms(this.layoutOverride ?? classicAgencyLayout()) });
    } catch (err) {
      console.warn("[office3d] WebGL init failed", err);
      this.failed = "3D isn't available on this device";
      this.dispatchEvent(new CustomEvent("office3d-fallback", { detail: { reason: "webgl" }, bubbles: true, composed: true }));
      return;
    }
    const s = this.scene;
    this.sceneRef = s;
    (window as unknown as { __office3d?: OfficeScene }).__office3d = s;
    bindScene(s);
    s.setLabels(this.labelsOn);
    this.applyInsets();
    setTimeout(() => (this.settled = true), 3000);
    this.unsubs.push(
      s.onAgentClick((id) => (this.mode === "walk" ? this.openAgent(id) : this.inspect(id))),
      s.onAgentOpen((id) => this.openAgent(id)),
      s.onAgentHover((id) => {
        if (this.mode !== "walk") this.hovered = id;
      }),
      s.onRoomClick((id) => this.focusRoom(id)),
      s.onFurnitureClick((f, roomId) => !this.editing && (this.wallScreens?.handleFurnitureClick(f) || (roomId && this.focusRoom(roomId)))),
      s.onFrame((f) => this.onFrame(f)),
      s.onArrived((id) => {
        this.director.arrived(this.occupantToKey.get(id) ?? id, Date.now());
        this.commsTick(true);
      }),
      s.onArcClick((info) => {
        this.closeCard();
        this.arcDetail = info.beat;
        this.auditOpen = false;
      }),
      s.onAuditScreenClick(() => {
        this.closeCard();
        this.auditOpen = true;
        this.arcDetail = null;
      }),
    );
    s.rig.onExitWalk = () => this.setMode("overview");
    s.rig.onPhase = (p) => {
      this.walkPhase = p;
      this.mode = s.cameraMode;
    };
    this.wallScreens = attachWallScreens(s, {
      rpc: () => {
        const c = this.client as { request: (m: string, p?: unknown, o?: { timeoutMs?: number }) => Promise<unknown> } | null;
        return c ? (method, params, timeoutMs) => c.request(method, params ?? {}, timeoutMs ? { timeoutMs } : {}) : null;
      },
      // Body-level so the modal sits above every page chrome (mesh view pills, team sheet).
      host: document.body,
      mobile: this.mobile,
    });
    this.layout = s.layout;
    void this.loadLayout();
    void this.loadMeshImages();
    void this.ensureAgents();
    this.attachGateway();
    this.rebind();
    this.unregisterHost = registerAgentControlHost({
      openAgentControl: (id, tab) => this.openAgent(id, tab),
      closeAgentControl: () => this.closeAgent(),
      crosshairAgent: () => (this.mode === "walk" ? (this.scene?.crosshairAgent() ?? null) : this.hovered),
      openAgentId: () => this.selected,
    });
    this.onPopState();
  }

  protected override updated(changed: PropertyValues): void {
    // Host pages hide their own floating chrome over the modal ([control-open]).
    if (changed.has("selected")) this.toggleAttribute("control-open", !!this.selected);
    if (changed.has("model")) {
      this.modelUnsub?.();
      this.modelUnsub = this.model?.subscribe(() => this.scheduleBind()) ?? null;
      this.rebind();
    }
    if (changed.has("agentsList") || changed.has("pinnedOverride") || changed.has("demoTeam")) this.rebind();
    if (changed.has("client")) this.attachGateway();
    if (changed.has("layoutOverride") && this.layoutOverride && this.scene) {
      const l = ensurePresetRoleRooms(this.layoutOverride);
      this.scene.setLayout(l);
      this.layout = l;
      this.rebind();
    }
  }

  // ── Data ──────────────────────────────────────────────────────────────────

  private async loadLayout(): Promise<void> {
    if (this.layoutOverride || !this.client) return;
    try {
      const res = await Promise.race([this.client.request(OFFICE_RPC.layoutGet, {}), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 6000))]);
      const raw = (res as { layout?: OfficeLayout })?.layout ?? res;
      const expanded = expandPresetMarker(raw, this.seatAgents());
      // Wall screens are part of the layout (editor can move them / change what they show).
      const layout = expanded ? withWallScreens(expanded) : expanded;
      if (layout) {
        if (this.editing && this.editorDirty) return; // don't stomp unsaved designer edits
        this.applyLayout(layout, "gateway");
        if (this.editing) this.editorLayout = layout;
      }
    } catch {
      // Gateway without office.* RPCs yet (branch D not merged) → built-in layout stays.
      this.layoutSource = "built-in";
    }
  }

  private applyLayout(raw: OfficeLayout, source: "gateway" | "built-in"): void {
    // Every built-in office has every role room (CEO, Creative, Auditor…), even older saved layouts.
    const layout = ensurePresetRoleRooms(raw);
    this.layout = layout;
    this.layoutSource = source;
    this.scene?.setLayout(layout);
    if (layout.lighting && !localStorage.getItem(LIGHT_KEY)) this.setLighting(layout.lighting, false);
    this.rebind();
  }

  private onOfficeEvent = (e: CustomEvent<{ event?: string; payload?: unknown }>): void => {
    if (e.detail?.event === "office.layout.changed") void this.loadLayout();
    if (e.detail?.event === "mesh.customization.changed") void this.loadMeshImages();
  };

  /** Agents to seat when a preset is expanded (configured agents, default first). */
  private seatAgents(): Array<{ id: string; name?: string }> {
    const src = this.agentsList?.agents?.length ? this.agentsList : this.fetchedAgents;
    const rows = [...(src?.agents ?? [])].sort((a, b) => (a.id === src?.defaultId ? -1 : b.id === src?.defaultId ? 1 : 0));
    return rows.filter((r) => r?.id).map((r) => ({ id: r.id, name: r.identity?.name || r.name || r.id }));
  }

  /** Mesh-map portraits double as 3D billboards (MeshMapCustomization.agentImages). */
  private async loadMeshImages(): Promise<void> {
    if (!this.client) return;
    try {
      const res = (await this.client.request(OFFICE_RPC.meshGet, {})) as MeshMapCustomization | null;
      const imgs = res && typeof res === "object" && res.agentImages && typeof res.agentImages === "object" ? res.agentImages : {};
      this.agentImages = { ...imgs };
      this.cliCharacters = res && typeof res === "object" && res.cliCharacters ? normalizeCliCharacters(res.cliCharacters) : null;
      this.rebind();
    } catch {
      /* gateway without mesh.customization.* — avatars keep their skins */
    }
  }

  private toggleEditor(force?: boolean): void {
    const next = force ?? !this.editing;
    if (next) {
      if (!this.client) return;
      this.rpcPort ??= rpcPortFromClient(this.client as never);
      this.editorLayout = this.layout ? structuredClone(this.layout) : null;
      this.editorDirty = false;
      if (this.mode === "walk") this.setMode("overview");
      this.closeAgent();
    } else if (this.editorDirty && this.layout) {
      // Discard unsaved designer edits: put the live layout back.
      this.scene?.setLayout(this.layout);
    }
    this.editing = next;
    this.pop = null;
    this.closeCard();
    this.toggleAttribute("designing", next);
    if (this.scene) {
      this.scene.furnishing = next;
      // A phone shows half a view while designing: keep it clear for the furniture.
      this.scene.setLabels(this.labelsOn && (!next || this.wide));
    }
    this.applyInsets();
  }

  private onEditorChange = (e: CustomEvent<{ layout: OfficeLayout; dirty: boolean }>): void => {
    this.editorDirty = !!e.detail?.dirty;
    if (e.detail?.layout) {
      this.layout = e.detail.layout;
      this.rebind();
    }
  };

  private onEditorSaved = (e: CustomEvent<{ layout: OfficeLayout }>): void => {
    this.editorDirty = false;
    if (e.detail?.layout) {
      this.layout = e.detail.layout;
      this.layoutSource = "gateway";
      this.rebind();
    }
  };

  private async ensureAgents(): Promise<void> {
    this.ensureContacts();
    if (this.agentsList?.agents?.length || !this.client) return;
    try {
      this.fetchedAgents = (await this.client.request("agents.list", {})) as typeof this.fetchedAgents;
      this.rebind();
    } catch {
      /* mesh runs still populate the office */
    }
  }

  /**
   * Pinned contacts live on the gateway (same store as the sidebar / 3D mesh).
   * A list request sent before the socket's hello fails and leaves the store
   * "loaded" with no contacts, so retry from the 2 s tick until one lands
   * (bounded: ~1 min).
   */
  private contactTries = 0;
  private ensureContacts(): void {
    const c = this.client as unknown as (Parameters<typeof agentContacts.attach>[0] & { connected?: boolean }) | null;
    if (!c) return;
    agentContacts.attach(c);
    const st = agentContacts.state;
    if (st.contacts.length || !st.supported || this.contactTries >= 30) return;
    if (c.connected === false) return;
    this.contactTries++;
    void agentContacts.refresh().catch(() => undefined);
  }

  private scheduleBind(): void {
    if (this.bindTimer) return;
    this.bindTimer = setTimeout(() => {
      this.bindTimer = null;
      this.rebind();
    }, 400);
  }

  private rebind(): void {
    const src = this.agentsList?.agents?.length ? this.agentsList : this.fetchedAgents;
    const now = Date.now();
    const runs = this.model ? ([...this.model.agents.values()] as unknown as LiveRun[]) : [];
    for (const r of runs) {
      if (!r?.sessionKey) continue;
      this.lastRuns.set(r.sessionKey, r);
      // Runs already working when the office opened still get their audit / report journey.
      const st = String(r.status || "").toLowerCase();
      if (st && st !== "idle" && st !== "completed" && st !== "failed") this.director.track(r.sessionKey, { label: r.label, parentKey: (r as { parent?: string }).parent, runId: r.runId }, now);
    }
    this.consumeEffects(now);
    const lingering: LiveRun[] = [];
    for (const j of this.director.lingering()) {
      const r = this.lastRuns.get(j.key);
      if (r) lingering.push({ ...r, status: "completed" });
    }
    const demo = this.demoTeam || officeDemoEnabled();
    const pinnedList = demo ? null : (this.pinnedOverride ?? this.pinnedIds ?? this.pinned);
    const pinned = pinnedList;
    // Pinned ∪ running (live-agents.ts dedupes runs, keeps only active ones, splits sub-agent workers).
    const live = liveOfficeInputs({ rows: src?.agents ?? [], pinnedIds: pinnedList ?? [], runs, defaultId: src?.defaultId, demo: true });
    // Rows stay unfiltered here so lingering (auditing / reporting) agents keep their desk; bindOfficeAgents applies pinned ∪ running ∪ lingering.
    live.rows = demo ? live.rows : (src?.agents ?? []);
    const list = bindOfficeAgents({
      rows: live.rows,
      defaultId: src?.defaultId,
      mainKey: src?.mainKey,
      runs: live.runs,
      tools: this.model?.tools,
      layout: this.layout,
      agentImages: this.agentImages,
      characters: this.cliCharacters,
      max: this.mobile ? 40 : 80,
      pinned,
      lingering,
    });
    // Role rooms (role-rooms.ts): Acme CEO → CEO office, CMO + team → Creative, auditors → Auditor room…
    if (this.layout) {
      const asg = resolveRoleRooms({ layout: this.layout, agents: list.map((a) => ({ id: a.id, role: a.role ?? null })) });
      for (const a of list) {
        const r = asg.get(a.id);
        if (r) a.roomId = r.roomId;
        a.rooms = roomCandidates(this.layout, a.role ?? null, a.roomId);
        a.lead = !a.worker && isTeamLead(a.id);
      }
    }
    // Clear status from the real run data.
    this.occupantIds = new Set(list.map((a) => a.id));
    this.runKeyToOccupant.clear();
    this.occupantToKey.clear();
    for (const a of list) {
      const key = a.run?.sessionKey ?? a.sessionKey;
      if (a.run) this.runKeyToOccupant.set(a.run.sessionKey, a.id);
      this.occupantToKey.set(a.id, key);
      const tool = a.run && !a.lingering ? this.model?.tools.get(a.run.sessionKey) : undefined;
      const journey = this.director.journeyOf(key);
      a.phase = derivePhase({
        run: a.lingering ? null : a.run,
        tool: tool ?? null,
        checkpointPending: this.pendingCheckins.has(key),
        verification: this.verMap.get(key) ?? null,
        journey: journey && journey.stage !== "work" && journey.stage !== "gone" ? journey : null,
        now,
      });
      if (a.lingering && a.run?.startedAt) a.phase.elapsedMs = Math.max(0, Number(a.run.endedAt ?? now) - Number(a.run.startedAt));
      a.status = PHASE_STATUS[a.phase.phase];
      if (ACTIVE_PHASES.has(a.phase.phase) && !a.task) a.task = a.phase.label;
    }
    // Profile photos: same source as the sidebar (agent catalog / agents.list identity), then uploaded portraits.
    for (const a of list) {
      const id = a.worker ? (a.agentId ?? "") : a.id;
      const row = src?.agents?.find((r) => r.id === id);
      const url = this.contactAvatars.get(id) || row?.identity?.avatarUrl || a.skin.imageUrl || (id === "main" || id === src?.defaultId ? "/infinibot-logo.png" : "");
      a.avatarUrl = url || undefined;
    }
    this.agents = list;
    this.scene?.setAgents(list);
    const link = this.pendingLink;
    if (link && list.some((a) => a.id === link.agent)) {
      this.pendingLink = null;
      this.openAgent(link.agent, link.tab, false);
    } else if (link && Date.now() > link.until) this.pendingLink = null;
    this.syncJourneys();
  }

  // ── Live comms + Auditor room ────────────────────────────────────────────

  private attachGateway(): void {
    const c = this.client;
    if (!c || this.gwUnsub) return;
    try {
      agentContacts.attach(c as never);
    } catch {
      /* contacts optional */
    }
    if (typeof c.subscribe === "function") this.gwUnsub = c.subscribe((evt) => this.onGatewayFrame(evt));
    void this.pollVerification();
  }

  private onGatewayFrame(evt: { event?: string; payload?: unknown }, now = Date.now()): void {
    const name = evt?.event;
    if (!name || !COMMS_TOPICS.has(name)) return;
    if (name === "subagent.checkpoint") {
      const p = (evt.payload ?? {}) as { sessionKey?: string; pending?: boolean };
      if (p.sessionKey) {
        if (p.pending) this.pendingCheckins.add(p.sessionKey);
        else this.pendingCheckins.delete(p.sessionKey);
      }
      this.scheduleBind();
      return;
    }
    if (name === "verification.completion") {
      const p = (evt.payload ?? {}) as { childSessionKey?: string; state?: string; verdict?: string | null };
      if (p.childSessionKey) this.verMap.set(p.childSessionKey, { state: p.state, verdict: p.verdict });
    }
    const sigs = normalizeFrame(evt, now);
    if (sigs.length) this.ingest(sigs, now);
  }

  private ingest(sigs: CommsSignal[], now: number): void {
    // New runs need their avatar before the assignment packet can fly to it.
    if (sigs.some((s) => s.kind === "spawn")) this.rebind();
    this.director.ingest(sigs, now);
    this.commsTick(true);
  }

  /** verification.list: runs in "reviewing" walk to the Auditor room; verdicts land on its screen. */
  private async pollVerification(): Promise<void> {
    if (!this.client || this.client.connected === false || document.hidden) return;
    try {
      const res = (await this.client.request("verification.list", { limit: 40 })) as { records?: Array<Record<string, unknown>> };
      const recs = Array.isArray(res?.records) ? res.records : [];
      for (const r of recs) if (typeof r.childSessionKey === "string") this.verMap.set(r.childSessionKey, { state: r.state as string, verdict: (r.review as { verdict?: string } | undefined)?.verdict ?? null });
      const sigs = signalsFromRecords(recs as Array<Record<string, any>>);
      if (sigs.length) this.ingest(sigs, Date.now());
    } catch {
      /* gateway without verification.* — runs still pass through the Auditor room on completion */
    }
  }

  /** 2D-map parity: model effects (tool pulses, completions, spawns, messages) → office beats. */
  private consumeEffects(now: number): void {
    const m = this.model;
    if (!m) return;
    if (this.lastEffectId < 0) {
      // Don't replay the snapshot's history as fresh animation.
      this.lastEffectId = m.lastEffectId;
      return;
    }
    const fx = m.effectsSince(this.lastEffectId);
    if (!fx.length) return;
    this.lastEffectId = fx[fx.length - 1]!.id;
    const sigs: CommsSignal[] = [];
    for (const e of fx) {
      if (e.kind === "tool") {
        const occ = this.runKeyToOccupant.get(e.key) ?? (this.occupantIds.has(e.key) ? e.key : undefined);
        if (occ) this.scene?.pulse(occ, TOOL_HEX[toolFamily(e.tool || e.label)], "tool");
      } else if (e.kind === "complete") sigs.push({ kind: "complete", key: e.key, success: e.success, at: e.at });
      else if (e.kind === "spawn") {
        const a = m.agents.get(e.key) as unknown as (LiveRun & { parent?: string }) | undefined;
        const st = String(a?.status ?? "").toLowerCase();
        if (a && st !== "completed" && st !== "failed" && st !== "idle") sigs.push({ kind: "spawn", key: e.key, parentKey: a.parent, label: a.label, text: a.currentTask, runId: a.runId, at: e.at });
      } else if (e.kind === "message") sigs.push({ kind: "message", from: e.from, to: e.to, text: e.type, via: "session.message", at: e.at });
    }
    if (sigs.length) this.director.ingest(sigs, now);
  }

  private resolveKey(key: string | undefined): string | undefined {
    const operatorId = this.occupantIds.has("main") ? "main" : [...this.occupantIds].find((id) => !id.includes(":"));
    const auditorId = ["qa", "overseer", "monitor", "ops-monitor"].find((id) => this.occupantIds.has(id)) ?? "__auditor";
    return resolveParticipant(key, this.occupantIds, this.runKeyToOccupant, { operatorId, auditorId, runIdToKey: this.director.runIdToKey });
  }

  /** Timer: journey transitions, beats → scene, journey cues, Auditor screen. */
  private commsTick(force = false): void {
    const now = Date.now();
    this.director.tick(now);
    for (const [k, j] of this.director.journeys) {
      if (j.stage !== "gone") continue;
      this.director.journeys.delete(k);
      this.lastRuns.delete(k);
    }
    const sig = [...this.director.journeys.values()].map((j) => `${j.key}:${j.stage}`).join("|");
    if (sig !== this.journeySig || force) {
      this.journeySig = sig;
      this.rebind();
    }
    for (const b of this.director.takeBeats()) this.scene?.playBeat(b);
    this.updateReviewRows(now);
  }

  private syncJourneys(): void {
    if (!this.scene) return;
    const cues: JourneyCue[] = [];
    for (const j of this.director.journeys.values()) {
      if (j.stage === "work" || j.stage === "gone") continue;
      const id = this.runKeyToOccupant.get(j.key) ?? (this.occupantIds.has(j.key) ? j.key : undefined);
      if (!id) continue;
      cues.push({ id, stage: j.stage, spawnerId: this.resolveKey(j.parentKey), verdict: j.verdict ?? null });
    }
    this.scene.setJourneys(cues);
  }

  private updateReviewRows(now: number): void {
    const rows: ReviewRow[] = this.director.underReview().slice(0, 12).map((j: Journey) => ({
      key: j.key,
      label: j.label || this.lastRuns.get(j.key)?.label || j.key,
      stage: j.stage,
      verdict: j.stage === "to-audit" || j.stage === "audit" ? null : (j.verdict ?? null),
      since: j.since,
      agent: this.lastRuns.get(j.key)?.agentId,
    }));
    this.scene?.setReviewRows(rows);
    const sig = (r: ReviewRow[]) => r.map((x) => `${x.key}${x.stage}${x.verdict}`).join();
    if (sig(rows) !== sig(this.reviewRows) || now - this.reviewAt > 5000) {
      this.reviewRows = rows;
      this.reviewAt = now;
    }
  }

  /** /mesh?view=office&agent=<id>&tab=… opens (or closes) the control modal. */
  private onPopState = (): void => {
    const link = parseDeepLink(window.location.search);
    if (!link) {
      if (this.selected && /[?&]view=office/.test(window.location.search)) this.closeAgent(false);
      return;
    }
    if (link.agent === this.selected) {
      this.controlTab = link.tab;
      return;
    }
    if (this.agents.some((a) => a.id === link.agent)) this.openAgent(link.agent, link.tab, false);
    else this.pendingLink = { agent: link.agent, tab: link.tab, until: Date.now() + 20_000 };
  };

  private syncUrl(): void {
    try {
      const want = withDeepLink(window.location.search, this.selected ? { agent: this.selected, tab: this.controlTab } : null);
      if (want !== window.location.search && (this.selected || /[?&]agent=/.test(window.location.search))) {
        window.history.replaceState(window.history.state, "", `${window.location.pathname}${want}${window.location.hash}`);
      }
    } catch {
      /* best effort */
    }
  }

  /** Esc closes the control modal wherever focus is (the modal handles its own Esc first). */
  private onWindowKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || !this.selected || e.defaultPrevented || isTypingEvent(e)) return;
    e.preventDefault();
    this.closeAgent();
  };

  /** Keys for the view itself. They only act while the 3D canvas (or plain HUD) has focus, never while typing. */
  private onHostKey = (e: KeyboardEvent): void => {
    if (this.selected || !this.scene || isTypingEvent(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape" && this.mode !== "walk" && !this.editing) {
      if (this.pop) this.pop = null;
      else if (this.arcDetail || this.auditOpen) {
        this.arcDetail = null;
        this.auditOpen = false;
      } else if (this.inspected) this.closeCard(true);
      else if (this.hovered) {
        this.scene.setHover(null);
        this.hovered = null;
      } else if (this.mode !== "overview") this.setMode("overview");
      else return;
      e.preventDefault();
      return;
    }
    if (this.editing || this.mode === "walk") return;
    const onCanvas = e.composedPath().some((n) => n instanceof HTMLCanvasElement);
    if (e.key === "Tab" && onCanvas) {
      // Step through people; Tab past the last one leaves the view, so it is never a keyboard trap.
      const ids = this.scene.agentIds();
      const at = this.hovered ? ids.indexOf(this.hovered) : -1;
      if (!ids.length || (e.shiftKey ? at <= 0 : at === ids.length - 1)) {
        this.scene.setHover(null);
        this.hovered = null;
        return;
      }
      const next = cycleAgent(ids, this.hovered, e.shiftKey ? -1 : 1);
      if (!next) return;
      e.preventDefault();
      this.scene.setHover(next);
      this.hovered = next;
      return;
    }
    if (e.key === "Enter" && onCanvas && this.hovered) {
      e.preventDefault();
      if (this.inspected === this.hovered) this.openAgent(this.hovered);
      else this.inspect(this.hovered);
      return;
    }
    const run: Record<string, () => void> = {
      "/": () => this.focusSearch(),
      h: () => this.setMode("overview"),
      t: () => this.toggleTop(),
      n: () => this.goNeedsYou(),
      r: () => (this.pop = this.pop === "rooms" ? null : "rooms"),
      "?": () => (this.pop = this.pop === "settings" ? null : "settings"),
    };
    const act = run[e.key.length === 1 ? e.key.toLowerCase() : ""];
    if (!act) return;
    e.preventDefault();
    act();
  };

  // ── Interaction ───────────────────────────────────────────────────────────

  private onFrame(f: FrameInfo): void {
    if (f.mode !== this.mode) this.mode = f.mode;
    if (f.quality !== this.activeQuality) this.activeQuality = f.quality;
    const now = performance.now();
    if (now - this.lastFpsAt > 500) {
      this.lastFpsAt = now;
      this.fps = Math.round(f.fps);
    }
    // Walk mode: whoever is under the crosshair is the Space / E target.
    if (this.mode === "walk" && this.scene && now - this.crossAt > 140) {
      this.crossAt = now;
      const id = this.selected ? null : this.scene.crosshairAgent();
      if (id !== this.hovered) {
        this.hovered = id;
        this.scene.setHover(id);
      }
    }
  }

  // ── People ────────────────────────────────────────────────────────────────

  /** Card beside the view: who, what, how far — and the ways to act on it. */
  private inspect(id: string): void {
    if (this.editing || !this.agents.some((a) => a.id === id)) return;
    this.voiceLayer?.pin(id);
    this.inspected = id;
    this.pop = null;
    this.arcDetail = null;
    this.auditOpen = false;
    this.topDown = false;
    // Phones: the team sheet and the card share the same space.
    if (!this.wide) this.teamOpen = false;
    this.applyInsets();
    // Clicking a label leaves focus on the page: hand it to the view so Esc and the shortcuts work.
    if (!this.renderRoot.contains((this.renderRoot as ShadowRoot).activeElement)) this.scene?.renderer.domElement.focus({ preventScroll: true });
    this.scene?.followAgent(id);
  }

  private closeCard(back = false): void {
    if (!this.inspected) return;
    this.inspected = null;
    if (!this.selected) this.scene?.select(null);
    this.applyInsets();
    if (back && this.mode === "follow") this.setMode("overview");
  }

  private goNeedsYou(): void {
    const id = nextNeedsYou(this.agents, this.inspected);
    if (id) this.inspect(id);
  }

  private focusSearch(): void {
    if (!this.teamOpen) this.toggleTeam();
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>(".find input")?.focus());
  }

  private onSearchKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (this.search) this.search = "";
      else this.scene?.renderer.domElement.focus({ preventScroll: true });
    } else if (e.key === "Enter") {
      const first = this.visibleTeam()[0];
      if (first) this.inspect(first.id);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      this.renderRoot.querySelector<HTMLElement>(".row")?.focus();
    }
  };

  private onListKey = (e: KeyboardEvent): void => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...this.renderRoot.querySelectorAll<HTMLElement>(".row")];
    const i = rows.indexOf(e.target as HTMLElement);
    if (i < 0) return;
    e.preventDefault();
    const to = rows[i + (e.key === "ArrowDown" ? 1 : -1)];
    if (to) to.focus();
    else if (e.key === "ArrowUp") this.renderRoot.querySelector<HTMLElement>(".find input")?.focus();
  };

  private roomName = (id: string | undefined): string => this.layout?.rooms.find((r) => r.id === id)?.name ?? "";

  /** Which room each person actually sits in (the scene seats anyone without an assigned room). */
  private seatRooms(): Map<string, string> {
    const m = new Map<string, string>();
    for (const a of this.agents) if (a.roomId) m.set(a.id, a.roomId);
    for (const o of this.scene?.occupantsInfo() ?? []) if (o.seatRoom) m.set(o.id, o.seatRoom);
    return m;
  }

  private visibleTeam(): OfficeAgentData[] {
    const seats = this.search ? this.seatRooms() : new Map<string, string>();
    return filterTeam(this.agents.map((a) => ({ ...a, roomId: seats.get(a.id) ?? a.roomId })), this.filter, this.search, this.roomName);
  }

  private get wide(): boolean {
    return !this.mobile && this.clientWidth > 720;
  }

  /** Open the full control modal (also the registered openAgentControl host). */
  private openAgent(id: string, tab?: AgentControlTab, pushUrl = true): boolean {
    if (this.editing) return false; // the designer's Agents tab handles clicks while editing
    if (!this.agents.some((a) => a.id === id)) return false;
    const same = this.selected === id;
    // Voice on: clicking / E-ing an agent pins voice focus to it.
    this.voiceLayer?.pin(id);
    this.selected = id;
    this.controlTab = normalizeTab(tab ?? (same ? this.controlTab : "chat"));
    this.hovered = null;
    this.pop = null;
    const s = this.scene;
    if (s) {
      s.setHover(null);
      s.select(id);
      if (document.pointerLockElement) document.exitPointerLock?.();
      // Frame the agent in the strip the modal leaves visible (desktop), then follow it.
      this.applyInsets();
      if (s.cameraMode !== "walk") s.followAgent(id);
      s.setBackgrounded(true);
    }
    if (pushUrl) this.syncUrl();
    window.dispatchEvent(new CustomEvent(AGENT_CONTROL_EVENT, { detail: { open: true, agentId: id, tab: this.controlTab } }));
    // Keyboard focus moves into the dialog (Esc / Tab work right away).
    if (!same) void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>("office-agent-control")?.focus({ preventScroll: true }));
    return true;
  }

  private closeAgent(syncUrl = true): void {
    if (!this.selected) return;
    const id = this.selected;
    this.selected = null;
    // Back to the card you came from, or to the overview.
    const card = this.inspected && this.agents.some((a) => a.id === this.inspected) ? this.inspected : null;
    this.scene?.select(card);
    this.scene?.setBackgrounded(false);
    this.applyInsets();
    if (card && this.mode !== "walk") this.scene?.followAgent(card);
    else if (this.mode === "follow") this.setMode("overview");
    if (syncUrl) this.syncUrl();
    window.dispatchEvent(new CustomEvent(AGENT_CONTROL_EVENT, { detail: { open: false, agentId: id } }));
    // Esc / close returns keyboard focus to the 3D view.
    void this.updateComplete.then(() => this.scene?.renderer.domElement.focus({ preventScroll: true }));
  }

  /** Keep the building in the part of the screen no panel covers. */
  private applyInsets(): void {
    const wide = this.wide;
    const modal = this.selected && wide ? Math.min(this.clientWidth * 0.66, 1120) + 14 : 0;
    const left = this.teamOpen && wide && !this.editing && !modal && this.mode !== "walk" ? TEAM_W : 0;
    const right = this.editing && wide ? DESIGNER_W : modal || (this.inspected && wide ? CARD_W : 0);
    this.style.setProperty("--shift", `${(left - right) / 2}px`);
    // The dock also stays clear of the voice panel in the bottom-right corner.
    this.style.setProperty("--dock-shift", `${(left - Math.max(right, VOICE_W)) / 2}px`);
    this.scene?.setInsets(
      wide
        ? { left, right, top: 56, bottom: modal ? 0 : 62 }
        : { top: this.editing ? 60 : 112, bottom: this.editing ? Math.round(this.clientHeight * 0.56) + 62 : this.inspected ? Math.round(this.clientHeight * 0.5) : 76 },
    );
  }

  private onControlTab = (e: CustomEvent<{ tab: AgentControlTab }>): void => {
    this.controlTab = e.detail.tab;
    this.syncUrl();
  };

  private async assignRoom(agentId: string, roomId: string): Promise<void> {
    if (!this.layout) return;
    const layout = structuredClone(this.layout);
    for (const r of layout.rooms) r.assignedAgentIds = (r.assignedAgentIds ?? []).filter((x) => x !== agentId);
    const room = layout.rooms.find((r) => r.id === roomId);
    if (room) room.assignedAgentIds.push(agentId);
    layout.updatedAt = Date.now();
    layout.updatedBy = "user";
    this.applyLayout(layout, this.layoutSource);
    if (!this.client || this.layoutOverride) return;
    try {
      await this.client.request(OFFICE_RPC.layoutSave, { layout, activate: true });
      this.layoutSource = "gateway";
    } catch (err) {
      console.warn("[office3d] room assignment not saved", err);
    }
  }

  private focusRoom(id: string): void {
    this.focusedRoom = id;
    this.pop = null;
    this.topDown = false;
    this.closeCard();
    this.scene?.focusRoom(id);
  }

  private setMode(m: "overview" | "walk"): void {
    if (!this.scene) return;
    this.pop = null;
    this.topDown = false;
    if (m === "walk") {
      this.closeAgent();
      this.closeCard();
      this.scene.walk();
    } else {
      this.focusedRoom = null;
      if (this.scene.cameraMode === "walk") this.scene.exitWalk();
      else this.scene.overview();
    }
    this.mode = this.scene.cameraMode;
    this.applyInsets();
  }

  /** Floor-plan view from above, and back. */
  private toggleTop(): void {
    if (this.topDown) return this.setMode("overview");
    this.closeCard();
    this.focusedRoom = null;
    this.pop = null;
    this.scene?.topView();
    this.topDown = true;
  }

  private toggleLabels(): void {
    this.labelsOn = !this.labelsOn;
    this.scene?.setLabels(this.labelsOn);
    writeLS(LABEL_KEY, this.labelsOn ? "1" : "0");
  }

  private setLighting(m: LightingMode, remember = true): void {
    this.lighting = m;
    this.scene?.setLighting(m);
    if (remember) writeLS(LIGHT_KEY, m);
  }

  private setQuality(q: QualitySetting): void {
    this.quality = q;
    this.scene?.setQuality(q);
    writeLS(QUALITY_KEY, q);
  }

  private toggleTeam(): void {
    this.teamOpen = !this.teamOpen;
    this.pop = null;
    if (this.teamOpen && !this.wide) this.closeCard();
    writeLS(TEAM_KEY, this.teamOpen ? "1" : "0");
    this.applyInsets();
  }

  private agentFor(id: string | null): OfficeAgentData | undefined {
    return id ? this.agents.find((a) => a.id === id) : undefined;
  }

  // ── Touch joystick (walk mode on phones) ─────────────────────────────────

  private stickStart: { x: number; y: number } | null = null;
  private onStick = (e: PointerEvent): void => {
    const el = e.currentTarget as HTMLElement;
    const knob = el.querySelector("i") as HTMLElement;
    if (e.type === "pointerdown") {
      el.setPointerCapture(e.pointerId);
      const r = el.getBoundingClientRect();
      this.stickStart = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    if (!this.stickStart || !this.scene) return;
    if (e.type === "pointerup" || e.type === "pointercancel") {
      this.stickStart = null;
      this.scene.rig.touchMove = { x: 0, y: 0 };
      knob.style.transform = "";
      return;
    }
    const dx = Math.max(-1, Math.min(1, (e.clientX - this.stickStart.x) / 45));
    const dy = Math.max(-1, Math.min(1, (e.clientY - this.stickStart.y) / 45));
    this.scene.rig.touchMove = { x: dx, y: dy };
    knob.style.transform = `translate(${dx * 30}px,${dy * 30}px)`;
  };

  // ── Render ────────────────────────────────────────────────────────────────

  private avatarChip(a: OfficeAgentData) {
    const p = a.phase?.phase ?? "idle";
    return html`<span class="av" style="background:${a.skin.bodyColor};color:${inkOn(a.skin.bodyColor)};${p === "idle" ? "" : `--ph:${PHASE_CSS[p]}`}">${initialsOf(a.name)}${a.avatarUrl ? html`<img src=${a.avatarUrl} alt="" draggable="false" loading="lazy" @error=${(e: Event) => ((e.target as HTMLElement).style.display = "none")} />` : nothing}</span>`;
  }

  private statusLine(a: OfficeAgentData) {
    const p = a.phase?.phase ?? "idle";
    return html`<span class="st" style="--ph:${p === "idle" ? "var(--dim)" : PHASE_CSS[p]}">${phaseIcon(p, a.phase?.toolFamily)}${statusText(a)}</span>`;
  }

  private renderTeam() {
    const n = teamCounts(this.agents);
    if (!this.teamOpen) {
      return html`<button class="teambtn glass" @click=${() => this.toggleTeam()} data-mode="team" aria-expanded="false">${icons.users}<span>Team ${n.all}${n.needs ? html` · <i>${n.needs} need${n.needs === 1 ? "s" : ""} you</i>` : nothing}</span></button>`;
    }
    const rows = this.visibleTeam();
    const seats = this.seatRooms();
    const color: Partial<Record<TeamFilter, string>> = { needs: PHASE_CSS.approval, busy: PHASE_CSS.tool, done: PHASE_CSS.done };
    return html`<aside class="team glass" aria-label="Team">
      <header>
        <h2><small>3D office</small>${houseTitle(this.layout?.name || "Agent office")}</h2>
        <button class="ib" @click=${() => this.toggleTeam()} title="Hide team" aria-label="Hide team" data-mode="team">${icons.x}</button>
      </header>
      <div class="find">
        ${icons.search}
        <input type="search" placeholder="Find by name, task or room" aria-label="Find an agent" .value=${this.search} @input=${(e: Event) => (this.search = (e.target as HTMLInputElement).value)} @keydown=${this.onSearchKey} />
        ${this.search ? html`<button class="ib" aria-label="Clear search" @click=${() => (this.search = "")}>${icons.x}</button>` : this.wide ? html`<kbd aria-hidden="true">/</kbd>` : nothing}
      </div>
      <div class="filters" role="group" aria-label="Filter by status">
        ${(["needs", "busy", "done", "idle"] as const).map(
          (g) => html`<button aria-pressed=${this.filter === g ? "true" : "false"} data-filter=${g} data-n=${n[g]} style=${color[g] ? `--c:${color[g]}` : ""} @click=${() => (this.filter = this.filter === g ? "all" : g)}><b>${n[g]}</b>${GROUP_LABEL[g]}</button>`,
        )}
      </div>
      <div class="list" @keydown=${this.onListKey}>
        ${rows.map((a, i) => {
          const g = groupOf(a);
          const head = this.filter === "all" && (i === 0 || groupOf(rows[i - 1]!) !== g) ? html`<h3>${GROUP_LABEL[g]}<span>${rows.filter((x) => groupOf(x) === g).length}</span></h3>` : nothing;
          const pct = g === "busy" && a.phase?.progress !== undefined ? Math.round(a.phase.progress * 100) : null;
          const task = taskLine(a);
          const time = elapsedShort(a);
          return html`${head}<button class="row" aria-current=${this.inspected === a.id || this.selected === a.id ? "true" : "false"} data-agent=${a.id} @click=${() => this.inspect(a.id)} @dblclick=${() => this.openAgent(a.id)}>
            ${this.avatarChip(a)}
            <span class="ln"><span class="nm">${a.name}</span>${this.statusLine(a)}</span>
            <span class="ln"><span class="tk">${task || this.roomName(seats.get(a.id)) || (a.worker ? "Run" : "In the office")}</span>${time ? html`<span class="tm">${time}</span>` : nothing}</span>
            ${pct === null ? nothing : html`<span class="bar" title=${`${pct}% done`}><b style="width:${pct}%"></b></span>`}
          </button>`;
        })}
        ${rows.length
          ? nothing
          : this.agents.length
            ? html`<div class="none">Nobody matches.<br /><button @click=${() => {
                this.search = "";
                this.filter = "all";
              }}>Show everyone</button></div>`
            : html`<div class="none">${this.settled ? html`${icons.users}<b>No one here yet</b>Pinned agents and running tasks appear in this list.` : "Looking for your team…"}</div>`}
      </div>
    </aside>`;
  }

  /** Card for the picked agent. Everything on it is live run data. */
  private renderCard() {
    const a = this.agentFor(this.inspected);
    if (!a || this.selected || this.editing) return nothing;
    const task = taskLine(a);
    const g = groupOf(a);
    const pct = a.phase?.progress === undefined ? null : Math.round(a.phase.progress * 100);
    const time = g === "idle" ? "" : formatElapsed(a.phase?.elapsedMs);
    const tool = a.phase?.toolLabel && a.phase.toolLabel !== task ? a.phase.toolLabel : "";
    const room = this.layout?.rooms.find((r) => r.id === this.seatRooms().get(a.id));
    const act = (tab: AgentControlTab, label: string, icon: unknown, go = false) => html`<button class=${go ? "go" : ""} data-act=${tab} @click=${() => this.openAgent(a.id, tab)}>${icon}${label}</button>`;
    return html`<section class="insp glass" aria-label=${`${a.name}: ${statusText(a)}`} data-card=${a.id}>
      <header>
        ${this.avatarChip(a)}
        <div><h2 title=${a.name}>${a.name}</h2>${this.statusLine(a)}</div>
        <button class="ib" aria-label="Close" @click=${() => this.closeCard(true)}>${icons.x}</button>
      </header>
      <p class="task ${task ? "" : "quiet"}">${task || (g === "idle" ? "Nothing running. Start a chat to give them something to do." : "No task description from this run yet.")}</p>
      ${pct === null ? nothing : html`<div class="prog" role="progressbar" aria-valuenow=${pct} aria-valuemin="0" aria-valuemax="100" aria-label="Progress"><span><b style="width:${pct}%"></b></span>${pct}%</div>`}
      ${room || time || tool
        ? html`<dl>
            ${room ? html`<dt>Room</dt><dd><button @click=${() => this.focusRoom(room.id)}>${room.name}</button></dd>` : nothing}
            ${time ? html`<dt>Running for</dt><dd>${time}</dd>` : nothing}
            ${tool ? html`<dt>Last tool</dt><dd title=${tool}>${tool}</dd>` : nothing}
          </dl>`
        : nothing}
      <div class="acts">
        ${act("chat", "Chat", icons.messageSquare, true)} ${act("call", "Call", icons.phone)} ${act("run", "Activity", icons.activity)} ${act("control", "Control", icons.sliders)}
      </div>
    </section>`;
  }

  private renderRooms() {
    if (this.pop !== "rooms") return nothing;
    const seats = this.seatRooms();
    const count = (id: string, g: "needs" | "busy") => this.agents.filter((a) => seats.get(a.id) === id && groupOf(a) === g).length;
    return html`<div class="pop rooms glass" role="group" aria-label="Go to a room">
      ${(this.layout?.rooms ?? []).map((r) => {
        const busy = count(r.id, "busy");
        const needs = count(r.id, "needs");
        return html`<button class="rm" data-room=${r.id} aria-pressed=${this.focusedRoom === r.id ? "true" : "false"} @click=${() => this.focusRoom(r.id)}><span>${r.name}</span>${needs ? html`<span class="ct" style="--c:${PHASE_CSS.approval}" title="Needs you">${needs}</span>` : nothing}${busy ? html`<span class="ct" style="--c:${PHASE_CSS.tool}" title="Working">${busy}</span>` : nothing}</button>`;
      })}
    </div>`;
  }

  private renderSettings() {
    if (this.pop !== "settings") return nothing;
    return html`<div class="pop settings glass" role="group" aria-label="View settings">
      ${this.wide ? nothing : html`<h3>Light</h3>${this.lightButtons("seg")}`}
      <h3>Detail</h3>
      <div class="seg" role="group" aria-label="Quality">
        ${(["auto", "high", "medium", "low"] as const).map((q) => html`<button aria-pressed=${this.quality === q ? "true" : "false"} @click=${() => this.setQuality(q)} data-quality=${q}>${q === "medium" ? "Medium" : q[0]!.toUpperCase() + q.slice(1)}</button>`)}
      </div>
      <button class="switch" role="switch" aria-checked=${this.labelsOn ? "true" : "false"} @click=${() => this.toggleLabels()}><span>Name labels</span><i></i></button>
      ${this.wide
        ? html`<h3>Keys</h3>
            <div class="keys">
              <span><kbd>/</kbd></span><span>Find an agent</span> <span><kbd>N</kbd></span><span>Next one who needs you</span> <span><kbd>H</kbd> <kbd>T</kbd></span><span>Whole office, from above</span> <span><kbd>R</kbd></span><span>Rooms</span> <span><kbd>Tab</kbd> <kbd>Enter</kbd></span><span>Step through people, open</span>
            </div>`
        : nothing}
      <div class="meta">${this.fps} fps, ${this.activeQuality} detail${this.layoutSource === "built-in" ? ", built-in layout" : ""}</div>
    </div>`;
  }

  private lightButtons(kind: "seg" | "icons") {
    const label = { day: "Day", sunset: "Sunset", night: "Night" };
    const pic = { day: editorIcons.sun, sunset: editorIcons.sunset, night: editorIcons.moon };
    return html`<div class=${kind === "seg" ? "seg" : "grp glass"} role="group" aria-label="Lighting">
      ${(["day", "sunset", "night"] as const).map((m) => html`<button class=${kind === "seg" ? "" : "ib"} aria-pressed=${this.lighting === m ? "true" : "false"} aria-label=${label[m]} title=${label[m]} @click=${() => this.setLighting(m)} data-light=${m}>${kind === "seg" ? label[m] : pic[m]}</button>`)}
    </div>`;
  }

  /** Tools for the piece picked in the 3D view (same commands as the designer panel). */
  private renderEditBar() {
    const act = (cmd: Parameters<OfficeEditor["act"]>[0], label: string, icon: unknown, off = false) =>
      html`<button class="ib" title=${label} aria-label=${label} data-edit=${cmd} ?disabled=${off} @click=${() => this.renderRoot.querySelector("office-editor")?.act(cmd)}>${icon}</button>`;
    const none = !this.piece.label;
    return html`<div class="editbar glass ${none ? "empty-pick" : ""}" role="toolbar" aria-label="Furniture">
      <span class="picked">${this.piece.label ?? "Pick a piece to edit"}</span>
      ${act("rotate-left", "Rotate left (Shift R)", editorIcons.rotateCcw, none)} ${act("rotate", "Rotate right (R)", editorIcons.rotateCw, none)} ${act("duplicate", "Duplicate (D)", icons.copy, none)} ${act("delete", "Delete", icons.trash, none)}
      <i class="sep"></i>
      ${act("undo", "Undo (Ctrl Z)", editorIcons.undo, !this.piece.canUndo)} ${act("redo", "Redo (Ctrl Shift Z)", editorIcons.redo, !this.piece.canRedo)}
    </div>`;
  }

  private renderDock() {
    const needs = teamCounts(this.agents).needs;
    return html`<nav class="dockbar glass" aria-label="Views">
      <button class="tool" data-mode="overview" aria-pressed=${this.mode === "overview" && !this.topDown ? "true" : "false"} title="Whole office (H)" @click=${() => this.setMode("overview")}>${icons.house}<span>Office</span></button>
      <button class="tool" data-mode="top" aria-pressed=${this.topDown ? "true" : "false"} title="From above (T)" @click=${() => this.toggleTop()}>${icons.layoutGrid}<span>Plan</span></button>
      <button class="tool" data-mode="rooms" aria-expanded=${this.pop === "rooms" ? "true" : "false"} title="Rooms (R)" @click=${() => (this.pop = this.pop === "rooms" ? null : "rooms")}>${editorIcons.door}<span>Rooms</span></button>
      <button class="tool needs" data-mode="needs" ?disabled=${!needs} title="Next one who needs you (N)" @click=${() => this.goNeedsYou()}>${icons.alert}<span>Needs you</span>${needs ? html`<em>${needs}</em>` : nothing}</button>
      <button class="tool" data-mode="walk" title="Walk around in first person" @click=${() => this.setMode("walk")}>${icons.person}<span>Walk</span></button>
    </nav>`;
  }

  private renderArcDetail() {
    const b = this.arcDetail;
    if (!b) return nothing;
    const name = (id: string) => this.agents.find((a) => a.id === id)?.name ?? (id === "__auditor" ? "Auditor" : id);
    const kind = b.kind === "assign" ? "Assignment" : b.kind === "report" ? "Report" : b.label;
    return html`<div class="side glass" role="dialog" aria-label="Message details" data-panel="message">
      <header><b>${kind}</b><button class="ib" @click=${() => (this.arcDetail = null)} aria-label="Close">${icons.x}</button></header>
      <div class="kv"><span>From</span><b>${name(b.from)}</b></div>
      <div class="kv"><span>To</span><b>${name(b.to)}</b></div>
      <div class="kv"><span>Time</span><b>${new Date(b.at).toLocaleTimeString()}</b></div>
      ${b.kind === "message" ? html`<div class="kv"><span>Channel</span><b>${b.via}</b></div>` : nothing}
      ${b.kind === "report" && b.verdict ? html`<div class="kv"><span>Verdict</span><b style="color:${VERDICT_CSS[b.verdict]}">${VERDICT_TEXT[b.verdict]}</b></div>` : nothing}
      <p class="msg">${b.text}</p>
    </div>`;
  }

  private renderAuditPanel() {
    if (!this.auditOpen) return nothing;
    const rows = this.reviewRows;
    return html`<div class="side glass" role="dialog" aria-label="Auditor room — runs under review" data-panel="audit">
      <header><b>Runs under review</b><button class="ib" @click=${() => (this.auditOpen = false)} aria-label="Close">${icons.x}</button></header>
      <p class="note">Finished work is checked here before it counts as done.</p>
      ${rows.length
        ? rows.map(
            (r) => html`<div class="rv">
              <span class="rvl">${r.label}<small>${r.agent ?? ""} · ${formatElapsed(Date.now() - r.since) || "now"}</small></span>
              <span class="st" style="--ph:${r.verdict ? VERDICT_CSS[r.verdict] : PHASE_CSS.audit}">${r.verdict ? VERDICT_TEXT[r.verdict] : r.stage === "to-audit" ? "Arriving" : "Reviewing"}</span>
            </div>`,
          )
        : html`<div class="empty">Nothing under review right now.</div>`}
    </div>`;
  }

  private agentRow(id: string): AgentRowLike | null {
    const src = this.agentsList?.agents?.length ? this.agentsList : this.fetchedAgents;
    return src?.agents?.find((r) => r.id === id) ?? null;
  }

  private renderControl() {
    const id = this.selected;
    if (!id) return nothing;
    return html`<div class="dim" @click=${() => this.closeAgent()} aria-hidden="true"></div>
      <office-agent-control
        ?mobile=${this.mobile || this.clientWidth <= 720}
        .client=${this.client as never}
        .agent=${this.agentFor(id)}
        .agentId=${id}
        .tab=${this.controlTab}
        .rooms=${(this.layout?.rooms ?? []).filter((r) => r.kind !== "garden").map((r) => ({ id: r.id, name: r.name }))}
        .agentRow=${this.agentRow(id)}
        role="dialog"
        aria-modal="true"
        aria-label="Agent control"
        @control-close=${() => this.closeAgent()}
        @control-tab=${this.onControlTab}
        @control-follow=${() => this.scene?.followAgent(id)}
        @control-assign-room=${(e: CustomEvent<{ agentId: string; roomId: string }>) => void this.assignRoom(e.detail.agentId, e.detail.roomId)}
        @control-open-designer=${() => {
          this.closeAgent();
          this.toggleEditor(true);
        }}
      ></office-agent-control>`;
  }

  override render() {
    const walk = this.mode === "walk";
    const target = walk && !this.selected ? this.agentFor(this.hovered) : undefined;
    const plain = !walk && !this.editing && !this.failed;
    return html`
      <div class="stage"></div>
      ${this.failed ? html`<div class="hello glass" role="alert"><span class="mark">${icons.alert}</span><h2>${this.failed}</h2><p>Turn on graphics acceleration in this browser, or use the 2D map.</p></div>` : nothing}
      ${walk && this.walkPhase === "look" ? html`<div class="walk-hint ${this.hovered ? "on" : ""}" data-crosshair></div>` : nothing}
      ${target ? html`<div class="walk-target glass" data-testid="walk-target"><b>${target.name}</b> ${this.statusLine(target)} ${this.mobile ? nothing : html`<kbd>E</kbd>`}</div>` : nothing}
      ${plain ? this.renderTeam() : nothing}
      ${this.failed
        ? nothing
        : html`<div class="top">
            ${this.wide ? this.lightButtons("icons") : nothing}
            <div class="grp glass">
              ${walk ? nothing : html`<button class="design" aria-pressed=${this.editing ? "true" : "false"} aria-label="Design the office" ?disabled=${!this.client} title="Design the office: presets, rooms, furniture, people, scene" @click=${() => this.toggleEditor()} data-mode="edit">${icons.penLine}<span>Design</span></button>`}
              <button class="ib" aria-expanded=${this.pop === "settings" ? "true" : "false"} aria-label="View settings" title="View settings (?)" data-mode="settings" @click=${() => (this.pop = this.pop === "settings" ? null : "settings")}>${icons.settings}</button>
            </div>
          </div>`}
      ${plain && !this.agents.length && this.settled
        ? html`<div class="hello glass" data-empty>
            <span class="mark">${icons.users}</span>
            <h2>The office is ready</h2>
            <p>${this.wide ? "Pin an agent in the sidebar or start a run" : "Pin an agent from the Agents page or start a run"}, and they take a desk here.</p>
            <button class="cta" ?disabled=${!this.client} @click=${() => this.toggleEditor(true)}>${icons.penLine}Design the office</button>
          </div>`
        : nothing}
      ${this.editing && this.editorLayout
        ? html`${this.renderEditBar()}
            <div class="dock">
              <button class="dock-x" aria-label="Close designer" title="Close designer" @click=${() => this.toggleEditor(false)}>${icons.x}</button>
              <office-editor
                .layout=${this.editorLayout}
                .rpc=${this.rpcPort}
                .availableAgents=${this.agents.map((a) => ({ id: a.id, name: a.name }))}
                @piece-change=${(e: CustomEvent<typeof this.piece>) => (this.piece = e.detail)}
                @layout-change=${this.onEditorChange}
                @layout-saved=${this.onEditorSaved}
              ></office-editor>
            </div>`
        : nothing}
      ${plain ? html`${this.renderDock()} ${this.renderRooms()} ${this.renderCard()}` : nothing} ${this.renderSettings()} ${this.renderControl()} ${this.renderArcDetail()} ${this.renderAuditPanel()}
      <office-voice-layer .scene=${this.sceneRef} .agents=${this.agents} .client=${this.client} ?mobile=${this.mobile} ?suspended=${this.editing || !!this.failed}></office-voice-layer>
      ${walk && this.mobile ? html`<div class="stick glass" @pointerdown=${this.onStick} @pointermove=${this.onStick} @pointerup=${this.onStick} @pointercancel=${this.onStick}><i></i></div>` : nothing}
      ${walk
        ? html`<div class="walkbar glass" role="note" data-walk-hint>
            ${this.mobile
              ? html`<span>Joystick moves, drag to look</span>`
              : html`<span>${this.walkPhase === "look" ? html`<kbd>Ctrl</kbd>free the mouse` : "Click the view to look around"}</span><span><kbd>WASD</kbd>move</span><span><kbd>Shift</kbd>run</span><span><kbd>E</kbd>talk</span>`}
            <button class="tool" @click=${() => this.setMode("overview")} data-mode="overview">${icons.x}<span>Leave</span></button>
          </div>`
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "office-3d-view": Office3DView;
  }
}
