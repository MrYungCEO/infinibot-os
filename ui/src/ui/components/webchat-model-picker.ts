/**
 * <webchat-model-picker> — Open WebUI-style provider · model dropdown for the
 * /webchat top bar and (with `compact`) the chat side panel header.
 *
 *   - catalog:   models.list (normalized via model-filter's normalizeModelsList)
 *   - list:      EVERY model from a connected provider — "Your models" (the
 *                agents.defaults.models allowlist) on top, the rest grouped by
 *                provider. Search and filters run over the whole catalog.
 *   - allowlist: the gateway rejects models outside the allowlist, so picking
 *                one adds it first (models.allowlist.add), then selects it.
 *                Rows can be added/removed from "Your models" directly, and
 *                "Only my models" (remembered) hides everything else.
 *   - not-connected providers → inline API-key setup via auth.profiles.upsert,
 *                then a `models:refresh` catalog reload
 *   - thinking:  the session thinking-level options from thinking-levels.ts
 *
 * The picker emits `model-select` ({ model: ref | null }, null = back to the
 * agent default) and `thinking-select` ({ level: string | null }); the host
 * persists them with sessions.patch.
 */
import "../local-runtimes/gpu-runtimes";
import { openLocalModelSettings } from "../local-runtimes/model-settings";
import {
  formatTps,
  getLocalRuntimesState,
  onLocalRuntimes,
  refreshLocalModels,
  saveLocalModelSettings,
} from "../local-runtimes/store";
import "./provider-logo.js";
import { LitElement, css, html, nothing, unsafeCSS, type PropertyValues } from "lit";
import { BRAIN_CONNECTED_EVENT, openBrainSetupInApp, startBrainConnect } from "./brain-connect-sheet";
import { AGENT_ROUTE, CLI_LABELS, normalizeBackend, type ChatRoute, type CliBackendId } from "../chat/chat-route";
import { cachedCliModels, cliModelEntry, effectiveCliModel, loadCliModels, type CliModelEntry } from "../chat/cli-models";
import { CliRoutingModel, type CliRoutingStatus } from "../controllers/cli-routing";
import {
  chatOtherCards,
  chatSubscriptionCards,
  cliProviderOfRef,
  isLocalRef,
  type BrainChoiceCard,
} from "../onboarding/brain-choices";
import { BRAIN_CARD_CSS, renderBrainChoiceCard } from "./brain-choice-card";
import { customElement, property, query, state } from "lit/decorators.js";
import type { GatewayBrowserClient } from "../gateway";
import {
  createModelFilterState,
  FREE_KIND_LABELS,
  freeBadgeTitle,
  isFreeModel,
  modelHasCapability,
  normalizeModelsList,
  normalizeProviderInfo,
  type ModelCapability,
  type ModelOption,
  type ProviderInfo,
} from "../model-filter";
import {
  applyAllowlistChange,
  buildPickerSections,
  flattenSections,
  hasPaidProviderConnected,
  localModelIds,
  limitForIndex,
  loadOnlyMine,
  offlineExpanded,
  needsAllowlistAdd,
  PICKER_PAGE_SIZE,
  saveOnlyMine,
  windowRows,
  isLocalModel,
  type PickerRow,
  type PickerSections,
} from "../model-picker-logic";
import { placePopover } from "../popover-placement";
import { icons } from "../icons";
import type { RuntimeStatus } from "../local-runtimes/store";
import {
  isBinaryThinkingProvider,
  resolveThinkLevelDisplay,
  resolveThinkLevelOptions,
  resolveThinkLevelPatchValue,
} from "../thinking-levels";

const DEFAULT_ID = "__agent_default__";
/** Last cliRouting.status seen by any picker (shown while a fresh one refreshes). */
let lastCliStatus: CliRoutingStatus | null = null;
const SEARCH_DEBOUNCE_MS = 120;
const TOAST_MS = 2800;

const CAPS: Array<{ cap: ModelCapability; label: string }> = [
  { cap: "reasoning", label: "Reasoning" },
  { cap: "vision", label: "Vision" },
  { cap: "tool-use", label: "Tools" },
];

const TIERS: Array<{ tier: "s" | "m" | "l"; label: string }> = [
  { tier: "s", label: "Under 32k" },
  { tier: "m", label: "32k – 200k" },
  { tier: "l", label: "200k+" },
];

/** Split a "provider/model" ref. Model ids may themselves contain slashes. */
export function splitModelRef(ref: string | null | undefined): { provider: string; model: string } {
  const raw = (ref ?? "").trim();
  const i = raw.indexOf("/");
  if (i <= 0) return { provider: "", model: raw };
  return { provider: raw.slice(0, i), model: raw.slice(i + 1) };
}

function providerMonogram(provider: string): string {
  const parts = provider.split(/[^a-z0-9]+/i).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return provider.slice(0, 2).toUpperCase() || "?";
}

function formatCtx(tokens?: number): string | null {
  if (!tokens) return null;
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  return `${Math.round(tokens / 1000)}k`;
}

const chevron = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>`;
/** Below this viewport width the picker is a bottom sheet. */
const SHEET_BELOW = 640;
/** Tallest the dropdown gets (screen px); it is also capped to the room next to the trigger. */
const MENU_MAX_HEIGHT = 760;
const checkIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>`;
const searchIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>`;
const cpuIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 9h6v6H9z"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/></svg>`;
const lockIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
const gearIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>`;
const plusIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>`;
const backIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>`;
const fwdIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>`;

/** Last folder name of a CLI working folder ("~" for home / none). */
export function folderLabel(cwd: string | undefined): string {
  if (!cwd) return "Home";
  const parts = cwd.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || cwd;
}
const removeIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>`;

@customElement("webchat-model-picker")
export class WebchatModelPicker extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @property({ type: Boolean }) connected = false;
  /** Effective model ref for the current session/draft ("provider/model"). */
  @property({ attribute: false }) value: string | null = null;
  /** The agent's default model ref (what "Agent default" resolves to). */
  @property({ attribute: false }) defaultModel: string | null = null;
  /**
   * Text for the "Agent default" row / unset trigger when there is no single
   * default model (agent group chats: every member keeps its own default).
   */
  @property({ attribute: false }) defaultLabel: string | null = null;
  /** True when the session pins a model instead of following the agent default. */
  @property({ type: Boolean }) overridden = false;
  /** Current session thinking level ("" / null = inherit). */
  @property({ attribute: false }) thinkingLevel: string | null = null;
  /** Render the menu as a bottom sheet (phones). */
  @property({ type: Boolean }) mobile = false;
  /**
   * Small trigger for tight headers (chat side panel). The menu then spans the
   * host's nearest positioned ancestor instead of hanging off the trigger.
   */
  @property({ type: Boolean, reflect: true }) compact = false;
  /**
   * `end`: anchor the dropdown to the trigger's right edge (a trigger at the
   * right of a header, e.g. the group chat), instead of the host's container.
   */
  @property({ reflect: true }) align: "start" | "end" = "start";
  /**
   * Open on the plain brain choices first (the onboarding's "Which of these do
   * you already have?" cards: subscriptions via CLI, this computer, API key);
   * the full model list sits behind "All models". Hosts that can route a
   * thread to a CLI (webchat) turn this on and handle `route-select`.
   */
  @property({ type: Boolean }) brainChoices = false;
  /** Simple mode: only the plain choices (no "All models" step). */
  @property({ type: Boolean }) simple = false;
  /** The thread's route; CLI mode shows the CLI on the trigger. */
  @property({ attribute: false }) route: ChatRoute | null = null;
  /** Why CLIs can't be picked in this chat (Secure Mode / group chat), or null. */
  @property({ attribute: false }) cliBlockedReason: string | null = null;
  /** The gateway can run every CLI from chat (chat.cli.send). */
  @property({ type: Boolean }) chatCliServer = true;

  /** choices = the plain cards; all = the full model list. */
  @state() private view: "choices" | "all" | "local" | "cli-models" = "choices";
  /** CLI whose models the "cli-models" view lists. */
  @state() private cliModelsFor: CliBackendId | null = null;
  @state() private cliModels: Partial<Record<CliBackendId, CliModelEntry>> = cachedCliModels();
  private cli = new CliRoutingModel(this, () => this.client);
  private cliPreloaded: GatewayBrowserClient | null = null;

  @state() private models: ModelOption[] = [];
  @state() private loading = false;
  @state() private loadError: string | null = null;
  @state() private open = false;
  @state() private filterTick = 0;
  @state() private activeIndex = 0;
  @state() private showFilters = false;
  /** Phone-sized viewport (or `mobile`): the menu is a bottom sheet. */
  @state() private sheetMode = false;
  /** The GPU / engines strip under the list is expanded. */
  @state() private gpuOpen = false;
  @state() private setup: { provider: string; key: string; saving: boolean; error: string } | null = null;
  /** "Show only my models" — remembered across sessions. */
  @state() private onlyMine = loadOnlyMine(globalThis.localStorage);
  /** How many model rows are in the DOM; grows as the list scrolls. */
  @state() private renderLimit = PICKER_PAGE_SIZE;
  /** Model whose allowlist change is in flight. */
  @state() private pendingId: string | null = null;
  @state() private toast: { text: string; error: boolean } | null = null;
  /** Not-connected providers the user opened/closed by hand. */
  @state() private offlineToggled = new Map<string, boolean>();
  /** models.list `providers`: free-tier facts for group headers / connect rows. */
  @state() private providerInfo: ReadonlyMap<string, ProviderInfo> = new Map();
  /** "Model unavailable — choose another" notice for a model the provider rejected. */
  @state() private unavailableNotice: { name: string; suggestion?: string } | null = null;

  @query(".mp-search input") private searchInput?: HTMLInputElement;
  @query(".mp-list") private listEl?: HTMLElement;

  private filter = createModelFilterState();
  private loadedFor: GatewayBrowserClient | null = null;
  /** What's typed in the search box; applied to `filter.search` after a debounce. */
  private searchDraft = "";
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  /** Model counts per provider for the filter chips — connected providers first. */
  private providerCounts: Array<{ provider: string; count: number; offline: boolean }> = [];
  private usableTotal = 0;
  /** Usable models that are free / free tier / local (the Free chip's count). */
  private freeTotal = 0;
  /** No paid provider is connected → free options lead the list. */
  private freeFirst = false;

  private onDocClick = (e: MouseEvent) => {
    if (!this.open) return;
    if (!e.composedPath().includes(this)) this.close();
  };
  private onModelsRefresh = () => void this.loadModels();

  private offLocal: (() => void) | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this.offLocal = onLocalRuntimes(() => this.requestUpdate());
    document.addEventListener("click", this.onDocClick, true);
    window.addEventListener("models:refresh", this.onModelsRefresh);
    window.addEventListener(BRAIN_CONNECTED_EVENT, this.onBrainConnected);
  }

  /** A brain was connected in place (any surface): re-read who's the default. */
  private onBrainConnected = () => {
    void this.cli.load(true).then((st) => {
      if (st) lastCliStatus = st;
      this.requestUpdate();
    });
  };

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unbindPlacement();
    this.offLocal?.();
    document.removeEventListener("click", this.onDocClick, true);
    window.removeEventListener("models:refresh", this.onModelsRefresh);
    window.removeEventListener(BRAIN_CONNECTED_EVENT, this.onBrainConnected);
    if (this.searchTimer) clearTimeout(this.searchTimer);
    if (this.toastTimer) clearTimeout(this.toastTimer);
  }

  protected willUpdate(changed: PropertyValues): void {
    // cliRouting.status can take seconds: fetch it in the background so the
    // subscription cards are ready by the time the picker opens.
    if (this.brainChoices && this.client && this.connected && this.cliPreloaded !== this.client) {
      this.cliPreloaded = this.client;
      void this.cli.load(true).then((st) => {
        if (st) lastCliStatus = st;
      });
    }
    if ((changed.has("client") || changed.has("connected")) && this.client && this.connected) {
      if (this.loadedFor !== this.client || changed.has("connected")) {
        this.loadedFor = this.client;
        void this.loadModels();
      }
    }
    if (changed.has("models" as keyof this)) {
      const counts = new Map<string, { count: number; offline: boolean }>();
      let total = 0;
      let free = 0;
      for (const m of this.models) {
        if (m.unconfigured || !m.provider) continue;
        const offline = m.available === false;
        const c = counts.get(m.provider) ?? { count: 0, offline };
        c.count++;
        counts.set(m.provider, c);
        if (!offline) total++;
        if (!offline && isFreeModel(m)) free++;
      }
      this.usableTotal = total;
      this.freeTotal = free;
      this.freeFirst = !hasPaidProviderConnected(this.models);
      this.providerCounts = Array.from(counts.entries())
        .sort(([a, x], [b, y]) => Number(x.offline) - Number(y.offline) || a.localeCompare(b))
        .map(([provider, c]) => ({ provider, ...c }));
    }
  }

  // ── top-layer placement ───────────────────────────────────────────────
  //
  // The menu is a `popover="manual"` element: the browser renders it in the
  // top layer, so no ancestor's overflow / transform / z-index can clip or
  // cover it (workspace + editor chat panels, the phone tab bar). It is placed
  // next to the trigger with placePopover(): below or above (whichever side
  // has room), its max-height bound to that room so the list always scrolls to
  // the last model, and clamped inside the viewport.

  private placeRaf = 0;
  private placementBound = false;
  private onViewportChange = (e?: Event) => {
    // Scrolling inside the menu itself never moves the trigger.
    if (e?.type === "scroll" && e.composedPath().some((n) => (n as Element)?.classList?.contains?.("mp-menu"))) return;
    if (this.placeRaf) return;
    this.placeRaf = requestAnimationFrame(() => {
      this.placeRaf = 0;
      const sheet = this.wantsSheet();
      if (sheet !== this.sheetMode) this.sheetMode = sheet;
      else this.place();
    });
  };

  /** Escape closes the menu even when a host stole focus from it (editor/workspace composers). */
  private onDocKey = (e: KeyboardEvent) => {
    if (!this.open || e.key !== "Escape") return;
    if (e.composedPath().includes(this)) return; // the menu's own handler runs
    this.close();
  };

  private bindPlacement() {
    if (this.placementBound) return;
    this.placementBound = true;
    // Capture: editors / composers may stop Escape before it bubbles.
    document.addEventListener("keydown", this.onDocKey, true);
    window.addEventListener("resize", this.onViewportChange);
    window.addEventListener("scroll", this.onViewportChange, { capture: true, passive: true });
  }

  private unbindPlacement() {
    if (!this.placementBound) return;
    this.placementBound = false;
    document.removeEventListener("keydown", this.onDocKey, true);
    window.removeEventListener("resize", this.onViewportChange);
    window.removeEventListener("scroll", this.onViewportChange, { capture: true } as EventListenerOptions);
    if (this.placeRaf) cancelAnimationFrame(this.placeRaf);
    this.placeRaf = 0;
  }

  private wantsSheet(): boolean {
    return this.mobile || (typeof window !== "undefined" && window.innerWidth < SHEET_BELOW);
  }

  protected updated(changed: PropertyValues): void {
    super.updated(changed);
    if (!this.open) return;
    // Backdrop first, then the menu: top-layer order is show order.
    for (const el of this.renderRoot.querySelectorAll<HTMLElement>("[popover]")) {
      if (el.matches(":popover-open")) continue;
      try {
        el.showPopover();
      } catch {
        /* no Popover API: position:fixed still escapes overflow clipping */
      }
    }
    this.place();
  }

  /** Size + position the open menu against its trigger (see placePopover). */
  private place() {
    const menu = this.renderRoot.querySelector<HTMLElement>(".mp-menu");
    const trigger = this.renderRoot.querySelector<HTMLElement>(".mp-trigger");
    if (!menu || !trigger || !this.open) return;
    const r = trigger.getBoundingClientRect();
    // Page zoom (body `zoom`): screen px per CSS px inside the menu.
    const z = trigger.offsetWidth > 0 && r.width > 0 ? r.width / trigger.offsetWidth : 1;
    const css = (px: number) => `${Math.max(0, Math.floor(px / z))}px`;
    const width = menu.classList.contains("mp-choices") ? 580 : menu.classList.contains("mp-local") ? 520 : 460;
    // Natural height: each part at full size (scroll areas by their content).
    let natural = 0;
    for (const c of Array.from(menu.children) as HTMLElement[]) natural += Math.max(c.offsetHeight, c.scrollHeight);
    const p = placePopover(
      { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
      { width: window.innerWidth, height: window.innerHeight },
      {
        width: width * Math.max(z, 0.85),
        maxHeight: MENU_MAX_HEIGHT,
        contentHeight: natural * z + 2,
        align: this.align === "end" ? "end" : "start",
        sheetBelow: this.sheetMode ? Number.POSITIVE_INFINITY : 0,
      },
    );
    const st = menu.style;
    st.left = css(p.left);
    st.width = css(p.width);
    st.maxHeight = css(p.maxHeight);
    st.top = p.top !== undefined ? css(p.top) : "auto";
    st.bottom = p.bottom !== undefined ? css(p.bottom) : "auto";
    menu.dataset.placement = p.mode;
  }

  private async loadModels() {
    if (!this.client || !this.connected) return;
    this.loading = true;
    this.loadError = null;
    try {
      const res = await this.client.request<{ models?: unknown; providers?: unknown }>("models.list", {});
      this.providerInfo = normalizeProviderInfo(res);
      this.models = normalizeModelsList(res);
    } catch (err) {
      this.loadError = String((err as Error)?.message ?? err);
    } finally {
      this.loading = false;
    }
  }

  private toggle() {
    if (this.open) {
      this.close();
      return;
    }
    this.filter = createModelFilterState();
    this.searchDraft = "";
    this.setup = null;
    this.unavailableNotice = null;
    this.view = this.brainChoices ? "choices" : "all";
    this.sheetMode = this.wantsSheet();
    this.gpuOpen = false;
    this.open = true;
    this.bindPlacement();
    if (this.brainChoices) {
      void this.cli.load(true).then((st) => {
        if (st) lastCliStatus = st;
      });
    }
    void refreshLocalModels();
    // Start on the session's current model, and make sure it is rendered.
    const at = this.overridden && this.value ? this.currentIds().indexOf(this.value) : -1;
    this.activeIndex = Math.max(0, at);
    this.renderLimit = limitForIndex(this.activeIndex, PICKER_PAGE_SIZE);
    if (this.models.length === 0 && !this.loading) void this.loadModels();
    void this.updateComplete.then(() => {
      // Don't pop the soft keyboard over the sheet on phones.
      if (this.view === "choices") {
        // Keyboard users land on the current choice (no ring on a card that isn't picked).
        const root = this.renderRoot;
        (root.querySelector<HTMLElement>(".mp-choices .sob-opt.is-selected") ?? root.querySelector<HTMLElement>(".mp-choices"))?.focus({ preventScroll: true });
        return;
      }
      if (!this.sheetMode) this.searchInput?.focus({ preventScroll: true });
      this.scrollActiveIntoView(true);
    });
  }

  private close() {
    this.open = false;
    this.unbindPlacement();
    this.setup = null;
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = null;
  }

  private emit(name: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private async select(id: string) {
    if (id === DEFAULT_ID) {
      this.close();
      this.toAgentRoute();
      if (this.overridden) this.emit("model-select", { model: null });
      return;
    }
    if (this.pendingId) return;
    // The provider turned this model down as not found: don't let the session
    // land on it — say so and offer the nearest valid one.
    const picked = this.models.find((m) => m.id === id);
    if (picked?.unavailable) {
      const suggestion = this.models.find(
        (m) => m.id === picked.suggestion && !m.unavailable && m.available !== false,
      );
      this.unavailableNotice = { name: picked.name || id, suggestion: suggestion?.id };
      if (this.listEl) this.listEl.scrollTop = 0;
      return;
    }
    // The gateway rejects models outside the allowlist — add it before the
    // host patches the session, so a pick can never end in an error.
    if (needsAllowlistAdd(this.models.find((m) => m.id === id))) {
      if (!(await this.changeAllowlist(id, "add"))) return;
    }
    this.close();
    // A model pick takes a CLI-mode thread back to the agent.
    this.toAgentRoute();
    if (id === this.value && this.overridden) return;
    this.emit("model-select", { model: id });
  }

  // ── "Your models" (agents.defaults.models) ────────────────────────────

  private async changeAllowlist(id: string, action: "add" | "remove"): Promise<boolean> {
    if (!this.client || this.pendingId) return false;
    const name = this.labelFor(id).name || id;
    this.pendingId = id;
    try {
      await this.client.request(`models.allowlist.${action}`, { model: id });
      this.models = applyAllowlistChange(this.models, id, action);
      this.showToast(action === "add" ? `Added ${name} to your models` : `Removed ${name} from your models`);
      // Other pickers (and the gateway's view of the default) catch up.
      window.dispatchEvent(new CustomEvent("models:refresh"));
      return true;
    } catch (err) {
      const msg = String((err as Error)?.message ?? err).replace(/^Error:\s*/, "");
      this.showToast(`Couldn't ${action === "add" ? "add" : "remove"} ${name}: ${msg}`, true);
      return false;
    } finally {
      this.pendingId = null;
    }
  }

  private async removeMine(id: string) {
    const inUse = this.overridden && id === this.value;
    if (!(await this.changeAllowlist(id, "remove"))) return;
    // A session can't stay on a model that is no longer allowed.
    if (inUse) this.emit("model-select", { model: null });
  }

  private showToast(text: string, error = false) {
    this.toast = { text, error };
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => (this.toast = null), error ? TOAST_MS * 2 : TOAST_MS);
  }

  private setOnlyMine(on: boolean) {
    this.onlyMine = on;
    saveOnlyMine(globalThis.localStorage, on);
    this.onFilterChanged();
  }

  private pickThinking(level: string, binary: boolean) {
    this.emit("thinking-select", { level: resolveThinkLevelPatchValue(level, binary) });
    // Local models: the same choice drives the engine's per-model Thinking level
    // (Local Models settings panel), so both places always agree.
    const local = this.selectedLocalRow();
    if (local && local.params.some((p) => p.key === "thinkingLevel" && p.supported)) {
      const mapped = !level ? "default" : level === "off" ? "off" : level === "minimal" || level === "low" ? "low" : level === "medium" ? "medium" : "high";
      void saveLocalModelSettings(local, {
        load: { ...local.settings.load },
        inference: { ...local.settings.inference, thinkingLevel: mapped },
      }).catch(() => undefined);
    }
  }

  private selectedLocalRow() {
    const { provider, model } = splitModelRef(this.value);
    if (!model) return undefined;
    return getLocalRuntimesState().models.find(
      (l) => l.provider === provider && l.model.replace(/:latest$/, "") === model.replace(/:latest$/, ""),
    );
  }

  private labelFor(ref: string | null): { provider: string; name: string } {
    const { provider, model } = splitModelRef(ref);
    const hit = this.models.find((m) => m.id === ref);
    return { provider: hit?.provider ?? provider, name: hit?.name ?? model ?? "" };
  }

  private sections(): PickerSections {
    return buildPickerSections(this.models, this.filter, {
      onlyMine: this.onlyMine,
      freeFirst: this.freeFirst,
      providerInfo: this.providerInfo,
      localFirst: true,
    });
  }

  /** Selectable ids in render order: agent default first, then each model row. */
  private idsFor(rows: PickerRow[]): string[] {
    const ids = this.showDefaultRow() ? [DEFAULT_ID] : [];
    for (const r of rows) if (r.kind === "model") ids.push(r.model.id);
    return ids;
  }

  private currentIds(): string[] {
    return this.idsFor(flattenSections(this.sections()));
  }

  private showDefaultRow(): boolean {
    return Boolean(this.defaultModel || this.defaultLabel) && !this.filter.search.trim();
  }

  private onKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      this.close();
      this.renderRoot.querySelector<HTMLButtonElement>(".mp-trigger")?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter") return;
    // Enter on a chip / toggle / row action is that control's own click.
    const origin = e.composedPath()[0] as HTMLElement | undefined;
    if (e.key === "Enter" && origin?.closest?.("button, label, .mp-setup")) return;
    this.commitSearch();
    const ids = this.currentIds();
    if (!ids.length) return;
    e.preventDefault();
    if (e.key === "Enter") {
      const id = ids[Math.min(this.activeIndex, ids.length - 1)];
      if (id) void this.select(id);
      return;
    }
    const delta = e.key === "ArrowDown" ? 1 : -1;
    this.activeIndex = (Math.min(this.activeIndex, ids.length - 1) + delta + ids.length) % ids.length;
    this.renderLimit = limitForIndex(this.activeIndex, this.renderLimit);
    void this.updateComplete.then(() => this.scrollActiveIntoView());
  }

  private scrollActiveIntoView(center = false) {
    const el =
      this.renderRoot.querySelector<HTMLElement>(center ? ".mp-opt--on" : ".mp-opt--active") ??
      this.renderRoot.querySelector<HTMLElement>(".mp-opt--active");
    const list = this.listEl;
    if (!el || !list) return;
    // Scroll the list only — scrollIntoView would also nudge the page shell.
    const top = el.getBoundingClientRect().top - list.getBoundingClientRect().top;
    const zoom = list.offsetHeight ? list.getBoundingClientRect().height / list.offsetHeight : 1;
    const y = top / (zoom || 1) + list.scrollTop;
    // Keep clear of the sticky group header.
    const head = 30;
    if (center) list.scrollTop = Math.max(0, y - (list.clientHeight - el.offsetHeight) / 2);
    else if (y < list.scrollTop + head) list.scrollTop = Math.max(0, y - head);
    else if (y + el.offsetHeight + 8 > list.scrollTop + list.clientHeight) list.scrollTop = y + el.offsetHeight + 8 - list.clientHeight;
  }

  private toggleFree() {
    const caps = this.filter.capabilities;
    if (caps.has("free")) caps.delete("free");
    else caps.add("free");
    this.onFilterChanged();
  }

  private freeTag(m: ModelOption) {
    if (!m.free) return nothing;
    return html`<span class="mp-tag mp-tag--free mp-free--${m.free}" title=${freeBadgeTitle(m)}>${FREE_KIND_LABELS[m.free]}</span>`;
  }

  private onFilterChanged() {
    this.unavailableNotice = null;
    this.activeIndex = 0;
    this.renderLimit = PICKER_PAGE_SIZE;
    this.filterTick++;
    if (this.listEl) this.listEl.scrollTop = 0;
  }

  private onSearchInput(value: string) {
    this.searchDraft = value;
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.commitSearch(), SEARCH_DEBOUNCE_MS);
  }

  private commitSearch() {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = null;
    if (this.filter.search === this.searchDraft) return;
    this.filter.search = this.searchDraft;
    this.onFilterChanged();
  }

  /** Render the next page once the list is scrolled near its end. */
  private onListScroll(e: Event) {
    const el = e.currentTarget as HTMLElement;
    if (el.scrollTop + el.clientHeight < el.scrollHeight - 320) return;
    if (this.renderLimit < this.usableTotal) this.renderLimit += PICKER_PAGE_SIZE;
  }

  // ── provider setup (same flow as the grid panel's "Set up →") ─────────

  private async saveSetup() {
    const s = this.setup;
    if (!s || !this.client) return;
    const key = s.key.trim();
    if (!key) {
      this.setup = { ...s, error: "Enter an API key." };
      return;
    }
    this.setup = { ...s, saving: true, error: "" };
    try {
      await this.client.request("auth.profiles.upsert", {
        profileId: `${s.provider}:default`,
        provider: s.provider,
        type: "api_key",
        key,
      });
      // App-wide catalog reload (grid panels) — our listener reloads ours too.
      window.dispatchEvent(new CustomEvent("models:refresh"));
      this.setup = null;
    } catch (err) {
      this.setup = { ...s, saving: false, error: String((err as Error)?.message ?? err) };
    }
  }

  // ── render ────────────────────────────────────────────────────────────

  render() {
    const cur = this.labelFor(this.value);
    const cliRoute = this.brainChoices && this.route?.mode === "cli" ? this.route : null;
    // Agent mode routed through a subscription CLI ("codex-cli/default", the
    // onboarding brain): show that CLI's logo + name, not a "CC" monogram.
    const agentCli = !cliRoute ? normalizeBackend(cliProviderOfRef(this.value)) : null;
    return html`
      <div class="mp">
        <button
          class="mp-trigger ${this.open ? "mp-trigger--open" : ""}"
          data-learn-id="model-picker-trigger"
          aria-haspopup="listbox"
          aria-expanded=${this.open ? "true" : "false"}
          title=${cliRoute
            ? `${CLI_LABELS[cliRoute.backend]} · ${effectiveCliModel(cliRoute.backend, cliRoute.model, this.cliModels).label} in ${cliRoute.cwd ?? "your home folder"} (click to switch)`
            : this.value
              ? `Model: ${this.value}`
              : "Select model"}
          data-route=${cliRoute ? "cli" : "agent"}
          @click=${() => this.toggle()}
        >
          ${cliRoute
            ? html`<ib-provider-logo class="mp-trig-logo" provider=${cliRoute.backend} size="18"></ib-provider-logo>
                <span class="mp-trig-model">${CLI_LABELS[cliRoute.backend]}</span>
                ${cliRoute.model
                  ? html`<span class="mp-trig-folder" data-testid="mp-trig-cli-model">${effectiveCliModel(cliRoute.backend, cliRoute.model, this.cliModels).label}</span>`
                  : nothing}
                <span class="mp-trig-folder">${folderLabel(cliRoute.cwd)}</span>`
            : agentCli
              ? html`<ib-provider-logo class="mp-trig-logo" provider=${agentCli} size="18"></ib-provider-logo>
                  <span class="mp-trig-model">${CLI_LABELS[agentCli]}</span>
                  ${!this.overridden ? html`<span class="mp-pill">default</span>` : nothing}`
            : html`${cur.provider
            ? html`<span class="mp-badge" aria-hidden="true">${providerMonogram(cur.provider)}</span>
                <span class="mp-trig-provider">${cur.provider}</span><span class="mp-dot">·</span>`
            : html`<span class="mp-trig-icon">${cpuIcon}</span>`}
          <span class="mp-trig-model">${cur.name || this.defaultLabel || "Select model"}</span>
          ${!this.overridden && this.value ? html`<span class="mp-pill">default</span>` : nothing}`}
          <span class="mp-chev">${chevron}</span>
        </button>
        ${this.open ? this.renderMenu() : nothing}
        ${this.toast
          ? html`<div class="mp-toast ${this.toast.error ? "mp-toast--err" : ""}" role="status">
              ${this.toast.error ? nothing : html`<span class="mp-toast-icon">${checkIcon}</span>`}
              <span>${this.toast.text}</span>
            </div>`
          : nothing}
      </div>
    `;
  }

  private renderMenu() {
    if (this.view === "cli-models" && this.cliModelsFor) return this.renderCliModels(this.cliModelsFor);
    if (this.view === "choices" && this.brainChoices) return this.renderChoices();
    if (this.view === "local" && this.brainChoices) return this.renderLocal();
    void this.filterTick;
    const sections = this.sections();
    const allRows = flattenSections(sections);
    const ids = this.idsFor(allRows);
    const activeId = ids[Math.min(this.activeIndex, Math.max(0, ids.length - 1))];
    const { rows, hidden } = windowRows(allRows, this.renderLimit);
    const offline = sections.offline;
    const f = this.filter;
    const activeFilters = (f.provider ? 1 : 0) + f.capabilities.size + (f.tier ? 1 : 0);
    const filtered = Boolean(activeFilters || f.search.trim() || this.onlyMine);
    const hasMine = this.models.some((m) => m.pinned === true || m.allowed === true);

    const menu = html`
      <div
        class="mp-menu ${this.sheetMode ? "mp-menu--sheet" : ""}"
        popover="manual"
        role="dialog"
        aria-label="Choose model"
        @keydown=${(e: KeyboardEvent) => this.onKey(e)}
      >
        ${this.sheetMode ? html`<div class="mp-grab" aria-hidden="true"></div><div class="mp-sheet-title">Model</div>` : nothing}
        ${this.brainChoices
          ? html`<button class="mp-back" data-testid="mp-back-choices" @click=${() => (this.view = "choices")}>
              ${backIcon}<span>Back to choices</span>
            </button>`
          : nothing}
        <div class="mp-search">
          <span class="mp-search-icon">${searchIcon}</span>
          <input
            type="text"
            data-learn-id="model-picker-search"
            placeholder="Search ${this.usableTotal || ""} models"
            aria-label="Search models"
            .value=${this.searchDraft}
            @input=${(e: Event) => this.onSearchInput((e.target as HTMLInputElement).value)}
          />
          <button
            class="mp-filter-btn ${this.showFilters || activeFilters ? "mp-filter-btn--on" : ""}"
            title="Filters"
            aria-expanded=${this.showFilters ? "true" : "false"}
            @click=${() => (this.showFilters = !this.showFilters)}
          >
            Filters${activeFilters ? html` <span class="mp-count">${activeFilters}</span>` : nothing}
          </button>
        </div>
        ${this.showFilters
          ? html`<div class="mp-filters">
              ${this.providerCounts.length > 1
                ? html`<div class="mp-filter-row">
                    <span class="mp-filter-label">Provider</span>
                    <div class="mp-chips">
                      <button
                        class="mp-chip ${f.provider === null ? "mp-chip--on" : ""}"
                        @click=${() => {
                          f.provider = null;
                          this.onFilterChanged();
                        }}
                      >All</button>
                      ${this.providerCounts.map(
                        ({ provider: p, count, offline }) => html`<button
                          class="mp-chip ${f.provider === p ? "mp-chip--on" : ""} ${offline ? "mp-chip--off" : ""}"
                          title=${offline ? `${p} — not connected` : p}
                          @click=${() => {
                            f.provider = f.provider === p ? null : p;
                            this.onFilterChanged();
                          }}
                        >${p} <span class="mp-chip-n">${count}</span></button>`,
                      )}
                    </div>
                  </div>`
                : nothing}
              <div class="mp-filter-row">
                <span class="mp-filter-label">Capability</span>
                <div class="mp-chips">
                  ${CAPS.map(
                    ({ cap, label }) => html`<button
                      class="mp-chip ${f.capabilities.has(cap) ? "mp-chip--on" : ""}"
                      @click=${() => {
                        if (f.capabilities.has(cap)) f.capabilities.delete(cap);
                        else f.capabilities.add(cap);
                        this.onFilterChanged();
                      }}
                    >${label}</button>`,
                  )}
                </div>
              </div>
              <div class="mp-filter-row">
                <span class="mp-filter-label">Context</span>
                <div class="mp-chips">
                  ${TIERS.map(
                    ({ tier, label }) => html`<button
                      class="mp-chip ${f.tier === tier ? "mp-chip--on" : ""}"
                      title="Context window size"
                      @click=${() => {
                        f.tier = f.tier === tier ? null : tier;
                        this.onFilterChanged();
                      }}
                    >${label}</button>`,
                  )}
                </div>
              </div>
            </div>`
          : nothing}
        <div class="mp-bar">
          <span class="mp-result" data-testid="mp-result">
            ${filtered ? `${sections.total} of ${this.usableTotal} models` : `${this.usableTotal} models`}
          </span>
          <button
            class="mp-chip mp-chip--free ${f.capabilities.has("free") ? "mp-chip--on" : ""}"
            data-testid="mp-free-chip"
            aria-pressed=${f.capabilities.has("free") ? "true" : "false"}
            title="Only models you can use at no cost: free, free tier (rate-limited) and local"
            @click=${() => this.toggleFree()}
          >Free${this.freeTotal ? html` <span class="mp-chip-n">${this.freeTotal}</span>` : nothing}</button>
          <span class="mp-bar-gap"></span>
          ${hasMine || this.onlyMine
            ? html`<label class="mp-switch" title="Hide everything that isn't in your models">
                <input
                  type="checkbox"
                  .checked=${this.onlyMine}
                  @change=${(e: Event) => this.setOnlyMine((e.target as HTMLInputElement).checked)}
                />
                <span class="mp-switch-track" aria-hidden="true"></span>
                Only my models
              </label>`
            : nothing}
        </div>
        <div class="mp-list" role="listbox" @scroll=${(e: Event) => this.onListScroll(e)}>
          ${this.unavailableNotice
            ? html`<div class="mp-notice" role="alert" data-testid="mp-unavailable">
                <span class="mp-notice-text">
                  <strong>Model unavailable.</strong>
                  ${this.unavailableNotice.name} was rejected by its provider as not found. Choose another model${this.unavailableNotice.suggestion ? " — closest match:" : "."}
                </span>
                ${this.unavailableNotice.suggestion
                  ? html`<button
                      class="mp-btn mp-btn--primary"
                      @click=${() => {
                        const next = this.unavailableNotice?.suggestion;
                        this.unavailableNotice = null;
                        if (next) void this.select(next);
                      }}
                    >Use ${this.labelFor(this.unavailableNotice.suggestion).name}</button>`
                  : nothing}
              </div>`
            : nothing}
          ${!filtered && this.freeFirst && this.freeTotal
            ? html`<div class="mp-hint" data-testid="mp-free-first">Free options are listed first — no paid provider is connected.</div>`
            : nothing}
          ${this.showDefaultRow() ? this.renderDefaultRow(activeId) : nothing}
          ${this.loading && this.models.length === 0
            ? html`<div class="mp-empty"><span class="mp-spin"></span>Loading models…</div>`
            : this.loadError && this.models.length === 0
              ? html`<div class="mp-empty">Couldn't load models. <button class="mp-link" @click=${() => this.loadModels()}>Retry</button></div>`
              : sections.total === 0 && offline.length === 0
                ? html`<div class="mp-empty">
                    ${this.onlyMine ? "None of your models match." : "No models match."}
                    ${this.onlyMine
                      ? html`<button class="mp-link" @click=${() => this.setOnlyMine(false)}>Show all models</button>`
                      : nothing}
                  </div>`
                : nothing}
          ${rows.map((row, i) =>
            row.kind === "head"
              ? html`${row.section === "cloud" && rows.findIndex((r) => r.kind === "head" && r.section === "cloud") === i
                    ? html`<div class="mp-section-label" data-testid="mp-section-cloud">${icons.globe}<span>Cloud</span></div>`
                    : nothing}
                  <div
                    class="mp-group-head ${row.mine ? "mp-group-head--mine" : ""} ${row.section ? `mp-group-head--${row.section}` : ""}"
                    data-testid=${row.section && row.section !== "cloud" ? `mp-section-${row.section}` : nothing}
                  >
                  ${row.section === "local"
                    ? html`<span class="mp-sec-ico">${icons.monitor}</span>`
                    : row.section === "cli"
                      ? html`<span class="mp-sec-ico">${icons.terminal}</span>`
                      : row.mine
                        ? nothing
                        : html`<ib-provider-logo provider=${row.label} letters=${providerMonogram(row.label)} size="20"></ib-provider-logo>`}
                  <span class="mp-group-name">${row.label}</span>
                  ${row.mine ? nothing : this.providerFreeTag(row.label)}
                  <span class="mp-group-count">${row.count}</span>
                </div>`
              : this.renderOption(row.model, row.mine, activeId, ids),
          )}
          ${!filtered || f.search.trim() ? this.renderCliLogins() : nothing}
          ${hidden ? html`<div class="mp-more">${hidden} more — keep scrolling</div>` : nothing}
          ${offline.length
            ? html`<div class="mp-offline-head">
                  <span>Not connected</span>
                  <span class="mp-group-count">${offline.reduce((n, o) => n + o.count, 0)} models</span>
                </div>
                ${offline.map((o) =>
                  this.renderOffline(
                    o.provider,
                    o.count,
                    offlineExpanded(o, { filtered, toggled: this.offlineToggled }) ? o.models : null,
                  ),
                )}`
            : nothing}
        </div>
        ${this.renderGpuStrip()}
        ${this.renderThinking()}
      </div>
    `;
    return this.sheetMode
      ? html`<div class="mp-backdrop" popover="manual" @click=${() => this.close()}></div>${menu}`
      : menu;
  }

  // ── plain brain choices (shared with the onboarding brain step) ────────

  /**
   * Every model on a local engine, whatever the provider is called
   * (ollama, llamacpp-local, llamacpp-worker, vllm-local…). Runtimes that are
   * stopped on demand still count: picking one starts its unit.
   */
  private localModels(): string[] {
    return localModelIds(this.models);
  }

  /** Local by catalog (`free: "local"`) or by ref shape. */
  private isLocal(ref: string | null | undefined): boolean {
    if (!ref) return false;
    return this.models.find((m) => m.id === ref)?.free === "local" || isLocalRef(ref);
  }

  private choiceCards(): { subs: BrainChoiceCard[]; other: BrainChoiceCard[] } {
    const route = this.route ?? AGENT_ROUTE;
    const subs = chatSubscriptionCards(this.cliStatus(), {
      route,
      chatCliServer: this.chatCliServer,
      blockedReason: this.cliBlockedReason,
      includeExtra: !this.simple,
      agentValue: this.value,
    });
    const keyRef = this.value && !this.isLocal(this.value) ? this.value : this.defaultModel;
    const other = chatOtherCards({
      route,
      value: this.value,
      localModels: this.localModels(),
      isLocal: (ref) => this.isLocal(ref),
      nameFor: (ref) => this.models.find((m) => m.id === ref)?.name,
      keyConnected: hasPaidProviderConnected(this.models),
      keyModelName: keyRef && !this.isLocal(keyRef) ? this.labelFor(keyRef).name || null : null,
    });
    return { subs, other };
  }

  /** Setup › AI brain (API key / local model forms), inside the app: no page load. */
  private openBrainSetup() {
    this.close();
    openBrainSetupInApp("/setup?step=model");
  }

  /**
   * A key-less brain (Grok, ChatGPT, Claude, Gemini…): connect it right here.
   * Runs inside the click so the provider's sign-in tab isn't popup-blocked.
   */
  private connectInPlace(c: BrainChoiceCard) {
    this.close();
    startBrainConnect(c.id, { source: "picker", label: c.title });
  }

  private toAgentRoute() {
    if (this.brainChoices && this.route?.mode === "cli") this.emit("route-select", { route: AGENT_ROUTE });
  }

  private pickChoice(c: BrainChoiceCard) {
    if (c.disabled) return;
    if (c.state === "signin" || c.state === "setup") {
      // Nothing local yet but models exist elsewhere: the list can still pick one.
      if (c.kind !== "subscription" && !this.simple && this.models.length && c.kind === "apikey") {
        this.view = "all";
        return;
      }
      if (c.kind === "subscription") return this.connectInPlace(c);
      this.openBrainSetup();
      return;
    }
    if (c.kind === "subscription") {
      // Next step: which of this CLI's models (its default is preselected).
      if (c.chatBackend) {
        this.openCliModels(c.chatBackend);
        return;
      }
      this.close();
      return;
    }
    if (c.kind === "local") {
      const locals = this.localModels();
      // More than one local model (Ollama + llama.cpp servers…): let the user pick.
      if (locals.length > 1) {
        this.view = "local";
        return;
      }
      const next = this.isLocal(this.value) && locals.includes(this.value!) ? this.value! : locals[0];
      if (next) void this.select(next);
      else this.close();
      return;
    }
    // My API key: the agent's own model (or the pinned non-local one).
    if (this.overridden && this.value && !this.isLocal(this.value)) {
      this.close();
      this.toAgentRoute();
      return;
    }
    if (this.defaultModel && this.isLocal(this.defaultModel) && !this.simple) {
      this.view = "all";
      return;
    }
    void this.select(DEFAULT_ID);
  }

  private openCliModels(backend: CliBackendId) {
    this.cliModelsFor = backend;
    this.view = "cli-models";
    void loadCliModels(this.client).then((m) => {
      if (Object.keys(m).length) this.cliModels = m;
    });
  }

  /** Pick a model for the CLI (null = its default); switches the thread to that CLI. */
  private pickCliModel(backend: CliBackendId, model: string | null) {
    this.close();
    this.emit("route-select", { route: { mode: "cli", backend, ...(model ? { model } : {}) }, model });
  }

  private renderCliModels(backend: CliBackendId) {
    const entry = cliModelEntry(backend, this.cliModels);
    const current = this.route?.mode === "cli" && this.route.backend === backend ? this.route : null;
    const active = effectiveCliModel(backend, current?.model, this.cliModels);
    const row = (id: string | null, name: string, sub: string, testid: string) => {
      const on = current ? (id === null ? !active.picked : active.picked && active.id === id) : id === null;
      return html`<button
        class="mp-opt ${on ? "mp-opt--on" : ""}"
        role="option"
        aria-selected=${on ? "true" : "false"}
        data-testid=${testid}
        @click=${() => this.pickCliModel(backend, id)}
      >
        <span class="mp-opt-main">
          <span class="mp-opt-name">${name}</span>
          ${sub ? html`<span class="mp-opt-id">${sub}</span>` : nothing}
        </span>
        ${on ? html`<span class="mp-check">${checkIcon}</span>` : nothing}
      </button>`;
    };
    const menu = html`
      <div
        class="mp-menu mp-choices mp-cli-models bc-scope ${this.sheetMode ? "mp-menu--sheet" : ""}"
        popover="manual"
        role="dialog"
        aria-label="${CLI_LABELS[backend]} model"
        data-testid="mp-cli-models"
        data-backend=${backend}
        tabindex="-1"
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Escape") {
            e.preventDefault();
            this.close();
          }
        }}
      >
        ${this.sheetMode ? html`<div class="mp-grab" aria-hidden="true"></div>` : nothing}
        <button class="mp-back" data-testid="mp-back-choices" @click=${() => (this.view = "choices")}>
          ${backIcon}<span>Back to choices</span>
        </button>
        <div class="mp-ch-head">
          <div class="mp-ch-title">
            <ib-provider-logo provider=${backend} size="18"></ib-provider-logo>
            ${CLI_LABELS[backend]} model
          </div>
          <div class="mp-ch-sub">
            Only ${CLI_LABELS[backend]} answers this chat. If it can't, you'll see why. InfiniBot never switches to another model on its own.
          </div>
        </div>
        <div class="mp-ch-body" role="listbox">
          ${row(null, `Default · ${entry.defaultLabel}`, entry.defaultModel ?? "the CLI's own setting", `mp-cli-model-default`)}
          ${entry.models.length ? html`<div class="mp-ch-label">${CLI_LABELS[backend]} models</div>` : nothing}
          ${entry.models
            .filter((m) => m.id !== entry.defaultModel)
            .map((m) => row(m.id, m.label, m.id === m.label ? "" : m.id, `mp-cli-model-${m.id}`))}
          ${!entry.models.length
            ? html`<p class="mp-ch-note">${CLI_LABELS[backend]} uses the model it is signed in with. Type a different one in the Agent | CLI switcher's Model field.</p>`
            : nothing}
        </div>
      </div>
    `;
    return this.sheetMode ? html`<div class="mp-backdrop" popover="manual" @click=${() => this.close()}></div>${menu}` : menu;
  }

  /** This picker's status, else the last one any picker loaded (new chats re-mount the picker). */
  private cliStatus() {
    return this.cli.status ?? lastCliStatus;
  }

  private renderChoices() {
    const { subs, other } = this.choiceCards();
    const st = this.cliStatus();
    const subsLoading = !st && !this.cli.missing && !this.cli.error;
    const subsHidden = this.cli.missing || st?.available === false;
    const fix = (c: BrainChoiceCard) => (c.state === "signin" ? "Sign in" : c.state === "setup" ? "Set up" : undefined);
    const card = (c: BrainChoiceCard) =>
      renderBrainChoiceCard(c, { testid: `mp-choice-${c.id}`, onPick: () => this.pickChoice(c), fixLabel: fix(c) });
    const skeletons = (n: number) =>
      Array.from({ length: n }, () => html`<div class="sob-opt iob-have__card is-skeleton" aria-hidden="true"></div>`);
    const menu = html`
      <div
        class="mp-menu mp-choices bc-scope ${this.sheetMode ? "mp-menu--sheet" : ""}"
        popover="manual"
        role="dialog"
        aria-label="Choose your assistant's brain"
        data-testid="mp-choices"
        tabindex="-1"
        @keydown=${(e: KeyboardEvent) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          this.close();
          this.renderRoot.querySelector<HTMLButtonElement>(".mp-trigger")?.focus();
        }}
      >
        ${this.sheetMode ? html`<div class="mp-grab" aria-hidden="true"></div>` : nothing}
        <div class="mp-ch-head">
          <div class="mp-ch-title">Which of these do you already have?</div>
          <div class="mp-ch-sub">Pick the one you use and InfiniBot connects to it, so you don't pay twice.</div>
        </div>
        <div class="mp-ch-body">
          ${subsHidden
            ? st?.unavailableReason
              ? html`<p class="mp-ch-note" data-testid="mp-choices-subs-off">${st.unavailableReason}</p>`
              : nothing
            : html`<div class="mp-ch-label">Your subscription</div>
                <div class="iob-have" role="list" data-testid="mp-choices-subs">
                  ${subsLoading ? skeletons(4) : subs.map(card)}
                </div>
                ${this.cliBlockedReason ? html`<p class="mp-ch-note" data-testid="mp-choices-blocked">${this.cliBlockedReason}</p>` : nothing}`}
          <div class="mp-ch-label">${subsHidden ? "Choose" : "Or"}</div>
          <div class="iob-have" role="list" data-testid="mp-choices-other">
            ${this.loading && this.models.length === 0 ? skeletons(2) : other.map(card)}
          </div>
        </div>
        ${this.simple
          ? nothing
          : html`<button class="mp-ch-all" data-testid="mp-all-models" @click=${() => this.openAll()}>
              <span>All models, thinking &amp; filters</span><span class="mp-ch-all-n">${this.usableTotal || ""}</span>${fwdIcon}
            </button>`}
      </div>
    `;
    return this.sheetMode ? html`<div class="mp-backdrop" popover="manual" @click=${() => this.close()}></div>${menu}` : menu;
  }

  /** "Run a model on this computer" → the local models, one row each. */
  private renderLocal() {
    // Every installed local model, stopped / unreachable engines included:
    // picking one starts its engine.
    const locals = this.models.filter((m) => !m.unconfigured && isLocalModel(m));
    const ids = locals.map((m) => m.id);
    const activeId = ids[Math.min(this.activeIndex, Math.max(0, ids.length - 1))];
    const menu = html`
      <div
        class="mp-menu mp-local bc-scope ${this.sheetMode ? "mp-menu--sheet" : ""}"
        popover="manual"
        role="dialog"
        aria-label="Models on this computer"
        data-testid="mp-local"
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Escape") {
            e.preventDefault();
            this.view = "choices";
          }
        }}
      >
        ${this.sheetMode ? html`<div class="mp-grab" aria-hidden="true"></div>` : nothing}
        <button class="mp-back" data-testid="mp-back-choices" @click=${() => (this.view = "choices")}>
          ${backIcon}<span>Back to choices</span>
        </button>
        <div class="mp-ch-head">
          <div class="mp-ch-title">Models on this computer</div>
          <div class="mp-ch-sub">Free and private. A stopped engine starts when you pick its model.</div>
        </div>
        <div class="mp-list" role="listbox">
          ${locals.map((m) => this.renderOption(m, true, activeId, ids))}
        </div>
      </div>
    `;
    return this.sheetMode ? html`<div class="mp-backdrop" popover="manual" @click=${() => this.close()}></div>${menu}` : menu;
  }

  private openAll() {
    this.view = "all";
    void this.updateComplete.then(() => {
      if (!this.sheetMode) this.searchInput?.focus({ preventScroll: true });
      this.scrollActiveIntoView(true);
    });
  }

  /** "Free tier" / "Free models" / "Local" chip for a provider header. */
  private providerFreeTag(provider: string) {
    const free = this.providerInfo.get(provider)?.free;
    if (!free) return nothing;
    const title = `${free.note} Source: ${free.source}${free.verified ? ` (verified ${free.verified})` : ""}`;
    return html`<span class="mp-tag mp-tag--free mp-free--${free.kind}" title=${title}>${free.label}</span>`;
  }

  private renderDefaultRow(activeId: string | undefined) {
    const d = this.labelFor(this.defaultModel);
    const on = !this.overridden;
    return html`
      <div
        class="mp-opt mp-opt--default ${on ? "mp-opt--on" : ""} ${activeId === DEFAULT_ID ? "mp-opt--active" : ""}"
        role="option"
        aria-selected=${on ? "true" : "false"}
        @click=${() => void this.select(DEFAULT_ID)}
        @mouseenter=${() => (this.activeIndex = 0)}
      >
        <span class="mp-opt-main">
          <span class="mp-opt-name">Agent default</span>
          <span class="mp-opt-id">${this.defaultModel ? html`${d.provider ? `${d.provider} · ` : ""}${d.name}` : this.defaultLabel}</span>
        </span>
        ${on ? html`<span class="mp-check">${checkIcon}</span>` : nothing}
      </div>
    `;
  }

  private renderOption(m: ModelOption, mine: boolean, activeId: string | undefined, ids: string[]) {
    const on = this.overridden && m.id === this.value;
    const ctx = formatCtx(m.contextWindow);
    const pending = this.pendingId === m.id;
    const { model } = splitModelRef(m.id);
    const local = getLocalRuntimesState().models.find(
      (l) =>
        l.provider === m.provider &&
        l.model.replace(/:latest$/, "") === model.replace(/:latest$/, ""),
    );
    const isLocal = isLocalModel(m);
    const run = isLocal ? this.runStateFor(m) : null;
    // "Your models" and "On this machine" span providers, so their rows say which one they belong to.
    const sub =
      mine || isLocal ? `${m.provider ?? ""}${m.name !== model ? ` · ${model}` : ""}` : m.name !== model ? model : "";
    return html`
      <div
        class="mp-opt ${on ? "mp-opt--on" : ""} ${activeId === m.id ? "mp-opt--active" : ""} ${m.unavailable ? "mp-opt--gone" : ""}"
        role="option"
        aria-selected=${on ? "true" : "false"}
        data-model-id=${m.id}
        title=${m.unavailable ? `${m.id} — the provider reported this model as not found` : m.id}
        @click=${() => void this.select(m.id)}
        @mouseenter=${() => (this.activeIndex = Math.max(0, ids.indexOf(m.id)))}
      >
        <span class="mp-opt-main">
          <span class="mp-opt-name">${m.name}</span>
          ${sub ? html`<span class="mp-opt-id">${sub}</span>` : nothing}
        </span>
        <span class="mp-tags">
          ${run
            ? html`<span class="mp-tag mp-run mp-run--${run.tone}" data-testid="mp-run-state" title=${run.title}
                ><span class="mp-run-dot" aria-hidden="true"></span>${run.label}</span
              >`
            : nothing}
          ${local?.speed?.tokensPerSec !== undefined
            ? html`<span
                class="mp-tag mp-tag--speed"
                title="Last run: ${local.speed.source === "engine" ? "reported by the engine" : "measured from the stream"}"
                >${formatTps(local.speed.tokensPerSec)}</span
              >`
            : nothing}
          ${m.unavailable ? html`<span class="mp-tag mp-tag--gone">Unavailable</span>` : nothing}
          ${isLocal ? nothing : this.freeTag(m)}
          ${m.reasoning && !isLocal ? html`<span class="mp-tag">Reasoning</span>` : nothing}
          ${modelHasCapability(m, "vision") && !isLocal ? html`<span class="mp-tag">Vision</span>` : nothing}
          ${ctx ? html`<span class="mp-tag mp-tag--dim">${ctx}</span>` : nothing}
        </span>
        ${local
          ? html`<button
              class="mp-pin mp-pin--gear"
              title="Model settings"
              aria-label="Settings for ${m.name}"
              @click=${(e: Event) => {
                e.stopPropagation();
                openLocalModelSettings(local);
              }}
            >${gearIcon}</button>`
          : nothing}
        ${pending
          ? html`<span class="mp-spin" aria-label="Saving"></span>`
          : on
            ? html`<span class="mp-check">${checkIcon}</span>`
            : nothing}
        ${mine
          ? m.pinned
            ? html`<button
                class="mp-pin mp-pin--remove"
                title="Remove from your models"
                aria-label="Remove ${m.name} from your models"
                ?disabled=${Boolean(this.pendingId)}
                @click=${(e: Event) => {
                  e.stopPropagation();
                  void this.removeMine(m.id);
                }}
              >${removeIcon}</button>`
            : html`<span class="mp-pin mp-pin--ghost" aria-hidden="true"></span>`
          : html`<button
              class="mp-pin"
              title="Add to your models"
              aria-label="Add ${m.name} to your models"
              ?disabled=${Boolean(this.pendingId)}
              @click=${(e: Event) => {
                e.stopPropagation();
                void this.changeAllowlist(m.id, "add");
              }}
            >${plusIcon}</button>`}
      </div>
    `;
  }

  /** Run / load state of a local model's engine (from localRuntimes.status). */
  private runStateFor(m: ModelOption): { label: string; tone: "on" | "busy" | "off" | "err"; title: string } | null {
    const status = getLocalRuntimesState().status;
    if (!status?.enabled || !m.provider) return m.available === false ? { label: "Offline", tone: "off", title: "Engine not reachable" } : null;
    const rt: RuntimeStatus | undefined = status.runtimes.find((r) => r.providers.includes(m.provider!));
    if (!rt) return null;
    const { model } = splitModelRef(m.id);
    const bare = (n: string) => n.replace(/:latest$/, "");
    if (rt.kind === "ollama" && rt.state === "ready") {
      const loaded = rt.loadedModels.some((l) => bare(l.name) === bare(model ?? ""));
      return loaded
        ? { label: "Loaded", tone: "on", title: `${rt.label}: in memory` }
        : { label: "On disk", tone: "off", title: `${rt.label}: loads when you pick it` };
    }
    switch (rt.state) {
      case "ready":
        return { label: "Running", tone: "on", title: `${rt.label} is running` };
      case "starting":
        return { label: "Starting", tone: "busy", title: `${rt.label} is starting` };
      case "stopping":
        return { label: "Stopping", tone: "busy", title: `${rt.label} is stopping` };
      case "failed":
        return { label: "Failed", tone: "err", title: rt.error ? `${rt.label}: ${rt.error}` : `${rt.label} failed to start` };
      case "unavailable":
        return { label: "Offline", tone: "off", title: `${rt.label} is not reachable` };
      default:
        return { label: "Stopped", tone: "off", title: `${rt.label} is stopped. Picking this model starts it.` };
    }
  }

  /**
   * "CLI logins": the subscription CLIs (Claude Code, Codex, Gemini…) in the
   * chat picker, listed with the models so every brain is in one place.
   * Picking one opens that CLI's model step (or its sign-in).
   */
  private renderCliLogins() {
    if (!this.brainChoices || this.simple) return nothing;
    const q = this.filter.search.trim().toLowerCase();
    const cards = this.choiceCards().subs.filter((c) => !q || `${c.title} ${c.id}`.toLowerCase().includes(q));
    if (!cards.length) return nothing;
    return html`<div class="mp-group-head mp-group-head--mine mp-group-head--cli" data-testid="mp-section-cli-logins">
        <span class="mp-sec-ico">${icons.terminal}</span>
        <span class="mp-group-name">CLI logins</span>
        <span class="mp-group-count">${cards.length}</span>
      </div>
      ${cards.map(
        (c) => html`<button
          class="mp-opt mp-opt--cli ${c.state === "in-use" ? "mp-opt--on" : ""}"
          data-testid="mp-cli-login-${c.id}"
          ?disabled=${c.disabled}
          @click=${() => this.pickChoice(c)}
        >
          ${c.logo ? html`<ib-provider-logo provider=${c.logo} size="18"></ib-provider-logo>` : nothing}
          <span class="mp-opt-main">
            <span class="mp-opt-name">${c.title}</span>
            ${c.desc ? html`<span class="mp-opt-id">${c.desc}</span>` : nothing}
          </span>
          <span class="mp-tags">
            <span class="mp-tag ${c.state === "in-use" || c.state === "ready" ? "mp-tag--dim" : ""}">${c.stateLabel}</span>
          </span>
          ${fwdIcon}
        </button>`,
      )}`;
  }

  /** GPU + engines, collapsed to one line so it never squeezes the list. */
  private renderGpuStrip() {
    const status = getLocalRuntimesState().status;
    if (!status?.enabled || status.runtimes.length === 0) return nothing;
    const running = status.runtimes.filter((r) => r.state === "ready").length;
    const busy = status.runtimes.some((r) => r.state === "starting" || r.state === "stopping") || Boolean(status.swap);
    const gpu = status.gpu;
    return html`<div class="mp-gpu ${this.gpuOpen ? "mp-gpu--open" : ""}">
      <button
        class="mp-gpu-toggle"
        data-testid="mp-gpu-toggle"
        aria-expanded=${this.gpuOpen ? "true" : "false"}
        @click=${() => {
          this.gpuOpen = !this.gpuOpen;
        }}
      >
        <span class="mp-sec-ico">${cpuIcon}</span>
        <span class="mp-gpu-title">GPU &amp; engines</span>
        <span class="mp-gpu-sum">
          ${gpu ? `${(gpu.usedMb / 1024).toFixed(1)} / ${(gpu.totalMb / 1024).toFixed(0)} GB · ` : ""}${busy
            ? "switching…"
            : `${running} of ${status.runtimes.length} running`}
        </span>
        <span class="mp-gpu-chev">${this.gpuOpen ? icons.chevronUp : icons.chevronDown}</span>
      </button>
      ${this.gpuOpen ? html`<ib-gpu-runtimes compact class="mp-gpu-panel"></ib-gpu-runtimes>` : nothing}
    </div>`;
  }

  private toggleOffline(provider: string, open: boolean) {
    const next = new Map(this.offlineToggled);
    next.set(provider, open);
    this.offlineToggled = next;
  }

  /** `models` = the provider's matching models when its group is open, else null. */
  private renderOffline(provider: string, count: number, models: ModelOption[] | null) {
    const s = this.setup?.provider === provider ? this.setup : null;
    const free = this.providerInfo.get(provider)?.free;
    const freeHint = !free
      ? ""
      : free.kind === "local"
        ? "Runs locally, no API cost — set up"
        : free.kind === "free-tier"
          ? "Free tier available — connect"
          : "Free models available — connect";
    const freeTitle = free
      ? `${free.note} Source: ${free.source}${free.verified ? ` (verified ${free.verified})` : ""}`
      : "";
    return html`
      <div class="mp-offline ${free ? "mp-offline--free" : ""}" data-provider=${provider}>
        <div
          class="mp-opt mp-opt--disabled ${count ? "mp-opt--expandable" : ""}"
          title="${provider} has no API key or login configured"
          role=${count ? "button" : "presentation"}
          aria-expanded=${count ? (models ? "true" : "false") : nothing}
          @click=${() => count && this.toggleOffline(provider, !models)}
        >
          <span class="mp-badge mp-badge--off">${providerMonogram(provider)}</span>
          <span class="mp-opt-main">
            <span class="mp-opt-name">
              ${provider}
              ${free ? html`<span class="mp-tag mp-tag--free mp-free--${free.kind}" title=${freeTitle}>${free.label}</span>` : nothing}
            </span>
            ${free
              ? html`<span class="mp-opt-hint mp-opt-hint--free" title=${freeTitle}>
                  ${freeHint}${count ? ` · ${count} model${count === 1 ? "" : "s"}` : ""}
                </span>`
              : html`<span class="mp-opt-hint">
                  <span class="mp-lock">${lockIcon}</span>
                  ${count ? `${count} model${count === 1 ? "" : "s"} · ` : ""}needs an API key
                </span>`}
          </span>
          ${count ? html`<span class="mp-chev ${models ? "mp-chev--open" : ""}">${chevron}</span>` : nothing}
          ${s
            ? nothing
            : html`<button
                class="mp-link"
                @click=${(e: Event) => {
                  e.stopPropagation();
                  this.setup = { provider, key: "", saving: false, error: "" };
                  void this.updateComplete.then(() =>
                    this.renderRoot.querySelector<HTMLInputElement>(".mp-setup input")?.focus(),
                  );
                }}
              >Connect</button>`}
        </div>
        ${s
          ? html`<div class="mp-setup" @keydown=${(e: KeyboardEvent) => e.stopPropagation()}>
              <input
                type="password"
                autocomplete="off"
                placeholder="Paste your ${provider} API key"
                .value=${s.key}
                @input=${(e: Event) => (this.setup = { ...s, key: (e.target as HTMLInputElement).value })}
                @keydown=${(e: KeyboardEvent) => {
                  if (e.key === "Enter") void this.saveSetup();
                  if (e.key === "Escape") this.setup = null;
                }}
              />
              <button class="mp-btn" ?disabled=${s.saving} @click=${() => (this.setup = null)}>Cancel</button>
              <button class="mp-btn mp-btn--primary" ?disabled=${s.saving} @click=${() => this.saveSetup()}>
                ${s.saving ? "Saving…" : "Save"}
              </button>
              ${free?.keyUrl
                ? html`<a class="mp-setup-link" href=${free.keyUrl} target="_blank" rel="noopener noreferrer">Get a free ${provider} key</a>`
                : nothing}
              ${s.error ? html`<div class="mp-setup-err">${s.error}</div>` : nothing}
            </div>`
          : nothing}
        ${models
          ? models.map((m) => {
              const ctx = formatCtx(m.contextWindow);
              return html`<div class="mp-opt mp-opt--locked" aria-disabled="true" title="${m.id} — connect ${provider} to use it">
                <span class="mp-opt-main"><span class="mp-opt-name">${m.name}</span></span>
                <span class="mp-tags">
                  ${this.freeTag(m)}
                  ${m.reasoning ? html`<span class="mp-tag">Reasoning</span>` : nothing}
                  ${modelHasCapability(m, "vision") ? html`<span class="mp-tag">Vision</span>` : nothing}
                  ${ctx ? html`<span class="mp-tag mp-tag--dim">${ctx}</span>` : nothing}
                </span>
              </div>`;
            })
          : nothing}
      </div>
    `;
  }

  private renderThinking() {
    const provider = splitModelRef(this.value).provider;
    const binary = isBinaryThinkingProvider(provider);
    const localLevel = this.selectedLocalRow()?.settings.inference?.thinkingLevel as string | undefined;
    // A local model's own Thinking level shows when the session inherits.
    const current = resolveThinkLevelDisplay(
      this.thinkingLevel || (localLevel && localLevel !== "default" ? localLevel : ""),
      binary,
    );
    const levels = resolveThinkLevelOptions(provider);
    return html`
      <div class="mp-think">
        <span class="mp-think-label">Thinking</span>
        <div class="mp-seg" role="radiogroup" aria-label="Thinking level">
          ${levels.map(
            (lvl) => html`<button
              class="mp-seg-btn ${current === lvl ? "mp-seg-btn--on" : ""}"
              role="radio"
              aria-checked=${current === lvl ? "true" : "false"}
              title=${lvl ? `Thinking: ${lvl}` : "Inherit the agent's thinking level"}
              @click=${() => this.pickThinking(lvl, binary)}
            >${lvl || "auto"}</button>`,
          )}
        </div>
      </div>
    `;
  }

  static styles = [css`${unsafeCSS(BRAIN_CARD_CSS)}`, css`
    :host {
      display: inline-block;
      min-width: 0;
      --mp-surface: var(--g-surface-strong, var(--bg-elevated));
      --mp-hover: var(--g-surface-hover, var(--bg-hover));
      --mp-border: var(--g-border, var(--border));
      --mp-border-strong: var(--g-border-strong, var(--border-strong));
      --mp-accent: var(--g-primary, var(--accent));
      --mp-accent-soft: var(--g-primary-muted, var(--accent-subtle));
      --mp-radius: var(--g-radius, 14px);
      --mp-radius-sm: var(--g-radius-sm, 10px);
    }
    *, *::before, *::after { box-sizing: border-box; }
    button { font: inherit; color: inherit; }
    svg { width: 14px; height: 14px; flex: none; }
    .mp { position: relative; min-width: 0; }

    .mp-trigger {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      max-width: 100%;
      min-width: 0;
      padding: 6px 10px;
      border: 1px solid transparent;
      border-radius: var(--mp-radius-sm);
      background: transparent;
      color: var(--muted);
      font-size: 13px;
      cursor: pointer;
    }
    .mp-trigger:hover, .mp-trigger--open { background: var(--mp-hover); color: var(--text); }
    .mp-trigger:focus-visible { outline: 2px solid var(--mp-accent); outline-offset: 1px; }
    .mp-trig-icon { display: inline-flex; }
    .mp-trig-provider { white-space: nowrap; }
    .mp-dot { color: var(--muted); }
    .mp-trig-model {
      min-width: 0;
      max-width: 240px;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
      color: var(--text-strong, var(--text));
      font-weight: 500;
    }
    .mp-pill {
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 999px;
      border: 1px solid var(--mp-border);
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .mp-chev { display: inline-flex; color: var(--muted); }

    .mp-badge {
      display: inline-grid;
      place-items: center;
      width: 20px;
      height: 20px;
      flex: none;
      border-radius: 6px;
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.02em;
      color: var(--mp-accent);
      background: var(--mp-accent-soft);
      border: 1px solid color-mix(in srgb, var(--mp-accent) 35%, transparent);
    }
    .mp-badge--off { color: var(--muted); background: transparent; border-color: var(--mp-border); }

    /*
     * Top-layer popover (popover="manual"): placed by place() with inline
     * left/top|bottom/width/max-height, so no ancestor overflow can clip it.
     * The fallback values below only apply before the first placement.
     */
    .mp-menu {
      position: fixed;
      inset: auto;
      top: 0;
      left: 0;
      margin: 0;
      padding: 0;
      z-index: 1000;
      display: flex;
      flex-direction: column;
      width: min(420px, calc(100vw - 24px));
      max-height: min(76vh, 720px);
      border-radius: var(--mp-radius);
      border: 1px solid var(--mp-border-strong);
      background: var(--popover, var(--mp-surface));
      color: var(--text);
      box-shadow: var(--g-shadow, var(--shadow-xl)), 0 0 0 1px color-mix(in srgb, var(--mp-accent) 10%, transparent);
      overflow: hidden;
    }
    .mp-menu[popover]:not(:popover-open) { display: none; }
    .mp-menu--sheet {
      left: 0;
      right: 0;
      bottom: 0;
      width: 100%;
      max-height: 86vh;
      border-radius: var(--mp-radius) var(--mp-radius) 0 0;
      border-bottom: 0;
      padding-bottom: env(safe-area-inset-bottom, 0px);
    }
    .mp-backdrop {
      position: fixed;
      inset: 0;
      width: auto;
      height: auto;
      margin: 0;
      padding: 0;
      border: 0;
      z-index: 999;
      background: color-mix(in srgb, var(--bg, #000) 55%, transparent);
    }
    .mp-backdrop[popover]:not(:popover-open) { display: none; }
    .mp-grab {
      width: 40px;
      height: 4px;
      margin: 8px auto 2px;
      border-radius: 999px;
      background: var(--mp-border-strong);
    }
    .mp-sheet-title { padding: 4px 16px 0; font-weight: 600; color: var(--text-strong, var(--text)); }

    .mp-search {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 8px;
      padding: 0 6px 0 10px;
      border-radius: var(--mp-radius-sm);
      border: 1px solid var(--mp-border);
      background: var(--input, transparent);
    }
    .mp-search:focus-within { border-color: var(--mp-accent); }
    .mp-search-icon { display: inline-flex; color: var(--muted); }
    .mp-search input {
      flex: 1;
      min-width: 0;
      padding: 9px 0;
      border: 0;
      background: transparent;
      color: var(--text);
      font: inherit;
      font-size: 14px;
      outline: none;
    }
    .mp-filter-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px 8px;
      border: 1px solid transparent;
      border-radius: 8px;
      background: transparent;
      color: var(--muted);
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    .mp-filter-btn:hover { background: var(--mp-hover); color: var(--text); }
    .mp-filter-btn--on { color: var(--mp-accent); border-color: color-mix(in srgb, var(--mp-accent) 35%, transparent); }
    .mp-count {
      display: inline-grid;
      place-items: center;
      min-width: 16px;
      height: 16px;
      padding: 0 4px;
      border-radius: 999px;
      background: var(--mp-accent);
      color: var(--accent-foreground, var(--bg));
      font-size: 10px;
      font-weight: 700;
    }

    .mp-filters { display: flex; flex-direction: column; gap: 6px; padding: 0 8px 8px; }
    .mp-chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .mp-chip {
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--mp-border);
      background: transparent;
      color: var(--muted);
      font-size: 11px;
      cursor: pointer;
      white-space: nowrap;
    }
    .mp-chip:hover { background: var(--mp-hover); color: var(--text); }
    .mp-chip--on { background: var(--mp-accent-soft); border-color: var(--mp-accent); color: var(--mp-accent); }

    .mp-list {
      flex: 1 1 auto;
      /* The list never gets squeezed away by the parts around it. */
      min-height: min(160px, 40vh);
      overflow-y: auto;
      overscroll-behavior: contain;
      touch-action: pan-y;
      -webkit-overflow-scrolling: touch;
      scroll-padding-top: 34px;
      padding: 0 6px 6px;
      border-top: 1px solid color-mix(in srgb, var(--mp-border) 60%, transparent);
    }
    .mp-group-head {
      position: sticky;
      top: 0;
      z-index: 1;
      margin-top: 6px;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 8px;
      background: var(--popover, var(--mp-surface));
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .mp-group-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mp-group-count { font-weight: 500; letter-spacing: 0; text-transform: none; }
    .mp-group-head--mine { color: var(--mp-accent); }
    .mp-more { padding: 10px; text-align: center; font-size: 11px; color: var(--muted); }

    .mp-filter-row { display: flex; align-items: flex-start; gap: 8px; }
    .mp-filter-label {
      flex: none;
      width: 76px;
      padding-top: 4px;
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .mp-filter-row .mp-chips { flex: 1; min-width: 0; max-height: 84px; overflow-y: auto; }
    .mp-chip--off:not(.mp-chip--on) { border-style: dashed; opacity: 0.7; }
    .mp-chip-n { opacity: 0.65; font-family: var(--mono); font-size: 10px; }

    .mp-bar {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 0 12px 8px;
      font-size: 11px;
      color: var(--muted);
    }
    .mp-result { white-space: nowrap; }
    .mp-switch {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      user-select: none;
      white-space: nowrap;
    }
    .mp-switch input { position: absolute; opacity: 0; width: 0; height: 0; }
    .mp-switch-track {
      position: relative;
      width: 26px;
      height: 15px;
      border-radius: 999px;
      border: 1px solid var(--mp-border-strong);
      background: transparent;
      transition: background 120ms ease, border-color 120ms ease;
    }
    .mp-switch-track::after {
      content: "";
      position: absolute;
      top: 2px;
      left: 2px;
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--muted);
      transition: transform 120ms ease, background 120ms ease;
    }
    .mp-switch input:checked + .mp-switch-track { background: var(--mp-accent-soft); border-color: var(--mp-accent); }
    .mp-switch input:checked + .mp-switch-track::after { transform: translateX(11px); background: var(--mp-accent); }
    .mp-switch input:focus-visible + .mp-switch-track { outline: 2px solid var(--mp-accent); outline-offset: 2px; }
    .mp-switch:hover { color: var(--text); }

    .mp-pin {
      display: inline-grid;
      place-items: center;
      width: 24px;
      height: 24px;
      flex: none;
      padding: 0;
      border: 1px solid transparent;
      border-radius: 7px;
      background: transparent;
      color: var(--muted);
      cursor: pointer;
      opacity: 0.55;
    }
    .mp-pin svg { width: 13px; height: 13px; }
    .mp-opt:hover .mp-pin, .mp-opt--active .mp-pin, .mp-pin:focus-visible { opacity: 1; }
    .mp-pin:hover { border-color: var(--mp-border-strong); color: var(--mp-accent); background: var(--mp-hover); }
    .mp-pin--remove:hover { color: var(--danger, #e5484d); }
    .mp-pin[disabled] { cursor: default; opacity: 0.3; }
    .mp-pin--ghost { visibility: hidden; }
    .mp-pin--gear { opacity: 0.85; }
    .mp-pin--gear svg { width: 15px; height: 15px; }
    .mp-tag--free {
      color: var(--mp-accent);
      border-color: color-mix(in srgb, var(--mp-accent) 40%, transparent);
      font-weight: 600;
      letter-spacing: 0;
      text-transform: none;
    }
    /* Free = filled gold; Free tier = outlined gold; Local = dashed outline. */
    .mp-free--free { background: var(--mp-accent-soft); }
    .mp-free--free-tier { background: transparent; }
    .mp-free--local { background: transparent; border-style: dashed; }
    .mp-tag--gone { color: var(--danger, #e5484d); border-color: color-mix(in srgb, var(--danger, #e5484d) 45%, transparent); }
    .mp-opt--gone .mp-opt-name { text-decoration: line-through; opacity: 0.6; }
    .mp-chip--free { flex: none; border-color: color-mix(in srgb, var(--mp-accent) 45%, transparent); color: var(--mp-accent); font-weight: 600; }
    .mp-bar-gap { flex: 1; }
    .mp-hint { padding: 6px 10px 2px; font-size: 11px; color: var(--muted); }
    .mp-notice {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      margin: 8px 2px 4px;
      padding: 8px 10px;
      border: 1px solid color-mix(in srgb, var(--danger, #e5484d) 45%, transparent);
      border-radius: var(--mp-radius-sm);
      background: color-mix(in srgb, var(--danger, #e5484d) 10%, transparent);
      font-size: 12px;
      color: var(--text);
    }
    .mp-notice-text { flex: 1; min-width: 180px; }
    .mp-opt-hint--free { color: var(--mp-accent); }
    .mp-opt-name .mp-tag { margin-left: 6px; vertical-align: 1px; }
    .mp-setup-link { flex-basis: 100%; font-size: 11px; color: var(--mp-accent); }

    .mp-toast {
      position: fixed;
      left: 50%;
      bottom: 28px;
      z-index: 80;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      max-width: min(420px, calc(100vw - 32px));
      padding: 8px 14px;
      transform: translateX(-50%);
      border-radius: 999px;
      border: 1px solid var(--mp-border-strong);
      background: var(--popover, var(--mp-surface));
      box-shadow: var(--g-shadow, var(--shadow-xl));
      color: var(--text);
      font-size: 12px;
      pointer-events: none;
      animation: mp-toast-in 160ms ease-out;
    }
    .mp-toast-icon { display: inline-flex; color: var(--mp-accent); }
    .mp-toast--err { border-color: var(--danger, #e5484d); border-radius: var(--mp-radius-sm); }
    @keyframes mp-toast-in { from { opacity: 0; transform: translate(-50%, 6px); } }

    /* Compact: small trigger (the menu is placed against it like any other). */
    :host([compact]) .mp-trigger {
      padding: 4px 6px 4px 5px;
      gap: 5px;
      font-size: 12px;
      border-color: var(--mp-border);
    }
    :host([compact]) .mp-trig-provider,
    :host([compact]) .mp-dot,
    :host([compact]) .mp-pill { display: none; }
    :host([compact]) .mp-trig-model { max-width: 112px; }

    .mp-opt {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      color: var(--text);
      min-height: 40px;
      padding: 7px 10px;
      border: 0;
      border-radius: var(--mp-radius-sm);
      background: transparent;
      text-align: left;
      font-size: 13px;
      cursor: pointer;
    }
    .mp-opt--active { background: var(--mp-hover); }
    .mp-opt--on { background: var(--mp-accent-soft); }
    .mp-opt--on .mp-opt-name { color: var(--mp-accent); }
    .mp-opt--default { margin-top: 6px; }
    .mp-opt--disabled { cursor: default; color: var(--muted); }
    .mp-opt-main { display: flex; flex-direction: column; flex: 1; min-width: 0; }
    .mp-opt-name {
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
      color: var(--text-strong, var(--text));
    }
    .mp-opt--disabled .mp-opt-name { color: var(--muted); }
    .mp-opt-id {
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
      font-size: 11px;
      color: var(--muted);
      font-family: var(--mono);
    }
    .mp-tags { display: inline-flex; gap: 4px; flex: none; }
    .mp-tag {
      padding: 1px 6px;
      border-radius: 6px;
      border: 1px solid var(--mp-border);
      font-size: 10px;
      color: var(--muted);
      white-space: nowrap;
    }
    .mp-tag--dim { font-family: var(--mono); }
    .mp-tag--speed { font-family: var(--mono); color: var(--mp-text, inherit); font-weight: 600; }
    .mp-check { display: inline-flex; color: var(--mp-accent); }
    .mp-lock { display: inline-flex; color: var(--muted); }
    .mp-lock svg { width: 11px; height: 11px; }
    .mp-opt-hint { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--muted); }
    .mp-opt--expandable { cursor: pointer; }
    .mp-opt--expandable:hover { background: var(--mp-hover); }
    .mp-chev--open svg { transform: rotate(180deg); }
    .mp-opt--locked { cursor: default; min-height: 32px; padding: 4px 10px 4px 38px; opacity: 0.6; }
    .mp-offline-head {
      position: sticky;
      top: 0;
      z-index: 2;
      background: var(--popover, var(--mp-surface));
      display: flex;
      justify-content: space-between;
      margin-top: 10px;
      padding: 8px 8px 4px;
      border-top: 1px solid color-mix(in srgb, var(--mp-border) 60%, transparent);
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .mp-link {
      border: 0;
      background: transparent;
      color: var(--mp-accent);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      padding: 4px 6px;
      border-radius: 6px;
    }
    .mp-link:hover { background: var(--mp-accent-soft); }

    .mp-setup {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding: 4px 10px 10px 40px;
    }
    .mp-setup input {
      flex: 1 1 180px;
      min-width: 0;
      padding: 7px 10px;
      border-radius: 8px;
      border: 1px solid var(--mp-border);
      background: var(--input, transparent);
      color: var(--text);
      font: inherit;
      font-size: 13px;
      outline: none;
    }
    .mp-setup input:focus { border-color: var(--mp-accent); }
    .mp-setup-err { flex-basis: 100%; font-size: 12px; color: var(--danger); }
    .mp-btn {
      padding: 6px 12px;
      border-radius: 8px;
      border: 1px solid var(--mp-border);
      background: transparent;
      font-size: 12px;
      cursor: pointer;
    }
    .mp-btn:hover { background: var(--mp-hover); }
    .mp-btn--primary { border-color: var(--mp-accent); background: var(--mp-accent-soft); color: var(--mp-accent); font-weight: 600; }
    .mp-btn[disabled] { opacity: 0.6; cursor: default; }

    .mp-empty {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 22px 12px;
      font-size: 13px;
      color: var(--muted);
    }
    .mp-spin {
      width: 14px;
      height: 14px;
      border-radius: 50%;
      border: 2px solid var(--mp-border);
      border-top-color: var(--mp-accent);
      animation: mp-spin 0.8s linear infinite;
    }
    @keyframes mp-spin { to { transform: rotate(360deg); } }

    .mp-think {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border-top: 1px solid color-mix(in srgb, var(--mp-border) 60%, transparent);
    }
    .mp-think-label { font-size: 12px; color: var(--muted); flex: none; }
    .mp-seg {
      display: flex;
      flex: 1;
      min-width: 0;
      overflow-x: auto;
      padding: 2px;
      gap: 2px;
      border-radius: 9px;
      border: 1px solid var(--mp-border);
      scrollbar-width: none;
    }
    .mp-seg-btn {
      flex: 1 0 auto;
      padding: 4px 8px;
      border: 0;
      border-radius: 7px;
      background: transparent;
      color: var(--muted);
      font-size: 11px;
      cursor: pointer;
      text-transform: capitalize;
    }
    .mp-seg-btn:hover { color: var(--text); }
    .mp-seg-btn--on { background: var(--mp-accent-soft); color: var(--mp-accent); font-weight: 600; }

    @media (max-width: 520px) {
      .mp-trig-provider, .mp-dot, .mp-pill { display: none; }
      .mp-trig-model { max-width: 34vw; }
      .mp-tags .mp-tag:not(.mp-tag--dim):not(.mp-tag--free):not(.mp-tag--gone):not(.mp-tag--speed) { display: none; }
      .mp-opt { min-height: 44px; }
      .mp-pin { width: 32px; height: 32px; opacity: 0.8; }
    }

    /* ── plain brain choices + CLI trigger ─────────────────── */
    .mp-trig-logo { flex-shrink: 0; }
    .mp-choices:focus { outline: none; }
    .mp-trig-folder {
      font-size: 11px; font-weight: 550; color: var(--text-strong, var(--text)); padding: 2px 7px; border-radius: 999px;
      background: color-mix(in srgb, var(--text, #fff) 10%, transparent); border: 1px solid var(--mp-border-strong); max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .mp-menu.mp-choices:not(.mp-menu--sheet) { width: min(580px, calc(100vw - 24px)); }
    .mp-menu.mp-local:not(.mp-menu--sheet) { width: min(520px, calc(100vw - 24px)); }

    /* Sections: On this machine · Your models · CLI logins · Cloud */
    .mp-sec-ico { display: inline-flex; width: 16px; height: 16px; color: var(--mp-accent); flex: none; }
    .mp-sec-ico svg { width: 15px; height: 15px; }
    .mp-group-head--local, .mp-group-head--cli { color: color-mix(in srgb, var(--mp-accent) 80%, var(--muted)); }
    .mp-section-label {
      display: flex; align-items: center; gap: 7px; margin: 12px 8px 0; padding-top: 10px;
      border-top: 1px solid color-mix(in srgb, var(--mp-accent) 22%, transparent);
      font-size: 10px; font-weight: 650; letter-spacing: 0.14em; text-transform: uppercase;
      color: color-mix(in srgb, var(--mp-accent) 75%, var(--muted));
    }
    .mp-section-label svg { width: 13px; height: 13px; }
    .mp-opt--cli { width: 100%; border: 0; background: none; text-align: left; font: inherit; }
    .mp-opt--cli > svg { width: 13px; height: 13px; color: var(--muted); }
    .mp-run { display: inline-flex; align-items: center; gap: 5px; }
    .mp-run-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex: none; }
    .mp-run--on { color: #6fd0a0; border-color: color-mix(in srgb, #6fd0a0 35%, transparent); }
    .mp-run--on .mp-run-dot { box-shadow: 0 0 6px rgba(111, 208, 160, 0.7); }
    .mp-run--busy { color: var(--mp-accent); }
    .mp-run--busy .mp-run-dot { animation: mp-pulse 1.2s ease-in-out infinite; }
    .mp-run--off { color: var(--muted); }
    .mp-run--err { color: var(--danger, #ff7a7a); }
    @keyframes mp-pulse { 50% { opacity: 0.35; } }

    /* GPU & engines: one line; expands under the list without squeezing it. */
    .mp-gpu { flex: none; border-top: 1px solid color-mix(in srgb, var(--mp-border) 70%, transparent); }
    .mp-gpu-toggle {
      display: flex; align-items: center; gap: 8px; width: 100%; min-height: 36px; padding: 6px 12px;
      border: 0; background: linear-gradient(180deg, color-mix(in srgb, var(--mp-accent) 5%, transparent), transparent);
      color: var(--muted); font-size: 12px; cursor: pointer; text-align: left;
    }
    .mp-gpu-toggle:hover, .mp-gpu-toggle:focus-visible { color: var(--text); background: var(--mp-hover); outline: none; }
    .mp-gpu-title { font-size: 10.5px; font-weight: 650; letter-spacing: 0.08em; text-transform: uppercase; color: var(--mp-accent); }
    .mp-gpu-sum { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; text-align: right; }
    .mp-gpu-chev { display: inline-flex; }
    .mp-gpu-chev svg { width: 14px; height: 14px; }
    .mp-gpu-panel { display: block; max-height: min(220px, 27vh); overflow-y: auto; overscroll-behavior: contain; touch-action: pan-y; }
    .mp-ch-head { padding: 14px 16px 4px; }
    .mp-ch-title { font-size: 15px; font-weight: 650; color: var(--sob-fg); letter-spacing: -0.01em; display: flex; align-items: center; gap: 8px; }
    .mp-cli-models .mp-ch-body { display: flex; flex-direction: column; gap: 2px; padding-top: 8px; }
    .mp-cli-models .mp-opt { min-height: 44px; }
    .mp-ch-sub { font-size: 12px; color: var(--sob-fg-3); margin-top: 3px; line-height: 1.4; }
    .mp-ch-body { padding: 4px 12px 12px; overflow-y: auto; min-height: 0; overscroll-behavior: contain; touch-action: pan-y; -webkit-overflow-scrolling: touch; }
    .mp-ch-label {
      margin: 12px 4px 8px; font: 600 10px/1 var(--sob-mono); letter-spacing: 0.12em; text-transform: uppercase; color: var(--sob-fg-3);
    }
    .mp-ch-note { margin: 8px 4px 0; font-size: 12px; color: var(--sob-fg-3); }
    .mp-ch-all {
      display: flex; align-items: center; gap: 8px; margin: 0; padding: 12px 16px; min-height: 44px;
      border: 0; border-top: 1px solid var(--mp-border); background: none; color: var(--sob-fg); font: inherit; font-size: 13px; font-weight: 550;
      cursor: pointer; text-align: left;
    }
    .mp-ch-all:hover, .mp-ch-all:focus-visible { background: var(--mp-hover); color: var(--sob-gold); outline: none; }
    .mp-ch-all svg, .mp-back svg { width: 15px; height: 15px; flex-shrink: 0; }
    .mp-ch-all-n { margin-left: auto; font-size: 11px; color: var(--sob-fg-3); font-variant-numeric: tabular-nums; }
    .mp-back {
      display: inline-flex; align-items: center; gap: 4px; align-self: flex-start; margin: 8px 8px 0; padding: 6px 8px; min-height: 32px;
      border: 0; border-radius: 8px; background: none; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer;
    }
    .mp-back:hover, .mp-back:focus-visible { color: var(--text-strong, var(--text)); background: var(--mp-hover); outline: none; }
  `];
}

declare global {
  interface HTMLElementTagNameMap {
    "webchat-model-picker": WebchatModelPicker;
  }
}
