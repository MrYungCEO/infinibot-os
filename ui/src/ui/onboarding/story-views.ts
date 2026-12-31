/**
 * The shared pieces of the one onboarding story (onboarding/story.ts), used by
 * the desktop wizard (views/onboarding-flow.ts) and the Cloud first-run
 * (views/saas-onboarding.ts). Light-DOM templates on the --sob-* console
 * tokens; every step carries a visual (inline SVG, a course cover, a plugin
 * logo); no emoji; plain words.
 */
import { planVisualKey } from "../../../../src/open-core/hosted-compat/plans/upsell-visuals";
import "../components/upsell-visual";
import { html, nothing, svg, type TemplateResult } from "lit";
import { icon, type IconName } from "../icons";
import { renderInfiniFace } from "../chat/brand-avatar";
import { USE_CASES, planFor, type UseCaseId } from "./use-cases";
import {
  PLAN_LADDER,
  STORY_CHAPTERS,
  STORY_HEADLINE,
  courseCover,
  courseToStart,
  goalPick,
  highlightFor,
  planCard,
  planIncludes,
  planOrder,
  priceLabel,
  type ChapterId,
  type GoalCourse,
  type PlanIntent,
  type PlanKey,
} from "./story";
import { countdownLabel, promoFor } from "../promo-config";
import "../components/provider-logo.js";

// ── 1 Welcome ──────────────────────────────────────────────────────────────

/** You in the middle, your AI team around you: the "AI team" picture. */
function teamArt(): TemplateResult {
  const nodes = [
    { x: 60, y: 46, label: "Writer" },
    { x: 300, y: 46, label: "Planner" },
    { x: 46, y: 168, label: "Researcher" },
    { x: 314, y: 168, label: "Builder" },
  ];
  return html`<svg class="ibs-team" viewBox="0 0 360 214" role="img" aria-label="InfiniBot in the middle, with four AI helpers around it">
    <defs>
      <radialGradient id="ibs-glow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="var(--sob-gold, #d4a64a)" stop-opacity=".35" />
        <stop offset="100%" stop-color="var(--sob-gold, #d4a64a)" stop-opacity="0" />
      </radialGradient>
    </defs>
    <circle cx="180" cy="107" r="92" fill="url(#ibs-glow)" />
    <circle cx="180" cy="107" r="70" fill="none" stroke="var(--sob-gold, #d4a64a)" stroke-opacity=".25" stroke-dasharray="3 6" class="ibs-orbit" />
    ${nodes.map(
      (n, i) => svg`<line x1="180" y1="107" x2=${n.x} y2=${n.y} stroke="var(--sob-gold, #d4a64a)" stroke-opacity=".55" stroke-width="1.2" class="ibs-wire" style=${`animation-delay:${i * 0.35}s`} />
        <g transform=${`translate(${n.x} ${n.y})`}>
          <circle r="19" fill="#14110b" stroke="var(--sob-gold, #d4a64a)" stroke-opacity=".7" />

          <text y="36" text-anchor="middle" class="ibs-team__label">${n.label}</text>
        </g>`,
    )}
  </svg>`;
}

const TEAM_ICONS: { x: number; y: number; icon: IconName }[] = [
  { x: 60, y: 46, icon: "penLine" },
  { x: 300, y: 46, icon: "calendar" },
  { x: 46, y: 168, icon: "search" },
  { x: 314, y: 168, icon: "wrench" },
];

export function renderStoryWelcome(opts: { cloud: boolean; header: TemplateResult }): TemplateResult {
  const steps: { n: number; icon: IconName; title: string; text: string }[] = [
    { n: 1, icon: "brain", title: "Connect your AI", text: "Use the Claude or ChatGPT login you already have." },
    { n: 2, icon: "target", title: "Pick your goal", text: "We start the right course and turn on the right plugin." },
    { n: 3, icon: "zap", title: "Get a win", text: "Your AI team does one real job for you in 5 minutes." },
  ];
  return html`
    ${opts.header}
    <div class="ibs-kpis" aria-label="At a glance">
      <span class="ibs-kpi">${icon("layers")}<strong>5</strong> short steps</span>
      <span class="ibs-kpi">${icon("clock")}About <strong>5</strong> minutes</span>
      <span class="ibs-kpi">${icon("zap")}A real win at the end</span>
    </div>
    <div class="ibs-welcome" data-testid="onb-story-welcome">
      <div class="ibs-welcome__art">
        ${teamArt()}
        ${TEAM_ICONS.map(
          (t) => html`<span class="ibs-node-icon" style=${`left:${(t.x / 360) * 100}%;top:${(t.y / 214) * 100}%`} aria-hidden="true">${icon(t.icon)}</span>`,
        )}
        <span class="ibs-welcome__face">${renderInfiniFace("ibs-face", { size: 56, live: true })}</span>
      </div>
      <ol class="ibs-steps" aria-label="What happens next">
        ${steps.map(
          (s) => html`<li class="ibs-step">
            <span class="ibs-step__icon">${icon(s.icon)}</span>
            <span class="ibs-step__text"><strong>${s.n}. ${s.title}</strong><span>${s.text}</span></span>
          </li>`,
        )}
      </ol>
      <p class="sob-hint ibs-welcome__note">
        ${opts.cloud
          ? "Your InfiniBot runs in the cloud, so it keeps working when your computer is off."
          : "InfiniBot runs on this computer. It is free. Every step is optional and saves as you go."}
      </p>
    </div>
  `;
}

// ── 3 Goal ─────────────────────────────────────────────────────────────────

/** Teach me / just set it up: the first choice on the goal step. */
export function renderLearningChoice(opts: {
  systemOnly: boolean;
  onChange: (systemOnly: boolean) => void;
}): TemplateResult {
  const opt = (system: boolean, ic: IconName, title: string, text: string) => html`<button
    type="button"
    role="radio"
    aria-checked=${opts.systemOnly === system ? "true" : "false"}
    class="ibs-mode ${opts.systemOnly === system ? "is-selected" : ""}"
    data-testid=${system ? "onb-mode-system" : "onb-mode-learn"}
    @click=${() => opts.onChange(system)}
  >
    <span class="ibs-mode__icon">${icon(ic)}</span>
    <span class="ibs-mode__text"><strong>${title}</strong><span>${text}</span></span>
    <span class="ibs-mode__dot" aria-hidden="true"></span>
  </button>`;
  return html`<div class="ibs-modes" role="radiogroup" aria-label="How do you want to start?">
    ${opt(false, "book", "Teach me as I go", "Short lessons with pictures. Then InfiniBot does the work.")}
    ${opt(true, "rocket", "Just set it up for me", "I want the system, not lessons. Courses stay one tap away.")}
  </div>`;
}

function courseArt(c: GoalCourse): TemplateResult {
  const cover = courseCover(c.slug);
  return html`<span class="ibs-cover">
    <span class="ibs-cover__art" aria-hidden="true">${icon("book")}</span>
    ${cover
      ? html`<img
          src=${cover}
          alt=""
          loading="lazy"
          referrerpolicy="no-referrer"
          @error=${(e: Event) => ((e.target as HTMLImageElement).style.display = "none")}
        />`
      : nothing}
  </span>`;
}

function planChip(p: PlanKey): TemplateResult {
  return html`<span class="ibs-chip ibs-chip--${p}">${p === "free" ? "Free" : `${planCard(p).name} plan`}</span>`;
}

/**
 * What the picked goal turns into. Learn mode: the course we start + the
 * plugin. System mode: the ready-made setup (agent team, plugin, first jobs);
 * no course is pushed.
 */
export function renderGoalPreview(opts: {
  goals: readonly UseCaseId[];
  plan: PlanKey;
  systemOnly: boolean;
  agentName?: (id: string) => string;
}): TemplateResult {
  const main = opts.goals[0] ?? "exploring";
  const pick = goalPick(main);
  const plugin = pick.plugin
    ? html`<div class="ibs-card ibs-card--plugin" data-testid="onb-goal-plugin" data-plugin=${pick.plugin}>
        <span class="ibs-card__logo ibs-card__logo--glyph ibs-plugin-glyph">${icon((USE_CASES.find((u) => u.id === main)?.icon ?? "puzzle") as IconName)}</span>
        <span class="ibs-card__body">
          <span class="ibs-card__eyebrow">${icon("puzzle")}Plugin we turn on</span>
          <strong>${pick.pluginName}</strong>
          <span class="sob-hint">${pick.pluginTier === "pro" ? "Comes with Pro." : "Free. Ready to use."}</span>
        </span>
        ${pick.pluginTier === "pro" ? planChip("pro") : planChip("free")}
      </div>`
    : html`<div class="ibs-card ibs-card--plugin" data-testid="onb-goal-plugin" data-plugin="">
        <span class="ibs-card__logo ibs-card__logo--glyph">${icon("checkCircle")}</span>
        <span class="ibs-card__body">
          <span class="ibs-card__eyebrow">${icon("puzzle")}Plugin</span>
          <strong>Nothing extra needed</strong>
          <span class="sob-hint">This is built into InfiniBot.</span>
        </span>
      </div>`;
  if (opts.systemOnly) {
    const setup = planFor(opts.goals.length ? opts.goals : ["exploring"]);
    const agents = setup.agents.slice(0, 3).map((a) => opts.agentName?.(a) ?? a);
    return html`<div class="ibs-preview" data-testid="onb-goal-preview" data-mode="system">
      <div class="ibs-card ibs-card--setup">
        <span class="ibs-card__logo ibs-card__logo--glyph">${icon("users")}</span>
        <span class="ibs-card__body">
          <span class="ibs-card__eyebrow">${icon("rocket")}Ready-made setup</span>
          <strong>Your AI team: ${agents.join(", ")}</strong>
          <span class="sob-hint">First job: ${setup.tasks[0]?.title ?? "Say hello to your assistant"}.</span>
        </span>
      </div>
      ${plugin}
      <p class="sob-hint ibs-preview__note">No lessons. Courses stay one tap away on the Courses page if you ever want them.</p>
    </div>`;
  }
  const { start, locked } = courseToStart(main, opts.plan);
  return html`<div class="ibs-preview" data-testid="onb-goal-preview" data-mode="learn">
    <div class="ibs-card ibs-card--course" data-testid="onb-goal-course" data-slug=${start.slug}>
      ${courseArt(start)}
      <span class="ibs-card__body">
        <span class="ibs-card__eyebrow">${icon("play")}Course we start for you</span>
        <strong>${start.title}</strong>
        <span class="sob-hint">${start.blurb}</span>
      </span>
      ${planChip(start.plan)}
    </div>
    ${locked
      ? html`<div class="ibs-card ibs-card--next" data-testid="onb-goal-course-next" data-slug=${locked.slug}>
          ${courseArt(locked)}
          <span class="ibs-card__body">
            <span class="ibs-card__eyebrow">${icon("lock")}Your goal's course</span>
            <strong>${locked.title}</strong>
            <span class="sob-hint">Opens with ${planCard(locked.plan).name}. You can see it now and pick a plan at the end.</span>
          </span>
          ${planChip(locked.plan)}
        </div>`
      : nothing}
    ${plugin}
  </div>`;
}

/** Single-pick goal tiles (Cloud first-run). */
export function renderGoalTiles(opts: { picked: readonly UseCaseId[]; onToggle: (id: UseCaseId) => void }): TemplateResult {
  return html`<div class="iob-usecases ibs-goals" role="group" aria-label="Your goal">
    ${USE_CASES.map(
      (u) => html`<button
        type="button"
        role="checkbox"
        aria-checked=${opts.picked.includes(u.id) ? "true" : "false"}
        class="sob-opt iob-uc ${opts.picked.includes(u.id) ? "is-selected" : ""}"
        data-testid=${`so-goal-${u.id}`}
        @click=${() => opts.onToggle(u.id)}
      >
        <span class="sob-opt__icon">${icon(u.icon as IconName)}</span>
        <span class="sob-opt__title">${u.title}</span>
        <span class="sob-opt__desc">${u.blurb}</span>
      </button>`,
    )}
  </div>`;
}

// ── 4 First win ────────────────────────────────────────────────────────────

export interface WinStarter {
  title: string;
  prompt: string;
}

export function renderFirstWin(opts: {
  header: TemplateResult;
  starters: readonly WinStarter[];
  chosen: number;
  onChoose: (i: number) => void;
  /** Optional extra block (e.g. "Add more ways to reach me"). */
  extras?: TemplateResult | typeof nothing;
}): TemplateResult {
  const flow: { icon: IconName; label: string }[] = [
    { icon: "messageSquare", label: "You ask" },
    { icon: "bot", label: "InfiniBot works" },
    { icon: "checkCircle", label: "You get it" },
  ];
  return html`
    ${opts.header}
    <div class="ibs-win" data-testid="onb-story-win">
      <div class="ibs-flow" aria-label="How your first win works">
        ${flow.map(
          (f, i) => html`${i ? html`<span class="ibs-flow__arrow" aria-hidden="true">${icon("arrowRight")}</span>` : nothing}
            <span class="ibs-flow__node"><span class="ibs-flow__icon">${icon(f.icon)}</span><span>${f.label}</span></span>`,
        )}
        <span class="ibs-timer" title="About how long it takes">${icon("clock")}Under 5 minutes</span>
      </div>
      <div class="ibs-starters" role="radiogroup" aria-label="Pick your first job">
        ${opts.starters.map(
          (s, i) => html`<button
            type="button"
            role="radio"
            aria-checked=${opts.chosen === i ? "true" : "false"}
            class="ibs-starter ${opts.chosen === i ? "is-selected" : ""}"
            data-testid=${`onb-win-${i}`}
            @click=${() => opts.onChoose(i)}
          >
            <span class="ibs-starter__icon">${icon(i === 0 ? "sparkles" : "send")}</span>
            <span class="ibs-starter__text"><strong>${s.title}</strong><span>“${s.prompt}”</span></span>
            <span class="ibs-mode__dot" aria-hidden="true"></span>
          </button>`,
        )}
      </div>
      <p class="sob-hint">When you finish setup, this message is ready in the chat. Press send and watch it work.</p>
      ${opts.extras ?? nothing}
    </div>
  `;
}

// ── 5 Plan picker ──────────────────────────────────────────────────────────

export function renderPlanPicker(opts: {
  header: TemplateResult;
  cloud: boolean;
  current: PlanKey;
  intent: PlanIntent;
  onIntent: (i: PlanIntent) => void;
  onPick: (plan: PlanKey) => void;
  busy?: PlanKey | null;
  error?: string | null;
  now?: number;
}): TemplateResult {
  const now = opts.now ?? Date.now();
  const hi = highlightFor(opts.intent, opts.current, opts.cloud);
  const order = planOrder(opts.cloud);
  const cards = order.map((k) => PLAN_LADDER.find((p) => p.key === k)!);
  const sw = (i: PlanIntent, label: string, ic: IconName) => html`<button
    type="button"
    role="radio"
    aria-checked=${opts.intent === i ? "true" : "false"}
    class="ibs-switch__opt ${opts.intent === i ? "is-on" : ""}"
    data-testid=${`onb-intent-${i}`}
    @click=${() => opts.onIntent(i)}
  >${icon(ic)}${label}</button>`;
  return html`
    ${opts.header}
    <div class="ibs-switch" role="radiogroup" aria-label="What do you want most?">
      ${sw("system", "I want the system", "rocket")} ${sw("learn", "I want to learn", "book")}
    </div>
    <div class="ibs-plans-wrap"><div class="ibs-plans ${opts.cloud ? "is-cloud" : ""}" data-testid="onb-plans" data-highlight=${hi}>
      ${cards.map((p) => {
        const have = opts.current === p.key || (p.key !== "free" && planIncludes(opts.current, p.key) && opts.current !== "free");
        const isCurrent = opts.current === p.key;
        const promo = promoFor(p.key, now);
        const left = promo ? countdownLabel(promo.endsAt, now) : "";
        return html`<article
          class="ibs-plan ${hi === p.key ? "is-hi" : ""} ${isCurrent ? "is-current" : ""}"
          data-testid=${`onb-plan-${p.key}`}
          aria-label=${`${p.name} plan, ${priceLabel(p)} ${p.priceNote}`}
        >
          ${hi === p.key ? html`<span class="ibs-plan__ribbon">${opts.intent === "system" ? "Best for the system" : "Best for learning"}</span>` : nothing}
          <header class="ibs-plan__head">
            <span class="ibs-plan__icon">${icon(p.icon as IconName)}</span>
            <span class="ibs-plan__name">${p.name}</span>
            ${promo ? html`<span class="ibs-promo" data-testid="onb-promo-badge">${promo.badge}</span>` : nothing}
          </header>
          <ib-upsell-visual class="ibs-plan__shot" key=${planVisualKey(p.key)} size="card" caption="off" style="display:block;margin:4px 0 12px"></ib-upsell-visual>
          <div class="ibs-plan__price"><strong>${priceLabel(p)}</strong><span>${p.price ? "/mo" : ""}</span></div>
          <div class="sob-hint ibs-plan__note">${promo ? promo.headline : p.priceNote}</div>
          ${promo && left ? html`<div class="ibs-countdown" data-testid="onb-promo-countdown" data-ends=${promo.endsAt}>${icon("clock")}Sale ends in ${left.replace(/ left$/, "")}</div>` : nothing}
          <p class="ibs-plan__pitch">${p.pitch}</p>
          <ul class="ibs-plan__list">${p.includes.map((x) => html`<li>${icon("check")}${x}</li>`)}</ul>
          <button
            type="button"
            class="sob-btn ${hi === p.key ? "sob-btn--primary" : "sob-btn--ghost"} ibs-plan__cta"
            data-testid=${`onb-plan-pick-${p.key}`}
            ?disabled=${Boolean(opts.busy) || isCurrent || (have && p.key !== "free")}
            aria-busy=${opts.busy === p.key ? "true" : "false"}
            @click=${() => opts.onPick(p.key)}
          >
            ${opts.busy === p.key
              ? html`<span class="sob-spinner"></span>Opening…`
              : isCurrent
                ? "Your plan"
                : have
                  ? "Included"
                  : p.key === "free"
                    ? opts.cloud
                      ? "Run it on my computer"
                      : "Keep Free"
                    : p.key === "pro" && opts.cloud
                      ? "Start Pro"
                      : `Get ${p.name}`}
          </button>
        </article>`;
      })}
    </div></div>
    ${opts.error ? html`<div class="iob-msg is-bad" role="alert">${icon("alertCircle")}<span>${opts.error}</span></div>` : nothing}
    <p class="sob-hint ibs-plans__foot">You can change your plan any time. Payments are handled by Whop.</p>
  `;
}

// ── Progress rail (5 chapters) ─────────────────────────────────────────────

export function renderChapterRail(opts: {
  active: ChapterId | null;
  done: ReadonlySet<ChapterId>;
  disabled?: boolean;
  onJump: (c: ChapterId) => void;
  /** Sub-step text under the active chapter ("Extras · Voice"). */
  activeSub?: string | null;
}): TemplateResult {
  return html`<nav class="sob-rail ibs-rail" aria-label="Setup progress">
    <span class="sob-rail__track"><span class="sob-rail__fill"></span></span>
    ${STORY_CHAPTERS.map((c) => {
      const done = opts.done.has(c.id);
      const active = opts.active === c.id;
      return html`<button
        type="button"
        class="sob-node ${active ? "is-active" : ""} ${done ? "is-done" : ""}"
        aria-current=${active ? "step" : "false"}
        aria-label=${`Step ${c.n} of 5: ${c.label}${done ? " (done)" : ""}`}
        data-learn-id=${`onboarding-chapter-${c.id}`}
        data-testid=${`onb-chapter-${c.id}`}
        ?disabled=${opts.disabled}
        @click=${() => opts.onJump(c.id)}
      >
        <span class="sob-node__dot">${done && !active ? icon("check") : html`<span class="sob-node__num">${c.n}</span>`}</span>
        <span class="sob-node__text">
          <span class="sob-node__code">${String(c.n).padStart(2, "0")}</span>
          <span class="sob-node__label">${c.label}</span>
          <span class="sob-node__hint">${active && opts.activeSub ? opts.activeSub : c.hint}</span>
        </span>
      </button>`;
    })}
  </nav>`;
}

/** Compact 5-chapter progress for the chat layout (no side rail there). */
export function renderChapterStrip(opts: { active: ChapterId | null; done: ReadonlySet<ChapterId>; onJump?: (c: ChapterId) => void }): TemplateResult {
  return html`<ol class="ibs-strip" aria-label="Setup progress" data-testid="onb-chapter-strip">
    ${STORY_CHAPTERS.map((c) => {
      const active = opts.active === c.id;
      const done = opts.done.has(c.id) && !active;
      return html`<li class="ibs-strip__item ${active ? "is-active" : ""} ${done ? "is-done" : ""}">
        <button type="button" class="ibs-strip__btn" aria-current=${active ? "step" : "false"} ?disabled=${!opts.onJump} @click=${() => opts.onJump?.(c.id)}>
          <span class="ibs-strip__dot">${done ? icon("check") : c.n}</span><span class="ibs-strip__label">${c.label}</span>
        </button>
      </li>`;
    })}
  </ol>`;
}

export { STORY_HEADLINE };

// ── Styles ─────────────────────────────────────────────────────────────────

export const storyStyles = html`<style>
  .ibs-welcome { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 22px; align-items: center; margin-top: 8px; }
  .ibs-welcome__art { position: relative; display: grid; place-items: center; min-height: 200px;
    border: 1px solid var(--sob-line); border-radius: 18px;
    background: radial-gradient(120% 90% at 50% 0%, color-mix(in srgb, var(--sob-gold) 10%, transparent), transparent 70%), #0c0a07;
    box-shadow: inset 0 0 40px color-mix(in srgb, var(--sob-gold) 6%, transparent); }
  .ibs-team { width: 100%; max-width: 380px; height: auto; display: block; }
  .ibs-team__label { fill: var(--sob-fg-2, #d9d2c3); font: 600 11px/1 var(--sob-sans, system-ui); letter-spacing: .02em; }
  .ibs-welcome__face { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -54%);
    filter: drop-shadow(0 0 16px color-mix(in srgb, var(--sob-gold) 45%, transparent)); }
  .ibs-wire { stroke-dasharray: 4 5; animation: ibs-flow 2.4s linear infinite; }
  .ibs-orbit { transform-origin: 180px 107px; animation: ibs-spin 40s linear infinite; }
  @keyframes ibs-flow { to { stroke-dashoffset: -18; } }
  @keyframes ibs-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .ibs-wire, .ibs-orbit { animation: none; } }
  .ibs-steps { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
  .ibs-step { display: flex; gap: 12px; align-items: flex-start; padding: 12px 14px; border: 1px solid var(--sob-line); border-radius: 14px; background: rgba(255,255,255,.015); }
  .ibs-step__icon, .ibs-mode__icon, .ibs-starter__icon, .ibs-flow__icon, .ibs-plan__icon {
    flex: none; display: grid; place-items: center; width: 36px; height: 36px; border-radius: 11px;
    color: var(--sob-gold); background: color-mix(in srgb, var(--sob-gold) 10%, transparent);
    border: 1px solid color-mix(in srgb, var(--sob-gold) 28%, transparent); }
  .ibs-step__icon svg, .ibs-mode__icon svg, .ibs-starter__icon svg, .ibs-flow__icon svg, .ibs-plan__icon svg { width: 18px; height: 18px; }
  .ibs-step__text, .ibs-mode__text, .ibs-starter__text { display: grid; gap: 3px; min-width: 0; }
  .ibs-step__text strong, .ibs-mode__text strong, .ibs-starter__text strong { color: var(--sob-fg-1, #f5efe2); font-size: 14px; }
  .ibs-step__text span, .ibs-mode__text span, .ibs-starter__text span { color: var(--sob-fg-3, #a59d8c); font-size: 13px; line-height: 1.45; }
  .ibs-welcome__note { grid-column: 1 / -1; margin: 0; }

  .ibs-modes { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 6px 0 14px; }
  .ibs-mode, .ibs-starter { appearance: none; text-align: left; cursor: pointer; display: flex; gap: 12px; align-items: center;
    padding: 14px; border-radius: 14px; border: 1px solid var(--sob-line); background: rgba(255,255,255,.015); color: inherit; font: inherit;
    transition: border-color .15s, transform .15s, background .15s; min-height: 64px; }
  .ibs-mode:hover, .ibs-starter:hover { border-color: var(--sob-line-2); transform: translateY(-1px); }
  .ibs-mode.is-selected, .ibs-starter.is-selected { border-color: color-mix(in srgb, var(--sob-gold) 70%, transparent);
    background: color-mix(in srgb, var(--sob-gold) 7%, transparent); box-shadow: 0 0 0 1px color-mix(in srgb, var(--sob-gold) 30%, transparent), 0 10px 30px -14px color-mix(in srgb, var(--sob-gold) 45%, transparent); }
  .ibs-mode:focus-visible, .ibs-starter:focus-visible, .ibs-switch__opt:focus-visible { outline: 2px solid var(--sob-gold); outline-offset: 2px; }
  .ibs-mode__dot { margin-left: auto; flex: none; width: 16px; height: 16px; border-radius: 50%; border: 1.5px solid var(--sob-line-2); }
  .is-selected > .ibs-mode__dot { border-color: var(--sob-gold); background: radial-gradient(circle, var(--sob-gold) 0 4px, transparent 5px); }

  .ibs-preview { display: grid; gap: 10px; margin-top: 4px; }
  .ibs-goal-h { display: flex; align-items: center; gap: 8px; margin: 18px 0 10px; color: var(--sob-fg-1, #f5efe2); font-size: 14px; font-weight: 650; }
  .ibs-goal-h svg { width: 16px; height: 16px; color: var(--sob-gold); }
  .ibs-preview__note { margin: 2px 0 0; }
  .ibs-card { display: flex; gap: 14px; align-items: center; padding: 12px; border-radius: 14px; border: 1px solid var(--sob-line);
    background: linear-gradient(180deg, rgba(255,255,255,.02), rgba(255,255,255,.005)); }
  .ibs-card--course { border-color: color-mix(in srgb, var(--sob-gold) 45%, transparent); }
  .ibs-card { position: relative; }
  .ibs-card > .ibs-chip { position: absolute; top: 10px; right: 10px; }
  .ibs-card__eyebrow { padding-right: 104px; }
  .ibs-card--course .ibs-cover, .ibs-card--next .ibs-cover { width: 140px; }
  .ibs-card__body { display: grid; gap: 3px; min-width: 0; flex: 1; }
  .ibs-card__body strong { color: var(--sob-fg-1, #f5efe2); font-size: 15px; }
  .ibs-card__eyebrow { display: inline-flex; align-items: center; gap: 6px; color: var(--sob-gold); font: 600 10.5px/1 var(--sob-mono, monospace); letter-spacing: .12em; text-transform: uppercase; }
  .ibs-card__eyebrow svg { width: 12px; height: 12px; }
  .ibs-card__logo { flex: none; display: grid; place-items: center; width: 56px; height: 56px; border-radius: 14px; background: #0f0d09; border: 1px solid var(--sob-line); }
  .ibs-card__logo--glyph { color: var(--sob-gold); }
  .ibs-card__logo--glyph svg { width: 24px; height: 24px; }
  /* Covers (1600x900) carry the old brand line at rows 220-240; a 5:2 frame anchored to the
     bottom shows rows 260-900 (title + art) so no old product name shows in onboarding. */
  .ibs-cover { position: relative; flex: none; width: 112px; aspect-ratio: 5 / 2; border-radius: 10px; overflow: hidden;
    background: linear-gradient(135deg, color-mix(in srgb, var(--sob-gold) 30%, #120f09), #0b0a07); border: 1px solid var(--sob-line); }
  .ibs-cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: 50% 100%; }
  .ibs-cover__art { position: absolute; inset: 0; display: grid; place-items: center; color: var(--sob-gold); opacity: .8; }
  .ibs-cover__art svg { width: 26px; height: 26px; }
  .ibs-card--next .ibs-cover img { filter: saturate(.6) brightness(.75); }
  .ibs-chip { flex: none; align-self: flex-start; font: 600 10.5px/1 var(--sob-mono, monospace); letter-spacing: .08em; text-transform: uppercase;
    padding: 5px 8px; border-radius: 999px; border: 1px solid var(--sob-line-2); color: var(--sob-fg-2, #d9d2c3); }
  .ibs-chip--free { color: #8fd6a8; border-color: rgba(143,214,168,.35); }
  .ibs-chip--starter, .ibs-chip--pro, .ibs-chip--agency { color: var(--sob-gold); border-color: color-mix(in srgb, var(--sob-gold) 45%, transparent); }

  .ibs-flow { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px; border-radius: 14px; border: 1px solid var(--sob-line); background: #0c0a07; margin: 6px 0 14px; }
  .ibs-flow__node { display: inline-flex; align-items: center; gap: 8px; color: var(--sob-fg-1, #f5efe2); font-weight: 600; font-size: 13px; }
  .ibs-flow__arrow { color: var(--sob-fg-4, #6d675b); display: inline-grid; }
  .ibs-flow__arrow svg { width: 14px; height: 14px; }
  .ibs-timer { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; color: var(--sob-gold); font: 600 11px/1 var(--sob-mono, monospace); letter-spacing: .08em; text-transform: uppercase;
    padding: 6px 10px; border-radius: 999px; border: 1px solid color-mix(in srgb, var(--sob-gold) 40%, transparent); }
  .ibs-timer svg { width: 13px; height: 13px; }
  .ibs-starters { display: grid; gap: 8px; }
  .ibs-win > .sob-hint { margin-top: 10px; }

  .ibs-switch { display: inline-flex; padding: 4px; border-radius: 999px; border: 1px solid var(--sob-line-2); background: #0c0a07; margin: 4px 0 16px; gap: 4px; }
  .ibs-switch__opt { appearance: none; border: 0; background: transparent; color: var(--sob-fg-3, #a59d8c); font: 600 13px/1 inherit; padding: 10px 14px; border-radius: 999px;
    cursor: pointer; display: inline-flex; align-items: center; gap: 7px; min-height: 40px; }
  .ibs-switch__opt svg { width: 15px; height: 15px; }
  .ibs-switch__opt.is-on { color: #17130b; background: linear-gradient(180deg, color-mix(in srgb, var(--sob-gold) 85%, #fff), var(--sob-gold)); box-shadow: 0 6px 18px -8px var(--sob-gold); }

  .ibs-plans-wrap { container-type: inline-size; padding-top: 12px; }
  .ibs-plans { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px 14px; align-items: stretch; }
  @container (min-width: 900px) { .ibs-plans { grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); } }
  .ibs-plan { min-width: 0; }
  .ibs-plan__shot { max-width: 100%; }
  @container (max-width: 480px) { .ibs-plans { grid-template-columns: minmax(0, 1fr); } }
  .ibs-plan { position: relative; display: flex; flex-direction: column; gap: 8px; padding: 18px 16px 16px; border-radius: 16px; border: 1px solid var(--sob-line);
    background: linear-gradient(180deg, rgba(255,255,255,.025), rgba(255,255,255,.005)); min-width: 0; }
  .ibs-plan.is-hi { border-color: color-mix(in srgb, var(--sob-gold) 75%, transparent);
    background: radial-gradient(120% 70% at 50% 0%, color-mix(in srgb, var(--sob-gold) 12%, transparent), transparent 70%), #0e0c08;
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--sob-gold) 30%, transparent), 0 22px 50px -22px color-mix(in srgb, var(--sob-gold) 55%, transparent); transform: translateY(-4px); }
  .ibs-plan__ribbon { position: absolute; top: -11px; left: 16px; font: 700 10px/1 var(--sob-mono, monospace); letter-spacing: .12em; text-transform: uppercase;
    color: #17130b; background: var(--sob-gold); padding: 6px 9px; border-radius: 999px; white-space: nowrap; max-width: calc(100% - 32px); overflow: hidden; text-overflow: ellipsis; }
  .ibs-plan__head { display: flex; align-items: center; gap: 10px; }
  .ibs-plan__icon { width: 32px; height: 32px; }
  .ibs-plan__name { font-weight: 700; color: var(--sob-fg-1, #f5efe2); font-size: 16px; }
  .ibs-promo { margin-left: auto; font: 700 10px/1 var(--sob-mono, monospace); letter-spacing: .1em; text-transform: uppercase; color: #17130b;
    background: linear-gradient(180deg, #ffe3a3, var(--sob-gold)); padding: 5px 8px; border-radius: 6px; white-space: nowrap; }
  .ibs-plan__price { display: flex; align-items: baseline; gap: 3px; }
  .ibs-plan__price strong { font-size: 30px; line-height: 1; color: var(--sob-fg-1, #f5efe2); letter-spacing: -.02em; }
  .ibs-plan__price span { color: var(--sob-fg-3, #a59d8c); font-size: 13px; }
  .ibs-plan__note { min-height: 2.6em; margin: 0; }
  .ibs-countdown { display: inline-flex; align-items: center; gap: 6px; align-self: flex-start; color: var(--sob-gold); font: 600 11px/1 var(--sob-mono, monospace);
    padding: 5px 8px; border-radius: 999px; border: 1px dashed color-mix(in srgb, var(--sob-gold) 55%, transparent); white-space: nowrap; }
  .ibs-countdown svg { width: 12px; height: 12px; }
  .ibs-plan__pitch { margin: 2px 0 0; color: var(--sob-fg-2, #d9d2c3); font-size: 13.5px; line-height: 1.45; }
  .ibs-plan__list { list-style: none; margin: 2px 0 6px; padding: 0; display: grid; gap: 6px; flex: 1; align-content: start; }
  .ibs-plan__list li { display: flex; gap: 7px; align-items: flex-start; font-size: 13px; color: var(--sob-fg-3, #a59d8c); line-height: 1.35; }
  .ibs-plan__list svg { width: 14px; height: 14px; flex: none; margin-top: 1px; color: var(--sob-gold); }
  .ibs-plan__cta { width: 100%; justify-content: center; }
  .ibs-plans__foot { margin-top: 14px; }

  .ibs-extras { margin-top: 18px; }
  .ibs-goals { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 230px), 1fr)); gap: 10px; }
  .ibs-goals .iob-uc { min-height: 92px; }
  .ibs-strip { list-style: none; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 6px; margin: 0 0 14px; padding: 0; }
  .ibs-strip__item { position: relative; }
  .ibs-strip__item:not(:last-child)::after { content: ""; position: absolute; top: 13px; left: calc(50% + 16px); right: calc(-50% + 16px); height: 1px; background: var(--sob-line-2); }
  .ibs-strip__item.is-done:not(:last-child)::after { background: color-mix(in srgb, var(--sob-gold) 60%, transparent); }
  .ibs-strip__btn { appearance: none; border: 0; background: none; color: var(--sob-fg-3, #a59d8c); font: 600 11px/1.2 inherit; display: grid; justify-items: center; gap: 6px; width: 100%; cursor: pointer; padding: 0; }
  .ibs-strip__btn:disabled { cursor: default; }
  .ibs-strip__dot { display: grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; border: 1px solid var(--sob-line-2); background: #0c0a07; font: 700 11px/1 var(--sob-mono, monospace); }
  .ibs-strip__dot svg { width: 13px; height: 13px; }
  .is-active .ibs-strip__dot { color: #17130b; background: var(--sob-gold); border-color: var(--sob-gold); box-shadow: 0 0 14px -2px var(--sob-gold); }
  .is-done .ibs-strip__dot { color: var(--sob-gold); border-color: color-mix(in srgb, var(--sob-gold) 60%, transparent); }
  .is-active .ibs-strip__label { color: var(--sob-fg-1, #f5efe2); }
  @media (max-width: 520px) { .ibs-strip__label { font-size: 10px; } .ibs-strip__item:not(.is-active) .ibs-strip__label { opacity: .7; } }
  .ibs-extra-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
  .ibs-extra { appearance: none; cursor: pointer; font: 600 12px/1 inherit; letter-spacing: .02em; text-transform: none; min-height: 34px; padding: 8px 12px;
    color: var(--sob-fg-1, #f5efe2); background: color-mix(in srgb, var(--sob-gold) 8%, #0c0a07); border: 1px solid color-mix(in srgb, var(--sob-gold) 35%, transparent); border-radius: 999px; }
  .ibs-extra:hover, .ibs-extra:focus-visible { border-color: var(--sob-gold); color: var(--sob-gold); outline: none; }
  .ibs-done-course { display: grid; gap: 10px; justify-items: start; max-width: 640px; margin: 14px auto 0; text-align: left; }
  .ibs-done-course .ibs-preview { width: 100%; }
  .ibs-done-course > .sob-btn { display: inline-flex; align-items: center; gap: 8px; }
  .ibs-subs { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin: 6px 0 6px; }
  .ibs-sub { appearance: none; cursor: pointer; text-align: left; font: inherit; color: inherit; display: flex; gap: 10px; align-items: center;
    padding: 12px; border-radius: 14px; border: 1px solid var(--sob-line); background: rgba(255,255,255,.015); min-height: 64px; }
  .ibs-sub:hover:not(:disabled) { border-color: var(--sob-line-2); transform: translateY(-1px); }
  .ibs-sub:disabled { opacity: .55; cursor: not-allowed; }
  .ibs-sub.is-on { border-color: color-mix(in srgb, var(--sob-gold) 70%, transparent); background: color-mix(in srgb, var(--sob-gold) 7%, transparent); }
  .ibs-sub__text { display: grid; gap: 2px; min-width: 0; }
  .ibs-sub__text strong { color: var(--sob-fg-1, #f5efe2); font-size: 14px; }
  .ibs-sub__text span { color: var(--sob-fg-3, #a59d8c); font-size: 12px; }
  .ibs-ok { display: flex; gap: 8px; align-items: center; padding: 10px 12px; border-radius: 12px; color: #a9e7bf;
    border: 1px solid rgba(143,214,168,.35); background: rgba(143,214,168,.06); font-size: 13px; margin-top: 8px; }
  .ibs-ok svg { width: 16px; height: 16px; flex: none; }
  .ibs-or { display: flex; align-items: center; gap: 10px; color: var(--sob-fg-4, #6d675b); font: 600 10.5px/1 var(--sob-mono, monospace); letter-spacing: .14em; text-transform: uppercase; margin: 16px 0 10px; }
  .ibs-or::before, .ibs-or::after { content: ""; flex: 1; height: 1px; background: var(--sob-line); }

  /* ── Polish (visual gate round 2) ── */
  .ocs .sob-title, .sob-panel .sob-title { font-weight: 800; letter-spacing: -0.02em; font-size: clamp(22px, 2.1vw, 28px); line-height: 1.15;
    background: linear-gradient(100deg, #ffffff 0%, #f6ecd2 45%, var(--sob-gold, #d4a64a) 100%); -webkit-background-clip: text; background-clip: text; color: transparent; }
  .ocs .sob-sub, .sob-panel .sob-sub { color: rgba(244, 241, 234, 0.78); font-size: 14px; line-height: 1.5; }
  .ibs-step__text span, .ibs-mode__text span, .ibs-starter__text span, .ibs-card__body .sob-hint, .ibs-plan__list li, .ibs-sub__text span { color: rgba(244, 241, 234, 0.74); font-size: 13px; }
  .ibs-strip__btn { min-height: 44px; }
  .ibs-strip__label { color: rgba(244, 241, 234, 0.7); font-size: 12px; }
  .ibs-strip__item.is-done:not(:last-child)::after { box-shadow: 0 0 8px color-mix(in srgb, var(--sob-gold) 55%, transparent); }
  .lang-select__control { appearance: none; -webkit-appearance: none; background: #0f0d09 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23d4a64a' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") no-repeat right 12px center;
    color: var(--sob-fg-1, #f5efe2); border: 1px solid color-mix(in srgb, var(--sob-gold) 35%, transparent); border-radius: 12px; padding: 8px 34px 8px 12px; font: 500 13px/1.2 inherit; min-height: 40px; cursor: pointer; }
  .lang-select__control:focus-visible { outline: 2px solid var(--sob-gold); outline-offset: 2px; }
  .lang-select { color: rgba(244, 241, 234, 0.8); }
  .lang-select__icon svg { width: 16px; height: 16px; color: var(--sob-gold); }
  /* entry motion: steps cross-fade + rise, cards stagger, hover lift, press */
  .ibs-welcome, .ibs-modes, .ibs-preview, .ibs-win, .ibs-plans, .ibs-goals, .ibs-subs { animation: ibs-rise 420ms cubic-bezier(.2,.8,.2,1) both; }
  .ibs-preview > *, .ibs-plans > *, .ibs-steps > *, .ibs-starters > * { animation: ibs-rise 420ms cubic-bezier(.2,.8,.2,1) both; }
  .ibs-preview > :nth-child(2), .ibs-plans > :nth-child(2), .ibs-steps > :nth-child(2), .ibs-starters > :nth-child(2) { animation-delay: 70ms; }
  .ibs-preview > :nth-child(3), .ibs-plans > :nth-child(3), .ibs-steps > :nth-child(3), .ibs-starters > :nth-child(3) { animation-delay: 140ms; }
  .ibs-plans > :nth-child(4) { animation-delay: 210ms; }
  @keyframes ibs-rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
  .ibs-wire { animation: ibs-draw 900ms ease-out both, ibs-flow 2.4s linear 900ms infinite; }
  @keyframes ibs-draw { from { stroke-dashoffset: 160; opacity: 0; } to { opacity: 1; } }
  .ibs-plan, .ibs-card, .ibs-step { transition: transform 240ms cubic-bezier(.2,.8,.2,1), border-color 140ms, box-shadow 240ms; }
  .ibs-plan:hover, .ibs-card:hover { transform: translateY(-1px); border-color: var(--sob-line-2); }
  .ibs-plan.is-hi:hover { transform: translateY(-5px); }
  .ibs-mode:active, .ibs-starter:active, .ibs-sub:active, .ibs-plan__cta:active, .ibs-switch__opt:active { transform: scale(.97); }
  .ibs-cover { background-size: 200% 100%; background-image: linear-gradient(110deg, #15110a 30%, color-mix(in srgb, var(--sob-gold) 18%, #15110a) 50%, #15110a 70%); animation: ibs-shimmer 1.6s linear infinite; }
  .ibs-cover:has(img[src]) { animation-duration: 0s; }
  @keyframes ibs-shimmer { to { background-position: -200% 0; } }
  .ibs-plan__cta { margin-top: auto; min-height: 44px; }
  .ibs-plan__cta:disabled { opacity: 1; color: rgba(244, 241, 234, 0.82); border-color: var(--sob-line-2); background: rgba(255,255,255,.03); cursor: default; }
  .ibs-plan.is-current { border-color: color-mix(in srgb, #8fd6a8 40%, transparent); }
  .ibs-plugin-glyph svg { width: 24px; height: 24px; color: var(--sob-gold); }
  @media (prefers-reduced-motion: reduce) {
    .ibs-welcome, .ibs-modes, .ibs-preview, .ibs-win, .ibs-plans, .ibs-goals, .ibs-subs,
    .ibs-preview > *, .ibs-plans > *, .ibs-steps > *, .ibs-starters > *, .ibs-cover { animation: none; }
    .ibs-plan, .ibs-card, .ibs-step { transition: none; }
  }
  @media (max-width: 720px) {
    .ocs-chip.sob-btn, .ocs .ocs-link, .ocs .ocs-edit, .ibs-extra, .ibs-switch__opt, .sob-btn { min-height: 44px; }
    .ocs .ocs-link, .ocs .ocs-edit { display: inline-flex; align-items: center; padding: 0 8px; }
    .ibs-mode, .ibs-starter, .ibs-sub { min-height: 64px; }
    .ibs-chip { padding: 6px 9px; }
  }

  /* ── Polish (visual gate round 3) ── */
  .ibs-welcome__art { position: relative; }
  .ibs-node-icon { position: absolute; transform: translate(-50%, -50%); width: 22px; height: 22px; display: grid; place-items: center; color: var(--sob-gold); pointer-events: none; }
  .ibs-node-icon svg { width: 16px; height: 16px; }
  .ibs-kpis { display: flex; flex-wrap: wrap; gap: 8px; margin: 2px 0 14px; }
  .ibs-kpi { display: inline-flex; align-items: center; gap: 7px; padding: 7px 12px; border-radius: 999px; font: 500 13px/1 inherit; color: rgba(244, 241, 234, 0.86);
    background: linear-gradient(180deg, rgba(255,255,255,.05), rgba(255,255,255,.015)); border: 1px solid color-mix(in srgb, var(--sob-gold) 28%, transparent); }
  .ibs-kpi strong { color: var(--sob-gold); font-variant-numeric: tabular-nums; }
  .ibs-kpi svg { width: 14px; height: 14px; color: var(--sob-gold); }
  .ibs-countdown, .ibs-extra, .ibs-chip { font-family: var(--sob-sans, Inter, system-ui); letter-spacing: .02em; font-variant-numeric: tabular-nums; }
  .ibs-countdown { font-size: 12px; text-transform: none; }
  .ocs .sob-hint, .ocs .ocs-link, .ocs .ocs-edit, .ibs-strip__label, .ibs-plan__note { color: rgba(244, 241, 234, 0.74); }
  .ocs .ocs-link, .ocs .ocs-edit { font-size: 13px; }
  /* depth: gradient hairline + specular edge on the step card and option cards */
  .ocs .ocs-msg--step { background:
      radial-gradient(120% 60% at 50% 0%, color-mix(in srgb, var(--sob-gold) 7%, transparent), transparent 65%),
      linear-gradient(180deg, rgba(255,255,255,.035), rgba(255,255,255,.008));
    box-shadow: inset 0 1px 0 rgba(255,255,255,.09), 0 0 0 1px color-mix(in srgb, var(--sob-gold) 22%, transparent), 0 26px 60px -28px rgba(0,0,0,.85), 0 0 50px -30px color-mix(in srgb, var(--sob-gold) 45%, transparent); }
  .ibs-card, .ibs-step, .ibs-mode, .ibs-starter, .ibs-plan, .ibs-sub { box-shadow: inset 0 1px 0 rgba(255,255,255,.06), 0 14px 30px -22px rgba(0,0,0,.9); }
  .ibs-mode.is-selected, .ibs-starter.is-selected, .ibs-plan.is-hi { box-shadow: inset 0 1px 0 rgba(255,255,255,.1), 0 0 0 1px color-mix(in srgb, var(--sob-gold) 35%, transparent), 0 18px 44px -20px color-mix(in srgb, var(--sob-gold) 55%, transparent); }
  /* a soft fade above the sticky Continue bar so cut content reads as "scroll for more" */
  .ocs .ocs-actions::before { content: ""; position: absolute; left: 0; right: 0; top: -32px; height: 32px; pointer-events: none;
    background: linear-gradient(180deg, transparent, rgba(10, 9, 6, 0.92)); }
  /* focus rings */
  .ibs-mode:focus-visible, .ibs-starter:focus-visible, .ibs-sub:focus-visible, .ibs-extra:focus-visible, .ibs-strip__btn:focus-visible,
  .ibs-plan__cta:focus-visible, .sob-opt:focus-visible, .ocs-chip:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--sob-gold) 70%, transparent); outline-offset: 3px; box-shadow: 0 0 0 6px color-mix(in srgb, var(--sob-gold) 14%, transparent); }
  .ibs-plan:focus-within, .ibs-card:focus-within { border-color: color-mix(in srgb, var(--sob-gold) 60%, transparent); }

  @media (max-width: 1100px) { .ibs-subs { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  @media (max-width: 720px) {
    .ibs-welcome { grid-template-columns: minmax(0, 1fr); }
    .ibs-modes { grid-template-columns: minmax(0, 1fr); }
    .ibs-plan.is-hi { transform: none; }
    .ibs-card { flex-direction: column; align-items: stretch; gap: 10px; }
    .ibs-cover { width: 100%; }
    .ibs-card__logo { width: 48px; height: 48px; }
    .ibs-card > .ibs-chip { top: 18px; right: 18px; background: rgba(12, 10, 7, 0.86); backdrop-filter: blur(6px); }
    .ibs-card--plugin > .ibs-chip, .ibs-card--setup > .ibs-chip { top: 14px; right: 14px; }
    .ibs-card__eyebrow { padding-right: 0; }
    .ibs-timer { margin-left: 0; }
    .ibs-switch { display: flex; }
    .ibs-switch__opt { flex: 1; justify-content: center; padding: 10px 8px; }
  }
</style>`;
