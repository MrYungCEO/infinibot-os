/**
 * Simple mode surfaces:
 *   <ib-mode-switch>      "Simple view" on/off switch (sidebars, Settings, Apps)
 *   <ib-simple-sidebar>   the Essentials sidebar (New chat, ⌘K search over chats
 *                         AND every page, the 7 essentials, pinned apps under
 *                         Apps, recent chats, the switch, Settings)
 *   <ib-explore-more>     "What Advanced adds" sheet
 *   renderSimpleModeBanner()  slim banner on advanced pages opened in Simple
 *
 * State lives in controllers/ui-mode.ts (server-side per-user preference).
 */

import { renderDesktopUpdateNotice } from "./sidebar-update-widget.js";
import { trFmt, trUi } from "../i18n/runtime.js";
import { bindPluginUpdates, onPluginUpdates, pluginUpdatesSnapshot } from "../controllers/plugin-updates.js";
import { prefetchChatHistory } from "../controllers/chat";
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import {
  CHAT_SESSIONS_CHANGED_EVENT,
  deleteChatSession,
  fetchChatSessionsPage,
  isSessionListEvent,
  matchesSessionSearch,
  notifyChatSessionsChanged,
  relTimeAgo,
  renameChatSession,
  sessionTitle,
  webchatPathForKey,
} from "../chat/chat-sessions";
import { isCliMemberId, memberIdentityCss, renderMemberAvatar } from "../features/group_chat/member-identity";
import { bucketByDate } from "../chat/date-buckets";
import { attachNavClient, navStatusFor, subscribeNavStatus } from "../chat/nav-status-store";
import { navStatusAria, navStatusCss, renderNavAvatar, renderNavInline } from "../chat/nav-status-ui";
import { ensureGroupPhotos, groupPhotoUrl, subscribeGroupPhotos } from "../chat/group-photo-store";
import "../chat/agent-contacts";
import { withoutContactSessions } from "../chat/agent-contacts-store";
import { isGroupChatKey } from "../../../../src/shared/group-chat/keys.js";
import {
  ADVANCED_FEATURES,
  SIMPLE_NAV_ITEMS,
  SIMPLE_SETTINGS_TAB,
  UI_MODE_EVENT,
  getUiMode,
  setUiMode,
  type AdvancedFeature,
  type UiMode,
} from "../controllers/ui-mode";
import { icons } from "../icons";
import "../components/topbar-mega-nav";
import { isChatPanelModalOpen } from "../chat-panels/chat-panel-modal";
import { closeAllPanelModals } from "../chat-panels/panel-nav";
import "../../styles/simple-mode.css";
import { iconForTab, inferBasePathFromPathname, pathForTab, titleForTab, type Tab } from "../navigation";
import type { GatewaySessionRow } from "../types";
import { JET_CHANGED } from "../jet/index";
import {
  isModulePinned,
  onNavModulesChange,
  pinnedModuleIds,
  pinnedModules,
  pinnedPageTabs,
  reorderPagePins,
  setModulePinned,
  setPagePinned,
} from "../controllers/nav-modules";
import { moduleById, navHomeForTab, type ModuleId } from "../../../../src/shared/nav-model.js";
import { moduleEntryTab, searchFeatures } from "../nav-catalog";

type Client = {
  request: <T = unknown>(method: string, params?: unknown) => Promise<T>;
  subscribe?: (fn: (evt: { event?: string; payload?: unknown }) => void) => () => void;
};

/** Open a chat (or a fresh one) on the full-page Chat via the app router. */
export function openWebchat(key: string | null): void {
  const base = inferBasePathFromPathname(window.location.pathname);
  window.history.pushState({}, "", webchatPathForKey(key, base));
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.dispatchEvent(new CustomEvent("infinibot:webchat-new", { detail: { key } }));
}

/** Navigate to a tab through the app router (pushState + popstate). */
export function openTab(tab: Tab): void {
  const base = inferBasePathFromPathname(window.location.pathname);
  window.history.pushState({}, "", pathForTab(tab, base));
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export const SIMPLE_NAV_OPEN_EVENT = "infinibot:simple-nav-open";
export const EXPLORE_OPEN_EVENT = "infinibot:explore-more";

// ── shared tokens ─────────────────────────────────────────────────────────

const tokens = css`
  :host {
    --sm-gold: var(--g-primary, #d4af37);
    --sm-gold-soft: color-mix(in srgb, var(--sm-gold) 14%, transparent);
    --sm-gold-line: color-mix(in srgb, var(--sm-gold) 32%, transparent);
    --sm-fg: var(--g-fg, #f5f5f4);
    --sm-dim: color-mix(in srgb, var(--sm-fg) 58%, transparent);
    --sm-faint: color-mix(in srgb, var(--sm-fg) 38%, transparent);
    --sm-line: color-mix(in srgb, var(--sm-fg) 8%, transparent);
    --sm-hover: color-mix(in srgb, var(--sm-fg) 6%, transparent);
    --sm-ease: cubic-bezier(0.2, 0.8, 0.2, 1);
    font-family: inherit;
    color: var(--sm-fg);
  }
  button {
    font: inherit;
    color: inherit;
  }
  svg {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
  }
`;

// ── <ib-mode-switch> ──────────────────────────────────────────────────────
//
// One "Simple view" switch: on = the essentials sidebar ("simple"), off = the
// full menu ("advanced"). Stored values are unchanged.

@customElement("ib-mode-switch")
export class IbModeSwitch extends LitElement {
  /** "full" = labelled switch row; "icon" = one round toggle (slim rails). */
  @property({ reflect: true }) variant: "full" | "icon" = "full";
  @state() private mode: UiMode = getUiMode();

  private onMode = (): void => {
    this.mode = getUiMode();
  };

  connectedCallback(): void {
    super.connectedCallback();
    this.mode = getUiMode();
    window.addEventListener(UI_MODE_EVENT, this.onMode);
  }

  disconnectedCallback(): void {
    window.removeEventListener(UI_MODE_EVENT, this.onMode);
    super.disconnectedCallback();
  }

  private pick(mode: UiMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    void setUiMode(mode);
  }

  static styles = [
    tokens,
    css`
      :host {
        display: block;
      }
      .sw {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        box-sizing: border-box;
        min-height: 40px;
        padding: 6px 8px 6px 10px;
        border: 1px solid var(--sm-line);
        border-radius: 12px;
        background: color-mix(in srgb, var(--sm-fg) 3%, transparent);
        cursor: pointer;
        text-align: left;
        transition: border-color 0.2s, background 0.2s;
      }
      .sw:hover {
        border-color: var(--sm-gold-line);
      }
      .txt {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 1px;
      }
      .t {
        font-size: 13px;
        font-weight: 600;
        color: var(--sm-fg);
        white-space: nowrap;
      }
      .d {
        font-size: 11.5px;
        color: var(--sm-dim);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .track {
        position: relative;
        flex-shrink: 0;
        width: 36px;
        height: 20px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--sm-fg) 14%, transparent);
        transition: background 0.2s;
      }
      .knob {
        position: absolute;
        top: 2px;
        left: 2px;
        width: 16px;
        height: 16px;
        border-radius: 50%;
        background: var(--sm-fg);
        box-shadow: 0 1px 3px #0008;
        transition: transform 0.22s var(--sm-ease);
      }
      .sw[aria-checked="true"] .track {
        background: linear-gradient(180deg, #f1d27a, var(--sm-gold));
      }
      .sw[aria-checked="true"] .knob {
        transform: translateX(16px);
        background: #16120a;
      }
      .sw:focus-visible,
      .icon:focus-visible {
        outline: 2px solid var(--sm-gold-line);
        outline-offset: 2px;
      }
      .icon {
        display: grid;
        place-items: center;
        width: 36px;
        height: 36px;
        border-radius: 12px;
        border: 1px solid var(--sm-line);
        background: none;
        cursor: pointer;
        color: var(--sm-dim);
      }
      .icon:hover {
        color: var(--sm-gold);
        border-color: var(--sm-gold-line);
      }
      @media (prefers-reduced-motion: reduce) {
        .knob,
        .track {
          transition: none;
        }
      }
    `,
  ];

  render() {
    const on = this.mode === "simple";
    const next: UiMode = on ? "advanced" : "simple";
    if (this.variant === "icon") {
      const label = on ? "Simple view is on. Turn off to see every page" : "Turn on Simple view";
      return html`<button
        class="icon"
        type="button"
        role="switch"
        aria-checked=${String(on)}
        data-testid="mode-switch-icon"
        title=${label}
        aria-label=${label}
        @click=${() => this.pick(next)}
      >
        ${on ? icons.layoutGrid : icons.sparkles}
      </button>`;
    }
    return html`<button
      class="sw"
      type="button"
      role="switch"
      aria-checked=${String(on)}
      data-testid="mode-switch"
      data-mode=${this.mode}
      title=${on ? "Turn off to see every page, plugin and tool in the sidebar" : "Turn on to keep only the essentials in the sidebar"}
      @click=${() => this.pick(next)}
    >
      <span class="txt">
        <span class="t">Simple view</span>
        <span class="d">${on ? "Only the essentials" : "Showing every page"}</span>
      </span>
      <span class="track" aria-hidden="true"><span class="knob"></span></span>
    </button>`;
  }
}

// ── <ib-explore-more> ─────────────────────────────────────────────────────

const FEATURE_ICON: Record<string, TemplateResult> = {
  agents: icons.bot,
  workflows: icons.automation,
  phones: icons.smartphone,
  trading: icons.chart,
  crypto: icons.zap,
  business: icons.briefcase,
  inbox: icons.inbox,
  channels: icons.send,
  images: icons.image,
  research: icons.globe,
  terminals: icons.terminal,
  plugins: icons.puzzle,
};

@customElement("ib-explore-more")
export class IbExploreMore extends LitElement {
  @property({ type: Boolean, reflect: true }) open = false;

  private onOpen = (): void => {
    this.open = true;
  };
  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.open) this.open = false;
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(EXPLORE_OPEN_EVENT, this.onOpen);
    window.addEventListener("keydown", this.onKey);
  }

  disconnectedCallback(): void {
    window.removeEventListener(EXPLORE_OPEN_EVENT, this.onOpen);
    window.removeEventListener("keydown", this.onKey);
    super.disconnectedCallback();
  }

  private openFeature(f: AdvancedFeature): void {
    this.open = false;
    openTab(f.tab);
  }

  private goAdvanced(): void {
    this.open = false;
    void setUiMode("advanced");
  }

  static styles = [
    tokens,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 1200;
        display: none;
      }
      :host([open]) {
        display: grid;
        place-items: center;
      }
      .scrim {
        position: absolute;
        inset: 0;
        background: color-mix(in srgb, #000 62%, transparent);
        backdrop-filter: blur(6px);
        -webkit-backdrop-filter: blur(6px);
        animation: fade 0.2s ease;
      }
      .sheet {
        position: relative;
        box-sizing: border-box;
        width: min(720px, calc(100vw - 32px));
        max-height: min(720px, calc(100dvh - 48px));
        overflow: auto;
        padding: 30px 30px 24px;
        border-radius: 24px;
        background:
          radial-gradient(
            120% 70% at 50% 0%,
            color-mix(in srgb, var(--sm-gold) 9%, transparent),
            transparent 60%
          ),
          color-mix(in srgb, #0b0b0d 94%, transparent);
        border: 1px solid var(--sm-gold-line);
        box-shadow:
          0 40px 120px #000a,
          inset 0 1px 0 color-mix(in srgb, #fff 6%, transparent);
        animation: rise 0.28s var(--sm-ease);
      }
      .kicker {
        font-size: 11px;
        letter-spacing: 0.16em;
        text-transform: uppercase;
        color: var(--sm-gold);
        font-weight: 700;
      }
      h2 {
        margin: 8px 0 6px;
        font-size: 24px;
        font-weight: 650;
        letter-spacing: -0.01em;
      }
      p.lead {
        margin: 0 0 22px;
        color: var(--sm-dim);
        font-size: 14px;
        line-height: 1.55;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
        gap: 10px;
      }
      .card {
        display: flex;
        gap: 12px;
        align-items: flex-start;
        text-align: left;
        padding: 14px;
        border-radius: 16px;
        border: 1px solid var(--sm-line);
        background: color-mix(in srgb, var(--sm-fg) 2.5%, transparent);
        cursor: pointer;
        transition:
          border-color 0.2s,
          background 0.2s,
          transform 0.2s var(--sm-ease);
      }
      .card:hover {
        border-color: var(--sm-gold-line);
        background: var(--sm-gold-soft);
        transform: translateY(-1px);
      }
      .ico {
        display: grid;
        place-items: center;
        width: 32px;
        height: 32px;
        border-radius: 10px;
        color: var(--sm-gold);
        background: var(--sm-gold-soft);
        flex-shrink: 0;
      }
      .t {
        font-size: 14px;
        font-weight: 600;
      }
      .d {
        margin-top: 3px;
        font-size: 12.5px;
        line-height: 1.45;
        color: var(--sm-dim);
      }
      .foot {
        display: flex;
        gap: 10px;
        justify-content: flex-end;
        align-items: center;
        margin-top: 22px;
        flex-wrap: wrap;
      }
      .note {
        margin-right: auto;
        font-size: 12.5px;
        color: var(--sm-faint);
      }
      .btn {
        border-radius: 999px;
        padding: 10px 18px;
        font-size: 13.5px;
        font-weight: 600;
        cursor: pointer;
        border: 1px solid var(--sm-line);
        background: none;
      }
      .btn--gold {
        border-color: transparent;
        color: #111;
        background: linear-gradient(180deg, #f1d27a, var(--sm-gold));
        box-shadow: 0 8px 28px color-mix(in srgb, var(--sm-gold) 28%, transparent);
      }
      .x {
        position: absolute;
        top: 16px;
        right: 16px;
        width: 34px;
        height: 34px;
        display: grid;
        place-items: center;
        border-radius: 10px;
        border: 0;
        background: none;
        color: var(--sm-dim);
        cursor: pointer;
      }
      .x:hover {
        background: var(--sm-hover);
      }
      @keyframes fade {
        from {
          opacity: 0;
        }
      }
      @keyframes rise {
        from {
          opacity: 0;
          transform: translateY(10px) scale(0.985);
        }
      }
      @media (max-width: 600px) {
        :host([open]) {
          place-items: end center;
        }
        .sheet {
          width: 100vw;
          border-radius: 22px 22px 0 0;
          padding: 24px 18px 20px;
          max-height: 86dvh;
        }
        .grid {
          grid-template-columns: 1fr;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .scrim,
        .sheet {
          animation: none;
        }
      }
    `,
  ];

  render() {
    if (!this.open) return nothing;
    return html`<div class="scrim" @click=${() => (this.open = false)}></div>
      <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="explore-title" data-testid="explore-more">
        <button class="x" type="button" aria-label="Close" @click=${() => (this.open = false)}>${icons.x}</button>
        <div class="kicker">Explore more</div>
        <h2 id="explore-title">InfiniBot can do a lot more</h2>
        <p class="lead">
          Your sidebar keeps the essentials. Open anything below to try it, pin the apps you use from Apps, or show
          everything in the sidebar.
        </p>
        <div class="grid">
          ${ADVANCED_FEATURES.map(
            (
              f,
            ) => html`<button class="card" type="button" data-feature=${f.id} @click=${() => this.openFeature(f)}>
              <span class="ico">${FEATURE_ICON[f.id] ?? icons.sparkles}</span>
              <span><div class="t">${f.label}</div><div class="d">${f.blurb}</div></span>
            </button>`,
          )}
        </div>
        <div class="foot">
          <span class="note">You can turn Simple view back on at any time.</span>
          <button class="btn" type="button" @click=${() => (this.open = false)}>Not now</button>
          <button class="btn btn--gold" type="button" data-testid="explore-go-advanced" @click=${() => this.goAdvanced()}>
            Show every page
          </button>
        </div>
      </div>`;
  }
}

// ── <ib-simple-sidebar> ───────────────────────────────────────────────────

/** Window event: the full-page Chat opens its "New group chat" dialog. */
export const WEBCHAT_NEW_GROUP_EVENT = "infinibot:webchat-new-group";
/** Session flag for the dialog when Chat isn't mounted yet (it opens on mount). */
export const WEBCHAT_NEW_GROUP_FLAG = "infinibot.webchat.pendingNewGroup";

/** Open Chat's "New group chat" dialog (navigating to Chat first when needed). */
export function requestNewGroupChat(onChat: boolean): void {
  if (onChat) {
    window.dispatchEvent(new CustomEvent(WEBCHAT_NEW_GROUP_EVENT));
    return;
  }
  try {
    sessionStorage.setItem(WEBCHAT_NEW_GROUP_FLAG, "1");
  } catch {
    /* storage off: the event below still reaches a mounted Chat */
  }
  openWebchat(null);
  window.setTimeout(() => window.dispatchEvent(new CustomEvent(WEBCHAT_NEW_GROUP_EVENT)), 60);
}

type SimpleSectionId = "chats" | "groups";
type GroupMember = { id: string; name: string };
const COLLAPSE_STORAGE_KEY = "infinibot.simpleSidebar.collapsed";
/** Unpinned rows a section shows before "Show N more". */
const SECTION_ROW_LIMIT = 8;

function readCollapsed(): Record<SimpleSectionId, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem(COLLAPSE_STORAGE_KEY) ?? "{}") as Partial<Record<SimpleSectionId, unknown>>;
    return { chats: v.chats === true, groups: v.groups === true };
  } catch {
    return { chats: false, groups: false };
  }
}

function writeCollapsed(v: Record<SimpleSectionId, boolean>): void {
  try {
    localStorage.setItem(COLLAPSE_STORAGE_KEY, JSON.stringify(v));
  } catch {
    /* ignore */
  }
}

/** "Research Lead" → "RL", "coder" → "CO". */
function memberInitials(m: GroupMember): string {
  const src = (m.name || m.id || "?").trim();
  const words = src.split(/[\s_\-.]+/).filter(Boolean);
  const s = words.length > 1 ? words[0][0] + words[1][0] : src.slice(0, 2);
  return s.toUpperCase();
}

// v2 (12-17): the 720–1023 px range used to be the phone shell; a collapsed
// rail remembered from then hid every label. Start everyone labelled again.
const RAIL_STORAGE_KEY = "infinibot.simpleSidebar.rail.v2";
function readRail(): boolean {
  try {
    return globalThis.localStorage?.getItem(RAIL_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}
/** Lucide bell (same glyph as the Advanced topbar bell). */
const bellIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>`;
const sidebarToggleIcon = html`<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg>`;

const pinIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76V6h6v4.76a2 2 0 0 0 1.11 1.79l1.78.9A2 2 0 0 1 19 15.24V17H5v-1.76a2 2 0 0 1 1.11-1.79l1.78-.9A2 2 0 0 0 9 10.76z"/><path d="M8 6h8"/></svg>`;

function chatKeyFromPath(pathname: string): string | null {
  const m = /\/webchat\/([^/?#]+)\/?$/.exec(pathname);
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

@customElement("ib-simple-sidebar")
export class IbSimpleSidebar extends LitElement {
  @property({ attribute: false }) client: Client | null = null;
  @property({ attribute: false }) currentTab: Tab = "webchat";
  @property({ type: Boolean }) connected = false;
  /** Brand name shown at the top (white-label aware). */
  @property() brand = "InfiniBot";
  /** Brand logo URL (falls back to a gold monogram). */
  @property() logo = "";
  /** Drawer state below 720 px. */
  @property({ type: Boolean, reflect: true }) open = false;
  /** Desktop: collapsed to an icon rail (same idea as Advanced's sidebar collapse). Remembered. */
  @property({ type: Boolean, reflect: true }) rail = readRail();
  @property({ type: Boolean, attribute: "voice-live" }) voiceLive = false;
  @property({ attribute: false }) onVoice: (() => void) | null = null;
  /** Opens the app-wide notifications panel (Simple has no top bar bell). */
  @property({ attribute: false }) onNotifications: (() => void) | null = null;
  @property({ type: Number }) notifCount = 0;
  @property({ type: Boolean, attribute: "notif-open" }) notifOpen = false;

  @state() private sessions: GatewaySessionRow[] = [];
  @state() private loaded = false;
  @state() private search = "";
  @state() private activeKey: string | null = chatKeyFromPath(window.location.pathname);
  @state() private menuKey: string | null = null;
  @state() private renamingKey: string | null = null;
  @state() private collapsed: Record<SimpleSectionId, boolean> = readCollapsed();
  /** Sections showing every row instead of the newest SECTION_ROW_LIMIT. */
  @state() private expanded: Record<SimpleSectionId, boolean> = { chats: false, groups: false };
  /** Group key → members (from groupchat.get), refreshed when the row's updatedAt moves. */
  @state() private groupMembers = new Map<string, { at: number | null; members: GroupMember[]; title?: string }>();
  /** Plugins with a newer version out (the "Plugin updates" pill; Plugins isn't in the Simple menu). */
  @state() private pluginUpdates = pluginUpdatesSnapshot().available;
  private offPluginUpdates: (() => void) | null = null;
  /** Pinned modules ("Add to sidebar"), listed under Apps. */
  @state() private pinned: ModuleId[] = pinnedModuleIds();
  private offNavModules: (() => void) | null = null;
  private searchInput: HTMLInputElement | null = null;
  /** ⌘K / Ctrl+K anywhere outside the chat composer → search every page. */
  private onCmdK = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    if (e.key.toLowerCase() !== "k") return;
    e.preventDefault();
    this.open = true;
    if (this.rail) this.rail = false;
    void this.updateComplete.then(() => {
      this.searchInput ??= this.renderRoot.querySelector<HTMLInputElement>(".search input");
      this.searchInput?.focus();
      this.searchInput?.select();
    });
  };

  private unsub: (() => void) | null = null;
  private refreshTimer: number | null = null;
  private subscribedClient: Client | null = null;
  private membersInFlight = new Set<string>();
  private offNavStatus: (() => void) | null = null;
  private offGroupPhotos: (() => void) | null = null;

  private onSessionsChanged = (): void => this.scheduleRefresh(150);
  private onRoute = (): void => {
    this.activeKey = chatKeyFromPath(window.location.pathname);
    if (this.activeKey && !this.sessions.some((s) => s.key === this.activeKey))
      this.scheduleRefresh(800);
  };
  private onOpenEvt = (): void => {
    this.open = true;
  };
  private onDocClick = (e: MouseEvent): void => {
    if (!this.menuKey) return;
    if (!e.composedPath().some((n) => (n as HTMLElement)?.classList?.contains?.("menu")))
      this.menuKey = null;
  };

  private onJetChanged = () => this.requestUpdate();

  connectedCallback(): void {
    this.offNavStatus = subscribeNavStatus(() => this.requestUpdate());
    this.offGroupPhotos = subscribeGroupPhotos(() => this.requestUpdate());
    super.connectedCallback();
    window.addEventListener(CHAT_SESSIONS_CHANGED_EVENT, this.onSessionsChanged);
    window.addEventListener("popstate", this.onRoute);
    window.addEventListener(SIMPLE_NAV_OPEN_EVENT, this.onOpenEvt);
    window.addEventListener(JET_CHANGED, this.onJetChanged);
    document.addEventListener("click", this.onDocClick, true);
    this.offPluginUpdates = onPluginUpdates((snap) => {
      this.pluginUpdates = snap.available;
    });
    this.offNavModules = onNavModulesChange(() => {
      this.pinned = pinnedModuleIds();
    });
    this.pinned = pinnedModuleIds();
    window.addEventListener("keydown", this.onCmdK);
    // pushState doesn't fire popstate: a new chat's first message moves the URL.
    this.routePoll = window.setInterval(() => {
      const k = chatKeyFromPath(window.location.pathname);
      if (k !== this.activeKey) this.onRoute();
    }, 700);
  }

  private routePoll: number | null = null;

  disconnectedCallback(): void {
    this.offNavStatus?.();
    this.offNavStatus = null;
    this.offGroupPhotos?.();
    this.offGroupPhotos = null;
    window.removeEventListener(CHAT_SESSIONS_CHANGED_EVENT, this.onSessionsChanged);
    window.removeEventListener("popstate", this.onRoute);
    window.removeEventListener(SIMPLE_NAV_OPEN_EVENT, this.onOpenEvt);
    window.removeEventListener(JET_CHANGED, this.onJetChanged);
    document.removeEventListener("click", this.onDocClick, true);
    this.offPluginUpdates?.();
    this.offPluginUpdates = null;
    this.offNavModules?.();
    this.offNavModules = null;
    window.removeEventListener("keydown", this.onCmdK);
    if (this.routePoll) window.clearInterval(this.routePoll);
    if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
    this.unsub?.();
    this.unsub = null;
    this.subscribedClient = null;
    super.disconnectedCallback();
  }

  protected updated(changed: PropertyValues<this>): void {
    if ((changed.has("client") || changed.has("connected")) && this.client && this.connected) {
      if (this.subscribedClient !== this.client) {
        this.unsub?.();
        this.subscribedClient = this.client;
        this.unsub =
          this.client.subscribe?.((evt) => {
            if (isSessionListEvent(evt, (k) => this.sessions.some((s) => s.key === k)))
              this.scheduleRefresh(400);
          }) ?? null;
      }
      void this.refresh();
      bindPluginUpdates(this.client as never);
    }
    if (changed.has("currentTab")) this.open = false;
  }

  private scheduleRefresh(ms: number): void {
    if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      void this.refresh();
    }, ms);
  }

  private async refresh(): Promise<void> {
    if (!this.client || !this.connected) return;
    try {
      const res = await fetchChatSessionsPage(this.client as never, {
        limit: 80,
        includeLastMessage: false,
      });
      this.sessions = res.sessions;
      void this.loadGroupMembers();
    } catch (err) {
      console.warn("[simple-sidebar] sessions.list failed", err);
    } finally {
      this.loaded = true;
    }
  }

  private groupsSupported(): boolean {
    const c = this.client as (Client & { supports?: (m: string) => boolean }) | null;
    return c?.supports?.("groupchat.create") ?? true;
  }

  /** Member initials for group rows: one groupchat.get per new/changed group. */
  private async loadGroupMembers(): Promise<void> {
    const c = this.client as (Client & { supports?: (m: string) => boolean }) | null;
    if (!c || c.supports?.("groupchat.get") === false) return;
    const todo = this.sessions
      .filter((r) => isGroupChatKey(r.key))
      .filter((r) => {
        const have = this.groupMembers.get(r.key);
        return !this.membersInFlight.has(r.key) && (!have || have.at !== (r.updatedAt ?? null));
      })
      .slice(0, 24);
    attachNavClient(c as never);
    void ensureGroupPhotos(c as never, this.sessions.filter((r) => isGroupChatKey(r.key)).map((r) => r.key));
    if (!todo.length) return;
    const next = new Map(this.groupMembers);
    await Promise.all(
      todo.map(async (r) => {
        this.membersInFlight.add(r.key);
        try {
          const g = await c.request<{ title?: string; members?: GroupMember[] }>("groupchat.get", { key: r.key });
          next.set(r.key, {
            at: r.updatedAt ?? null,
            members: Array.isArray(g?.members) ? g.members : [],
            title: g?.title,
          });
        } catch {
          next.set(r.key, { at: r.updatedAt ?? null, members: [] });
        } finally {
          this.membersInFlight.delete(r.key);
        }
      }),
    );
    this.groupMembers = next;
  }

  private go(tab: Tab): void {
    this.open = false;
    if (tab === "webchat") openWebchat(this.currentTab === "webchat" ? this.activeKey : null);
    else openTab(tab);
  }

  private newChat(): void {
    this.open = false;
    this.activeKey = null;
    openWebchat(null);
  }

  private newGroup(): void {
    this.open = false;
    requestNewGroupChat(this.currentTab === "webchat");
  }

  private openChat(key: string): void {
    this.open = false;
    this.activeKey = key;
    openWebchat(key);
  }

  private toggleRail(): void {
    this.rail = !this.rail;
    try {
      globalThis.localStorage?.setItem(RAIL_STORAGE_KEY, this.rail ? "1" : "0");
    } catch {
      /* private mode — collapse still works for this page load */
    }
  }

  private toggleSection(id: SimpleSectionId): void {
    this.collapsed = { ...this.collapsed, [id]: !this.collapsed[id] };
    writeCollapsed(this.collapsed);
  }

  private async rename(key: string, label: string): Promise<void> {
    this.renamingKey = null;
    if (!this.client) return;
    this.sessions = this.sessions.map((s) =>
      s.key === key ? { ...s, label: label || undefined } : s,
    );
    try {
      await renameChatSession(this.client as never, key, label);
    } catch (err) {
      console.warn("[simple-sidebar] rename failed", err);
      void this.refresh();
    }
  }

  private async togglePin(r: GatewaySessionRow): Promise<void> {
    this.menuKey = null;
    if (!this.client) return;
    const pinned = !r.pinned;
    this.sessions = this.sessions.map((s) => (s.key === r.key ? { ...s, pinned } : s));
    try {
      await this.client.request("sessions.patch", { key: r.key, pinned });
      notifyChatSessionsChanged({ key: r.key, reason: "patch", source: "simple-sidebar" });
    } catch (err) {
      console.warn("[simple-sidebar] pin failed", err);
      void this.refresh();
    }
  }

  private async deleteChat(key: string): Promise<void> {
    this.menuKey = null;
    if (!this.client) return;
    if (!window.confirm(isGroupChatKey(key) ? "Delete this group chat?" : "Delete this chat?")) return;
    this.sessions = this.sessions.filter((s) => s.key !== key);
    try {
      await deleteChatSession(this.client as never, key);
      if (this.activeKey === key) this.newChat();
    } catch (err) {
      console.warn("[simple-sidebar] delete failed", err);
      void this.refresh();
    }
  }

  private startRename(key: string): void {
    this.menuKey = null;
    this.renamingKey = key;
    void this.updateComplete.then(() =>
      (this.renderRoot.querySelector(".rename") as HTMLInputElement | null)?.select(),
    );
  }

  private rowTitle(r: GatewaySessionRow): string {
    if (!r.label && isGroupChatKey(r.key)) {
      const g = this.groupMembers.get(r.key);
      if (g?.title) return g.title;
      if (g?.members.length) return g.members.map((m) => m.name || m.id).join(", ");
    }
    return sessionTitle(r);
  }

  private rowMatches(r: GatewaySessionRow, q: string): boolean {
    if (matchesSessionSearch(r, q) || this.rowTitle(r).toLowerCase().includes(q.toLowerCase())) return true;
    const members = this.groupMembers.get(r.key)?.members ?? [];
    const lq = q.toLowerCase();
    return members.some((m) => `${m.name} ${m.id}`.toLowerCase().includes(lq));
  }

  static styles = [
    tokens,
    navStatusCss,
    memberIdentityCss,
    css`
      .sm-gphoto { width: 100%; height: 100%; border-radius: 50%; object-fit: cover; display: block; }
      .item > .nsa { margin-right: 10px; }
      :host {
        grid-area: nav;
        display: flex;
        min-height: 0;
        position: relative;
        z-index: 5;
        --sm-ivory: #f5e9c8;
        --sm-muted: #9a9488;
        --sm-mono: "JetBrains Mono", "SF Mono", ui-monospace, monospace;
        --sm-row-h: 36px;
        --sm-ease: cubic-bezier(0.22, 1, 0.36, 1);
      }
      .side {
        display: flex;
        flex-direction: column;
        width: 100%;
        min-width: 0;
        min-height: 0;
        padding: 14px 12px 12px;
        gap: 6px;
        box-sizing: border-box;
        background:
          linear-gradient(180deg, rgba(212, 175, 55, 0.05), transparent 220px),
          linear-gradient(180deg, rgba(10, 10, 13, 0.82), rgba(5, 5, 7, 0.9));
        border-right: 1px solid rgba(212, 175, 55, 0.16);
        box-shadow: inset -1px 0 0 rgba(255, 215, 100, 0.04);
        backdrop-filter: blur(24px) saturate(1.2);
        -webkit-backdrop-filter: blur(24px) saturate(1.2);
        overflow: hidden;
      }
      .head {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 2px 4px 10px;
      }
      .mark {
        width: 28px;
        height: 28px;
        border-radius: 9px;
        display: grid;
        place-items: center;
        font-weight: 800;
        font-size: 14px;
        color: #111;
        background: linear-gradient(145deg, #f3d98b, var(--sm-gold) 60%, #9c7a1f);
        box-shadow: 0 4px 16px color-mix(in srgb, var(--sm-gold) 30%, transparent);
      }
      .logo {
        width: 28px;
        height: 28px;
        border-radius: 9px;
        object-fit: contain;
      }
      .brand {
        font-size: 15.5px;
        font-weight: 650;
        letter-spacing: -0.005em;
        flex: 1;
        min-width: 0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .icon-btn.jet-summon.on {
        color: #f5d27e;
        filter: drop-shadow(0 0 6px rgba(240, 199, 102, 0.45));
      }
      .icon-btn {
        width: 34px;
        height: 34px;
        display: grid;
        place-items: center;
        border-radius: 10px;
        border: 0;
        background: none;
        color: var(--sm-dim);
        cursor: pointer;
        transition:
          background 0.18s var(--sm-ease),
          color 0.18s var(--sm-ease);
      }
      .icon-btn:hover {
        background: var(--sm-hover);
        color: var(--sm-fg);
      }
      .icon-btn.live {
        color: #111;
        background: var(--sm-gold);
      }
      .icon-btn.notif-bell {
        position: relative;
      }
      .icon-btn.notif-bell.on {
        color: var(--sm-fg);
        background: var(--sm-hover);
      }
      .icon-btn.notif-bell svg {
        width: 17px;
        height: 17px;
      }
      .notif-dot {
        position: absolute;
        top: 2px;
        right: 1px;
        min-width: 15px;
        height: 15px;
        padding: 0 3px;
        border-radius: 8px;
        background: #ef4444;
        color: #fff;
        font-size: 9px;
        font-weight: 700;
        line-height: 15px;
        text-align: center;
        pointer-events: none;
      }
      .close {
        display: none;
      }
      .new {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        padding: 10px 12px;
        border-radius: 12px;
        border: 1px solid rgba(212, 175, 55, 0.32);
        background: linear-gradient(135deg, rgba(212, 175, 55, 0.14), rgba(10, 10, 13, 0.5));
        box-shadow:
          inset 0 1px 0 rgba(255, 215, 100, 0.1),
          0 8px 24px rgba(0, 0, 0, 0.35);
        font-size: 14px;
        font-weight: 600;
        color: var(--sm-ivory);
        cursor: pointer;
        transition:
          border-color 0.22s var(--sm-ease),
          box-shadow 0.22s var(--sm-ease);
      }
      .new:hover {
        border-color: rgba(212, 175, 55, 0.55);
        box-shadow:
          inset 0 1px 0 rgba(255, 215, 100, 0.14),
          0 0 22px rgba(212, 175, 55, 0.16);
      }
      .new svg {
        color: var(--sm-gold);
      }
      .item {
        display: flex;
        align-items: center;
        gap: 11px;
        width: 100%;
        min-width: 0;
        padding: 8px 12px;
        border-radius: 10px;
        border: 0;
        background: none;
        font-size: 14px;
        color: color-mix(in srgb, var(--sm-fg) 82%, transparent);
        cursor: pointer;
        text-align: left;
        transition:
          background 0.18s var(--sm-ease),
          color 0.18s var(--sm-ease);
        box-sizing: border-box;
      }
      .item svg {
        color: var(--sm-dim);
      }
      .item:hover {
        background: var(--sm-hover);
        color: var(--sm-fg);
      }
      .item.active {
        background: var(--sm-gold-soft);
        color: var(--sm-fg);
      }
      .item.active svg {
        color: var(--sm-gold);
      }
      .search {
        display: flex;
        align-items: center;
        gap: 9px;
        padding: 0 10px 0 12px;
        border-radius: 11px;
        background: rgba(10, 10, 13, 0.6);
        border: 1px solid rgba(212, 175, 55, 0.14);
        transition:
          border-color 0.2s var(--sm-ease),
          box-shadow 0.2s var(--sm-ease);
      }
      .search:focus-within {
        border-color: rgba(212, 175, 55, 0.45);
        box-shadow: 0 0 0 3px rgba(212, 175, 55, 0.08);
      }
      .search svg {
        color: var(--sm-faint);
        width: 15px;
        height: 15px;
      }
      .search input {
        flex: 1;
        min-width: 0;
        border: 0;
        outline: 0;
        background: none;
        color: var(--sm-fg);
        font: inherit;
        font-size: 13.5px;
        padding: 9px 0;
      }
      .search input::placeholder {
        color: var(--sm-faint);
      }
      .search input::-webkit-search-cancel-button {
        filter: grayscale(1) brightness(1.4);
      }
      .nav {
        display: flex;
        flex-direction: column;
        gap: 1px;
        margin-top: 2px;
        padding-bottom: 8px;
        border-bottom: 1px solid var(--sm-line);
      }
      .apps-sub {
        display: flex;
        flex-direction: column;
        gap: 1px;
        margin: 1px 0 2px 14px;
        padding-left: 10px;
        border-left: 1px solid var(--sm-gold-line);
      }
      .item.sub {
        padding: 6px 10px;
        font-size: 13.5px;
      }
      .pins {
        display: flex;
        flex-direction: column;
        gap: 1px;
        margin-top: 8px;
        padding-top: 8px;
        border-top: 1px solid var(--sm-line);
      }
      .pins-h {
        padding: 0 10px 4px;
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.04em;
        color: var(--sm-faint);
      }
      .pin-row {
        position: relative;
        display: flex;
        align-items: center;
      }
      .pin-row .item {
        flex: 1;
        min-width: 0;
        padding-right: 34px;
      }
      .pin-row.dragging {
        opacity: 0.45;
      }
      .unpin {
        position: absolute;
        right: 4px;
        display: grid;
        place-items: center;
        width: 26px;
        height: 26px;
        border: 0;
        border-radius: 8px;
        background: none;
        color: var(--sm-dim);
        cursor: pointer;
        opacity: 0;
        transition: opacity 0.15s;
      }
      .unpin svg {
        width: 13px;
        height: 13px;
      }
      .pin-row:hover .unpin,
      .unpin:focus-visible {
        opacity: 1;
      }
      @media (hover: none) {
        .unpin {
          opacity: 1;
        }
      }
      .unpin:hover {
        color: var(--sm-gold);
        background: var(--sm-hover);
      }
      .kbd {
        font: 600 10.5px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
        color: var(--sm-faint);
        padding: 3px 5px;
        border-radius: 5px;
        border: 1px solid var(--sm-line);
        flex-shrink: 0;
      }
      .pages {
        display: flex;
        flex-direction: column;
        gap: 1px;
        margin: 6px 0 10px;
      }
      .pages-h {
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--sm-faint);
        padding: 4px 12px;
      }
      .page-hit small {
        margin-left: auto;
        font-size: 11.5px;
        color: var(--sm-faint);
        white-space: nowrap;
      }
      .list {
        flex: 1;
        min-height: 0;
        overflow-x: hidden;
        overflow-y: auto;
        overscroll-behavior: contain;
        margin: 0 -6px;
        padding: 0 6px 12px;
        scrollbar-width: thin;
        scrollbar-color: color-mix(in srgb, var(--sm-fg) 14%, transparent) transparent;
        mask-image: linear-gradient(180deg, #000 calc(100% - 22px), transparent);
        -webkit-mask-image: linear-gradient(180deg, #000 calc(100% - 22px), transparent);
      }

      /* ── sections ─────────────────────────────────────────────── */
      .sec + .sec {
        margin-top: 10px;
        padding-top: 4px;
        border-top: 1px solid transparent;
        border-image: linear-gradient(90deg, transparent, rgba(212, 175, 55, 0.28), transparent) 1;
      }
      .sec-head {
        position: sticky;
        top: 0;
        z-index: 3;
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 8px 0 4px;
        background: var(--sm-head-bg, #050507);
      }
      .sec-head::after {
        content: "";
        position: absolute;
        left: 0;
        right: 0;
        top: 100%;
        height: 8px;
        background: linear-gradient(180deg, var(--sm-head-bg, #050507), transparent);
        pointer-events: none;
      }
      .sec-toggle {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 8px;
        height: 32px;
        padding: 0 8px 0 6px;
        border: 0;
        border-radius: 8px;
        background: none;
        cursor: pointer;
        text-align: left;
        transition: background 0.18s var(--sm-ease);
      }
      .sec-toggle:hover {
        background: var(--sm-hover);
      }
      .sec-toggle:focus-visible,
      .sec-new:focus-visible,
      .act:focus-visible,
      .item:focus-visible,
      .more:focus-visible {
        outline: 2px solid rgba(212, 175, 55, 0.6);
        outline-offset: -2px;
      }
      .chev {
        display: grid;
        place-items: center;
        color: var(--sm-muted);
        transition: transform 0.22s var(--sm-ease);
      }
      .chev svg {
        width: 13px;
        height: 13px;
      }
      .sec[data-collapsed] .chev {
        transform: rotate(-90deg);
      }
      .sec-ico {
        display: grid;
        place-items: center;
        color: var(--sm-gold);
      }
      .sec-ico svg {
        width: 14px;
        height: 14px;
      }
      .sec-title {
        font-family: var(--sm-mono);
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 2.4px;
        text-transform: uppercase;
        color: var(--sm-gold);
        white-space: nowrap;
        /* translated titles are longer: shrink + ellipsize, never run into "+ New" */
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      :host(:not(:lang(en))) .sec-title,
      :lang(es) .sec-title, :lang(fr) .sec-title, :lang(de) .sec-title, :lang(pt-BR) .sec-title, :lang(it) .sec-title, :lang(ru) .sec-title, :lang(tr) .sec-title {
        letter-spacing: 0.6px;
      }
      .count {
        min-width: 18px;
        height: 18px;
        padding: 0 6px;
        box-sizing: border-box;
        display: inline-grid;
        place-items: center;
        border-radius: 999px;
        font-family: var(--sm-mono);
        font-size: 10.5px;
        font-weight: 600;
        color: var(--sm-ivory);
        background: rgba(212, 175, 55, 0.12);
        border: 1px solid rgba(212, 175, 55, 0.22);
        font-variant-numeric: tabular-nums;
      }
      .sec-new {
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 28px;
        padding: 0 10px 0 7px;
        border-radius: 999px;
        border: 1px solid rgba(212, 175, 55, 0.24);
        background: rgba(212, 175, 55, 0.06);
        color: var(--sm-ivory);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition:
          border-color 0.18s var(--sm-ease),
          background 0.18s var(--sm-ease),
          box-shadow 0.18s var(--sm-ease);
      }
      .sec-new svg {
        width: 13px;
        height: 13px;
        color: var(--sm-gold);
      }
      .sec-new:hover {
        border-color: rgba(212, 175, 55, 0.5);
        background: rgba(212, 175, 55, 0.12);
        box-shadow: 0 0 16px rgba(212, 175, 55, 0.12);
      }
      .day {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 12px 8px 5px;
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.04em;
        color: var(--sm-muted);
        white-space: nowrap;
      }
      .day::after {
        content: "";
        flex: 1;
        height: 1px;
        background: linear-gradient(90deg, var(--sm-line), transparent);
      }
      .day svg {
        width: 11px;
        height: 11px;
        color: var(--sm-gold);
      }
      .day.pinned {
        color: color-mix(in srgb, var(--sm-gold) 80%, var(--sm-ivory));
      }

      /* ── rows ─────────────────────────────────────────────────── */
      .chat {
        position: relative;
        display: flex;
        align-items: center;
        border-radius: 10px;
        min-width: 0;
      }
      .chat .item {
        min-height: var(--sm-row-h);
        padding: 7px 10px;
        gap: 9px;
        font-size: 13.5px;
        color: color-mix(in srgb, var(--sm-fg) 72%, transparent);
      }
      .chat .item .t {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .chat .item .when {
        flex: none;
        font-size: 11px;
        font-weight: 500;
        color: color-mix(in srgb, var(--sm-fg) 48%, transparent);
        font-variant-numeric: tabular-nums;
      }
      .chat:hover .item .when,
      .chat:focus-within .item .when {
        visibility: hidden;
      }
      .chat.active .item {
        background: linear-gradient(135deg, rgba(212, 175, 55, 0.16), rgba(212, 175, 55, 0.04));
        box-shadow:
          inset 0 0 0 1px rgba(212, 175, 55, 0.26),
          inset 0 1px 0 rgba(255, 215, 100, 0.08);
        color: var(--sm-ivory);
      }
      .chat.active::before {
        content: "";
        position: absolute;
        left: 0;
        top: 9px;
        bottom: 9px;
        width: 2px;
        border-radius: 2px;
        background: linear-gradient(180deg, #ffd700, #b8860b);
        box-shadow: 0 0 10px rgba(255, 215, 0, 0.45);
        z-index: 1;
      }
      .pin-badge {
        display: grid;
        place-items: center;
        color: color-mix(in srgb, var(--sm-gold) 70%, transparent);
      }
      .pin-badge svg {
        width: 11px;
        height: 11px;
      }
      /* Hover actions overlay the title's tail: no layout shift. */
      .acts {
        position: absolute;
        right: 3px;
        top: 50%;
        transform: translateY(-50%);
        display: flex;
        align-items: center;
        gap: 1px;
        padding-left: 22px;
        border-radius: 0 9px 9px 0;
        background: linear-gradient(90deg, transparent, #0d0d10 20px);
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.16s var(--sm-ease);
      }
      .chat.active .acts {
        background: linear-gradient(90deg, transparent, #1a170e 20px);
      }
      .act {
        width: 26px;
        height: 26px;
        display: grid;
        place-items: center;
        border: 0;
        border-radius: 7px;
        background: none;
        color: var(--sm-dim);
        cursor: pointer;
        transition:
          background 0.15s,
          color 0.15s;
      }
      .act svg {
        width: 14px;
        height: 14px;
      }
      .act:hover {
        background: rgba(212, 175, 55, 0.12);
        color: var(--sm-ivory);
      }
      .act.on {
        color: var(--sm-gold);
      }
      .act.danger:hover {
        color: #f87171;
        background: rgba(248, 113, 113, 0.1);
      }
      .chat:hover .acts,
      .chat:focus-within .acts {
        opacity: 1;
        pointer-events: auto;
      }
      .more {
        display: none;
        position: absolute;
        right: 0;
        width: 44px;
        height: 44px;
        place-items: center;
        border-radius: 10px;
        border: 0;
        background: none;
        color: var(--sm-dim);
        cursor: pointer;
      }
      .menu {
        position: absolute;
        right: 4px;
        top: calc(100% - 2px);
        z-index: 10;
        min-width: 160px;
        padding: 5px;
        border-radius: 12px;
        background: linear-gradient(135deg, rgba(212, 175, 55, 0.08), rgba(14, 14, 17, 0.98));
        border: 1px solid rgba(212, 175, 55, 0.24);
        box-shadow:
          inset 0 1px 0 rgba(255, 215, 100, 0.08),
          0 18px 48px #000c;
      }
      .menu button {
        display: flex;
        gap: 10px;
        align-items: center;
        width: 100%;
        min-height: 44px;
        padding: 8px 10px;
        border: 0;
        border-radius: 8px;
        background: none;
        font-size: 13.5px;
        cursor: pointer;
        text-align: left;
      }
      .menu button:hover {
        background: var(--sm-hover);
      }
      .menu .danger {
        color: #f87171;
      }
      .rename {
        width: 100%;
        min-height: var(--sm-row-h);
        padding: 7px 10px;
        border-radius: 10px;
        border: 1px solid rgba(212, 175, 55, 0.45);
        background: rgba(10, 10, 13, 0.7);
        color: var(--sm-fg);
        font: inherit;
        font-size: 13.5px;
        outline: 0;
        box-sizing: border-box;
      }

      /* group member initials */
      .avs {
        display: flex;
        flex-shrink: 0;
        align-items: center;
      }
      .av {
        position: relative;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        display: grid;
        place-items: center;
        font-family: var(--sm-mono);
        font-size: 9.5px;
        font-weight: 700;
        letter-spacing: 0;
        color: #14110a;
        box-shadow: 0 0 0 1.5px #0b0b0e;
      }
      .av + .av {
        margin-left: -5px;
      }
      .av.g0 {
        background: linear-gradient(145deg, #f3d98b, #d4af37);
      }
      .av.g1 {
        background: linear-gradient(145deg, #ffc649, #b8860b);
      }
      .av.g2 {
        background: linear-gradient(145deg, #e6c55a, #9c7a1f);
      }
      .av.more-n {
        background: #1b1910;
        color: var(--sm-ivory);
        box-shadow:
          0 0 0 1.5px #0b0b0e,
          inset 0 0 0 1px rgba(212, 175, 55, 0.35);
      }
      .av.blank {
        background: rgba(212, 175, 55, 0.12);
        color: var(--sm-gold);
        box-shadow: inset 0 0 0 1px rgba(212, 175, 55, 0.3);
      }
      .av.blank svg {
        width: 11px;
        height: 11px;
      }

      .show-more {
        display: flex;
        align-items: center;
        gap: 6px;
        width: 100%;
        min-height: 32px;
        margin-top: 2px;
        padding: 6px 10px;
        border: 0;
        border-radius: 8px;
        background: none;
        color: var(--sm-muted);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        text-align: left;
        transition: color 0.18s var(--sm-ease), background 0.18s var(--sm-ease);
      }
      .show-more svg {
        width: 13px;
        height: 13px;
      }
      .show-more:hover {
        color: var(--sm-ivory);
        background: var(--sm-hover);
      }
      .empty {
        margin: 6px 4px 2px;
        padding: 10px 12px;
        font-size: 12.5px;
        color: var(--sm-muted);
        line-height: 1.45;
        border-radius: 10px;
        border: 1px dashed rgba(212, 175, 55, 0.18);
      }
      .skel {
        height: 12px;
        margin: 12px 10px;
        border-radius: 6px;
        background: color-mix(in srgb, var(--sm-fg) 6%, transparent);
      }
      .foot {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding-top: 10px;
        border-top: 1px solid var(--sm-line);
      }
      .explore.plugin-updates { border-color: rgba(251, 191, 36, 0.6); border-style: solid; color: #fde68a; position: relative; margin-bottom: 6px; }
      .explore.plugin-updates .pu-count {
        margin-left: auto; min-width: 20px; height: 20px; padding: 0 6px; border-radius: 999px;
        display: inline-flex; align-items: center; justify-content: center;
        background: #fbbf24; color: #1a1204; font-size: 11px; font-weight: 800;
      }
      .explore {
        display: flex;
        align-items: center;
        gap: 11px;
        width: 100%;
        padding: 10px 12px;
        border-radius: 12px;
        border: 1px dashed color-mix(in srgb, var(--sm-gold) 28%, transparent);
        background: none;
        font-size: 13.5px;
        cursor: pointer;
        text-align: left;
        color: color-mix(in srgb, var(--sm-fg) 85%, transparent);
        transition:
          background 0.2s,
          border-color 0.2s;
      }
      .explore:hover {
        background: var(--sm-gold-soft);
        border-style: solid;
      }
      .explore svg {
        color: var(--sm-gold);
      }
      .explore small {
        display: block;
        font-size: 11.5px;
        color: var(--sm-faint);
        margin-top: 1px;
      }
      .row {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .row .item {
        flex: 1;
      }
      ::slotted(*) {
        flex-shrink: 0;
      }
      .scrim {
        display: none;
      }
      @media (prefers-reduced-motion: no-preference) {
        .sec-body > * {
          animation: sm-in 0.24s var(--sm-ease) both;
        }
        @keyframes sm-in {
          from {
            opacity: 0;
            transform: translateY(4px);
          }
        }
      }
      @media (hover: none) and (pointer: coarse), (max-width: 719px) {
        :host {
          --sm-row-h: 44px;
        }
        .acts {
          display: none;
        }
        .more {
          display: grid;
        }
        .chat .item {
          padding-right: 44px;
        }
        .sec-toggle,
        .sec-new {
          height: 44px;
        }
      }
      @media (max-width: 719px) {
        :host {
          grid-area: auto;
          position: fixed;
          inset: 0 auto 0 0;
          width: min(312px, 86vw);
          z-index: 1100;
          transform: translateX(-104%);
          transition: transform 0.28s var(--sm-ease);
        }
        :host([open]) {
          transform: none;
        }
        .side {
          background: linear-gradient(180deg, #0c0b08, #07070a 260px);
          box-shadow: 0 0 80px #000c;
          padding-top: calc(14px + env(safe-area-inset-top, 0px));
          padding-bottom: calc(12px + env(safe-area-inset-bottom, 0px));
          overflow: visible;
        }
        .sec-head {
          --sm-head-bg: #07070a;
        }
        .close {
          display: grid;
          width: 44px;
          height: 44px;
        }
        .scrim {
          display: block;
          position: fixed;
          left: 100%;
          top: 0;
          width: 100vw;
          height: 100dvh;
          background: #0008;
          opacity: 0;
          pointer-events: none;
          transition: opacity 0.2s;
        }
        :host([open]) .scrim {
          opacity: 1;
          pointer-events: auto;
        }
        .item,
        .new,
        .explore,
        .search input {
          min-height: 44px;
        }
        .search input {
          font-size: 16px;
        }
        .show-more {
          min-height: 44px;
        }
        /* Compact 4-tile nav so the chat list keeps room in the drawer. */
        .nav {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 4px;
        }
        .nav .item {
          flex-direction: column;
          justify-content: center;
          gap: 4px;
          min-height: 56px;
          padding: 6px 2px;
          font-size: 11.5px;
          text-align: center;
        }
        .nav .item span {
          max-width: 100%;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .nav .item svg {
          width: 18px;
          height: 18px;
        }
        .nav .apps-sub {
          grid-column: 1 / -1;
          flex-direction: row;
          flex-wrap: wrap;
          gap: 4px;
          margin: 2px 0 0;
          padding: 0;
          border-left: 0;
        }
        .nav .apps-sub .item {
          flex: 1 1 30%;
          min-height: 44px;
          flex-direction: row;
          font-size: 12px;
        }
        .kbd {
          display: none;
        }
      }
      /* Collapsed rail (desktop only; below 720 px the sidebar is a drawer). */
      @media (max-width: 719px) {
        .rail-toggle {
          display: none;
        }
      }
      @media (min-width: 720px) {
        :host([rail]) .side {
          padding: 14px 10px 12px;
          align-items: center;
        }
        :host([rail]) .head {
          flex-direction: column;
          padding: 2px 0 8px;
          gap: 8px;
        }
        :host([rail]) .brand,
        :host([rail]) .search,
        :host([rail]) .list,
        :host([rail]) .sidebar-upd-why,
        :host([rail]) .sidebar-upd-text,
        :host([rail]) .sidebar-upd-alt,
        :host([rail]) ib-mode-switch,
        :host([rail]) .new span,
        :host([rail]) .kbd,
        :host([rail]) .explore span,
        :host([rail]) .nav .item span,
        :host([rail]) .pins-h,
        :host([rail]) .unpin,
        :host([rail]) .row .item span {
          display: none;
        }
        :host([rail]) .new,
        :host([rail]) .explore,
        :host([rail]) .nav .item,
        :host([rail]) .row .item {
          width: 44px;
          height: 40px;
          padding: 0;
          justify-content: center;
          gap: 0;
        }
        :host([rail]) .nav {
          align-items: center;
        }
        :host([rail]) .foot {
          margin-top: auto;
          align-items: center;
        }
        :host([rail]) .row {
          flex-direction: column;
        }
      }
      @media (max-width: 719px) and (max-height: 900px) {
        .explore small {
          display: none;
        }
        .foot {
          gap: 6px;
          padding-top: 8px;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        :host,
        .chev,
        .acts {
          transition: none;
        }
      }
    `,
  ];

  private renderAvatars(r: GatewaySessionRow) {
    const g = this.groupMembers.get(r.key);
    const members = g?.members ?? [];
    if (!members.length) return html`<span class="avs" aria-hidden="true"><span class="av blank">${icons.users}</span></span>`;
    const shown = members.slice(0, 3);
    const extra = members.length - shown.length;
    return html`<span class="avs" aria-hidden="true" title=${members.map((m) => m.name || m.id).join(", ")}>
      ${shown.map((m, i) =>
        isCliMemberId(m.id) || m.id === "main"
          ? renderMemberAvatar({ id: m.id, name: m.name || m.id, cls: `av g${i % 3}`, agents: [], defaultAgentId: "main", logoSize: 14 })
          : html`<span class="av g${i % 3}" style="z-index:${4 - i}">${memberInitials(m)}</span>`,
      )}
      ${extra > 0 ? html`<span class="av more-n">+${extra}</span>` : nothing}
    </span>`;
  }

  private renderChat(r: GatewaySessionRow, group: boolean) {
    const active = r.key === this.activeKey && this.currentTab === "webchat";
    const title = this.rowTitle(r);
    const when = relTimeAgo(r.updatedAt);
    const names = new Map((this.groupMembers.get(r.key)?.members ?? []).map((m) => [m.id, m.name || m.id]));
    const status = navStatusFor(r.key, { nameOf: (id) => names.get(id) ?? id });
    const aria = navStatusAria(status);
    const photo = group ? groupPhotoUrl(r.key) : null;
    if (this.renamingKey === r.key) {
      return html`<div class="chat">
        <input
          class="rename"
          .value=${title}
          aria-label=${group ? "Rename group chat" : "Rename chat"}
          @keydown=${(e: KeyboardEvent) => {
            const v = (e.target as HTMLInputElement).value.trim();
            if (e.key === "Enter") void this.rename(r.key, v);
            if (e.key === "Escape") this.renamingKey = null;
          }}
          @blur=${(e: FocusEvent) => {
            if (this.renamingKey === r.key) void this.rename(r.key, (e.target as HTMLInputElement).value.trim());
          }}
        />
      </div>`;
    }
    return html`<div class="chat ${active ? "active" : ""}" data-chat-key=${r.key} data-kind=${group ? "group" : "chat"}
      @pointerenter=${() => !group && !active && void prefetchChatHistory(this.client as never, r.key)}>
      <button
        class="item"
        type="button"
        title=${title}
        aria-current=${active ? "page" : "false"}
        aria-label=${`${title}${aria ? `, ${aria}` : ""}`}
        data-nav-status=${status.kind}
        @click=${() => this.openChat(r.key)}
      >
        ${photo
          ? renderNavAvatar(html`<img class="sm-gphoto" src=${photo} alt="" draggable="false" />`, { ...status, unread: 0 }, { size: 22 })
          : group
            ? this.renderAvatars(r)
            : nothing}
        <span
          class="t"
          data-user-content
          @dblclick=${(e: Event) => {
            e.stopPropagation();
            this.startRename(r.key);
          }}
          >${title}</span
        >
        ${status.kind !== "idle"
          ? renderNavInline(status, (id, name) =>
              renderMemberAvatar({ id, name, cls: "av", agents: [], defaultAgentId: "main", logoSize: 10 }),
            )
          : html`${when ? html`<span class="when" title=${r.updatedAt ? new Date(r.updatedAt).toLocaleString() : ""}>${when}</span>` : nothing}${renderNavInline(status)}`}
        ${r.pinned ? html`<span class="pin-badge" aria-label="Pinned">${pinIcon}</span>` : nothing}
      </button>
      <span class="acts">
        <button
          class="act ${r.pinned ? "on" : ""}"
          type="button"
          title=${r.pinned ? "Unpin" : "Pin"}
          aria-label=${r.pinned ? "Unpin" : "Pin"}
          @click=${(e: Event) => {
            e.stopPropagation();
            void this.togglePin(r);
          }}
        >
          ${pinIcon}
        </button>
        <button
          class="act"
          type="button"
          title="Rename"
          aria-label="Rename"
          @click=${(e: Event) => {
            e.stopPropagation();
            this.startRename(r.key);
          }}
        >
          ${icons.edit}
        </button>
        <button
          class="act danger"
          type="button"
          title="Delete"
          aria-label="Delete"
          @click=${(e: Event) => {
            e.stopPropagation();
            void this.deleteChat(r.key);
          }}
        >
          ${icons.trash}
        </button>
      </span>
      <button
        class="more"
        type="button"
        aria-label=${group ? "Group chat options" : "Chat options"}
        aria-expanded=${String(this.menuKey === r.key)}
        @click=${(e: Event) => {
          e.stopPropagation();
          this.menuKey = this.menuKey === r.key ? null : r.key;
        }}
      >
        ${icons.moreVertical}
      </button>
      ${
        this.menuKey === r.key
          ? html`<div class="menu" role="menu">
            <button type="button" role="menuitem" @click=${() => void this.togglePin(r)}>
              ${pinIcon} ${r.pinned ? "Unpin" : "Pin"}
            </button>
            <button type="button" role="menuitem" @click=${() => this.startRename(r.key)}>
              ${icons.edit} Rename
            </button>
            <button type="button" role="menuitem" class="danger" @click=${() => void this.deleteChat(r.key)}>
              ${icons.trash} Delete
            </button>
          </div>`
          : nothing
      }
    </div>`;
  }

  @state() private dragPin: string | null = null;

  /** Pages pinned from the full menu ("Pin to Simple view"); drag to reorder. */
  private renderPinnedPages(home: ReturnType<typeof navHomeForTab>) {
    const tabs = pinnedPageTabs();
    if (!tabs.length) return nothing;
    const cur = String(this.currentTab);
    const drop = (target: string) => {
      const from = this.dragPin;
      this.dragPin = null;
      if (!from || from === target) return;
      const next = tabs.filter((t) => t !== from);
      next.splice(next.indexOf(target), 0, from);
      void reorderPagePins(next, this.client);
    };
    void home;
    return html`<div class="pins" role="group" aria-label="Pinned pages" data-testid="pinned-pages">
      <div class="pins-h">Pinned</div>
      ${tabs.map(
        (t) => html`<div
          class="pin-row ${this.dragPin === t ? "dragging" : ""}"
          draggable="true"
          data-pinned-tab=${t}
          @dragstart=${(e: DragEvent) => {
            this.dragPin = t;
            e.dataTransfer?.setData("text/plain", t);
          }}
          @dragend=${() => (this.dragPin = null)}
          @dragover=${(e: DragEvent) => this.dragPin && e.preventDefault()}
          @drop=${(e: DragEvent) => {
            e.preventDefault();
            drop(t);
          }}
        >
          <button
            class="item ${cur === t ? "active" : ""}"
            type="button"
            title=${titleForTab(t as Tab)}
            aria-current=${cur === t ? "page" : "false"}
            @click=${() => this.go(t as Tab)}
          >
            ${icons[iconForTab(t as Tab)] ?? icons.circle}<span>${titleForTab(t as Tab)}</span>
          </button>
          <button
            class="unpin"
            type="button"
            title="Unpin from Simple view"
            aria-label=${`Unpin ${titleForTab(t as Tab)}`}
            @click=${() => void setPagePinned(t, false, this.client)}
          >
            ${icons.x}
          </button>
        </div>`,
      )}
    </div>`;
  }

  private renderSection(
    id: SimpleSectionId,
    label: string,
    icon: TemplateResult,
    rows: GatewaySessionRow[],
    opts: { searching: boolean; emptyText: string; onNew: (() => void) | null; newLabel: string },
  ) {
    const collapsed = this.collapsed[id] && !opts.searching;
    const group = id === "groups";
    const pinned = rows.filter((r) => r.pinned);
    // Newest first, capped so both sections stay in reach; the active chat always shows.
    const rest = rows.filter((r) => !r.pinned).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const capped = !opts.searching && !this.expanded[id] && rest.length > SECTION_ROW_LIMIT;
    let shown = capped ? rest.slice(0, SECTION_ROW_LIMIT) : rest;
    const active = capped ? rest.find((r) => r.key === this.activeKey) : undefined;
    if (active && !shown.includes(active)) shown = [...shown, active];
    const hidden = rest.length - shown.length;
    const buckets = bucketByDate(shown, (r) => r.updatedAt);
    const bodyId = `sec-body-${id}`;
    return html`<section class="sec" data-section=${id} ?data-collapsed=${collapsed} aria-label=${label}>
      <div class="sec-head">
        <button
          class="sec-toggle"
          type="button"
          aria-expanded=${String(!collapsed)}
          aria-controls=${bodyId}
          @click=${() => this.toggleSection(id)}
        >
          <span class="chev" aria-hidden="true">${icons.chevronDown}</span>
          <span class="sec-ico" aria-hidden="true">${icon}</span>
          <span class="sec-title">${label}</span>
          ${this.loaded ? html`<span class="count" aria-label="${rows.length} ${label.toLowerCase()}">${rows.length}</span>` : nothing}
        </button>
        ${
          opts.onNew
            ? html`<button
              class="sec-new"
              type="button"
              data-testid=${`simple-new-${id}`}
              title=${opts.newLabel}
              aria-label=${opts.newLabel}
              @click=${() => opts.onNew?.()}
            >
              ${icons.plus}<span>New</span>
            </button>`
            : nothing
        }
      </div>
      ${
        collapsed
          ? nothing
          : html`<div class="sec-body" id=${bodyId}>
            ${
              !this.loaded
                ? html`
                    <div class="skel" style="width: 70%"></div>
                    <div class="skel" style="width: 52%"></div>
                  `
                : !rows.length
                  ? html`<div class="empty">${opts.emptyText}</div>`
                  : html`
                    ${
                      pinned.length
                        ? html`<div class="day pinned">${pinIcon}<span>Pinned</span></div>
                          ${pinned.map((r) => this.renderChat(r, group))}`
                        : nothing
                    }
                    ${buckets.map(
                      (b) => html`<div class="day" data-bucket=${b.id}>${b.label}</div>
                        ${b.rows.map((r) => this.renderChat(r, group))}`,
                    )}
                    ${
                      hidden > 0 || (this.expanded[id] && rest.length > SECTION_ROW_LIMIT && !opts.searching)
                        ? html`<button
                          class="show-more"
                          type="button"
                          data-testid=${`simple-more-${id}`}
                          @click=${() => (this.expanded = { ...this.expanded, [id]: !this.expanded[id] })}
                        >
                          ${hidden > 0 ? icons.chevronDown : icons.chevronUp}
                          <span>${hidden > 0 ? `Show ${hidden} more` : "Show less"}</span>
                        </button>`
                        : nothing
                    }
                  `
            }
          </div>`
      }
    </section>`;
  }

  render() {
    const q = this.search.trim();
    const rows = q ? this.sessions.filter((r) => this.rowMatches(r, q)) : this.sessions;
    const groups = rows.filter((r) => isGroupChatKey(r.key));
    // Agent-contact chats live in the Agents section, never twice in Chats.
    const chats = withoutContactSessions(rows.filter((r) => !isGroupChatKey(r.key)));
    const groupsOk = this.groupsSupported();
    const home = navHomeForTab(this.currentTab);
    const settingsActive = home?.kind === "settings";
    const pages = q ? searchFeatures(q, 6) : [];
    const pinnedMods = pinnedModules();
    return html`<div class="scrim" @click=${() => (this.open = false)}></div>
      <nav class="side" aria-label="Main" data-testid="simple-sidebar">
        <div class="head">
          ${
            this.logo
              ? html`<img class="logo" src=${this.logo} alt="" aria-hidden="true" />`
              : html`<span class="mark" aria-hidden="true">${(this.brand || "I").slice(0, 1).toUpperCase()}</span>`
          }
          <span class="brand">${this.brand}</span>
          ${/* Simple view: brand + collapse only. Voice is an essential;
                notifications sit next to Settings; Jet and Hand/Holo are
                in the full menu's top bar. */ ""}
          <button
            class="icon-btn rail-toggle"
            type="button"
            data-testid="simple-sidebar-collapse"
            aria-expanded=${this.rail ? "false" : "true"}
            title=${this.rail ? "Expand sidebar" : "Collapse sidebar"}
            aria-label=${this.rail ? "Expand sidebar" : "Collapse sidebar"}
            @click=${() => this.toggleRail()}
          >
            ${sidebarToggleIcon}
          </button>
          <button class="icon-btn close" type="button" aria-label="Close menu" @click=${() => (this.open = false)}>
            ${icons.x}
          </button>
        </div>

        <button class="new" type="button" data-testid="simple-new-chat" title="New chat" @click=${() => this.newChat()}>
          ${icons.plus}<span>New chat</span>
        </button>
        <label class="search">
          ${icons.search}
          <input
            type="search"
            placeholder="Search chats and features"
            aria-label="Search chats and features"
            .value=${this.search}
            @input=${(e: Event) => (this.search = (e.target as HTMLInputElement).value)}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === "Escape") this.search = "";
              if (e.key === "Enter" && pages[0]) {
                this.search = "";
                this.go(pages[0].tab);
              }
            }}
          />
          <kbd class="kbd" aria-hidden="true">⌘K</kbd>
        </label>

        <div class="nav" data-testid="essentials-nav">
          ${SIMPLE_NAV_ITEMS.map((it) => {
            const on = home?.kind === "essential" && home.id === it.id;
            return html`<button
                class="item ${on ? "active" : ""}"
                type="button"
                data-simple-tab=${it.tab}
                data-essential=${it.id}
                title=${it.label}
                aria-current=${on ? "page" : "false"}
                @click=${() => this.go(it.tab)}
              >
                ${icons[it.icon]}<span>${it.label}</span>
              </button>
              ${it.id === "apps" && pinnedMods.length
                ? html`<div class="apps-sub" role="group" aria-label="Your apps" data-testid="pinned-modules">
                    ${pinnedMods.map((m) => {
                      const mOn = home?.kind === "module" && home.id === m.id;
                      return html`<button
                        class="item sub ${mOn ? "active" : ""}"
                        type="button"
                        data-module=${m.id}
                        title=${m.label}
                        aria-current=${mOn ? "page" : "false"}
                        @click=${() => this.go(moduleEntryTab(m.id))}
                      >
                        ${icons[m.icon as keyof typeof icons] ?? icons.layoutGrid}<span>${m.label}</span>
                      </button>`;
                    })}
                  </div>`
                : nothing}`;
          })}
          ${this.renderPinnedPages(home)}
        </div>

        <div class="list">
          ${pages.length
            ? html`<section class="pages" data-testid="simple-page-results" aria-label="Features">
                <div class="pages-h">Features</div>
                ${pages.map(
                  (p) => html`<button
                    class="item page-hit"
                    type="button"
                    data-page=${p.tab}
                    @click=${() => {
                      this.search = "";
                      this.go(p.tab);
                    }}
                  >
                    ${icons.arrowRight}<span>${p.label}</span><small>${p.group}</small>
                  </button>`,
                )}
              </section>`
            : nothing}
          <ib-agent-contacts
            variant="simple"
            .client=${this.connected ? this.client : null}
            .search=${q}
            ?on-chat=${this.currentTab === "webchat"}
            @agent-contact-open=${(e: CustomEvent<{ key: string }>) => {
              this.open = false;
              this.activeKey = e.detail.key;
            }}
          ></ib-agent-contacts>
          ${this.renderSection("chats", "Chats", icons.messageSquare, chats, {
            searching: Boolean(q),
            emptyText: q ? "No chats match your search." : "No chats yet — start one with New chat.",
            onNew: () => this.newChat(),
            newLabel: "New chat",
          })}
          ${
            groups.length
              ? this.renderSection("groups", "Group chats", icons.users, groups, {
                  searching: Boolean(q),
                  emptyText: q
                    ? "No group chats match your search."
                    : "No group chats yet — bring a few agents together.",
                  onNew: groupsOk ? () => this.newGroup() : null,
                  newLabel: "New group chat",
                })
              : nothing
          }
        </div>

        <div class="foot">
          ${this.pluginUpdates > 0
            ? html`<button
                class="explore plugin-updates"
                type="button"
                data-testid="simple-plugin-updates"
                title="Plugin updates"
                @click=${() => this.go("plugins" as Tab)}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" /></svg>
                <span>Plugin updates<small>${this.pluginUpdates} available — update now</small></span>
                <b class="pu-count" aria-label=${`${this.pluginUpdates} plugin updates`}>${this.pluginUpdates}</b>
              </button>`
            : nothing}
          ${renderDesktopUpdateNotice(() => this.requestUpdate())}
          <ib-mode-switch></ib-mode-switch>
          <div class="row">
            <button
              class="item ${settingsActive ? "active" : ""}"
              type="button"
              data-simple-tab="settings"
              title="Settings"
              @click=${() => this.go(SIMPLE_SETTINGS_TAB)}
            >
              ${icons.settings}<span>Settings</span>
            </button>
            ${
              this.onNotifications
                ? html`<button
                  class="icon-btn notif-bell ${this.notifOpen ? "on" : ""}"
                  type="button"
                  data-testid="simple-notifications"
                  title="Notifications"
                  aria-label=${this.notifCount > 0 ? `Notifications, ${this.notifCount} unread` : "Notifications"}
                  aria-haspopup="dialog"
                  aria-expanded=${this.notifOpen ? "true" : "false"}
                  @click=${() => this.onNotifications?.()}
                >
                  ${bellIcon}
                  ${this.notifCount > 0
                    ? html`<span class="notif-dot" aria-hidden="true">${this.notifCount > 9 ? "9+" : this.notifCount}</span>`
                    : nothing}
                </button>`
                : nothing
            }
            <slot name="account"></slot>
          </div>
        </div>
      </nav>`;
  }
}

// ── Global "Back to chat" (Simple mode) ────────────────────────────────────

/**
 * <ib-simple-back-to-chat> — always-available way home in Simple mode. Shows
 * on every page that isn't the main chat (Agent map, Projects, Settings…) and
 * over any open panel modal (e.g. the Agent mesh panel), above everything.
 * One click closes open panels and lands on the main chat.
 */
@customElement("ib-simple-back-to-chat")
export class IbSimpleBackToChat extends LitElement {
  @property({ attribute: false }) currentTab: Tab = "webchat";
  @state() private panelOpen = isChatPanelModalOpen();
  /** Reflected so phones can drop the pill below a full-screen panel's header. */
  @property({ type: Boolean, reflect: true, attribute: "over-panel" }) overPanel = false;
  private poll: number | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this.poll = window.setInterval(() => {
      const v = isChatPanelModalOpen();
      if (v !== this.panelOpen) this.panelOpen = v;
    }, 300);
  }

  disconnectedCallback(): void {
    this.wide?.removeEventListener?.("change", this.onWide);
    if (this.poll) window.clearInterval(this.poll);
    this.poll = null;
    super.disconnectedCallback();
  }

  protected willUpdate(): void {
    this.overPanel = this.panelOpen;
  }

  private back(): void {
    closeAllPanelModals();
    this.panelOpen = false;
    if (this.currentTab !== "webchat") openTab("webchat");
  }

  private wide = typeof matchMedia === "function" ? matchMedia("(min-width: 720px)") : null;
  private onWide = () => this.requestUpdate();

  firstUpdated(): void {
    this.wide?.addEventListener?.("change", this.onWide);
  }

  render() {
    const onChat = this.currentTab === "webchat";
    if (onChat && !this.panelOpen) return nothing;
    // Desktop: the Simple sidebar (or its icon rail) always shows Chat one click
    // away, so the floating pill is only needed over an open panel. On pages it
    // used to sit on top of headers / stat cards.
    if (this.wide?.matches && !this.panelOpen) return nothing;
    return html`<button class="back" type="button" data-testid="simple-back-to-chat" title="Back to the main chat" @click=${() => this.back()}>
      ${icons.arrowLeft}<span>Back to chat</span>
    </button>`;
  }

  static styles = css`
    :host {
      position: fixed;
      z-index: 100040;
      top: calc(12px + env(safe-area-inset-top, 0px));
      left: calc(var(--simple-nav-width, 276px) + (100vw - var(--simple-nav-width, 276px)) / 2);
      transform: translateX(-50%);
      pointer-events: none;
    }
    .back {
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: 34px;
      padding: 0 14px 0 11px;
      border-radius: 999px;
      font: inherit;
      font-size: 13px;
      font-weight: 600;
      letter-spacing: 0.01em;
      white-space: nowrap;
      cursor: pointer;
      color: #f5e9c8;
      background: linear-gradient(135deg, rgba(212, 175, 55, 0.16), rgba(10, 10, 13, 0.82));
      border: 1px solid rgba(212, 175, 55, 0.4);
      box-shadow:
        inset 0 1px 0 rgba(255, 215, 100, 0.12),
        0 10px 30px rgba(0, 0, 0, 0.5);
      backdrop-filter: blur(16px) saturate(1.2);
      -webkit-backdrop-filter: blur(16px) saturate(1.2);
      transition:
        border-color 0.18s,
        box-shadow 0.18s;
    }
    .back svg {
      width: 15px;
      height: 15px;
      color: #d4af37;
    }
    .back:hover,
    .back:focus-visible {
      outline: none;
      border-color: rgba(212, 175, 55, 0.7);
      box-shadow:
        inset 0 1px 0 rgba(255, 215, 100, 0.16),
        0 0 24px rgba(212, 175, 55, 0.22);
    }
    @media (max-width: 719px) {
      :host {
        left: 50%;
        top: calc(15px + env(safe-area-inset-top, 0px));
      }
      .back {
        height: 36px;
      }
      :host([over-panel]) {
        top: calc(66px + env(safe-area-inset-top, 0px));
      }
    }
  `;
}

// ── Module page chip (replaces the old "You're in Simple mode" banner) ────

/**
 * Old callers: the banner is retired. Every page opens without a warning;
 * module pages show renderModulePinChip instead.
 */
export function renderSimpleModeBanner(tab: Tab, onDismiss?: () => void): TemplateResult {
  return renderModulePinChip(tab, onDismiss) ?? html``;
}

/**
 * "Business · Pin to sidebar" — a quiet chip on a module page that isn't in
 * the user's sidebar yet. Null on essentials, Settings and pinned modules.
 */
export function renderModulePinChip(tab: Tab, onDismiss?: () => void): TemplateResult | null {
  const home = navHomeForTab(tab);
  if (home?.kind !== "module" || isModulePinned(home.id)) return null;
  const mod = moduleById(home.id);
  if (!mod) return null;
  return html`<div class="module-pin-chip" role="note" data-testid="module-pin-chip" data-module=${mod.id}>
    <span class="module-pin-chip__ico" aria-hidden="true">${icons[mod.icon as keyof typeof icons] ?? icons.layoutGrid}</span>
    <span class="module-pin-chip__text">${trFmt("Part of {name}", { name: trUi(mod.label) })}</span>
    <button class="module-pin-chip__btn" type="button" data-testid="module-pin-chip-pin" @click=${() => void setModulePinned(mod.id, true)}>
      ${icons.pin}<span>Pin to sidebar</span>
    </button>
    ${onDismiss
      ? html`<button class="module-pin-chip__x" type="button" aria-label="Dismiss" @click=${onDismiss}>${icons.x}</button>`
      : nothing}
  </div>`;
}

// ── Discovery chip (chat) ─────────────────────────────────────────────────

export function renderDiscoveryChip(
  feature: AdvancedFeature,
  onDismiss: () => void,
): TemplateResult {
  const mod = feature.module ? moduleById(feature.module) : undefined;
  const where = mod?.label ?? feature.label;
  const pinned = mod ? isModulePinned(mod.id) : true;
  return html`<div class="wc-discover" role="note" data-testid="discovery-chip" data-feature=${feature.id} data-module=${mod?.id ?? ""}>
    <span class="wc-discover__ico" aria-hidden="true">${mod ? (icons[mod.icon as keyof typeof icons] ?? icons.sparkles) : icons.sparkles}</span>
    <span class="wc-discover__text"><b>${feature.label}</b> can help with this. ${feature.blurb}</span>
    <span class="wc-discover__actions">
      <button
        class="wc-discover__btn wc-discover__btn--gold"
        type="button"
        data-testid="discovery-open"
        @click=${() => {
          onDismiss();
          openTab(feature.tab);
        }}
      >
        Open in ${where}
      </button>
      ${mod && !pinned
        ? html`<button
            class="wc-discover__btn"
            type="button"
            data-testid="discovery-pin"
            @click=${() => {
              onDismiss();
              void setModulePinned(mod.id, true);
            }}
          >
            ${icons.pin} Pin to sidebar
          </button>`
        : nothing}
      <button class="wc-discover__x" type="button" aria-label="Dismiss" @click=${onDismiss}>${icons.x}</button>
    </span>
  </div>`;
}
