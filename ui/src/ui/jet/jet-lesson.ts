/**
 * Learn → Jet hand-off. "Do it with InfiniBot" in a lesson builds a
 * {@link LessonContext} (course, lesson, current step, goal, what the user has
 * done so far) and Jet turns it into:
 *   - its own explain steps (lesson steps that point at UI fly + highlight), and
 *   - the injected agent prompt (so "Do it for me" performs the lesson's
 *     project in InfiniBot through ui_find / ui_do with the normal approvals).
 * Pure (unit tested).
 */

import { expandTarget } from "../../../../src/learn/guided/types.js";
import type { JetStep } from "./jet-machine";

export type LessonStepInfo = {
  id: string;
  title: string;
  body: string;
  route?: string;
  /** CSS selector(s) the lesson spotlights (Learn `LearnTarget`). */
  target?: string | string[];
  /** Risky action: explain only, never perform. */
  practice?: { mode: "explain" | "sandbox"; note: string };
};

export type LessonContext = {
  source: "learn" | "tour" | "cloud";
  courseId: string;
  course: string;
  courseSummary?: string;
  lessonId: string;
  lesson: string;
  goal: string;
  steps: LessonStepInfo[];
  /** 0-based index of the step the user is on. */
  stepIndex: number;
  completedStepIds: string[];
  status?: "not_started" | "in_progress" | "completed";
  /** Optional extra project brief (e.g. a Cloud course mission). */
  project?: string;
  // ── Learn course lessons (learn-jet-results-1221): the full context packet ──
  courseSlug?: string;
  /** Learn path the course belongs to (My path), when known. */
  path?: string | null;
  lessonNumber?: number;
  lessonTotal?: number;
  /** In-app URL of the lesson (Back to lesson). */
  lessonRoute?: string;
  /** What this lesson must produce and what "done" looks like. */
  result?: { kind: string; title: string; where: string; done: string; tool?: string };
  /** Results the learner already saved in this course (newest first). */
  prior?: PriorResult[];
  /** Jet's first message: one specific next action. */
  opener?: string;
  /** The plan blocks the lesson (Pro plugin, Pro workspace): Jet explains instead of acting. */
  locked?: string | null;
};

export type PriorResult = { lessonId: string; lesson?: string; kind: string; title: string; where: string; route?: string | null; summary?: string | null };

type TrackLike = {
  id: string;
  title: string;
  summary?: string;
  walkthroughs: Array<{ id: string; title: string; summary: string; steps: Array<{ id: string; title: string; body: string; route?: string; target?: string | string[]; practice?: { mode: "explain" | "sandbox"; note: string } }> }>;
};
type ProgressLike = { status: "not_started" | "in_progress" | "completed"; stepId: string | null; completedSteps: string[] } | undefined;

/** Build the context from a Learn track + walkthrough + saved progress. */
export function lessonContextFrom(
  track: TrackLike,
  walkthroughId: string,
  progress: ProgressLike,
  opts: { source?: LessonContext["source"]; stepIndex?: number } = {},
): LessonContext | null {
  const w = track.walkthroughs.find((x) => x.id === walkthroughId);
  if (!w) return null;
  const steps: LessonStepInfo[] = w.steps.map((s) => ({
    id: s.id,
    title: s.title,
    body: s.body,
    ...(s.route ? { route: s.route } : {}),
    ...(s.target ? { target: s.target } : {}),
    ...(s.practice ? { practice: s.practice } : {}),
  }));
  const completed = (progress?.completedSteps ?? []).filter((id) => steps.some((s) => s.id === id));
  let stepIndex = opts.stepIndex ?? -1;
  if (stepIndex < 0 && progress?.stepId) stepIndex = steps.findIndex((s) => s.id === progress.stepId);
  if (stepIndex < 0) stepIndex = Math.max(0, steps.findIndex((s) => !completed.includes(s.id)));
  if (progress?.status === "completed") stepIndex = 0;
  return {
    source: opts.source ?? "learn",
    courseId: track.id,
    course: track.title,
    ...(track.summary ? { courseSummary: track.summary } : {}),
    lessonId: w.id,
    lesson: w.title,
    goal: w.summary,
    steps,
    stepIndex: Math.max(0, Math.min(steps.length - 1, stepIndex)),
    completedStepIds: completed,
    ...(progress?.status ? { status: progress.status } : {}),
  };
}

const plain = (s: string) => s.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();

/** Jet's own step list: one explain step per lesson step, targets kept as selectors. */
export function lessonJetSteps(ctx: LessonContext): JetStep[] {
  return ctx.steps.map((s, i) => ({
    title: `${i + 1}. ${plain(s.title)}`,
    text: plain(s.body) + (s.practice ? ` (Practice only: ${plain(s.practice.note)})` : ""),
    // Learn targets may be `learn:<id>` shorthands — expand to real selectors.
    target: s.target ? `sel:${expandTarget(s.target).join("||")}` : null,
    route: s.route ?? null,
  }));
}

/**
 * The prompt injected into Jet's agent session. Self-contained: the agent
 * sees the whole lesson, where the user is, and the rules (infinibot_help
 * for facts, ui_navigate to show, ui_find + ui_do to act with approvals,
 * never perform practice-only steps).
 */
export function buildLessonPrompt(ctx: LessonContext, userAsk = ""): string {
  const done = new Set(ctx.completedStepIds);
  const lines: string[] = [];
  lines.push(`[Jet · Learn lesson hand-off]`);
  lines.push(`Course: ${ctx.course} (${ctx.courseId})`);
  if (ctx.courseSummary) lines.push(`Course summary: ${plain(ctx.courseSummary)}`);
  lines.push(`Lesson: ${ctx.lesson} (${ctx.lessonId})`);
  lines.push(`Goal: ${plain(ctx.goal)}`);
  if (ctx.project) lines.push(`Project: ${plain(ctx.project)}`);
  if (ctx.path) lines.push(`Learn path: ${plain(ctx.path)}`);
  if (ctx.lessonNumber) lines.push(`Lesson number: ${ctx.lessonNumber}${ctx.lessonTotal ? ` of ${ctx.lessonTotal}` : ""}`);
  if (ctx.result) {
    lines.push(`This lesson's result: ${plain(ctx.result.title)} (${ctx.result.kind}), saved in ${plain(ctx.result.where)}`);
    lines.push(`Done looks like: ${plain(ctx.result.done)}`);
    if (ctx.result.tool) lines.push(`Build it with: ${ctx.result.tool}`);
  }
  if (ctx.prior?.length) {
    lines.push(`The user's saved results in this course (use them, refer to them by name):`);
    for (const r of ctx.prior.slice(0, 8)) lines.push(`- ${r.kind}: ${plain(r.title)} — in ${plain(r.where)}${r.summary ? ` (${plain(r.summary)})` : ""}${r.lesson ? ` [from "${plain(r.lesson)}"]` : ""}`);
  } else if (ctx.result) {
    lines.push(`The user has no saved results in this course yet.`);
  }
  if (ctx.locked) lines.push(`LOCKED: ${plain(ctx.locked)} — explain and show, never perform it.`);
  const cur = ctx.steps[ctx.stepIndex];
  lines.push(`Current step: ${ctx.stepIndex + 1} of ${ctx.steps.length}${cur ? ` — ${plain(cur.title)}` : ""}`);
  lines.push(`Progress: ${done.size} of ${ctx.steps.length} steps done${ctx.status ? ` (${ctx.status.replace("_", " ")})` : ""}`);
  lines.push(`Steps:`);
  ctx.steps.forEach((s, i) => {
    const mark = done.has(s.id) ? "[done]" : i === ctx.stepIndex ? "[now]" : "[todo]";
    const where = s.route ? ` (page ${s.route})` : "";
    const safe = s.practice ? ` PRACTICE ONLY — explain, never perform: ${plain(s.practice.note)}` : "";
    lines.push(`${i + 1}. ${mark} [id ${s.id}] ${plain(s.title)}${where}: ${plain(s.body)}${safe}`);
  });
  lines.push(``);
  lines.push(`You are Jet, InfiniBot's in-app guide. Help the user finish this lesson's project inside InfiniBot, starting at the current step.`);
  if (ctx.result?.kind === "image") lines.push(`- API keys: NEVER ask the member to paste a key into chat. Keys go only into Content Studio › Connect image AI (the secure key form at /content-pages?mode=byok) or request_secret.`);
  lines.push(`- Facts about InfiniBot come from infinibot_help (and live state); never invent pages, settings or labels.`);
  lines.push(`- Show each place with ui_navigate so the user sees it highlighted; act with ui_find + ui_do (normal approvals — if approval_required, tell the user what to approve and wait).`);
  lines.push(`- Never perform PRACTICE ONLY steps (orders, payments, sends): explain them.`);
  if (ctx.result) {
    lines.push(`- You are the builder, not a narrator: make the result in InfiniBot with the tool above, save it, then tell the user exactly where it is saved.`);
    if (["niche", "script"].includes(ctx.result.kind)) lines.push(`- IMPORTANT: this lesson's result goes in the Content Journal. Do NOT save it as a note or document (notes / docs tools) — that does not count. Use ${ctx.result.tool ?? "content_pages"}. content_pages is an extra tool: run it in ONE step through more_tools, e.g. more_tools {"name":"content_pages","args":{"action":"journal_set","niche":"…","audience":"…","angle":"…","pillars":["…"],"hooks":["…"]}} — never use exec, shell or notes for this.`);
    if (ctx.result.kind === "niche") lines.push(`- Niches live in the Content Journal: content_pages action journal_set {niche, audience, angle, pillars[], hooks[], courseId: "${ctx.courseId}", lessonId: "${ctx.lessonId}", lessonTitle} (journal_get to read the user's existing niches).`);
    if (ctx.result.kind === "script") lines.push(`- Scripts belong to the user's niche page: content_pages upsert_episode / add_idea on that page (journal_get lists niches and their page ids).`);
  }
  lines.push(`- Progress marks: the moment you finish a numbered step, write [[done:<its id>]] on its own line (e.g. [[done:s2]]; the last step's id is "result" — only after it is really saved). The user never sees the marks; they tick the visible step list.`);
  lines.push(`- Do every action visibly: open the page where it happens with ui_navigate first, then do it, so the user watches it happen. Reply in readable markdown (short paragraphs, **bold** the key result, a bullet list when listing).`);
  lines.push(`- Keep each reply to 1-3 short sentences, one step at a time.`);
  lines.push(``);
  lines.push(userAsk.trim() ? `User: ${userAsk.trim()}` : `User: Do this lesson with me — do the next step for me and show me where it happened.`);
  return lines.join("\n");
}

/** One-line card summary for Jet's bubble. */
export function lessonHeadline(ctx: LessonContext): string {
  return `${ctx.course} · ${ctx.lesson} — step ${ctx.stepIndex + 1} of ${ctx.steps.length}`;
}
