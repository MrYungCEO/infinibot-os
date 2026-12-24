/**
 * One brain choice card ("ChatGPT", "Run a model on this computer", "My API
 * key"): the onboarding brain step's card, shared with the chat model picker
 * so the two look and read the same. Data: onboarding/brain-choices.ts.
 *
 * Markup is the onboarding's `sob-opt iob-have__card`. The onboarding (light
 * DOM) already has those styles; shadow-DOM hosts wrap the cards in
 * `.bc-scope` and add `BRAIN_CARD_CSS` (tokens + the same card rules).
 */
import { html, nothing, type TemplateResult } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { icon } from "../icons";
import { needsFix, type BrainChoiceCard } from "../onboarding/brain-choices";
import "./provider-logo.js";

export interface BrainCardOptions {
  testid: string;
  onPick: () => void;
  /** Shown on cards that need a setup step first ("Set up" / "Sign in"). */
  fixLabel?: string;
}

export function renderBrainChoiceCard(c: BrainChoiceCard, o: BrainCardOptions): TemplateResult {
  const fix = needsFix(c.state);
  return html`<button
    type="button"
    role="listitem"
    class="sob-opt iob-have__card ${c.recommended ? "is-recommended" : ""} ${c.state === "in-use" ? "is-selected" : ""}"
    data-testid=${o.testid}
    data-state=${c.state}
    aria-pressed=${c.state === "in-use" ? "true" : "false"}
    ?disabled=${c.disabled}
    title=${c.disabled ? c.desc : nothing}
    @click=${() => {
      if (!c.disabled) o.onPick();
    }}
  >
    <span class="sob-opt__icon ${c.logo ? "sob-opt__icon--logo" : ""}">
      ${c.logo ? html`<ib-provider-logo provider=${c.logo} label=${c.title}></ib-provider-logo>` : icon(c.kind === "apikey" ? "key" : "monitor")}
    </span>
    <span class="sob-opt__title">${c.title}${c.free ? html`<span class="iob-chip is-free">Free</span>` : nothing}</span>
    <span class="sob-opt__desc">${c.desc}</span>
    <span class="bc-state is-${c.state}" data-testid=${`${o.testid}-state`}>
      ${c.state === "in-use" ? icon("checkCircle") : nothing}${c.stateLabel}${fix && o.fixLabel ? html` · <span class="bc-fix">${o.fixLabel}</span>` : nothing}
    </span>
    <span class="iob-have__go" aria-hidden="true">${c.state === "in-use" ? icon("check") : icon("arrowRight")}</span>
  </button>`;
}

/** State pill: shared by every host. */
const PILL_CSS = `
  .iob-have__card .sob-opt__icon { grid-row: span 3; }
  .iob-have__card .bc-state {
    grid-column: 2; justify-self: start; display: inline-flex; align-items: center; gap: 5px; margin-top: 4px;
    font: 600 10px/1 var(--sob-mono, ui-monospace, monospace); letter-spacing: 0.06em; text-transform: uppercase;
    padding: 4px 8px; border-radius: 999px; border: 1px solid var(--sob-line); color: var(--sob-fg-3);
  }
  .iob-have__card .bc-state svg { width: 11px; height: 11px; }
  .iob-have__card .bc-state.is-in-use, .iob-have__card .bc-state.is-ready {
    color: var(--sob-ok); border-color: color-mix(in srgb, var(--sob-ok) 40%, transparent);
  }
  .iob-have__card .bc-state.is-in-use { color: var(--sob-gold); border-color: color-mix(in srgb, var(--sob-gold) 55%, transparent); }
  .iob-have__card .bc-state.is-signin, .iob-have__card .bc-state.is-setup {
    color: #fbbf24; border-color: color-mix(in srgb, #fbbf24 40%, transparent);
  }
  .iob-have__card .bc-fix { text-decoration: underline; text-underline-offset: 2px; }
`;

/** Pill styles for the light-DOM onboarding (its card styles come from the console sheet). */
export const brainCardLightStyles = html`${unsafeHTML(`<style>${PILL_CSS}</style>`)}`;

/**
 * Tokens + card rules for shadow-DOM hosts, scoped to `.bc-scope`. Values copy
 * saas-terminal-ambient.ts / saas-onboarding.ts / onboarding-flow.styles.ts.
 */
export const BRAIN_CARD_CSS = `
  .bc-scope {
    --sob-gold: var(--g-primary, #fbbf24);
    --sob-fg: var(--text-strong, #f5f2ea);
    --sob-fg-3: var(--muted, rgba(245, 242, 234, 0.56));
    --sob-fg-4: rgba(245, 242, 234, 0.3);
    --sob-line: color-mix(in srgb, var(--sob-gold) 14%, rgba(255, 255, 255, 0.07));
    --sob-line-2: color-mix(in srgb, var(--sob-gold) 36%, transparent);
    --sob-glow-soft: var(--glow-gold-soft, 0 0 8px color-mix(in srgb, var(--sob-gold) 35%, transparent));
    --sob-ok: color-mix(in srgb, var(--ok, #22c55e) 72%, #ffffff);
    --sob-ease: cubic-bezier(0.22, 1, 0.36, 1);
    --sob-mono: var(--mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  }
  .bc-scope .iob-have { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin: 0; }
  .bc-scope .sob-opt {
    position: relative; display: grid; grid-template-columns: 36px minmax(0, 1fr); column-gap: 12px; row-gap: 2px; align-content: center;
    padding: 12px 40px 12px 12px; border-radius: 14px; cursor: pointer; text-align: left; min-width: 0;
    background: linear-gradient(180deg, rgba(255, 255, 255, 0.035), rgba(255, 255, 255, 0.012));
    border: 1px solid var(--sob-line); color: inherit; font: inherit;
    transition: border-color 0.25s, background 0.25s, box-shadow 0.25s, transform 0.25s var(--sob-ease);
  }
  .bc-scope .sob-opt:not(:disabled):hover { border-color: var(--sob-line-2); transform: translateY(-1px); }
  .bc-scope .sob-opt:focus-visible { outline: 2px solid var(--sob-gold); outline-offset: 2px; }
  .bc-scope .sob-opt:disabled { cursor: not-allowed; opacity: 0.5; }
  .bc-scope .sob-opt.is-selected {
    border-color: color-mix(in srgb, var(--sob-gold) 70%, transparent);
    background: linear-gradient(180deg, color-mix(in srgb, var(--sob-gold) 11%, transparent), color-mix(in srgb, var(--sob-gold) 3%, transparent));
    box-shadow: var(--sob-glow-soft);
  }
  .bc-scope .sob-opt__icon {
    grid-row: span 3; align-self: center;
    width: 36px; height: 36px; border-radius: 10px; display: grid; place-items: center;
    color: var(--sob-fg-3); background: rgba(255, 255, 255, 0.03); border: 1px solid var(--sob-line);
  }
  .bc-scope .sob-opt__icon svg { width: 18px; height: 18px; }
  .bc-scope .sob-opt__icon--logo { background: none; border: 0; }
  .bc-scope .sob-opt__icon--logo ib-provider-logo { width: 100%; height: 100%; }
  .bc-scope .sob-opt.is-selected .sob-opt__icon { color: var(--sob-gold); }
  .bc-scope .sob-opt__title { font-size: 14px; font-weight: 600; color: var(--sob-fg); display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
  .bc-scope .sob-opt__desc { font-size: 12px; color: var(--sob-fg-3); line-height: 1.4; min-width: 0; overflow-wrap: anywhere; }
  .bc-scope .iob-have__card { min-height: 84px; }
  .bc-scope .iob-have__card.is-recommended { border-color: color-mix(in srgb, var(--sob-ok) 45%, transparent); }
  .bc-scope .iob-have__card.is-recommended.is-selected { border-color: color-mix(in srgb, var(--sob-gold) 70%, transparent); }
  .bc-scope .iob-have__card.is-skeleton { cursor: default; opacity: 0.4; min-height: 72px; }
  .bc-scope .iob-have__go { position: absolute; right: 14px; top: 50%; margin-top: -9px; color: var(--sob-fg-4); transition: transform 0.25s var(--sob-ease), color 0.25s; }
  .bc-scope .iob-have__go svg { width: 18px; height: 18px; }
  .bc-scope .iob-have__card.is-selected .iob-have__go { color: var(--sob-gold); }
  .bc-scope .iob-have__card:not(:disabled):hover .iob-have__go { color: var(--sob-gold); transform: translateX(3px); }
  .bc-scope .iob-chip {
    font: 600 10px/1 var(--sob-mono); letter-spacing: 0.08em; text-transform: uppercase; white-space: nowrap;
    padding: 4px 7px; border-radius: 999px; border: 1px solid var(--sob-line); color: var(--sob-fg-3);
  }
  .bc-scope .iob-chip.is-free { color: #0b0a08; background: var(--sob-ok); border-color: var(--sob-ok); }
  @media (max-width: 560px) {
    .bc-scope .iob-have { grid-template-columns: minmax(0, 1fr); }
    .bc-scope .iob-have__card { min-height: 0; }
    .bc-scope .iob-have__card.is-skeleton { min-height: 64px; }
  }
  ${PILL_CSS}
`;
