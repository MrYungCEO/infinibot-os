/**
 * Sidebar "Agents" contacts.
 *
 *   <ib-agent-contacts>         the sidebar section: pinned agents as contacts
 *                               (avatar, live status dot, last message, unread
 *                               badge, hover/right-click menu, drag to reorder).
 *                               Starts EMPTY with an "Add agents" button.
 *   <ib-agent-contacts-picker>  the selection / pin modal: every agent (main,
 *                               roster, plugin specialists such as CMO, your
 *                               own), search, collapsible category groups,
 *                               multi-select pin/unpin in one Save.
 *
 * Used by the Simple-mode sidebar (views/simple-mode.ts) and the full-page
 * Chat's sidebar (views/webchat.ts). State + persistence: agent-contacts-store.ts.
 */

import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";

import { inferBasePathFromPathname } from "../navigation";
import { icons } from "../icons";
import { memberIdentityCss, renderMemberAvatar } from "../features/group_chat/member-identity";
import type { GatewayAgentRow } from "../types";
import { relTimeAgo, webchatPathForKey } from "./chat-sessions";
import { navStatusFor, subscribeNavStatus } from "./nav-status-store";
import { navStatusAria, navStatusCss, renderNavAvatar, renderNavStatusLine } from "./nav-status-ui";
import {
  agentContacts,
  catalogMatches,
  chatKeyFromPathname,
  contactTitle,
  groupCatalog,
  moveId,
  type AgentCatalogEntry,
  type AgentContactRow,
  type AgentContactsState,
  type ContactCategory,
} from "./agent-contacts-store";

type Client = {
  request: <T = unknown>(method: string, params?: unknown) => Promise<T>;
  subscribe?: (fn: (evt: { event?: string; payload?: unknown }) => void) => () => void;
};

/** Bubbles + composed: a host sidebar can close its mobile drawer. */
export const AGENT_CONTACT_OPEN_EVENT = "agent-contact-open";
const COLLAPSE_KEY = "infinibot.agentContacts.collapsed.v1";

function openChatKey(key: string): void {
  const base = inferBasePathFromPathname(window.location.pathname);
  window.history.pushState({}, "", webchatPathForKey(key, base));
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.dispatchEvent(new CustomEvent("infinibot:webchat-new", { detail: { key } }));
}

const pinIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76V6h6v4.76a2 2 0 0 0 1.11 1.79l1.78.9A2 2 0 0 1 19 15.24V17H5v-1.76a2 2 0 0 1 1.11-1.79l1.78-.9A2 2 0 0 0 9 10.76z"/><path d="M8 6h8"/></svg>`;
const gripIcon = html`<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></svg>`;

/** Catalog rows as the GatewayAgentRow shape renderMemberAvatar reads. */
function avatarAgents(catalog: AgentCatalogEntry[]): GatewayAgentRow[] {
  return catalog.map((a) => ({ id: a.id, name: a.name, identity: a.avatarUrl ? { avatarUrl: a.avatarUrl } : undefined }) as GatewayAgentRow);
}

function defaultAgentId(catalog: AgentCatalogEntry[]): string {
  return catalog.find((a) => a.category === "main")?.id ?? "main";
}

const tokens = css`
  :host {
    --ac-gold: var(--g-primary, #d4af37);
    --ac-ivory: #f5e9c8;
    --ac-fg: var(--g-fg, #f5f5f4);
    --ac-dim: color-mix(in srgb, var(--ac-fg) 58%, transparent);
    --ac-muted: #9a9488;
    --ac-line: color-mix(in srgb, var(--ac-fg) 8%, transparent);
    --ac-hover: color-mix(in srgb, var(--ac-fg) 6%, transparent);
    --ac-mono: "JetBrains Mono", "SF Mono", ui-monospace, monospace;
    --ac-ease: cubic-bezier(0.22, 1, 0.36, 1);
    font-family: inherit;
    color: var(--ac-fg);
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
  .cav {
    position: relative;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    flex-shrink: 0;
    display: inline-grid;
    place-items: center;
    font-family: var(--ac-mono);
    font-size: 11px;
    font-weight: 700;
    color: #14110a;
    background: linear-gradient(145deg, hsl(calc(35 + var(--h, 180) / 18) 62% 70%), hsl(calc(35 + var(--h, 180) / 18) 58% 36%));
    box-shadow: 0 0 0 1px rgba(212, 175, 55, 0.28);
    object-fit: cover;
    box-sizing: border-box;
  }
  .cav.mi-logo {
    box-shadow: 0 0 0 1px rgba(212, 175, 55, 0.35);
  }
`;

// ── <ib-agent-contacts> ────────────────────────────────────────────────────

@customElement("ib-agent-contacts")
export class IbAgentContacts extends LitElement {
  @property({ attribute: false }) client: Client | null = null;
  /** "simple" = Simple-mode sidebar section; "advanced" = full-page Chat sidebar group. */
  @property({ reflect: true }) variant: "simple" | "advanced" = "simple";
  /** The host sidebar's search box (filters contacts by name). */
  @property() search = "";
  /** False while another page is shown (no active-row highlight). */
  @property({ type: Boolean, attribute: "on-chat" }) onChat = true;

  @state() private s: AgentContactsState = agentContacts.state;
  @state() private collapsed = readCollapsed();
  @state() private activeKey: string | null = chatKeyFromPathname(window.location.pathname);
  @state() private menuId: string | null = null;
  @state() private renamingId: string | null = null;
  @state() private dragId: string | null = null;
  @state() private dropIndex: number | null = null;

  private unsub: (() => void) | null = null;
  private routePoll: number | null = null;
  private onRoute = (): void => {
    this.activeKey = chatKeyFromPathname(window.location.pathname);
  };
  private onDocClick = (e: MouseEvent): void => {
    if (!this.menuId) return;
    if (!e.composedPath().some((n) => (n as HTMLElement)?.classList?.contains?.("menu"))) this.menuId = null;
  };
  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.menuId) this.menuId = null;
  };

  connectedCallback(): void {
    super.connectedCallback();
    this.unsub = agentContacts.subscribe((s) => (this.s = s));
    this.unsubNav = subscribeNavStatus(() => this.requestUpdate());
    window.addEventListener("popstate", this.onRoute);
    document.addEventListener("click", this.onDocClick, true);
    document.addEventListener("keydown", this.onKey);
    // pushState doesn't fire popstate (a new chat's first send moves the URL).
    this.routePoll = window.setInterval(() => {
      const k = chatKeyFromPathname(window.location.pathname);
      if (k !== this.activeKey) this.activeKey = k;
    }, 700);
  }

  private unsubNav: (() => void) | null = null;

  disconnectedCallback(): void {
    this.unsub?.();
    this.unsub = null;
    this.unsubNav?.();
    this.unsubNav = null;
    window.removeEventListener("popstate", this.onRoute);
    document.removeEventListener("click", this.onDocClick, true);
    document.removeEventListener("keydown", this.onKey);
    if (this.routePoll) window.clearInterval(this.routePoll);
    super.disconnectedCallback();
  }

  protected updated(changed: PropertyValues<this>): void {
    if (changed.has("client") && this.client) agentContacts.attach(this.client);
  }

  private toggleCollapsed(): void {
    this.collapsed = !this.collapsed;
    try {
      localStorage.setItem(COLLAPSE_KEY, this.collapsed ? "1" : "0");
    } catch {
      /* private mode */
    }
  }

  private openPicker(): void {
    this.menuId = null;
    openAgentContactsPicker();
  }

  private open(c: AgentContactRow): void {
    this.menuId = null;
    this.activeKey = c.sessionKey;
    if (c.unread > 0) void agentContacts.markRead(c.agentId);
    this.dispatchEvent(new CustomEvent(AGENT_CONTACT_OPEN_EVENT, { detail: { key: c.sessionKey, agentId: c.agentId }, bubbles: true, composed: true }));
    openChatKey(c.sessionKey);
  }

  private startRename(id: string): void {
    this.menuId = null;
    this.renamingId = id;
    void this.updateComplete.then(() => (this.renderRoot.querySelector(".rename") as HTMLInputElement | null)?.select());
  }

  private commitRename(id: string, value: string): void {
    if (this.renamingId !== id) return;
    this.renamingId = null;
    const row = this.s.contacts.find((c) => c.agentId === id);
    if (!row) return;
    // Typing the agent's own name back = no custom label.
    const label = value.trim() === row.name ? "" : value.trim();
    if ((row.label ?? "") !== label) void agentContacts.rename(id, label);
  }

  private async clear(c: AgentContactRow): Promise<void> {
    this.menuId = null;
    if (!window.confirm(`Clear your chat with ${contactTitle(c)}? This deletes its history. The contact stays pinned.`)) return;
    await agentContacts.clearChat(c.agentId);
  }

  private move(id: string, delta: number): void {
    this.menuId = null;
    const ids = this.s.contacts.map((c) => c.agentId);
    const i = ids.indexOf(id);
    if (i < 0) return;
    const next = moveId(ids, id, i + delta);
    if (next.join() !== ids.join()) void agentContacts.reorder(next);
  }

  // drag to reorder (mouse / pen; touch uses Move up/down in the menu)
  private onDragStart(e: DragEvent, id: string): void {
    this.dragId = id;
    this.menuId = null;
    e.dataTransfer?.setData("text/plain", id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  }

  private onDragOver(e: DragEvent, index: number): void {
    if (!this.dragId) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    this.dropIndex = e.clientY > r.top + r.height / 2 ? index + 1 : index;
  }

  private onDrop(e: DragEvent): void {
    e.preventDefault();
    const id = this.dragId;
    const at = this.dropIndex;
    this.dragId = null;
    this.dropIndex = null;
    if (!id || at === null) return;
    const ids = this.s.contacts.map((c) => c.agentId);
    const from = ids.indexOf(id);
    const next = moveId(ids, id, from < at ? at - 1 : at);
    if (next.join() !== ids.join()) void agentContacts.reorder(next);
  }

  private onDragEnd(): void {
    this.dragId = null;
    this.dropIndex = null;
  }

  static styles = [
    tokens,
    navStatusCss,
    memberIdentityCss,
    css`
      :host {
        display: block;
      }
      :host([hidden]) {
        display: none;
      }
      .sec {
        position: relative;
      }
      :host([variant="simple"]) .sec {
        margin-bottom: 10px;
        padding-bottom: 4px;
        border-bottom: 1px solid transparent;
        border-image: linear-gradient(90deg, transparent, rgba(212, 175, 55, 0.28), transparent) 1;
      }
      :host([variant="advanced"]) .sec {
        margin: 2px 0 10px;
      }
      .sec-head {
        position: sticky;
        top: 0;
        z-index: 3;
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 8px 0 4px;
        background: var(--sm-head-bg, var(--ac-head-bg, #050507));
      }
      :host([variant="advanced"]) .sec-head {
        position: static;
        background: none;
        padding: 6px 0 2px;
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
        transition: background 0.18s var(--ac-ease);
      }
      .sec-toggle:hover {
        background: var(--ac-hover);
      }
      .chev {
        display: grid;
        place-items: center;
        color: var(--ac-muted);
        transition: transform 0.22s var(--ac-ease);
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
        color: var(--ac-gold);
      }
      .sec-ico svg {
        width: 14px;
        height: 14px;
      }
      .sec-title {
        font-family: var(--ac-mono);
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 2.4px;
        text-transform: uppercase;
        color: var(--ac-gold);
        white-space: nowrap;
      }
      .count {
        min-width: 18px;
        height: 18px;
        padding: 0 6px;
        box-sizing: border-box;
        display: inline-grid;
        place-items: center;
        border-radius: 999px;
        font-family: var(--ac-mono);
        font-size: 10.5px;
        font-weight: 600;
        color: var(--ac-ivory);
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
        color: var(--ac-ivory);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition:
          border-color 0.18s var(--ac-ease),
          background 0.18s var(--ac-ease),
          box-shadow 0.18s var(--ac-ease);
      }
      .sec-new svg {
        width: 13px;
        height: 13px;
        color: var(--ac-gold);
      }
      .sec-new:hover {
        border-color: rgba(212, 175, 55, 0.5);
        background: rgba(212, 175, 55, 0.12);
        box-shadow: 0 0 16px rgba(212, 175, 55, 0.12);
      }
      .sec-toggle:focus-visible,
      .sec-new:focus-visible,
      .item:focus-visible,
      .more:focus-visible,
      .empty-btn:focus-visible {
        outline: 2px solid rgba(212, 175, 55, 0.6);
        outline-offset: -2px;
      }

      /* empty state */
      .empty {
        margin: 6px 2px 4px;
        padding: 14px 12px 12px;
        border-radius: 12px;
        border: 1px dashed rgba(212, 175, 55, 0.22);
        background: linear-gradient(135deg, rgba(212, 175, 55, 0.05), transparent 70%);
        display: grid;
        justify-items: start;
        gap: 8px;
      }
      .empty-row {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .empty-ico {
        width: 32px;
        height: 32px;
        border-radius: 10px;
        display: grid;
        place-items: center;
        color: var(--ac-gold);
        background: rgba(212, 175, 55, 0.1);
        box-shadow: inset 0 0 0 1px rgba(212, 175, 55, 0.28);
      }
      .empty-title {
        font-size: 13px;
        font-weight: 600;
        color: var(--ac-ivory);
      }
      .empty-sub {
        font-size: 12px;
        line-height: 1.45;
        color: var(--ac-muted);
      }
      .empty-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 36px;
        padding: 0 14px 0 11px;
        border-radius: 999px;
        border: 1px solid rgba(212, 175, 55, 0.4);
        background: linear-gradient(135deg, rgba(212, 175, 55, 0.18), rgba(10, 10, 13, 0.5));
        color: var(--ac-ivory);
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
      }
      .empty-btn svg {
        width: 14px;
        height: 14px;
        color: var(--ac-gold);
      }
      .empty-btn:hover {
        border-color: rgba(212, 175, 55, 0.65);
        box-shadow: 0 0 18px rgba(212, 175, 55, 0.16);
      }

      /* contact rows */
      .row {
        position: relative;
        display: flex;
        align-items: center;
        border-radius: 11px;
        min-width: 0;
      }
      .row.dragging {
        opacity: 0.45;
      }
      .row.drop-before::after,
      .row.drop-after::after {
        content: "";
        position: absolute;
        left: 8px;
        right: 8px;
        height: 2px;
        border-radius: 2px;
        background: linear-gradient(90deg, #ffd700, #b8860b);
        box-shadow: 0 0 8px rgba(255, 215, 0, 0.5);
        z-index: 2;
      }
      .row.drop-before::after {
        top: -1px;
      }
      .row.drop-after::after {
        bottom: -1px;
      }
      .item {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        min-width: 0;
        min-height: 48px;
        padding: 6px 10px 6px 8px;
        border-radius: 11px;
        border: 0;
        background: none;
        cursor: pointer;
        text-align: left;
        color: color-mix(in srgb, var(--ac-fg) 78%, transparent);
        transition: background 0.18s var(--ac-ease);
        box-sizing: border-box;
      }
      .item:hover {
        background: var(--ac-hover);
      }
      .row.active .item {
        background: linear-gradient(135deg, rgba(212, 175, 55, 0.16), rgba(212, 175, 55, 0.04));
        box-shadow:
          inset 0 0 0 1px rgba(212, 175, 55, 0.26),
          inset 0 1px 0 rgba(255, 215, 100, 0.08);
        color: var(--ac-ivory);
      }
      .row.active::before {
        content: "";
        position: absolute;
        left: 0;
        top: 12px;
        bottom: 12px;
        width: 2px;
        border-radius: 2px;
        background: linear-gradient(180deg, #ffd700, #b8860b);
        box-shadow: 0 0 10px rgba(255, 215, 0, 0.45);
        z-index: 1;
      }
      .av-wrap {
        position: relative;
        flex-shrink: 0;
        display: grid;
      }
      .dot {
        position: absolute;
        right: -1px;
        bottom: -1px;
        width: 10px;
        height: 10px;
        border-radius: 50%;
        box-sizing: border-box;
        border: 2px solid #0b0b0e;
        background: #57534e;
      }
      .dot.working {
        background: #ffd24a;
        box-shadow: 0 0 8px rgba(255, 210, 74, 0.8);
      }
      @media (prefers-reduced-motion: no-preference) {
        .dot.working {
          animation: ac-pulse 1.4s ease-in-out infinite;
        }
        @keyframes ac-pulse {
          50% {
            box-shadow: 0 0 0 3px rgba(255, 210, 74, 0.18);
          }
        }
      }
      .dot.off {
        background: transparent;
        border-color: #57534e;
      }
      .txt {
        flex: 1;
        min-width: 0;
        display: grid;
        gap: 1px;
      }
      .line1 {
        display: flex;
        align-items: baseline;
        gap: 6px;
        min-width: 0;
      }
      .name {
        flex: 1;
        min-width: 0;
        font-size: 13.5px;
        font-weight: 600;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .when {
        flex: none;
        font-size: 11px;
        color: color-mix(in srgb, var(--ac-fg) 46%, transparent);
        font-variant-numeric: tabular-nums;
      }
      .line2 {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .preview {
        flex: 1;
        min-width: 0;
        font-size: 12px;
        color: var(--ac-muted);
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .preview.working {
        color: color-mix(in srgb, var(--ac-gold) 85%, var(--ac-ivory));
      }
      .unread .name {
        color: var(--ac-ivory);
      }
      .unread .preview {
        color: color-mix(in srgb, var(--ac-fg) 76%, transparent);
      }
      .badge {
        flex: none;
        min-width: 18px;
        height: 18px;
        padding: 0 5px;
        box-sizing: border-box;
        display: inline-grid;
        place-items: center;
        border-radius: 999px;
        font-family: var(--ac-mono);
        font-size: 10.5px;
        font-weight: 700;
        color: #14110a;
        background: linear-gradient(145deg, #f3d98b, #d4af37);
        box-shadow: 0 0 10px rgba(212, 175, 55, 0.35);
      }
      .more {
        position: absolute;
        right: 4px;
        top: 50%;
        transform: translateY(-50%);
        width: 30px;
        height: 30px;
        display: grid;
        place-items: center;
        border: 0;
        border-radius: 8px;
        background: #0d0d10;
        color: var(--ac-dim);
        cursor: pointer;
        opacity: 0;
        transition: opacity 0.16s var(--ac-ease);
      }
      .row.active .more {
        background: #1a170e;
      }
      .more:hover {
        color: var(--ac-ivory);
        background: rgba(212, 175, 55, 0.14);
      }
      .row:hover .more,
      .row:focus-within .more,
      .more[aria-expanded="true"] {
        opacity: 1;
      }
      .row:hover .when,
      .row:focus-within .when {
        visibility: hidden;
      }
      .menu {
        position: absolute;
        right: 4px;
        top: calc(100% - 4px);
        z-index: 10;
        min-width: 184px;
        padding: 5px;
        border-radius: 12px;
        background: linear-gradient(135deg, rgba(212, 175, 55, 0.08), rgba(14, 14, 17, 0.98)), #0e0e11;
        border: 1px solid rgba(212, 175, 55, 0.24);
        box-shadow:
          inset 0 1px 0 rgba(255, 215, 100, 0.08),
          0 18px 48px #000c;
      }
      /* The row owning an open menu paints above the rows (and sections) below. */
      .row.menu-open {
        z-index: 20;
      }
      .menu button {
        display: flex;
        gap: 10px;
        align-items: center;
        width: 100%;
        min-height: 40px;
        padding: 8px 10px;
        border: 0;
        border-radius: 8px;
        background: none;
        font-size: 13.5px;
        cursor: pointer;
        text-align: left;
      }
      .menu button:hover,
      .menu button:focus-visible {
        background: var(--ac-hover);
        outline: none;
      }
      .menu button[disabled] {
        opacity: 0.4;
        cursor: default;
      }
      .menu svg {
        width: 15px;
        height: 15px;
        color: var(--ac-gold);
      }
      .menu .sep {
        height: 1px;
        margin: 4px 6px;
        background: var(--ac-line);
      }
      .menu .danger,
      .menu .danger svg {
        color: #f87171;
      }
      .rename {
        width: 100%;
        min-height: 44px;
        padding: 7px 10px;
        border-radius: 10px;
        border: 1px solid rgba(212, 175, 55, 0.45);
        background: rgba(10, 10, 13, 0.7);
        color: var(--ac-fg);
        font: inherit;
        font-size: 13.5px;
        outline: 0;
        box-sizing: border-box;
      }
      .grip {
        display: none;
      }
      .skel {
        height: 12px;
        margin: 12px 10px;
        border-radius: 6px;
        background: color-mix(in srgb, var(--ac-fg) 6%, transparent);
      }
      @media (hover: none) and (pointer: coarse), (max-width: 799px) {
        .sec-toggle,
        .sec-new {
          height: 44px;
        }
        .item {
          min-height: 56px;
          padding-right: 48px;
        }
        .more {
          opacity: 1;
          width: 44px;
          height: 44px;
          right: 0;
          background: none;
        }
        .row .when {
          visibility: visible !important;
        }
        .empty-btn {
          min-height: 44px;
        }
        .menu button {
          min-height: 44px;
        }
      }
    `,
  ];

  private renderAvatar(c: Pick<AgentContactRow, "agentId" | "name"> & { working?: boolean; available?: boolean }, withDot: boolean) {
    const av = renderMemberAvatar({
      id: c.agentId,
      name: c.name || c.agentId,
      cls: "cav",
      agents: avatarAgents(this.s.catalog),
      defaultAgentId: defaultAgentId(this.s.catalog),
      logoSize: 16,
    });
    if (!withDot) return av;
    if (c.available !== false && "sessionKey" in c) {
      const row = c as AgentContactRow;
      return renderNavAvatar(av, navStatusFor(row.sessionKey, { running: row.working, unread: row.unread }), { size: 32, showUnread: false });
    }
    const cls = c.available === false ? "off" : c.working ? "working" : "";
    return html`<span class="av-wrap">${av}<span
        class="dot ${cls}"
        role="img"
        aria-label=${c.available === false ? "Unavailable" : c.working ? "Working" : "Idle"}
        title=${c.available === false ? "Agent removed from this setup" : c.working ? "Working" : "Idle"}
      ></span></span>`;
  }

  private renderRow(c: AgentContactRow, index: number, total: number) {
    const title = contactTitle(c);
    const active = this.onChat && this.activeKey === c.sessionKey;
    if (this.renamingId === c.agentId) {
      return html`<div class="row">
        <input
          class="rename"
          .value=${title}
          aria-label="Rename contact"
          placeholder=${c.name}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === "Enter") this.commitRename(c.agentId, (e.target as HTMLInputElement).value);
            if (e.key === "Escape") this.renamingId = null;
          }}
          @blur=${(e: FocusEvent) => this.commitRename(c.agentId, (e.target as HTMLInputElement).value)}
        />
      </div>`;
    }
    const when = c.updatedAt ? relTimeAgo(c.updatedAt) : "";
    const status = navStatusFor(c.sessionKey, { running: c.working, unread: c.unread });
    const preview = c.lastMessagePreview
        ? `${c.lastMessageRole === "user" ? "You: " : ""}${c.lastMessagePreview}`
        : "Say hello";
    const dropCls =
      this.dragId && this.dropIndex !== null && this.dragId !== c.agentId
        ? this.dropIndex === index
          ? "drop-before"
          : this.dropIndex === index + 1 && index === total - 1
            ? "drop-after"
            : ""
        : "";
    return html`<div
      class="row ${active ? "active" : ""} ${this.menuId === c.agentId ? "menu-open" : ""} ${c.unread ? "unread" : ""} ${this.dragId === c.agentId ? "dragging" : ""} ${dropCls}"
      data-contact=${c.agentId}
      data-session-key=${c.sessionKey}
      draggable=${this.renamingId ? "false" : "true"}
      @dragstart=${(e: DragEvent) => this.onDragStart(e, c.agentId)}
      @dragover=${(e: DragEvent) => this.onDragOver(e, index)}
      @drop=${(e: DragEvent) => this.onDrop(e)}
      @dragend=${() => this.onDragEnd()}
      @contextmenu=${(e: MouseEvent) => {
        e.preventDefault();
        this.menuId = c.agentId;
      }}
    >
      <button
        class="item"
        type="button"
        title=${title}
        aria-current=${active ? "page" : "false"}
        aria-label=${`${title}${navStatusAria(status) ? `, ${navStatusAria(status)}` : ""}`}
        data-nav-status=${status.kind}
        @click=${() => this.open(c)}
        @keydown=${(e: KeyboardEvent) => {
          if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
            e.preventDefault();
            this.move(c.agentId, e.key === "ArrowUp" ? -1 : 1);
          }
        }}
      >
        ${this.renderAvatar(c, true)}
        <span class="txt">
          <span class="line1">
            <span class="name">${title}</span>
            ${when ? html`<span class="when" title=${new Date(c.updatedAt!).toLocaleString()}>${when}</span>` : nothing}
          </span>
          <span class="line2">
            ${status.kind === "idle"
              ? html`<span class="preview">${preview}</span>`
              : html`<span class="preview working" data-testid="contact-status">${renderNavStatusLine(status)}</span>`}
            ${c.unread ? html`<span class="badge" data-testid="contact-unread">${c.unread > 99 ? "99+" : c.unread}</span>` : nothing}
          </span>
        </span>
      </button>
      <button
        class="more"
        type="button"
        aria-label=${`${title} options`}
        aria-haspopup="menu"
        aria-expanded=${String(this.menuId === c.agentId)}
        @click=${(e: Event) => {
          e.stopPropagation();
          this.menuId = this.menuId === c.agentId ? null : c.agentId;
        }}
      >
        ${icons.moreVertical}
      </button>
      ${this.menuId === c.agentId
        ? html`<div class="menu" role="menu" aria-label=${`${title} actions`}>
            <button type="button" role="menuitem" @click=${() => this.open(c)}>${icons.messageSquare} Open chat</button>
            <button type="button" role="menuitem" @click=${() => this.startRename(c.agentId)}>${icons.edit} Rename</button>
            <button type="button" role="menuitem" ?disabled=${index === 0} @click=${() => this.move(c.agentId, -1)}>
              ${icons.arrowUp} Move up
            </button>
            <button type="button" role="menuitem" ?disabled=${index === total - 1} @click=${() => this.move(c.agentId, 1)}>
              ${icons.arrowDown} Move down
            </button>
            <div class="sep" role="separator"></div>
            <button type="button" role="menuitem" data-testid="contact-unpin" @click=${() => {
              this.menuId = null;
              void agentContacts.unpin(c.agentId);
            }}>
              ${pinIcon} Unpin
            </button>
            <button type="button" role="menuitem" class="danger" @click=${() => void this.clear(c)}>${icons.trash} Clear chat</button>
          </div>`
        : nothing}
    </div>`;
  }

  render() {
    const s = this.s;
    if (!s.supported) return nothing;
    const q = this.search.trim().toLowerCase();
    const rows = q
      ? s.contacts.filter((c) => `${contactTitle(c)} ${c.name} ${c.agentId}`.toLowerCase().includes(q))
      : s.contacts;
    if (q && !rows.length) return nothing;
    const collapsed = this.collapsed && !q;
    return html`<section class="sec" data-section="agents" data-testid="agent-contacts" ?data-collapsed=${collapsed} aria-label="Agents">
      <div class="sec-head">
        <button class="sec-toggle" type="button" aria-expanded=${String(!collapsed)} aria-controls="ac-body" @click=${() => this.toggleCollapsed()}>
          <span class="chev" aria-hidden="true">${icons.chevronDown}</span>
          <span class="sec-ico" aria-hidden="true">${icons.bot}</span>
          <span class="sec-title">Agents</span>
          ${s.loaded && s.contacts.length ? html`<span class="count" aria-label="${s.contacts.length} agent contacts">${s.contacts.length}</span>` : nothing}
        </button>
        <button class="sec-new" type="button" data-testid="agent-contacts-add" title="Add agents" aria-label="Add agents" @click=${() => this.openPicker()}>
          ${icons.plus}<span>Add</span>
        </button>
      </div>
      ${collapsed
        ? nothing
        : html`<div id="ac-body" @dragover=${(e: DragEvent) => this.dragId && e.preventDefault()} @drop=${(e: DragEvent) => this.onDrop(e)}>
            ${!s.loaded
              ? html`<div class="skel" style="width: 64%"></div>`
              : !s.contacts.length
                ? html`<div class="empty" data-testid="agent-contacts-empty">
                    <div class="empty-row">
                      <span class="empty-ico" aria-hidden="true">${icons.personPlus}</span>
                      <span>
                        <div class="empty-title">No agents yet</div>
                        <div class="empty-sub">Pin the agents you talk to most. Each one keeps its own chat.</div>
                      </span>
                    </div>
                    <button class="empty-btn" type="button" data-testid="agent-contacts-empty-add" @click=${() => this.openPicker()}>
                      ${icons.plus} Add agents
                    </button>
                  </div>`
                : repeat(rows, (c) => c.agentId, (c, i) => this.renderRow(c, i, rows.length))}
          </div>`}
    </section>`;
  }
}

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

// ── <ib-agent-contacts-picker> ─────────────────────────────────────────────

let pickerEl: IbAgentContactsPicker | null = null;

/** Open the pin modal (one per page, mounted on <body> so no sidebar transform clips it). */
export function openAgentContactsPicker(): void {
  if (!pickerEl || !pickerEl.isConnected) {
    pickerEl = document.createElement("ib-agent-contacts-picker") as IbAgentContactsPicker;
    document.body.appendChild(pickerEl);
  }
  pickerEl.show();
  // Fresh catalog (agents added since the page loaded).
  void agentContacts.refresh();
}

@customElement("ib-agent-contacts-picker")
export class IbAgentContactsPicker extends LitElement {
  @property({ type: Boolean, reflect: true }) open = false;
  @state() private s: AgentContactsState = agentContacts.state;
  @state() private selected = new Set<string>();
  @state() private query = "";
  @state() private closedGroups = new Set<ContactCategory>();
  @state() private saving = false;
  @query("input[type=search]") private searchInput?: HTMLInputElement;
  private unsub: (() => void) | null = null;
  private restoreFocus: HTMLElement | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this.unsub = agentContacts.subscribe((s) => (this.s = s));
  }

  disconnectedCallback(): void {
    this.unsub?.();
    super.disconnectedCallback();
  }

  show(): void {
    this.selected = new Set(this.s.contacts.map((c) => c.agentId));
    this.query = "";
    this.saving = false;
    this.restoreFocus = (document.activeElement as HTMLElement | null) ?? null;
    this.open = true;
    void this.updateComplete.then(() => this.searchInput?.focus());
  }

  close(): void {
    this.open = false;
    this.restoreFocus?.focus?.();
  }

  private toggle(id: string): void {
    const next = new Set(this.selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.selected = next;
  }

  private toggleGroup(ids: string[], on: boolean): void {
    const next = new Set(this.selected);
    for (const id of ids) on ? next.add(id) : next.delete(id);
    this.selected = next;
  }

  private toggleCollapse(id: ContactCategory): void {
    const next = new Set(this.closedGroups);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.closedGroups = next;
  }

  private async save(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    // Keep contacts whose agent left the catalog unless the user unticked them here.
    await agentContacts.applySelection(this.selected);
    this.saving = false;
    this.close();
  }

  private changes(): number {
    const pinned = new Set(this.s.contacts.map((c) => c.agentId));
    let n = 0;
    for (const id of this.selected) if (!pinned.has(id)) n += 1;
    for (const id of pinned) if (!this.selected.has(id)) n += 1;
    return n;
  }

  static styles = [
    tokens,
    memberIdentityCss,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 100050;
        display: none;
      }
      :host([open]) {
        display: grid;
        place-items: center;
      }
      .scrim {
        position: absolute;
        inset: 0;
        background: rgba(0, 0, 0, 0.62);
        backdrop-filter: blur(6px);
        -webkit-backdrop-filter: blur(6px);
      }
      .dlg {
        position: relative;
        width: min(560px, calc(100vw - 32px));
        max-height: min(720px, calc(100dvh - 48px));
        display: flex;
        flex-direction: column;
        border-radius: 18px;
        border: 1px solid rgba(212, 175, 55, 0.28);
        background:
          linear-gradient(180deg, rgba(212, 175, 55, 0.07), transparent 180px),
          linear-gradient(180deg, rgba(14, 13, 10, 0.97), rgba(7, 7, 9, 0.98));
        box-shadow:
          inset 0 1px 0 rgba(255, 215, 100, 0.1),
          0 30px 90px rgba(0, 0, 0, 0.7);
        overflow: hidden;
      }
      @media (prefers-reduced-motion: no-preference) {
        :host([open]) .dlg {
          animation: ac-in 0.24s var(--ac-ease) both;
        }
        @keyframes ac-in {
          from {
            opacity: 0;
            transform: translateY(10px) scale(0.985);
          }
        }
      }
      .head {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        padding: 18px 18px 10px;
      }
      .head-ico {
        width: 36px;
        height: 36px;
        border-radius: 11px;
        display: grid;
        place-items: center;
        color: var(--ac-gold);
        background: rgba(212, 175, 55, 0.1);
        box-shadow: inset 0 0 0 1px rgba(212, 175, 55, 0.3);
        flex-shrink: 0;
      }
      .head h2 {
        margin: 0;
        font-size: 16.5px;
        font-weight: 650;
        color: var(--ac-ivory);
      }
      .head p {
        margin: 3px 0 0;
        font-size: 12.5px;
        color: var(--ac-muted);
        line-height: 1.45;
      }
      .head-txt {
        flex: 1;
        min-width: 0;
      }
      .x {
        width: 44px;
        height: 44px;
        margin: -6px -8px 0 0;
        display: grid;
        place-items: center;
        border: 0;
        border-radius: 12px;
        background: none;
        color: var(--ac-dim);
        cursor: pointer;
      }
      .x:hover {
        background: var(--ac-hover);
        color: var(--ac-fg);
      }
      .search {
        margin: 2px 18px 10px;
        display: flex;
        align-items: center;
        gap: 9px;
        padding: 0 12px;
        border-radius: 12px;
        background: rgba(10, 10, 13, 0.7);
        border: 1px solid rgba(212, 175, 55, 0.18);
      }
      .search:focus-within {
        border-color: rgba(212, 175, 55, 0.5);
        box-shadow: 0 0 0 3px rgba(212, 175, 55, 0.08);
      }
      .search svg {
        width: 15px;
        height: 15px;
        color: var(--ac-muted);
      }
      .search input {
        flex: 1;
        min-width: 0;
        min-height: 42px;
        border: 0;
        outline: 0;
        background: none;
        color: var(--ac-fg);
        font: inherit;
        font-size: 14px;
      }
      .search input::placeholder {
        color: color-mix(in srgb, var(--ac-fg) 38%, transparent);
      }
      .body {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        padding: 0 10px 10px;
        scrollbar-width: thin;
        scrollbar-color: color-mix(in srgb, var(--ac-fg) 14%, transparent) transparent;
      }
      .grp + .grp {
        margin-top: 4px;
      }
      .grp-head {
        position: sticky;
        top: 0;
        z-index: 2;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 4px 0;
        background: #0a0a0c;
      }
      .grp-toggle {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 40px;
        padding: 0 8px;
        border: 0;
        border-radius: 9px;
        background: none;
        cursor: pointer;
        text-align: left;
      }
      .grp-toggle:hover {
        background: var(--ac-hover);
      }
      .grp-toggle .chev {
        display: grid;
        color: var(--ac-muted);
        transition: transform 0.2s var(--ac-ease);
      }
      .grp-toggle .chev svg {
        width: 13px;
        height: 13px;
      }
      .grp[data-closed] .chev {
        transform: rotate(-90deg);
      }
      .grp-title {
        font-family: var(--ac-mono);
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 2px;
        text-transform: uppercase;
        color: var(--ac-gold);
      }
      .grp-count {
        font-family: var(--ac-mono);
        font-size: 10.5px;
        color: var(--ac-muted);
      }
      .grp-all {
        flex-shrink: 0;
        min-height: 32px;
        padding: 0 10px;
        border-radius: 999px;
        border: 1px solid rgba(212, 175, 55, 0.2);
        background: none;
        color: var(--ac-dim);
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
      }
      .grp-all:hover {
        color: var(--ac-ivory);
        border-color: rgba(212, 175, 55, 0.45);
      }
      .agent {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        min-height: 56px;
        padding: 8px 10px;
        border: 0;
        border-radius: 12px;
        background: none;
        cursor: pointer;
        text-align: left;
        box-sizing: border-box;
        transition: background 0.16s var(--ac-ease);
      }
      .agent:hover {
        background: var(--ac-hover);
      }
      .agent[aria-checked="true"] {
        background: linear-gradient(135deg, rgba(212, 175, 55, 0.12), rgba(212, 175, 55, 0.03));
        box-shadow: inset 0 0 0 1px rgba(212, 175, 55, 0.22);
      }
      .agent:focus-visible,
      .grp-toggle:focus-visible,
      .grp-all:focus-visible,
      .btn:focus-visible,
      .x:focus-visible {
        outline: 2px solid rgba(212, 175, 55, 0.6);
        outline-offset: -2px;
      }
      .a-txt {
        flex: 1;
        min-width: 0;
        display: grid;
        gap: 2px;
      }
      .a-name {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 14px;
        font-weight: 600;
        color: var(--ac-fg);
        min-width: 0;
      }
      .a-name span:first-child {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .tag {
        flex: none;
        padding: 1px 6px;
        border-radius: 999px;
        font-family: var(--ac-mono);
        font-size: 9.5px;
        letter-spacing: 0.6px;
        text-transform: uppercase;
        color: var(--ac-muted);
        border: 1px solid var(--ac-line);
      }
      .a-desc {
        font-size: 12px;
        line-height: 1.4;
        color: var(--ac-muted);
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .pin {
        flex-shrink: 0;
        width: 34px;
        height: 34px;
        display: grid;
        place-items: center;
        border-radius: 10px;
        color: var(--ac-muted);
        border: 1px solid rgba(212, 175, 55, 0.2);
        transition: all 0.16s var(--ac-ease);
      }
      .pin svg {
        width: 15px;
        height: 15px;
      }
      .agent[aria-checked="true"] .pin {
        color: #14110a;
        background: linear-gradient(145deg, #f3d98b, #d4af37);
        border-color: transparent;
        box-shadow: 0 0 12px rgba(212, 175, 55, 0.35);
      }
      .none {
        padding: 28px 12px;
        text-align: center;
        font-size: 13px;
        color: var(--ac-muted);
      }
      .foot {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 12px 18px calc(14px + env(safe-area-inset-bottom, 0px));
        border-top: 1px solid var(--ac-line);
      }
      .foot .note {
        flex: 1;
        min-width: 0;
        font-size: 12.5px;
        color: var(--ac-muted);
      }
      .foot .note b {
        color: var(--ac-ivory);
        font-weight: 600;
      }
      .btn {
        min-height: 44px;
        padding: 0 16px;
        border-radius: 12px;
        border: 1px solid var(--ac-line);
        background: none;
        font-size: 13.5px;
        font-weight: 600;
        cursor: pointer;
      }
      .btn:hover {
        background: var(--ac-hover);
      }
      .btn--gold {
        color: #14110a;
        border-color: transparent;
        background: linear-gradient(145deg, #f3d98b, #d4af37 60%, #b8901f);
        box-shadow: 0 6px 20px rgba(212, 175, 55, 0.22);
      }
      .btn--gold:hover {
        background: linear-gradient(145deg, #f7e2a0, #ddb942 60%, #c19a26);
      }
      .btn[disabled] {
        opacity: 0.5;
        cursor: default;
      }
      @media (max-width: 599px) {
        :host([open]) {
          place-items: end stretch;
        }
        .dlg {
          width: 100vw;
          max-height: 92dvh;
          border-radius: 18px 18px 0 0;
          border-bottom: 0;
        }
        .search input {
          font-size: 16px;
        }
        .foot .note {
          font-size: 12px;
        }
      }
    `,
  ];

  private renderAgent(a: AgentCatalogEntry) {
    const on = this.selected.has(a.id);
    const tag = a.source === "main" ? "Main" : a.source === "plugin" ? "Plugin" : a.source === "custom" ? "Yours" : "";
    return html`<button
      class="agent"
      type="button"
      role="checkbox"
      aria-checked=${String(on)}
      data-agent=${a.id}
      @click=${() => this.toggle(a.id)}
    >
      ${renderMemberAvatar({
        id: a.id,
        name: a.name,
        cls: "cav",
        agents: avatarAgents(this.s.catalog),
        defaultAgentId: defaultAgentId(this.s.catalog),
        logoSize: 16,
      })}
      <span class="a-txt">
        <span class="a-name"><span>${a.name}</span>${tag ? html`<span class="tag">${tag}</span>` : nothing}</span>
        <span class="a-desc">${a.description || (a.source === "main" ? "Your main agent. Runs the show and delegates." : `Agent id: ${a.id}`)}</span>
      </span>
      <span class="pin" aria-hidden="true">${on ? icons.check : pinIcon}</span>
    </button>`;
  }

  render() {
    if (!this.open) return nothing;
    const q = this.query.trim();
    const groups = groupCatalog(this.s.catalog, q);
    const n = this.selected.size;
    const changes = this.changes();
    const anyHits = this.s.catalog.some((a) => catalogMatches(a, q));
    return html`<div class="scrim" @click=${() => this.close()}></div>
      <div
        class="dlg"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ac-title"
        data-testid="agent-contacts-picker"
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            this.close();
          }
        }}
      >
        <div class="head">
          <span class="head-ico" aria-hidden="true">${icons.bot}</span>
          <div class="head-txt">
            <h2 id="ac-title">Add agents</h2>
            <p>Pin agents as contacts in your sidebar. Each one keeps its own chat, even if you unpin it.</p>
          </div>
          <button class="x" type="button" aria-label="Close" @click=${() => this.close()}>${icons.x}</button>
        </div>
        <label class="search">
          ${icons.search}
          <input
            type="search"
            placeholder="Search agents"
            aria-label="Search agents"
            .value=${this.query}
            @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
          />
        </label>
        <div class="body">
          ${!this.s.loaded
            ? html`<div class="none">Loading agents…</div>`
            : !anyHits
              ? html`<div class="none">${q ? `No agents match “${q}”.` : "No agents found."}</div>`
              : groups.map((g) => {
                  const closed = this.closedGroups.has(g.id) && !q;
                  const ids = g.agents.map((a) => a.id);
                  const allOn = ids.every((id) => this.selected.has(id));
                  return html`<section class="grp" data-group=${g.id} ?data-closed=${closed}>
                    <div class="grp-head">
                      <button class="grp-toggle" type="button" aria-expanded=${String(!closed)} @click=${() => this.toggleCollapse(g.id)}>
                        <span class="chev" aria-hidden="true">${icons.chevronDown}</span>
                        <span class="grp-title">${g.label}</span>
                        <span class="grp-count">${ids.filter((id) => this.selected.has(id)).length}/${ids.length}</span>
                      </button>
                      ${ids.length > 1
                        ? html`<button class="grp-all" type="button" @click=${() => this.toggleGroup(ids, !allOn)}>
                            ${allOn ? "Unpin all" : "Pin all"}
                          </button>`
                        : nothing}
                    </div>
                    ${closed ? nothing : g.agents.map((a) => this.renderAgent(a))}
                  </section>`;
                })}
        </div>
        <div class="foot">
          <span class="note"><b>${n}</b> pinned${changes ? html` · ${changes} change${changes === 1 ? "" : "s"}` : nothing}</span>
          <button class="btn" type="button" @click=${() => this.close()}>Cancel</button>
          <button class="btn btn--gold" type="button" data-testid="agent-contacts-save" ?disabled=${this.saving || !changes} @click=${() => void this.save()}>
            ${this.saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-agent-contacts": IbAgentContacts;
    "ib-agent-contacts-picker": IbAgentContactsPicker;
  }
}
