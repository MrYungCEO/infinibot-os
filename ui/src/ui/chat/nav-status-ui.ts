/**
 * Nav-row status rendering shared by the webchat sessions list, the agent
 * contacts list and the simple-mode drawer: an avatar wrapper with
 *   typing  → three-dot bubble by the avatar
 *   working → a rotating gold arc around the avatar
 *   waiting → pulsing gold badge
 *   error   → red dot
 *   unread  → count badge
 * plus a short status line (and, for groups, stacked mini-avatars of the
 * members that are active).
 *
 * Only rows with a live status carry animated elements, and every animation
 * is transform/opacity on its own layer, so an idle list of any size does no
 * animation work. prefers-reduced-motion turns the motion off (the static
 * indicators stay).
 */
import { css, html, nothing, type TemplateResult } from "lit";

import type { NavStatus } from "./nav-status-store";

const handIcon = html`<svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="6" x2="12" y2="13"/><line x1="12" y1="17.5" x2="12.01" y2="17.5"/></svg>`;

/** Avatar with its live status overlay. `avatar` is the surface's own avatar markup. */
export function renderNavAvatar(avatar: TemplateResult | typeof nothing, status: NavStatus, opts: { size?: number; showUnread?: boolean } = {}) {
  const k = status.kind;
  const unread = opts.showUnread !== false && status.unread > 0 && k !== "waiting";
  return html`<span
    class="nsa nsa--${k}"
    style=${opts.size ? `--nsa-size:${opts.size}px` : ""}
    data-nav-status=${k}
  >
    ${avatar}
    ${k === "working" ? html`<span class="nsa-ring" aria-hidden="true"></span>` : nothing}
    ${k === "typing"
      ? html`<span class="nsa-bubble" aria-hidden="true"><i></i><i></i><i></i></span>`
      : nothing}
    ${k === "waiting" ? html`<span class="nsa-wait" aria-hidden="true">${handIcon}</span>` : nothing}
    ${k === "error" ? html`<span class="nsa-err" aria-hidden="true"></span>` : nothing}
    ${unread
      ? html`<span class="nsa-unread" data-testid="nav-unread">${status.unread > 99 ? "99+" : status.unread}</span>`
      : nothing}
  </span>`;
}

/**
 * Status text for the row's second line. `memberAvatar(id)` renders a member's
 * mini avatar for group rows (stacked).
 */
export function renderNavStatusLine(status: NavStatus, memberAvatar?: (agentId: string, name: string) => TemplateResult) {
  if (status.kind === "idle") return nothing;
  const stack =
    status.members.length && memberAvatar
      ? html`<span class="nsl-stack" aria-hidden="true">${status.members.slice(0, 3).map((m) => html`<span class="nsl-mini nsl-mini--${m.kind}">${memberAvatar(m.agentId, m.name)}</span>`)}</span>`
      : nothing;
  return html`<span class="nsl nsl--${status.kind}" data-testid="nav-status-line" role="status">${stack}<span class="nsl-text">${status.label}</span></span>`;
}

/**
 * Compact inline indicator for dense rows without an avatar (Simple-mode
 * drawer): dots / spinning arc / pulsing gold dot / red dot, then the label.
 */
export function renderNavInline(status: NavStatus, memberAvatar?: (agentId: string, name: string) => TemplateResult) {
  const k = status.kind;
  const unread = status.unread > 0 && k !== "waiting"
    ? html`<span class="nsi-unread" data-testid="nav-unread">${status.unread > 99 ? "99+" : status.unread}</span>`
    : nothing;
  if (k === "idle") return unread;
  const mark =
    k === "typing"
      ? html`<span class="nsa-bubble nsi-bubble" aria-hidden="true"><i></i><i></i><i></i></span>`
      : k === "working"
        ? html`<span class="nsi-ring" aria-hidden="true"></span>`
        : k === "waiting"
          ? html`<span class="nsi-wait" aria-hidden="true"></span>`
          : html`<span class="nsi-err" aria-hidden="true"></span>`;
  return html`<span class="nsi nsi--${k}" data-nav-status=${k}>${mark}${renderNavStatusLine(status, memberAvatar)}</span>${unread}`;
}

/** Accessible summary ("typing", "Running 2 tools", "waiting on you", "3 unread"). */
export function navStatusAria(status: NavStatus): string {
  const parts: string[] = [];
  if (status.kind !== "idle") parts.push(status.label.replace(/…$/, ""));
  if (status.unread > 0) parts.push(`${status.unread} unread`);
  return parts.join(", ");
}

export const navStatusCss = css`
  .nsa {
    --nsa-size: 28px;
    --nsa-gold: var(--accent, #d4af37);
    position: relative;
    display: inline-grid;
    place-items: center;
    flex: 0 0 auto;
    width: var(--nsa-size);
    height: var(--nsa-size);
    border-radius: 50%;
  }
  .nsa > :first-child {
    width: 100%;
    height: 100%;
    border-radius: 50%;
  }
  /* working: a gold arc spinning around the avatar (compositor-only rotate). */
  .nsa-ring {
    position: absolute;
    inset: -3px;
    border-radius: 50%;
    background: conic-gradient(from 0deg, transparent 0 55%, color-mix(in srgb, var(--nsa-gold) 25%, transparent) 70%, var(--nsa-gold) 100%);
    -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 2px));
    mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 2px));
    animation: nsa-spin 1.1s linear infinite;
    will-change: transform;
    pointer-events: none;
  }
  /* typing: three-dot bubble at the avatar's lower right. */
  .nsa-bubble {
    position: absolute;
    right: -7px;
    bottom: -4px;
    display: inline-flex;
    gap: 1.5px;
    align-items: center;
    padding: 2px 3px;
    border-radius: 8px 8px 8px 2px;
    background: var(--bg-elevated, #1b1d22);
    border: 1px solid color-mix(in srgb, var(--nsa-gold) 55%, transparent);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
    pointer-events: none;
  }
  .nsa-bubble i {
    width: 3px;
    height: 3px;
    border-radius: 50%;
    background: var(--nsa-gold);
    animation: nsa-dot 1.2s ease-in-out infinite;
    will-change: transform, opacity;
  }
  .nsa-bubble i:nth-child(2) {
    animation-delay: 0.16s;
  }
  .nsa-bubble i:nth-child(3) {
    animation-delay: 0.32s;
  }
  /* waiting on you: pulsing gold badge. */
  .nsa-wait {
    position: absolute;
    right: -4px;
    top: -4px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--nsa-gold);
    color: #14110a;
    box-shadow: 0 0 0 2px var(--bg, #0d0e11);
  }
  .nsa-wait::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 2px solid var(--nsa-gold);
    animation: nsa-pulse 1.6s ease-out infinite;
    will-change: transform, opacity;
  }
  .nsa--waiting > :first-child {
    box-shadow: 0 0 0 1.5px var(--nsa-gold);
  }
  .nsa-err {
    position: absolute;
    right: -1px;
    bottom: -1px;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--danger, #e5484d);
    box-shadow: 0 0 0 2px var(--bg, #0d0e11);
  }
  .nsa-unread {
    position: absolute;
    right: -6px;
    top: -5px;
    min-width: 15px;
    height: 15px;
    padding: 0 4px;
    box-sizing: border-box;
    border-radius: 8px;
    background: var(--nsa-gold);
    color: #14110a;
    font: 700 9.5px/15px var(--font-sans, system-ui, sans-serif);
    text-align: center;
    box-shadow: 0 0 0 2px var(--bg, #0d0e11);
  }
  .nsl {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    font-size: 11.5px;
    color: var(--muted, #9aa0aa);
  }
  .nsl--typing,
  .nsl--working {
    color: color-mix(in srgb, var(--accent, #d4af37) 85%, var(--text, #e8e8e8));
  }
  .nsl--waiting {
    color: var(--accent, #d4af37);
    font-weight: 600;
  }
  .nsl--error {
    color: var(--danger, #e5484d);
  }
  .nsl-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .nsl-stack {
    display: inline-flex;
    flex: 0 0 auto;
  }
  .nsl-mini {
    display: inline-grid;
    width: 15px;
    height: 15px;
    border-radius: 50%;
    margin-left: -5px;
    box-shadow: 0 0 0 1.5px var(--bg, #0d0e11);
    overflow: hidden;
    font-size: 7px;
  }
  .nsl-mini:first-child {
    margin-left: 0;
  }
  .nsl-mini > * {
    width: 100% !important;
    height: 100% !important;
    font-size: 7px !important;
    border-radius: 50%;
  }
  .nsl-mini--typing {
    box-shadow: 0 0 0 1.5px var(--accent, #d4af37);
  }
  .nsi {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    max-width: 58%;
    flex: 0 1 auto;
  }
  .nsi .nsl {
    min-width: 0;
  }
  .nsi-bubble {
    position: static;
    padding: 2px 3px;
    flex: 0 0 auto;
  }
  .nsi-ring {
    flex: 0 0 auto;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    border: 2px solid color-mix(in srgb, var(--accent, #d4af37) 25%, transparent);
    border-top-color: var(--accent, #d4af37);
    box-sizing: border-box;
    animation: nsa-spin 0.9s linear infinite;
    will-change: transform;
  }
  .nsi-wait {
    position: relative;
    flex: 0 0 auto;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent, #d4af37);
  }
  .nsi-wait::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 2px solid var(--accent, #d4af37);
    animation: nsa-pulse 1.6s ease-out infinite;
    will-change: transform, opacity;
  }
  .nsi-err {
    flex: 0 0 auto;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--danger, #e5484d);
  }
  .nsi-unread {
    flex: 0 0 auto;
    min-width: 16px;
    height: 16px;
    padding: 0 5px;
    box-sizing: border-box;
    border-radius: 8px;
    background: var(--accent, #d4af37);
    color: #14110a;
    font: 700 10px/16px var(--font-sans, system-ui, sans-serif);
    text-align: center;
  }
  @keyframes nsa-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @keyframes nsa-dot {
    0%,
    60%,
    100% {
      transform: translateY(0);
      opacity: 0.45;
    }
    30% {
      transform: translateY(-2.5px);
      opacity: 1;
    }
  }
  @keyframes nsa-pulse {
    from {
      transform: scale(1);
      opacity: 0.8;
    }
    to {
      transform: scale(2.1);
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .nsa-ring,
    .nsa-bubble i,
    .nsa-wait::after,
    .nsi-ring,
    .nsi-wait::after {
      animation: none;
      will-change: auto;
    }
    .nsa-ring {
      background: conic-gradient(var(--nsa-gold) 0 100%);
      opacity: 0.75;
    }
    .nsa-bubble i {
      opacity: 0.9;
    }
    .nsa-wait::after,
    .nsi-wait::after {
      display: none;
    }
  }
`;
