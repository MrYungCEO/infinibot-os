/**
 * <office-agent-control> — the FULL agent control modal of the 3D Office.
 *
 * Desktop: a large right-docked glass modal (~66% of the view) so the office
 * stays visible, dimmed, with the camera framing the agent beside it.
 * Phone: a full-screen sheet.
 *
 * Built from the app's existing pieces, not copies:
 *   Chat      <office-contact-chat> (contact-chat.ts): the full 1:1 chat on the
 *             agent's stable contact session `agent:<id>:contact` — the same
 *             session as the sidebar agent contact — drawn by <ib-chat-thread>
 *             (Chat-page turns, markdown, tool cards, streaming, attachments,
 *             full history). Contractor runs (CLI coders) show the run's own
 *             transcript (sessions.transcript) with an operator composer
 *             (subagents.message) instead.
 *   Call      <mesh-agent-dock embedded tab=call> (chat-call-button / call-store).
 *   Docs      <mesh-agent-dock embedded tab=docs> (documents.* viewer/editor).
 *   Activity  subagents.detail / subagents.status / subagents.checkpoints, and
 *             "Open full run details" → the app's subagent-detail-modal.
 *   Control   runs: operator message, pause/resume, stop, respawn, checkpoint
 *             and approval decisions (approvals.resolve — same as the inbox),
 *             worktree / kanban links. Agents: brain/model, tools, schedules
 *             (agents.editor.get, cron.list), pin/unpin, assign room, open
 *             the full agent settings page.
 *   Settings  appearance → the CLI character editor when present, else the
 *             Office designer.
 *
 * Robust to the occupant leaving while open (run-state.ts): the last snapshot
 * stays, a "Run finished" banner shows the verdict, history remains readable.
 *
 * Emits (bubbles, composed): control-close, control-tab {tab}, control-follow,
 * control-assign-room {agentId, roomId}, control-open-designer {agentId}.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { icons } from "../../../icons";
import { toSanitizedMarkdownHtml } from "../../../markdown/render";
import { inferBasePathFromPathname, pathForTab } from "../../../navigation";
import { agentContacts } from "../../../chat/agent-contacts-store";
import { setAgentPinned } from "../../../components/mesh-world-3d/pinned-world";
import "../../../components/mesh-world-3d/agent-dock";
import "./contact-chat";
import { openAgentDetails, openAgentTask } from "../../agent-ops/mesh-agent-actions";
import type { MeshAgent } from "../../agent-ops/activity-map";
import { STATUS_LABEL, type AgentRowLike, type OfficeAgentData } from "../agent-binding";
import { ActionError, actionRequest, approvalsFor, rpcOutcome, type ControlAction, type ControlSubject } from "./actions";
import { elapsed, initialState, markRunEnded, nextState, verdictFromDetail, type ModalSubjectState } from "./run-state";
import { CONTROL_TABS, TAB_LABEL, dockTabFor, isTypingEvent, type AgentControlTab } from "./tabs";

type Client = { request: <T = unknown>(method: string, params?: unknown) => Promise<T> } | null;

const STATUS_CSS: Record<string, string> = { working: "#3ddc84", thinking: "#ffb547", idle: "#8fa6c4", waiting: "#b48bff", error: "#ff5a5a" };
const TAB_ICON: Record<AgentControlTab, unknown> = {
  chat: icons.messageSquare,
  call: icons.phone,
  docs: icons.fileText,
  run: icons.activity,
  control: icons.sliders,
  settings: icons.settings,
};

interface Section<T> {
  loading: boolean;
  error: string | null;
  data: T | null;
}
const empty = <T,>(): Section<T> => ({ loading: false, error: null, data: null });

interface Checkpoint {
  id: string;
  summary?: string;
  next?: string;
  pending?: boolean;
}
interface ApprovalRow {
  id: string;
  title: string;
  summary?: string;
  risk?: string;
  status?: string;
  requester?: { agentId?: string | null; sessionKey?: string | null; runId?: string | null; label?: string | null } | null;
}
type RunDetailRun = {
  workdir?: string;
  kanbanTaskId?: string;
  startedAt?: number;
  endedAt?: number;
  outcome?: { status?: string; error?: string };
  coderBackend?: string;
  filesTouchedSample?: string[];
  filesTouchedCount?: number;
  task?: string;
};
interface RunInfo {
  detail: { run?: RunDetailRun; task?: { id: string; title: string; href: string } } | null;
  updates: Array<{ message: string; status?: string; at?: number }>;
  checkpoints: Checkpoint[];
  pause: boolean;
  paused: boolean;
}
interface AgentConfig {
  model: string;
  department?: string;
  tools: string[];
  schedules: Array<{ id: string; name: string; schedule: string; enabled: boolean }>;
}
interface Turn {
  role: string;
  text: string;
}
type Note = { text: string; err?: boolean; retry?: () => void } | null;

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function modelText(m: unknown): string {
  if (typeof m === "string") return m;
  const o = m as { primary?: string } | null;
  return o && typeof o.primary === "string" ? o.primary : "";
}

function cronText(s: unknown): string {
  const o = s as { kind?: string; expr?: string; everyMs?: number; at?: string } | string | null;
  if (typeof o === "string") return o;
  if (!o) return "";
  if (o.expr) return o.expr;
  if (o.everyMs) return `every ${Math.round(o.everyMs / 60000)} min`;
  if (o.at) return `at ${o.at}`;
  return o.kind ?? "";
}

const inlineIcon = (i: unknown) => html`<span style="display:inline-flex;width:12px;height:12px;vertical-align:-2px">${i}</span>`;

@customElement("office-agent-control")
export class OfficeAgentControl extends LitElement {
  @property({ attribute: false }) client: Client = null;
  /** Live occupant (undefined once it left the office — the modal keeps its snapshot). */
  @property({ attribute: false }) agent: OfficeAgentData | undefined;
  @property() agentId = "";
  @property() tab: AgentControlTab = "chat";
  @property({ type: Boolean, reflect: true }) mobile = false;
  @property({ attribute: false }) rooms: Array<{ id: string; name: string }> = [];
  @property({ attribute: false }) agentRow: AgentRowLike | null = null;

  @state() private subj: ModalSubjectState | null = null;
  @state() private run: Section<RunInfo> = empty();
  @state() private approvals: Section<ApprovalRow[]> = empty();
  @state() private config: Section<AgentConfig> = empty();
  @state() private transcript: Section<Turn[]> = empty();
  @state() private note: Note = null;
  @state() private busy = new Set<string>();
  @state() private confirmStop = false;
  @state() private pinned = false;
  @state() private now = Date.now();

  private timer: ReturnType<typeof setInterval> | null = null;
  private unsubContacts: (() => void) | null = null;
  private opMessage = "";
  /** Run the gateway reported as ended (wins over a stale live model). */
  private endedRunId: string | null = null;
  private chatDraft = "";

  static override styles = css`
    :host {
      --gold: var(--g-primary, #d4af37);
      --line: color-mix(in srgb, var(--gold) 26%, transparent);
      --ink: #ece6d6;
      --dim: rgba(236, 230, 214, 0.6);
      position: absolute;
      z-index: 20;
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
      color: var(--ink);
      font-family: Inter, "Space Grotesk", system-ui, sans-serif;
      background:
        radial-gradient(120% 60% at 100% 0%, color-mix(in srgb, var(--gold) 9%, transparent), transparent 55%),
        color-mix(in srgb, #08080b 90%, transparent);
      border: 1px solid var(--line);
      backdrop-filter: blur(22px) saturate(150%);
      -webkit-backdrop-filter: blur(22px) saturate(150%);
      box-shadow: 0 30px 90px rgba(0, 0, 0, 0.6), inset 0 1px 0 rgba(255, 255, 255, 0.05);
      overflow: hidden;
      animation: rise 0.22s cubic-bezier(0.22, 1, 0.36, 1);
    }
    :host(:focus) {
      outline: none;
    }
    :host(:not([mobile])) {
      top: 14px;
      right: 14px;
      bottom: 14px;
      width: min(66%, 1120px, calc(100% - 28px));
      min-width: min(560px, calc(100% - 28px));
      border-radius: 18px;
    }
    :host([mobile]) {
      inset: 0;
      border-radius: 0;
      border: 0;
      padding-top: env(safe-area-inset-top, 0px);
      padding-bottom: env(safe-area-inset-bottom, 0px);
    }
    @keyframes rise {
      from {
        opacity: 0;
        transform: translateY(10px) scale(0.99);
      }
    }
    * {
      box-sizing: border-box;
    }
    button {
      all: unset;
      box-sizing: border-box;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      min-height: 36px;
      padding: 7px 12px;
      border-radius: 10px;
      font-size: 12.5px;
      font-weight: 600;
      color: var(--ink);
      white-space: nowrap;
      transition: background 0.15s, color 0.15s, border-color 0.15s;
    }
    button:hover,
    button:focus-visible {
      background: color-mix(in srgb, var(--gold) 15%, transparent);
      color: var(--gold);
    }
    button:focus-visible {
      outline: 2px solid color-mix(in srgb, var(--gold) 70%, transparent);
      outline-offset: 1px;
    }
    button:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }
    button svg {
      width: 16px;
      height: 16px;
      flex: none;
    }
    .ghost {
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(255, 255, 255, 0.03);
    }
    .primary {
      background: var(--gold);
      color: #0b0b0d;
    }
    .primary:hover,
    .primary:focus-visible {
      background: color-mix(in srgb, var(--gold) 85%, #fff);
      color: #0b0b0d;
    }
    .danger {
      border: 1px solid rgba(255, 90, 90, 0.45);
      color: #ff8a8a;
    }
    .danger:hover {
      background: rgba(255, 90, 90, 0.14);
      color: #ffb0b0;
    }
    @media (pointer: coarse) {
      button {
        min-height: 44px;
      }
    }
    header {
      display: flex;
      align-items: center;
      gap: 14px;
      padding: 16px 16px 12px 18px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    }
    .av {
      position: relative;
      width: 48px;
      height: 48px;
      flex: none;
      border-radius: 50%;
      display: grid;
      place-items: center;
      font-size: 17px;
      font-weight: 800;
      color: #fff;
      background-size: cover;
      background-position: center;
      box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.4), 0 0 0 3px color-mix(in srgb, var(--gold) 55%, transparent);
    }
    .av i {
      position: absolute;
      right: 0;
      bottom: 0;
      width: 13px;
      height: 13px;
      border-radius: 50%;
      border: 2px solid #0b0b0e;
      box-shadow: 0 0 8px currentColor;
      background: currentColor;
    }
    .who {
      min-width: 0;
      flex: 1;
    }
    h2 {
      margin: 0;
      font-size: 17px;
      font-weight: 750;
      letter-spacing: 0.01em;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sub {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 10px;
      align-items: center;
      margin-top: 4px;
      font-size: 12px;
      color: var(--dim);
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-weight: 700;
    }
    .pill::before {
      content: "";
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: currentColor;
      box-shadow: 0 0 8px currentColor;
    }
    .badge {
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--ink);
    }
    .badge.gold {
      border-color: var(--line);
      color: var(--gold);
    }
    .hbtns {
      display: flex;
      gap: 4px;
      align-self: flex-start;
    }
    nav {
      display: flex;
      gap: 2px;
      padding: 8px 12px;
      overflow-x: auto;
      scrollbar-width: none;
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    }
    nav button {
      color: var(--dim);
      padding: 8px 14px;
    }
    nav button[aria-selected="true"] {
      color: #0b0b0d;
      background: var(--gold);
    }
    .banner {
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 10px 14px 0;
      padding: 10px 12px;
      border-radius: 12px;
      font-size: 12.5px;
      border: 1px solid var(--line);
      background: color-mix(in srgb, var(--gold) 9%, transparent);
    }
    .banner svg {
      width: 16px;
      height: 16px;
      color: var(--gold);
      flex: none;
    }
    .banner b {
      color: var(--gold);
    }
    .body {
      position: relative;
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .pad {
      flex: 1;
      overflow: auto;
      padding: 16px 18px 22px;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 12px;
    }
    .card {
      padding: 14px;
      border-radius: 14px;
      background: rgba(255, 255, 255, 0.035);
      border: 1px solid rgba(255, 255, 255, 0.08);
      min-width: 0;
    }
    .card h3 {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 0 0 10px;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--dim);
    }
    .card h3 svg {
      width: 14px;
      height: 14px;
      color: var(--gold);
    }
    .task {
      font-size: 14px;
      line-height: 1.5;
    }
    dl {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 6px 14px;
      margin: 0;
      font-size: 12.5px;
    }
    dt {
      color: var(--dim);
    }
    dd {
      margin: 0;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .mono {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 11.5px;
    }
    .bar {
      height: 6px;
      border-radius: 4px;
      background: rgba(255, 255, 255, 0.08);
      overflow: hidden;
      margin: 10px 0 4px;
    }
    .bar i {
      display: block;
      height: 100%;
      background: linear-gradient(90deg, color-mix(in srgb, var(--gold) 70%, #000), var(--gold));
    }
    .feed {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 320px;
      overflow: auto;
    }
    .feed div {
      display: flex;
      gap: 10px;
      font-size: 12.5px;
      line-height: 1.4;
    }
    .feed small {
      margin-left: auto;
      color: var(--dim);
      flex: none;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
    .cp {
      padding: 10px;
      border-radius: 10px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      margin-bottom: 8px;
      font-size: 12.5px;
    }
    .cp.pending {
      border-color: var(--line);
      background: color-mix(in srgb, var(--gold) 6%, transparent);
    }
    textarea,
    select {
      width: 100%;
      padding: 10px 12px;
      border-radius: 11px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(0, 0, 0, 0.35);
      color: #fff;
      font: inherit;
      font-size: 13px;
      outline: none;
      resize: vertical;
    }
    textarea:focus,
    select:focus {
      border-color: var(--gold);
    }
    select option {
      background: #111;
    }
    .hint {
      font-size: 12.5px;
      color: var(--dim);
      line-height: 1.5;
    }
    .note {
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 10px 0 0;
      padding: 8px 12px;
      border-radius: 10px;
      font-size: 12.5px;
      background: rgba(61, 220, 132, 0.1);
      border: 1px solid rgba(61, 220, 132, 0.3);
    }
    .note.err,
    .err {
      background: rgba(255, 90, 90, 0.1);
      border: 1px solid rgba(255, 90, 90, 0.35);
      color: #ffb3b3;
    }
    .err {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 12px;
      border-radius: 10px;
      font-size: 12.5px;
    }
    .msgs {
      flex: 1;
      overflow: auto;
      padding: 14px 18px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .msg {
      max-width: 82%;
      padding: 9px 12px;
      border-radius: 14px;
      font-size: 13px;
      line-height: 1.5;
      overflow-wrap: anywhere;
      white-space: pre-wrap;
    }
    .msg.assistant {
      white-space: normal;
    }
    .msg.user {
      align-self: flex-end;
      background: color-mix(in srgb, var(--gold) 86%, #000);
      color: #0b0b0d;
    }
    .msg.assistant,
    .msg.tool,
    .msg.system {
      align-self: flex-start;
      background: rgba(255, 255, 255, 0.06);
    }
    .msg.tool {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 11.5px;
      color: var(--dim);
    }
    .msg p {
      margin: 0 0 6px;
    }
    .msg p:last-child {
      margin: 0;
    }
    .composer {
      display: flex;
      gap: 8px;
      padding: 12px 14px;
      border-top: 1px solid rgba(255, 255, 255, 0.07);
      align-items: flex-end;
    }
    .composer textarea {
      min-height: 44px;
      max-height: 160px;
    }
    mesh-agent-dock {
      flex: 1;
      min-height: 0;
    }
    .swatch {
      width: 56px;
      height: 56px;
      border-radius: 14px;
      border: 1px solid rgba(255, 255, 255, 0.15);
      flex: none;
    }
    @media (max-width: 720px) {
      header {
        padding: 12px 10px 10px 14px;
      }
      .pad {
        padding: 14px 12px 22px;
      }
      .grid {
        grid-template-columns: 1fr;
      }
      .msg {
        max-width: 92%;
      }
    }
  `;

  // ── lifecycle ─────────────────────────────────────────────────────────────

  override connectedCallback(): void {
    super.connectedCallback();
    if (!this.hasAttribute("tabindex")) this.tabIndex = -1;
    this.addEventListener("keydown", this.onKey);
    // Typing in the modal must never reach the app's / the 3D view's global hotkeys.
    this.addEventListener("keyup", this.stopTyping);
    this.addEventListener("keypress", this.stopTyping);
    this.timer = setInterval(() => this.tickPoll(), 3500);
    this.unsubContacts = agentContacts.subscribe((s) => {
      const id = this.contactAgentId();
      this.pinned = !!id && s.contacts.some((c) => c.agentId === id);
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.removeEventListener("keydown", this.onKey);
    this.removeEventListener("keyup", this.stopTyping);
    this.removeEventListener("keypress", this.stopTyping);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unsubContacts?.();
    this.unsubContacts = null;
  }

  override willUpdate(changed: PropertyValues): void {
    const now = Date.now();
    if (changed.has("agentId")) {
      this.subj = this.agent ? initialState(this.agent, now) : null;
      this.run = empty();
      this.approvals = empty();
      this.config = empty();
      this.transcript = empty();
      this.note = null;
      this.confirmStop = false;
      this.opMessage = "";
      this.endedRunId = null;
      const id = this.contactAgentId();
      this.pinned = !!id && agentContacts.state.contacts.some((c) => c.agentId === id);
    } else if (changed.has("agent")) {
      if (!this.subj && this.agent) this.subj = initialState(this.agent, now);
      else if (this.subj) {
        const prev = this.subj.presence;
        this.subj = nextState(this.subj, this.agent, now, this.endedRunId);
        if (prev === "live" && this.subj.presence !== "live") void this.loadRun(true);
      }
    }
  }

  override updated(changed: PropertyValues): void {
    if (changed.has("agentId") || changed.has("tab")) this.loadForTab();
  }

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.stopPropagation();
      e.preventDefault();
      this.emit("control-close");
      return;
    }
    this.stopTyping(e);
  };

  private stopTyping = (e: KeyboardEvent): void => {
    if (isTypingEvent(e)) e.stopPropagation();
  };

  private emit(name: string, detail: unknown = {}): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  // ── subject ───────────────────────────────────────────────────────────────

  private get snap(): OfficeAgentData | null {
    return this.agent ?? this.subj?.snapshot ?? null;
  }

  /** The configured agent behind this occupant (contractors: the run's agentId). */
  private contactAgentId(): string {
    const a = this.agent ?? this.subj?.snapshot;
    if (!a) return this.agentId;
    return a.contractor ? str(a.run?.agentId) || "main" : a.id;
  }

  private subject(): ControlSubject {
    const a = this.snap;
    const run = a?.run;
    return {
      agentId: this.contactAgentId(),
      sessionKey: a?.sessionKey ?? "",
      runId: str(run?.runId) || undefined,
      childSessionKey: run ? str(run.sessionKey) || undefined : undefined,
    };
  }

  private get runId(): string {
    return str(this.snap?.run?.runId);
  }

  private get isContractorRun(): boolean {
    return !!this.snap?.contractor && !!this.snap?.run;
  }

  // ── data ──────────────────────────────────────────────────────────────────

  private loadForTab(): void {
    if (this.tab === "run" || this.tab === "control") void this.loadRun();
    if (this.tab === "control") {
      void this.loadApprovals();
      if (!this.snap?.contractor) void this.loadConfig();
    }
    if (this.tab === "chat" && this.isContractorRun) void this.loadTranscript();
  }

  private tickPoll(): void {
    this.now = Date.now();
    if (!this.isConnected || document.hidden) return;
    const live = this.subj?.presence === "live";
    if ((this.tab === "run" || this.tab === "control") && live) void this.loadRun(false, true);
    if (this.tab === "control" && live) void this.loadApprovals(true);
    if (this.tab === "chat" && this.isContractorRun) void this.loadTranscript(true);
  }

  private async req<T>(method: string, params: unknown): Promise<T> {
    if (!this.client) throw new Error("Not connected to the gateway");
    return await this.client.request<T>(method, params);
  }

  private async loadRun(force = false, quiet = false): Promise<void> {
    const runId = this.runId;
    if (!runId || !this.client) return;
    if (this.run.loading && !force) return;
    if (!quiet) this.run = { ...this.run, loading: true, error: null };
    try {
      const [detail, status, cps, caps] = await Promise.all([
        this.req<RunInfo["detail"]>("subagents.detail", { runId }).catch(() => null),
        this.req<{ subagent?: { updates?: Array<{ message?: string; status?: string; at?: number; ts?: number }> } }>("subagents.status", { runId }).catch(() => null),
        this.req<{ checkpoints?: Checkpoint[] }>("subagents.checkpoints", { runId }).catch(() => null),
        this.req<{ ok?: boolean; supports?: { pause?: boolean }; paused?: boolean }>("sessions.capabilities", { runId }).catch(() => null),
      ]);
      if (runId !== this.runId) return;
      if (!detail && !status && !cps) throw new Error("The gateway didn't answer for this run");
      const updates = (status?.subagent?.updates ?? [])
        .filter((u) => u && typeof u.message === "string" && u.message.trim())
        .map((u) => ({ message: u.message!.trim(), status: u.status, at: u.at ?? u.ts }))
        .slice(-40)
        .reverse();
      this.run = {
        loading: false,
        error: null,
        data: { detail, updates, checkpoints: cps?.checkpoints ?? [], pause: !!caps?.supports?.pause, paused: !!caps?.paused },
      };
      if (detail?.run?.endedAt && this.subj) {
        // Gateway says the run is over: show "Run finished" even if the office model lags.
        this.endedRunId = runId;
        this.subj = markRunEnded(this.subj, verdictFromDetail(detail));
      } else if (this.subj && this.subj.presence !== "live") {
        const v = verdictFromDetail(detail);
        if (v && v !== this.subj.verdict) this.subj = { ...this.subj, verdict: v };
      }
    } catch (err) {
      this.run = { ...this.run, loading: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async loadApprovals(quiet = false): Promise<void> {
    if (!this.client) return;
    if (!quiet) this.approvals = { ...this.approvals, loading: true, error: null };
    try {
      const res = await this.req<{ approvals?: ApprovalRow[] }>("approvals.list", { status: "pending", limit: 100 });
      this.approvals = { loading: false, error: null, data: approvalsFor(this.subject(), res?.approvals ?? []) };
    } catch (err) {
      if (!quiet || !this.approvals.data) this.approvals = { ...this.approvals, loading: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async loadConfig(): Promise<void> {
    const id = this.contactAgentId();
    if (!this.client || !id) return;
    this.config = { ...this.config, loading: true, error: null };
    try {
      const [ed, cron] = await Promise.all([
        this.req<{ agent?: { model?: unknown; department?: string }; preview?: { tools?: string[] } }>("agents.editor.get", { id }),
        this.req<{ jobs?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>>("cron.list", { includeDisabled: true }).catch(() => ({ jobs: [] })),
      ]);
      const jobs = Array.isArray(cron) ? cron : (cron?.jobs ?? []);
      this.config = {
        loading: false,
        error: null,
        data: {
          model: modelText(ed?.agent?.model) || "Default brain",
          department: ed?.agent?.department,
          tools: Array.isArray(ed?.preview?.tools) ? ed!.preview!.tools! : [],
          schedules: jobs
            .filter((j) => str(j.agentId) === id)
            .map((j) => ({ id: str(j.id), name: str(j.name) || str(j.id), schedule: cronText(j.schedule), enabled: j.enabled !== false })),
        },
      };
    } catch (err) {
      this.config = { ...this.config, loading: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async loadTranscript(quiet = false): Promise<void> {
    const runId = this.runId;
    if (!this.client || !runId) return;
    if (!quiet) this.transcript = { ...this.transcript, loading: true, error: null };
    try {
      const res = await this.req<{ ok?: boolean; turns?: Turn[]; error?: string }>("sessions.transcript", {
        runId,
        ...(this.snap?.run?.sessionKey ? { sessionKey: this.snap.run.sessionKey } : {}),
        limit: 80,
        maxChars: 4000,
      });
      if (res?.ok === false && !res.turns) throw new Error(res.error || "Transcript unavailable");
      const turns = (res?.turns ?? []).filter((t) => t && typeof t.text === "string" && t.text.trim());
      const prev = this.transcript.data;
      const changed = !prev || prev.length !== turns.length || prev[prev.length - 1]?.text !== turns[turns.length - 1]?.text;
      // Keep locally-echoed operator lines until the transcript catches up.
      this.transcript = { loading: false, error: null, data: turns.length || !prev ? turns : prev };
      if (changed) this.scrollMsgs();
    } catch (err) {
      // Reconnect-safe: keep the history we have; show the error inline with Retry.
      this.transcript = { ...this.transcript, loading: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private scrollMsgs(): void {
    void this.updateComplete.then(() => {
      const box = this.renderRoot.querySelector(".msgs");
      if (box) box.scrollTop = box.scrollHeight;
    });
  }

  // ── actions ───────────────────────────────────────────────────────────────

  private async act(key: string, action: ControlAction, okText: string, after?: () => void): Promise<boolean> {
    if (this.busy.has(key)) return false;
    let call;
    try {
      call = actionRequest(this.subject(), action);
    } catch (err) {
      this.note = { text: err instanceof ActionError ? err.message : String(err), err: true };
      return false;
    }
    this.busy = new Set([...this.busy, key]);
    this.note = null;
    try {
      const res = await this.req(call.method, call.params);
      const out = rpcOutcome(res);
      if (!out.ok) {
        this.note = { text: `${out.error}${out.status ? ` (${out.status})` : ""}`, err: true, retry: () => void this.act(key, action, okText, after) };
        return false;
      }
      this.note = { text: out.status ? `${okText} · ${out.status}` : okText };
      after?.();
      return true;
    } catch (err) {
      this.note = { text: err instanceof Error ? err.message : String(err), err: true, retry: () => void this.act(key, action, okText, after) };
      return false;
    } finally {
      const next = new Set(this.busy);
      next.delete(key);
      this.busy = next;
    }
  }

  private async sendOperator(): Promise<void> {
    const text = this.opMessage.trim();
    if (!text) return;
    const ok = await this.act("op", { kind: "operator-message", text }, "Operator message delivered to the run's inbox", () => void this.loadRun(true, true));
    if (ok) {
      this.opMessage = "";
      const ta = this.renderRoot.querySelector<HTMLTextAreaElement>("textarea[data-op]");
      if (ta) ta.value = "";
    }
  }

  private async sendRunChat(): Promise<void> {
    const text = this.chatDraft.trim();
    if (!text) return;
    const ok = await this.act("chat", { kind: "operator-message", text }, "Sent to the run", () => void this.loadTranscript(true));
    if (ok) {
      this.chatDraft = "";
      const ta = this.renderRoot.querySelector<HTMLTextAreaElement>("textarea[data-runchat]");
      if (ta) ta.value = "";
      this.transcript = { ...this.transcript, data: [...(this.transcript.data ?? []), { role: "user", text }] };
      this.scrollMsgs();
    }
  }

  private async stop(): Promise<void> {
    if (!this.confirmStop) {
      this.confirmStop = true;
      setTimeout(() => (this.confirmStop = false), 5000);
      return;
    }
    this.confirmStop = false;
    await this.act("stop", { kind: "stop" }, "Stop requested", () => void this.loadRun(true, true));
  }

  private async togglePin(): Promise<void> {
    const id = this.contactAgentId();
    if (!id) return;
    const pin = !this.pinned;
    this.busy = new Set([...this.busy, "pin"]);
    try {
      agentContacts.attach(this.client as never);
      await setAgentPinned(agentContacts, id, pin);
      this.pinned = pin;
      this.note = { text: pin ? "Pinned — it's in your sidebar Agents" : "Unpinned" };
    } catch (err) {
      this.note = { text: err instanceof Error ? err.message : String(err), err: true, retry: () => void this.togglePin() };
    } finally {
      const next = new Set(this.busy);
      next.delete("pin");
      this.busy = next;
    }
  }

  private navigate(tab: string, query = ""): void {
    try {
      const base = inferBasePathFromPathname(window.location.pathname);
      window.history.pushState({}, "", `${pathForTab(tab as never, base)}${query}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    } catch {
      /* best effort */
    }
    this.emit("control-close");
  }

  private openRunDetails(): void {
    const runId = this.runId;
    if (!runId) return;
    window.dispatchEvent(new CustomEvent("infinibot:subagent-open-detail", { detail: { runId, sessionKey: this.snap?.run?.sessionKey } }));
  }

  private editCharacter(): void {
    const a = this.snap;
    if (!a) return;
    const run = a.run;
    // Same event the CLI character editor bus uses (mesh-character-edit).
    window.dispatchEvent(
      new CustomEvent("mesh-character-edit", {
        detail: { sessionKey: a.sessionKey, agentId: this.contactAgentId(), label: a.name, runId: str(run?.runId) || undefined, coderBackend: str(run?.coderBackend) || null, pinned: !a.contractor },
      }),
    );
  }

  private setTab(t: AgentControlTab): void {
    if (t === this.tab) return;
    this.tab = t;
    this.note = null;
    this.emit("control-tab", { tab: t });
  }

  // ── render ────────────────────────────────────────────────────────────────

  private initials(name: string): string {
    return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
  }

  override render() {
    const a = this.snap;
    if (!a) {
      return html`<header><div class="who"><h2>Agent</h2><div class="sub">This agent isn't in the office right now.</div></div>
        <div class="hbtns"><button aria-label="Close" data-testid="ctl-close" @click=${() => this.emit("control-close")}>${icons.x}</button></div></header>`;
    }
    const st = this.subj;
    const presence = st?.presence ?? "live";
    const run = a.run;
    const started = Number(run?.startedAt ?? 0) || undefined;
    const node = str(run?.nodeId);
    const role = a.contractor ? `Contractor${str(run?.coderBackend) ? ` · ${str(run?.coderBackend)}` : ""}` : a.isDefault ? "Main agent" : "Team agent";
    const statusLabel = presence === "finished" ? "Run finished" : presence === "gone" ? "Left the office" : STATUS_LABEL[a.status];
    const tone = presence === "live" ? STATUS_CSS[a.status] : "#8fa6c4";
    const img = a.skin.imageUrl;
    return html`
      <header>
        <span class="av" style="background-color:${a.skin.bodyColor};${img ? `background-image:url('${img.replace(/'/g, "%27")}')` : ""}">
          ${img ? nothing : a.emoji || this.initials(a.name)}<i style="color:${tone}"></i>
        </span>
        <div class="who">
          <h2 data-testid="ctl-name">${a.name}</h2>
          <div class="sub">
            <span class="pill" style="color:${tone}" data-testid="ctl-status">${statusLabel}</span>
            <span>${role}</span>
            ${started ? html`<span title="Elapsed" data-testid="ctl-elapsed">${inlineIcon(icons.clock)} ${elapsed(started, this.now)}</span>` : nothing}
            ${node && node !== "local" ? html`<span class="badge gold" title="Runs on node ${node}">${node}</span>` : html`<span class="badge" title="Runs on this machine">local</span>`}
            ${this.pinned ? html`<span class="badge gold">Pinned</span>` : nothing}
          </div>
        </div>
        <div class="hbtns">
          ${presence === "live" && !this.mobile ? html`<button class="ghost" title="Follow with the camera" @click=${() => this.emit("control-follow")}>${icons.target}<span>Follow</span></button>` : nothing}
          <button title="Close (Esc)" aria-label="Close agent control" data-testid="ctl-close" @click=${() => this.emit("control-close")}>${icons.x}</button>
        </div>
      </header>
      <nav role="tablist" aria-label="Agent control">
        ${CONTROL_TABS.map(
          (t) => html`<button role="tab" data-tab=${t} aria-selected=${this.tab === t ? "true" : "false"} @click=${() => this.setTab(t)}>${TAB_ICON[t]}<span>${TAB_LABEL[t]}</span></button>`,
        )}
      </nav>
      ${presence !== "live"
        ? html`<div class="banner" role="status" data-testid="ctl-finished">${icons.checkCircle}<span>${presence === "finished"
            ? html`This run has finished${st?.verdict ? html` — <b>${st.verdict}</b>` : ""}. History stays below.`
            : html`${a.name} left the office (unpinned or offline). Its chat and docs are still here.`}</span></div>`
        : nothing}
      <div class="body" role="tabpanel" data-testid="ctl-panel-${this.tab}">${this.renderTab(a)}</div>
    `;
  }

  private renderTab(a: OfficeAgentData) {
    const dockTab = dockTabFor(this.tab);
    if (dockTab === "chat" && this.isContractorRun) return this.renderRunChat(a);
    if (dockTab === "chat") {
      // Full 1:1 chat on the agent's stable contact session — same session + Chat-page turns as the sidebar contact.
      return html`<office-contact-chat .client=${this.client as never} .agentId=${this.contactAgentId()} .agentName=${a.name} data-testid="ctl-contact-chat"></office-contact-chat>`;
    }
    if (dockTab) {
      const id = this.contactAgentId();
      return html`<mesh-agent-dock
        embedded
        ?mobile=${this.mobile}
        .client=${this.client as never}
        .agentId=${id}
        .sessionKey=${`agent:${id}:contact`}
        .name=${a.contractor ? id : a.name}
        .tab=${dockTab}
        data-testid="ctl-dock-${dockTab}"
      ></mesh-agent-dock>`;
    }
    if (this.tab === "run") return this.renderRun(a);
    if (this.tab === "control") return this.renderControl(a);
    return this.renderSettings(a);
  }

  private renderNote() {
    const n = this.note;
    if (!n) return nothing;
    return html`<div class="note ${n.err ? "err" : ""}" role="status" data-testid="ctl-note">
      <span style="flex:1">${n.text}</span>${n.retry ? html`<button class="ghost" @click=${() => n.retry?.()}>${icons.refresh}Retry</button>` : nothing}
    </div>`;
  }

  private renderErr(msg: string, retry: () => void) {
    return html`<div class="err" role="alert"><span style="flex:1">${msg}</span><button class="ghost" data-testid="ctl-retry" @click=${retry}>${icons.refresh}Retry</button></div>`;
  }

  private renderRunChat(a: OfficeAgentData) {
    const t = this.transcript;
    const turns = t.data ?? [];
    const live = this.subj?.presence === "live";
    return html`
      <div class="msgs" data-testid="ctl-run-chat">
        ${t.loading && !turns.length ? html`<div class="hint">Loading the run's conversation…</div>` : nothing}
        ${!t.loading && !turns.length && !t.error ? html`<div class="hint">No transcript yet. Messages you send land in the run's inbox and are read at its next tool step.</div>` : nothing}
        ${turns.map(
          (m) => html`<div class="msg ${m.role === "user" || m.role === "assistant" || m.role === "tool" ? m.role : "system"}">${m.role === "assistant"
            ? unsafeHTML(toSanitizedMarkdownHtml(m.text.length > 4000 ? `${m.text.slice(0, 4000)}…` : m.text))
            : m.text.length > 1500
              ? `${m.text.slice(0, 1500)}…`
              : m.text}</div>`,
        )}
        ${t.error ? this.renderErr(turns.length ? `Reconnecting — ${t.error}` : t.error, () => void this.loadTranscript()) : nothing}
      </div>
      <div style="padding:0 14px">${this.renderNote()}</div>
      <form
        class="composer"
        @submit=${(e: Event) => {
          e.preventDefault();
          void this.sendRunChat();
        }}
      >
        <textarea
          data-ib-composer="office-run-chat"
          data-runchat
          rows="2"
          ?disabled=${!live}
          placeholder=${live ? `Message ${a.name} (operator message, read at its next tool step)` : "This run has finished"}
          aria-label=${`Message ${a.name}`}
          @input=${(e: InputEvent) => (this.chatDraft = (e.target as HTMLTextAreaElement).value)}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              void this.sendRunChat();
            }
          }}
        ></textarea>
        <button class="primary" type="submit" data-testid="ctl-run-send" ?disabled=${!live || this.busy.has("chat")}>${icons.send}Send</button>
      </form>
    `;
  }

  private meshAgent(a: OfficeAgentData): MeshAgent {
    if (a.run) return a.run as unknown as MeshAgent;
    return { sessionKey: a.sessionKey, agentId: a.id, label: a.name, nodeId: "local", status: "idle", progress: 0 };
  }

  private renderRun(a: OfficeAgentData) {
    const run = a.run;
    if (!run || !this.runId) {
      return html`<div class="pad" data-testid="ctl-run"><div class="grid">
        <div class="card"><h3>${icons.activity}Now</h3>
          <div class="task">${a.task ?? (a.status === "idle" ? `${a.name} is free — message or call it.` : "Working…")}</div>
          ${a.tool ? html`<p class="hint mono" style="margin:10px 0 0">${a.tool}</p>` : nothing}
          <div class="row" style="margin-top:12px">
            <button class="ghost" @click=${() => openAgentDetails(this.meshAgent(a))}>${icons.externalLink}Agent focus</button>
            <button class="ghost" @click=${() => this.setTab("chat")}>${icons.send}Give it a task</button>
          </div>
        </div>
        <div class="card"><h3>${icons.clock}Session</h3><dl><dt>Session</dt><dd class="mono">${a.sessionKey}</dd><dt>Agent</dt><dd>${a.id}</dd></dl></div>
      </div></div>`;
    }
    const r = this.run;
    const d = r.data;
    const det = d?.detail?.run;
    const progress = typeof run.progress === "number" && run.progress > 0 ? Math.min(100, run.progress <= 1 ? run.progress * 100 : run.progress) : null;
    return html`<div class="pad" data-testid="ctl-run">
      ${r.error && !d ? this.renderErr(r.error, () => void this.loadRun(true)) : nothing}
      <div class="grid">
        <div class="card"><h3>${icons.activity}Current task</h3>
          <div class="task">${a.task || str(det?.task) || str(run.currentTask) || "No task reported"}</div>
          ${progress !== null ? html`<div class="bar" aria-label="Progress ${Math.round(progress)}%"><i style="width:${Math.round(progress)}%"></i></div><div class="hint">${Math.round(progress)}% complete</div>` : nothing}
          ${a.tool ? html`<p class="hint mono" style="margin:10px 0 0">${inlineIcon(icons.wrench)} ${a.tool}</p>` : nothing}
          <div class="row" style="margin-top:12px">
            <button class="primary" data-testid="ctl-open-run" @click=${() => this.openRunDetails()}>${icons.externalLink}Open full run details</button>
            <button class="ghost" @click=${() => openAgentDetails(this.meshAgent(a))}>${icons.eye}Agent focus</button>
          </div>
        </div>
        <div class="card"><h3>${icons.clock}Run</h3>
          <dl>
            <dt>Run</dt><dd class="mono">${this.runId}</dd>
            <dt>Status</dt><dd>${str(det?.outcome?.status) || str(run.status) || "running"}${this.subj?.verdict ? html` · <b style="color:var(--gold)">${this.subj.verdict}</b>` : nothing}</dd>
            <dt>Elapsed</dt><dd>${elapsed(Number(det?.startedAt ?? run.startedAt) || undefined, det?.endedAt ? Number(det.endedAt) : this.now)}</dd>
            ${str(det?.coderBackend) ? html`<dt>Backend</dt><dd>${str(det?.coderBackend)}</dd>` : nothing}
            ${str(det?.workdir) ? html`<dt>Worktree</dt><dd class="mono">${str(det?.workdir)}</dd>` : nothing}
            ${d?.detail?.task ? html`<dt>Kanban</dt><dd>${d.detail.task.title}</dd>` : nothing}
            ${det?.filesTouchedCount ? html`<dt>Files</dt><dd>${det.filesTouchedCount} touched</dd>` : nothing}
          </dl>
        </div>
        <div class="card" style="grid-column:1/-1"><h3>${icons.checkCircle}Checkpoints</h3>
          ${d?.checkpoints.length
            ? d.checkpoints.slice(-8).reverse().map((c) => html`<div class="cp ${c.pending ? "pending" : ""}"><b>${c.pending ? "Waiting for you · " : ""}</b>${c.summary || c.id}${c.next ? html`<div class="hint">Next: ${c.next}</div>` : nothing}</div>`)
            : html`<div class="hint">${r.loading ? "Loading…" : "No checkpoints reported yet."}</div>`}
        </div>
        <div class="card" style="grid-column:1/-1"><h3>${icons.scrollText}Progress log</h3>
          <div class="feed" data-testid="ctl-feed">
            ${d?.updates.length
              ? d.updates.map((u) => html`<div><span>${u.message}</span>${u.at ? html`<small>${elapsed(u.at, this.now)} ago</small>` : nothing}</div>`)
              : html`<div class="hint">${r.loading ? "Loading…" : "No progress updates yet."}</div>`}
          </div>
          ${r.error && d ? html`<div style="margin-top:8px">${this.renderErr(`Live updates paused — ${r.error}`, () => void this.loadRun(true))}</div>` : nothing}
        </div>
      </div>
    </div>`;
  }

  private renderControl(a: OfficeAgentData) {
    const hasRun = !!this.runId;
    const live = this.subj?.presence === "live";
    const d = this.run.data;
    const pendingCps = (d?.checkpoints ?? []).filter((c) => c.pending);
    const approvals = this.approvals.data ?? [];
    const det = d?.detail?.run;
    const kanbanId = str((a.run as Record<string, unknown> | undefined)?.kanbanTaskId) || str(det?.kanbanTaskId) || d?.detail?.task?.id || "";
    return html`<div class="pad" data-testid="ctl-control">
      ${this.renderNote()}
      <div class="grid" style="margin-top:${this.note ? "12px" : "0"}">
        ${hasRun
          ? html`<div class="card" style="grid-column:1/-1"><h3>${icons.send}Operator message</h3>
              <textarea
                data-ib-composer="office-operator"
                data-op
                rows="3"
                ?disabled=${!live}
                placeholder=${live ? "Tell the run something. It reads this at its next tool step (subagent_message)." : "This run has finished. Respawn it to continue."}
                @input=${(e: InputEvent) => (this.opMessage = (e.target as HTMLTextAreaElement).value)}
                @keydown=${(e: KeyboardEvent) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void this.sendOperator();
                  }
                }}
              ></textarea>
              <div class="row" style="margin-top:10px">
                <button class="primary" data-testid="ctl-op-send" ?disabled=${!live || this.busy.has("op")} @click=${() => void this.sendOperator()}>${icons.send}${this.busy.has("op") ? "Sending…" : "Send to run"}</button>
                <span class="hint">Ctrl/Cmd+Enter</span>
              </div>
            </div>
            <div class="card"><h3>${icons.zap}Run controls</h3>
              <div class="row">
                ${d?.pause
                  ? d.paused
                    ? html`<button class="ghost" data-testid="ctl-resume" ?disabled=${!live || this.busy.has("resume")} @click=${() => void this.act("resume", { kind: "resume" }, "Resumed", () => void this.loadRun(true, true))}>${icons.play}Resume</button>`
                    : html`<button class="ghost" data-testid="ctl-pause" ?disabled=${!live || this.busy.has("pause")} @click=${() => void this.act("pause", { kind: "pause" }, "Paused", () => void this.loadRun(true, true))}>${icons.pause}Pause</button>`
                  : html`<button class="ghost" disabled title="This run's backend can't pause. Stop or message it instead.">${icons.pause}Pause</button>`}
                <button class="danger" data-testid="ctl-stop" ?disabled=${!live || this.busy.has("stop")} @click=${() => void this.stop()}>${icons.stop}${this.confirmStop ? "Confirm stop" : "Stop / kill"}</button>
                <button class="ghost" data-testid="ctl-respawn" ?disabled=${live || this.busy.has("respawn")} title=${live ? "Respawn is for finished or failed runs" : "Re-run with the same task and context"} @click=${() => void this.act("respawn", { kind: "respawn" }, "Respawned. A new run is starting.")}>${icons.refresh}Respawn</button>
              </div>
              <p class="hint" style="margin:10px 0 0">Stop ends the run and kills its process. Respawn starts a fresh run from the same brief.</p>
            </div>
            <div class="card"><h3>${icons.link}Work</h3>
              <dl>
                <dt>Worktree</dt><dd class="mono">${str(det?.workdir) || "—"}</dd>
                ${det?.filesTouchedSample?.length ? html`<dt>Changed</dt><dd class="mono">${det.filesTouchedSample.slice(0, 4).join(", ")}${(det.filesTouchedCount ?? 0) > 4 ? ` +${(det.filesTouchedCount ?? 0) - 4}` : ""}</dd>` : nothing}
              </dl>
              <div class="row" style="margin-top:10px">
                ${str(det?.workdir) ? html`<button class="ghost" @click=${() => void navigator.clipboard?.writeText(str(det?.workdir)).then(() => (this.note = { text: "Worktree path copied" }))}>${icons.copy}Copy path</button>` : nothing}
                <button class="ghost" @click=${() => this.openRunDetails()}>${icons.externalLink}Branch &amp; commits</button>
                ${kanbanId
                  ? html`<button
                      class="ghost"
                      data-testid="ctl-kanban"
                      @click=${() => {
                        openAgentTask(kanbanId);
                        this.emit("control-close");
                      }}
                    >${icons.kanban}Kanban card</button>`
                  : nothing}
              </div>
            </div>`
          : nothing}
        <div class="card" style="grid-column:1/-1"><h3>${icons.shieldCheck}Waiting for your OK</h3>
          ${this.approvals.error && !this.approvals.data ? this.renderErr(this.approvals.error, () => void this.loadApprovals()) : nothing}
          ${pendingCps.map(
            (c) => html`<div class="cp pending" data-testid="ctl-checkpoint">
              <div><b>Checkpoint</b> · ${c.summary || c.id}</div>${c.next ? html`<div class="hint">Next: ${c.next}</div>` : nothing}
              <div class="row" style="margin-top:8px">
                <button class="primary" ?disabled=${this.busy.has(`cp-${c.id}`)} @click=${() => void this.act(`cp-${c.id}`, { kind: "checkpoint", checkpointId: c.id, decision: "approve" }, "Checkpoint approved", () => void this.loadRun(true, true))}>${icons.check}Approve</button>
                <button class="danger" ?disabled=${this.busy.has(`cp-${c.id}`)} @click=${() => void this.act(`cp-${c.id}`, { kind: "checkpoint", checkpointId: c.id, decision: "stop" }, "Run told to stop", () => void this.loadRun(true, true))}>${icons.stop}Stop</button>
              </div>
            </div>`,
          )}
          ${approvals.map(
            (ap) => html`<div class="cp pending" data-testid="ctl-approval">
              <div><b>${ap.title}</b>${ap.risk ? html` <span class="badge">${ap.risk}</span>` : nothing}</div>
              ${ap.summary ? html`<div class="hint">${ap.summary}</div>` : nothing}
              <div class="row" style="margin-top:8px">
                <button class="primary" ?disabled=${this.busy.has(`ap-${ap.id}`)} @click=${() => void this.act(`ap-${ap.id}`, { kind: "approval", approvalId: ap.id, decision: "approve" }, "Approved", () => void this.loadApprovals(true))}>${icons.check}Approve</button>
                <button class="danger" ?disabled=${this.busy.has(`ap-${ap.id}`)} @click=${() => void this.act(`ap-${ap.id}`, { kind: "approval", approvalId: ap.id, decision: "deny" }, "Denied", () => void this.loadApprovals(true))}>${icons.xCircle}Deny</button>
              </div>
            </div>`,
          )}
          ${!pendingCps.length && !approvals.length && !this.approvals.error
            ? html`<div class="hint">${this.approvals.loading ? "Checking…" : `Nothing from ${a.name} is waiting for approval.`}</div>`
            : nothing}
        </div>
        ${a.contractor ? nothing : this.renderAgentControls(a)}
      </div>
    </div>`;
  }

  private renderAgentControls(a: OfficeAgentData) {
    const c = this.config;
    const cfg = c.data;
    const id = this.contactAgentId();
    const q = (section: string) => `?edit=${encodeURIComponent(id)}&section=${section}`;
    return html`
      <div class="card"><h3>${icons.brain}Brain &amp; tools</h3>
        ${c.error ? this.renderErr(c.error, () => void this.loadConfig()) : nothing}
        ${cfg
          ? html`<dl>
              <dt>Brain</dt><dd class="mono" data-testid="ctl-model">${cfg.model}</dd>
              ${cfg.department ? html`<dt>Role</dt><dd>${cfg.department}</dd>` : nothing}
              <dt>Tools</dt><dd>${cfg.tools.length ? html`${cfg.tools.length} · <span class="mono">${cfg.tools.slice(0, 6).join(", ")}${cfg.tools.length > 6 ? "…" : ""}</span>` : "Defaults"}</dd>
            </dl>`
          : c.loading
            ? html`<div class="hint">Loading…</div>`
            : nothing}
        <div class="row" style="margin-top:10px">
          <button class="ghost" @click=${() => this.navigate("agents", q("brain"))}>${icons.brain}Change brain</button>
          <button class="ghost" @click=${() => this.navigate("agents", q("tools"))}>${icons.wrench}Tools</button>
        </div>
      </div>
      <div class="card"><h3>${icons.calendar}Schedule</h3>
        ${cfg?.schedules.length
          ? html`<div class="feed">${cfg.schedules.slice(0, 6).map((s) => html`<div><span>${s.name}</span><small class="mono">${s.enabled ? s.schedule : "off"}</small></div>`)}</div>`
          : html`<div class="hint">${c.loading ? "Loading…" : "No scheduled jobs for this agent."}</div>`}
        <div class="row" style="margin-top:10px"><button class="ghost" @click=${() => this.navigate("agents", q("schedules"))}>${icons.calendar}Edit schedules</button></div>
      </div>
      <div class="card"><h3>${icons.house}Office</h3>
        <label class="hint" for="ctl-room">Assign room</label>
        <select
          id="ctl-room"
          data-testid="ctl-room"
          style="margin-top:6px"
          @change=${(e: Event) => this.emit("control-assign-room", { agentId: a.id, roomId: (e.target as HTMLSelectElement).value })}
        >
          <option value="" ?selected=${!a.roomId}>Automatic (desk by role)</option>
          ${this.rooms.map((r) => html`<option value=${r.id} ?selected=${a.roomId === r.id}>${r.name}</option>`)}
        </select>
        <div class="row" style="margin-top:10px">
          <button class="ghost" data-testid="ctl-pin" ?disabled=${this.busy.has("pin")} aria-pressed=${this.pinned ? "true" : "false"} @click=${() => void this.togglePin()}>${icons.pin}${this.pinned ? "Unpin" : "Pin to sidebar"}</button>
          <button class="ghost" data-testid="ctl-settings-page" @click=${() => this.navigate("agents", q("identity"))}>${icons.settings}Full agent settings</button>
        </div>
      </div>
    `;
  }

  private renderSettings(a: OfficeAgentData) {
    const hasCharEditor = !!customElements.get("mesh-character-editor");
    return html`<div class="pad" data-testid="ctl-settings"><div class="grid">
      <div class="card"><h3>${icons.palette}Appearance</h3>
        <div class="row" style="gap:14px">
          <span class="swatch" style="background:${a.skin.imageUrl ? `center/cover url('${a.skin.imageUrl.replace(/'/g, "%27")}')` : a.skin.bodyColor}"></span>
          <dl><dt>Outfit</dt><dd>${a.skin.outfit}</dd><dt>Accent</dt><dd class="mono">${a.skin.bodyColor}</dd>${a.skin.accessory ? html`<dt>Extra</dt><dd>${a.skin.accessory}</dd>` : nothing}</dl>
        </div>
        <div class="row" style="margin-top:12px">
          ${hasCharEditor ? html`<button class="primary" data-testid="ctl-edit-character" @click=${() => this.editCharacter()}>${icons.wand}Edit character</button>` : nothing}
          <button class="${hasCharEditor ? "ghost" : "primary"}" data-testid="ctl-open-designer" @click=${() => this.emit("control-open-designer", { agentId: a.id })}>${icons.penTool}Edit look in Office designer</button>
        </div>
        <p class="hint" style="margin:10px 0 0">Looks are saved with the office layout and show in the 2D map, the 3D world and the office.</p>
      </div>
      <div class="card"><h3>${icons.settings}Agent</h3>
        <dl><dt>Name</dt><dd>${a.name}</dd><dt>Id</dt><dd class="mono">${this.contactAgentId()}</dd><dt>Chat line</dt><dd class="mono">agent:${this.contactAgentId()}:contact</dd></dl>
        ${a.contractor
          ? nothing
          : html`<div class="row" style="margin-top:12px"><button class="ghost" @click=${() => this.navigate("agents", `?edit=${encodeURIComponent(this.contactAgentId())}&section=identity`)}>${icons.externalLink}Open agent settings</button></div>`}
      </div>
    </div></div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "office-agent-control": OfficeAgentControl;
  }
}
