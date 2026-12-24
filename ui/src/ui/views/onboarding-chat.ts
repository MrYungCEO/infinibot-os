/**
 * Chat layout for onboarding (chat-first setup, onboarding/chat-setup.ts).
 *
 * Shared by the local <ib-onboarding-flow layout="chat"> and the hosted
 * quickstart (renderSaasOnboardingChat): the setup is drawn as a conversation
 * in the /webchat thread instead of a full-screen console.
 *
 *   assistant  intro + progress pill
 *   assistant  question for a finished step   user  its answer   [Change]
 *   …
 *   assistant  the current step: its own form/choices inline + action chips
 *
 * The step bodies are the console's own renderers (same RPCs, same checks),
 * so nothing the wizard could do is lost. Styles reuse the console tokens
 * (.sob-* from saas-terminal-ambient.ts) in an inline, non-fixed .sob-screen.
 */
import { html, nothing, type TemplateResult } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { renderInfiniFace } from "../chat/brand-avatar";
import type { FaceState } from "../components/infini-face-math";

export type ChatTurn = {
  id: string;
  question: string;
  answer: string;
  onEdit?: () => void;
};

export type OnboardingChatProps = {
  testid: string;
  intro: TemplateResult | string;
  progress: string;
  past: ChatTurn[];
  /** Re-keys the current step bubble so it animates in on change. */
  stepKey: string;
  body: TemplateResult;
  actions: TemplateResult | typeof nothing;
  /** A note under the current step (e.g. why Continue is disabled). */
  note?: TemplateResult | string | null;
  /** The user's held first message, echoed as their bubble at the end. */
  held?: string | null;
  heldReply?: TemplateResult | string | null;
};

function avatar(opts: { state?: FaceState; live?: boolean } = {}): TemplateResult {
  return html`<span class="ocs-avatar" aria-hidden="true">${renderInfiniFace("ocs-face", { size: 30, ...opts })}</span>`;
}

export function renderOnboardingChat(p: OnboardingChatProps): TemplateResult {
  return html`<div class="sob-screen ocs" data-testid=${p.testid} role="log" aria-label="Setup conversation">
    <div class="ocs-row ocs-row--bot">
      ${avatar()}
      <div class="ocs-msg ocs-msg--bot">
        <p class="ocs-text">${p.intro}</p>
        <span class="ocs-pill"><span class="sob-led is-on"></span>${p.progress}</span>
      </div>
    </div>
    ${p.past.map(
      (t) => html`<div class="ocs-row ocs-row--bot ocs-row--past">
          ${avatar()}
          <div class="ocs-msg ocs-msg--bot ocs-msg--q"><p class="ocs-text">${t.question}</p></div>
        </div>
        <div class="ocs-row ocs-row--user">
          <div class="ocs-msg ocs-msg--user" data-testid=${`ocs-answer-${t.id}`}>
            <span>${t.answer}</span>
            ${t.onEdit
              ? html`<button type="button" class="ocs-edit" @click=${t.onEdit} aria-label=${`Change: ${t.question}`}>Change</button>`
              : nothing}
          </div>
        </div>`,
    )}
    ${p.held
      ? html`<div class="ocs-row ocs-row--user">
          <div class="ocs-msg ocs-msg--user" data-testid="ocs-held"><span>${p.held}</span></div>
        </div>`
      : nothing}
    <div class="ocs-row ocs-row--bot">
      ${avatar({ state: p.held ? "thinking" : "idle", live: true })}
      ${keyed(
        p.stepKey,
        html`<div class="ocs-msg ocs-msg--bot ocs-msg--step">
          ${p.heldReply ? html`<p class="ocs-text ocs-held-reply">${p.heldReply}</p>` : nothing}
          <div class="sob-panel__step ocs-step">${p.body}</div>
          ${p.note ? html`<p class="ocs-note"><span class="sob-led"></span>${p.note}</p>` : nothing}
          ${p.actions === nothing ? nothing : html`<div class="ocs-actions">${p.actions}</div>`}
        </div>`,
      )}
    </div>
  </div>`;
}

/** Folded state: one chip near the composer to pick the setup back up. */
export function renderChatSetupChip(opts: { label: string; onOpen: () => void; testid?: string }): TemplateResult {
  return html`<button type="button" class="ocs-resume" data-testid=${opts.testid ?? "chat-setup-resume"} @click=${opts.onOpen}>
    <span class="ocs-resume__dot"></span>${opts.label}
  </button>`;
}

export function onboardingChatStyles(): TemplateResult {
  return html`<style>
    /* Inline (not fixed) console scope: keeps the .sob-* tokens and fonts. */
    .sob-screen.ocs {
      position: relative; inset: auto; z-index: auto; overflow: visible; zoom: 1;
      background: transparent; color: var(--sob-fg);
      display: flex; flex-direction: column; gap: 12px;
      width: 100%; max-width: 860px; margin: 0 auto; padding: 8px 0 4px;
      text-align: left;
    }
    .ocs-row { display: flex; gap: 10px; align-items: flex-start; animation: ocs-in 0.32s var(--sob-ease) both; }
    .ocs-row--user { justify-content: flex-end; }
    .ocs-avatar {
      flex: none; width: 30px; height: 30px; border-radius: 50%;
      display: grid; place-items: center; overflow: hidden;
      background: rgba(12, 10, 6, 0.8);
      box-shadow: 0 0 0 1px var(--sob-line-2), 0 0 14px -4px color-mix(in srgb, var(--sob-gold) 50%, transparent);
    }
    .ocs-avatar img { width: 20px; height: 20px; object-fit: contain; }
    /* The Infini face is its own round frame: no plate behind the orb. */
    .ocs-avatar:has(infini-face) { overflow: visible; background: none; box-shadow: 0 0 14px -4px color-mix(in srgb, var(--sob-gold) 50%, transparent); }
    .ocs-msg { min-width: 0; border-radius: 16px; padding: 10px 14px; line-height: 1.5; }
    .ocs-msg--bot {
      max-width: min(100%, 760px);
      background: linear-gradient(180deg, rgba(22, 19, 12, 0.72), rgba(10, 9, 6, 0.78));
      -webkit-backdrop-filter: blur(16px) saturate(130%); backdrop-filter: blur(16px) saturate(130%);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px var(--sob-line);
      border-top-left-radius: 6px;
    }
    .ocs-msg--step { flex: 1; padding: 16px 18px 14px; box-shadow: inset 0 1px 0 rgba(255,255,255,.06), 0 0 0 1px var(--sob-line-2), 0 18px 50px -24px rgba(0,0,0,.8); }
    .ocs-msg--q { padding: 8px 12px; }
    .ocs-row--past .ocs-msg--q .ocs-text { color: var(--sob-fg-2); font-size: 14px; }
    .ocs-msg--user {
      display: inline-flex; align-items: center; gap: 10px; max-width: 80%;
      background: color-mix(in srgb, var(--sob-gold) 14%, rgba(20, 16, 8, 0.9));
      box-shadow: 0 0 0 1px color-mix(in srgb, var(--sob-gold) 32%, transparent);
      color: var(--sob-fg); border-top-right-radius: 6px; font-size: 14px;
    }
    .ocs-text { margin: 0; color: var(--sob-fg); font-size: 15px; }
    .ocs-text strong { color: var(--sob-gold); font-weight: 600; }
    .ocs-pill {
      display: inline-flex; align-items: center; gap: 8px; margin-top: 8px;
      font: 500 10.5px/1 var(--sob-mono); letter-spacing: 0.18em; text-transform: uppercase; color: var(--sob-gold);
    }
    .ocs-edit, .ocs-link {
      background: none; border: 0; padding: 4px 2px; cursor: pointer;
      font: 500 12px/1 var(--sob-sans); color: var(--sob-fg-3);
      text-decoration: underline; text-underline-offset: 3px;
    }
    .ocs-edit:hover, .ocs-link:hover { color: var(--sob-gold); }
    .ocs-edit:focus-visible, .ocs-link:focus-visible { outline: 2px solid var(--sob-gold); outline-offset: 2px; border-radius: 4px; }

    /* The console step, compacted into a message. */
    .ocs-step { animation: none; }
    .ocs .sob-eyebrow { display: none; }
    .ocs .sob-title { font-size: 19px; line-height: 1.25; margin: 0 0 4px; letter-spacing: -0.01em; }
    .ocs .sob-title--hero { font-size: 24px; }
    .ocs .sob-sub { font-size: 14px; margin: 0 0 14px; }
    .ocs .sob-done { padding: 6px 0; }
    .ocs .iob-actions--center { justify-content: flex-start; }
    .ocs .sob-provscroll { max-height: 340px; }
    /* Narrower than the console panel: let choice grids pick their own column count. */
    .ocs .iob-usecases { grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); }
    .ocs-held-reply { margin-bottom: 10px; color: var(--sob-fg-2); }

    /* Sticky to the bottom of the chat scroller: a step taller than the
       window (the goals grid on a laptop screen) keeps Continue / Skip in view
       above the composer instead of under it. */
    .ocs-actions {
      display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
      position: sticky; bottom: 0; z-index: 2;
      margin: 14px -18px -14px; padding: 12px 18px 14px;
      border-top: 1px solid var(--sob-line);
      border-radius: 0 0 16px 16px;
      background: rgba(11, 10, 7, 0.94);
      -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
    }
    .ocs-actions__spacer { flex: 1; }
    .ocs-chip.sob-btn { min-height: 38px; border-radius: 999px; padding-inline: 16px; }
    .ocs-note { margin: 10px 0 0; display: flex; gap: 8px; align-items: center; font-size: 12.5px; color: var(--sob-fg-3); }

    .ocs-resume {
      display: inline-flex; align-items: center; gap: 8px; cursor: pointer;
      padding: 6px 12px; border-radius: 999px; font: 500 12.5px/1.2 inherit;
      color: var(--g-primary, #fbbf24);
      background: color-mix(in srgb, var(--g-primary, #fbbf24) 10%, rgba(10, 9, 6, 0.6));
      border: 1px solid color-mix(in srgb, var(--g-primary, #fbbf24) 36%, transparent);
    }
    .ocs-resume:hover { background: color-mix(in srgb, var(--g-primary, #fbbf24) 18%, rgba(10, 9, 6, 0.6)); }
    .ocs-resume__dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; box-shadow: 0 0 8px currentColor; }

    @keyframes ocs-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
    @media (prefers-reduced-motion: reduce) { .ocs-row { animation: none; } }
    @media (max-width: 640px) {
      .sob-screen.ocs { gap: 10px; }
      .ocs-avatar { display: none; }
      .ocs-msg--bot { max-width: 100%; }
      .ocs-msg--step { padding: 14px 12px 12px; }
      /* Phones: the stacked actions (~170 px) pinned over a ~280 px band left the
         step unreadable (tiles + Sign in with ChatGPT never fit together). Let
         them flow after the step; the chat scroller brings them into view. */
      .ocs-msg--user { max-width: 92%; }
      /* Phones: ONE compact row (~60 px) pinned to the bottom of the chat
         scroller (which ends above the composer), so Continue / Skip are always
         in view without eating the step (the old stacked bar was ~170 px). */
      .ocs-actions {
        position: sticky; bottom: 0; flex-wrap: nowrap; gap: 6px;
        margin: 14px -12px -12px; padding: 8px 10px calc(8px + env(safe-area-inset-bottom, 0px));
        border-radius: 0 0 14px 14px;
        background: #0b0a07; box-shadow: 0 -16px 20px -6px rgba(11, 10, 7, 0.95);
      }
      .ocs-actions .ocs-chip.sob-btn { flex: 0 0 auto; min-height: 44px; padding-inline: 14px; justify-content: center; }
      .ocs-actions__spacer { flex: 1 1 0; min-width: 0; }
      .ocs-actions .ocs-link { flex: 0 0 auto; min-height: 44px; display: inline-flex; align-items: center; padding: 0 4px; font-size: 12.5px; white-space: nowrap; }
    }
  </style>`;
}
