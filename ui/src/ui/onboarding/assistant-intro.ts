/**
 * The first chat's personal-assistant intro (shown on the first-chat welcome
 * after onboarding, before the first message):
 *
 *   bot   "Hi! I'm InfiniBot, your new personal assistant … What would you
 *          like to call me?"                       [name field + quick names]
 *   user  "Nova"
 *   bot   "Nova it is!" + three short lines on what it does
 *   bot   "Connect Gmail and I'll find something I can take care of right
 *          away, or tell me what you need."        [inline Gmail card]
 *
 * The name is saved as the main agent's display name
 * (agents.management.update {identityName}), so cards and chat say
 * "Let Nova use …". The intro state lives in localStorage; demo mode
 * (?firstChatDemo=1) keeps it in memory only. Copy rules: plain, short, no
 * jargon, no emoji.
 */

import { html, nothing, type TemplateResult } from "lit";

import { addLocalOffer, getSetupOfferState, type SetupOfferRecord } from "../setup-offers/store";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const ASSISTANT_INTRO_KEY = "infinibot.assistantIntro.v1";
export const DEFAULT_ASSISTANT_NAME = "InfiniBot";
export const QUICK_NAMES = ["InfiniBot", "Nova", "Atlas", "Sage"];
export const GMAIL_INTRO_OFFER_ID = "local:intro-gmail";

export interface AssistantIntroState {
  /** "name" = asking; "named" = the person picked a name. */
  step: "name" | "named";
  name: string | null;
  at: number;
}

function store(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Trim, drop control chars / brackets, max 40 chars. "" when unusable. Pure. */
export function cleanAssistantName(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f<>{}[\]`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
}

export function readAssistantIntro(s: StorageLike | null = store()): AssistantIntroState {
  try {
    const raw = JSON.parse(s?.getItem(ASSISTANT_INTRO_KEY) ?? "null") as Partial<AssistantIntroState> | null;
    if (raw && (raw.step === "name" || raw.step === "named")) {
      return { step: raw.step, name: typeof raw.name === "string" ? raw.name : null, at: Number(raw.at) || Date.now() };
    }
  } catch {
    /* corrupt → start over */
  }
  return { step: "name", name: null, at: Date.now() };
}

export function writeAssistantIntro(st: AssistantIntroState, s: StorageLike | null = store()): void {
  try {
    s?.setItem(ASSISTANT_INTRO_KEY, JSON.stringify(st));
  } catch {
    /* storage blocked: this page only */
  }
}

/** What the assistant says once it has a name. Pure. */
export function namedLines(name: string): { hello: string; lines: string[]; offer: string } {
  return {
    hello: `${name} it is!`,
    lines: [
      "I keep working on things while you're away.",
      "I connect to your apps and use them the way you do.",
      "Nothing gets sent without your approval.",
    ],
    offer: "Connect Gmail and I'll find something I can take care of right away — or just tell me what you need.",
  };
}

/** Put the intro's Gmail card in the local card store (idempotent). */
export function ensureIntroGmailCard(name: string): void {
  addLocalOffer({
    id: GMAIL_INTRO_OFFER_ID,
    kind: "connection",
    title: `Let ${name} use Gmail`,
    reason: "",
    assistantName: name,
    target: {
      id: "gmail",
      name: "Gmail",
      icon: "gmail",
      action: "connect",
      route: "/emails?add=gmail",
      description: "Read, sort and draft replies to your email. Sends only after you approve.",
    },
  });
}

export interface AssistantIntroProps {
  state: AssistantIntroState;
  draft: string;
  onDraft: (v: string) => void;
  onName: (name: string) => void;
  onRename: () => void;
  avatar: TemplateResult;
  /** Draws a setup card (setup-offer-cards.ts renderOfferCard; injected to keep this module DOM-free). */
  renderCard: (rec: SetupOfferRecord) => TemplateResult;
}

/** The intro conversation (above the starters + composer of the first-chat welcome). */
export function renderAssistantIntro(p: AssistantIntroProps): TemplateResult {
  const st = p.state;
  const submit = () => {
    const n = cleanAssistantName(p.draft);
    if (n) p.onName(n);
  };
  const ask = html`<div class="ai-row ai-row--bot">
    ${p.avatar}
    <div class="ai-msg ai-msg--bot" data-testid="assist-intro-hello">
      <p><strong>Hi! I'm InfiniBot</strong>, your new personal assistant.</p>
      <p>I can take care of things for you — your email, research, your browser, reminders and more.</p>
      <p>What would you like to call me?</p>
    </div>
  </div>`;
  if (st.step === "name" || !st.name) {
    return html`<div class="ai-thread" data-testid="assist-intro" role="log" aria-label="Meet your assistant">
      ${ask}
      <form class="ai-name" data-testid="assist-intro-name" @submit=${(e: Event) => {
        e.preventDefault();
        submit();
      }}>
        <input class="ai-name__input" aria-label="Name your assistant" placeholder="Give me a name…" maxlength="40"
          .value=${p.draft} @input=${(e: Event) => p.onDraft((e.target as HTMLInputElement).value)} />
        <button class="so-btn" type="submit" ?disabled=${!cleanAssistantName(p.draft)}>That's it</button>
      </form>
      <div class="ai-quick" aria-label="Quick names">
        ${QUICK_NAMES.map(
          (n) => html`<button type="button" class="ai-chip" data-testid=${`assist-intro-quick-${n.toLowerCase()}`} @click=${() => p.onName(n)}>${n === DEFAULT_ASSISTANT_NAME ? "Keep InfiniBot" : n}</button>`,
        )}
      </div>
    </div>`;
  }
  const said = namedLines(st.name);
  const card = getSetupOfferState().records.find((r) => r.id === GMAIL_INTRO_OFFER_ID);
  return html`<div class="ai-thread" data-testid="assist-intro" role="log" aria-label="Meet your assistant">
    ${ask}
    <div class="ai-row ai-row--user"><div class="ai-msg ai-msg--user" data-testid="assist-intro-answer">${st.name}
      <button type="button" class="so-link" @click=${p.onRename}>Change</button></div></div>
    <div class="ai-row ai-row--bot">
      ${p.avatar}
      <div class="ai-msg ai-msg--bot" data-testid="assist-intro-named">
        <p><strong>${said.hello}</strong></p>
        <ul class="ai-lines">${said.lines.map((l) => html`<li>${l}</li>`)}</ul>
        <p>${said.offer}</p>
      </div>
    </div>
    ${card ? html`<div class="ai-card" role="list">${p.renderCard(card)}</div>` : nothing}
  </div>`;
}

export const ASSISTANT_INTRO_CSS = /* css */ `
.ai-thread { display: grid; gap: 10px; width: 100%; max-width: 680px; margin: 0 auto 14px; text-align: left; }
.ai-row { display: flex; gap: 10px; align-items: flex-start; animation: so-in 320ms cubic-bezier(.2,.8,.2,1) both; }
.ai-row--user { justify-content: flex-end; }
.ai-row .wc-empty-avatar, .ai-row .ai-avatar { flex: none; width: 32px; height: 32px; margin: 0; }
.ai-msg { min-width: 0; border-radius: 16px; padding: 11px 15px; line-height: 1.5; font-size: 14.5px; }
.ai-msg p { margin: 0 0 6px; } .ai-msg p:last-child { margin-bottom: 0; }
.ai-msg strong { color: var(--gt-gold, #fbbf24); font-weight: 650; }
.ai-msg--bot { max-width: 100%; color: var(--gt-fg, #f5f1e8); border-top-left-radius: 6px;
  background: linear-gradient(180deg, rgba(22, 19, 12, 0.72), rgba(10, 9, 6, 0.78));
  box-shadow: inset 0 1px 0 rgba(255,255,255,.05), 0 0 0 1px color-mix(in srgb, var(--gt-gold, #fbbf24) 16%, transparent); }
.ai-msg--user { display: inline-flex; gap: 10px; align-items: center; max-width: 80%; border-top-right-radius: 6px; color: var(--gt-fg, #f5f1e8);
  background: color-mix(in srgb, var(--gt-gold, #fbbf24) 14%, rgba(20, 16, 8, 0.9)); box-shadow: 0 0 0 1px color-mix(in srgb, var(--gt-gold, #fbbf24) 32%, transparent); }
.ai-lines { margin: 4px 0 8px; padding-left: 18px; display: grid; gap: 3px; }
.ai-lines li::marker { color: var(--gt-gold, #fbbf24); }
.ai-name { display: flex; gap: 8px; margin-left: 42px; }
.ai-name__input { flex: 1; min-width: 0; min-height: 40px; padding: 0 14px; border-radius: 999px; font: inherit; font-size: 14.5px;
  color: var(--gt-fg, #f5f1e8); background: rgba(0,0,0,.35); border: 1px solid color-mix(in srgb, var(--gt-gold, #fbbf24) 30%, transparent); outline: none; }
.ai-name__input:focus { border-color: var(--gt-gold, #fbbf24); box-shadow: 0 0 0 3px color-mix(in srgb, var(--gt-gold, #fbbf24) 18%, transparent); }
.ai-quick { display: flex; flex-wrap: wrap; gap: 6px; margin-left: 42px; }
.ai-chip { min-height: 32px; padding: 0 13px; border-radius: 999px; cursor: pointer; font: 500 13px/1 inherit; color: var(--gt-fg, #f5f1e8);
  background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.14); }
.ai-chip:hover { border-color: color-mix(in srgb, var(--gt-gold, #fbbf24) 55%, transparent); color: var(--gt-gold, #fbbf24); }
.ai-card { margin-left: 42px; }
.ai-card .so-card { margin: 0; }
@media (max-width: 640px) {
  .ai-row .wc-empty-avatar, .ai-row .ai-avatar { display: none; }
  .ai-name, .ai-quick, .ai-card { margin-left: 0; }
  .ai-msg--user { max-width: 92%; }
}
`;
