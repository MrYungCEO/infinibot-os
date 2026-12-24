/**
 * Jet's brain — everything Jet knows comes from InfiniBot's own sources:
 *   - answers:   infinibot_help (expert pack + live state) via agent.tools.invoke
 *   - places:    the UI target registry (ui.targets.get / ui.targets.search)
 *   - doing:     ui_find + ui_do (same RPC as the button, same approvals)
 *   - deeper:    the agent itself, on Jet's own chat session (chat.send)
 * The pure part ({@link answerFromHelp}) is unit tested.
 */

import type { JetStep } from "./jet-machine";

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
const arr = <T = unknown>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export type JetAnswer = {
  text: string;
  breadcrumb?: string;
  steps: JetStep[];
  /** Existing gateway guide that walks this exact flow (guides.start). */
  guideId?: string;
  guideTitle?: string;
  /** Registry target for the place (first fly target). */
  placeTarget?: string;
  /** Nothing useful came back — hand the question to the agent. */
  weak: boolean;
};

export type RequestFn = <T = unknown>(method: string, params?: unknown, opts?: { timeoutMs?: number }) => Promise<T>;

/** Unwrap an agent.tools.invoke result into the tool's JSON payload. */
export function toolPayload(res: unknown): Rec {
  const r = rec(rec(res).result ?? res);
  const details = rec(r.details);
  if (Object.keys(details).length) return details;
  const text = arr<Rec>(r.content).find((c) => c.type === "text")?.text;
  if (typeof text === "string") {
    try {
      return rec(JSON.parse(text));
    } catch {
      return { text };
    }
  }
  return r;
}

/** Plain, speakable text: no markdown, no "Where:/Steps:" tails, ≤ maxLen at a sentence boundary. */
export function speakable(raw: string, maxLen = 300): string {
  let s = raw.replace(/\r/g, "");
  s = s.split(/\s(?:Where|Steps):\s/)[0] ?? s;
  s = s
    .replace(/\*\*|__|`/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s*[-*]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > maxLen * 0.4 ? cut.slice(0, end + 1) : `${cut.replace(/\s+\S*$/, "")}…`;
}

const TARGET_ID = /^(page|control|section|modal|setup-check|tab|panel|plugin|flow):/;

/** Turn an infinibot_help payload into what Jet says + the steps it flies through. */
export function answerFromHelp(payload: unknown): JetAnswer {
  const p = rec(payload);
  if (p.ok === false) return { text: str(p.error) || "I couldn't look that up.", steps: [], weak: true };
  const chunks = arr<Rec>(rec(p.expert).chunks);
  const diagnosis = arr<string>(p.diagnosis).filter((x) => typeof x === "string");
  const place = rec(p.place);
  const nav = rec(p.navigate);
  const hlTarget = str(rec(rec(nav.highlight).args).target) || str(rec(rec(nav.call).args).target);
  const firstNav = arr<string>(chunks[0]?.nav).find((n) => TARGET_ID.test(n) && !n.startsWith("flow:"));
  const placeTarget = hlTarget || firstNav || undefined;
  const lead = chunks[0] ? speakable(str(chunks[0].text)) : "";
  const text = [...diagnosis.slice(0, 2).map((d) => speakable(d, 160)), lead].filter(Boolean).join(" ") || str(p.summary);
  const breadcrumb = str(place.breadcrumb) || undefined;
  const route = str(place.route) || undefined;
  const raw = arr<string>(p.steps).filter((s) => typeof s === "string" && s.trim());
  const steps: JetStep[] = raw.slice(0, 8).map((s, i) => ({
    title: `Step ${i + 1} of ${Math.min(raw.length, 8)}`,
    text: speakable(s, 220),
    // First step = the place itself (exact registry id); later steps are
    // looked up by their words (only used when the registry is confident).
    target: i === 0 ? (placeTarget ? `id:${placeTarget}` : route ? null : null) : `q:${speakable(s, 80)}`,
    route: i === 0 && !placeTarget ? (route ?? null) : null,
  }));
  if (!steps.length && placeTarget) {
    steps.push({ title: breadcrumb ?? str(place.title) ?? "Here", text: lead || `It's in ${breadcrumb ?? "this spot"}.`, target: `id:${placeTarget}` });
  }
  const guide = rec(p.guide);
  return {
    text: text || "I don't have that one in my notes.",
    ...(breadcrumb ? { breadcrumb } : {}),
    steps,
    ...(str(guide.id) ? { guideId: str(guide.id), guideTitle: str(guide.title) } : {}),
    ...(placeTarget ? { placeTarget } : {}),
    weak: !chunks.length && !diagnosis.length && !breadcrumb,
  };
}

// ── live calls ──────────────────────────────────────────────────────────────

export const JET_TOOL_SESSION = "agent:main:jet-ui";

export async function invokeTool(request: RequestFn, tool: string, args: Rec, timeoutMs = 45_000): Promise<Rec> {
  const res = await request("agent.tools.invoke", { tool, args, sessionKey: JET_TOOL_SESSION, source: "ui" }, { timeoutMs });
  return toolPayload(res);
}

/**
 * Fast answer first: the expert pack alone answers in ~2 s; the live-state
 * read can take 10-20 s on a busy gateway, so it only runs (in the
 * background) for questions about the user's own setup — see {@link needsLiveState}.
 */
export async function askHelp(request: RequestFn, question: string, context?: string, includeState = false): Promise<JetAnswer> {
  const out = await invokeTool(
    request,
    "infinibot_help",
    { question, includeState, ...(context ? { context: context.slice(0, 600) } : {}) },
    includeState ? 60_000 : 30_000,
  );
  return answerFromHelp(out);
}

/** Live diagnosis lines for the user's own setup (empty when nothing notable). */
export async function liveDiagnosis(request: RequestFn, question: string): Promise<string[]> {
  const out = await invokeTool(request, "infinibot_help", { question, includeState: true }, 60_000);
  return arr<string>(out.diagnosis).filter((d) => typeof d === "string" && d.trim()).slice(0, 3).map((d) => speakable(d, 200));
}

/** Questions about THEIR setup ("why isn't…", "is my…", "not working") need live state. */
export function needsLiveState(q: string): boolean {
  return /\b(why|not working|isn'?t|doesn'?t|can'?t|cannot|won'?t|my|mine|is (it|this|that) (on|off|connected|enabled)|connected|enabled|disabled|status|error|fail(ed|ing)?|broken|stuck|missing)\b/i.test(q);
}

export type RevealPlanLike = { targetId: string; title: string; kind: string; route?: string; reveal: unknown[]; selectors: string[]; fallbackSelectors?: string[] };

/**
 * Resolve a Jet step target to a reveal plan the guide runner executes:
 *   id:<registry id>  → ui.targets.get
 *   q:<words>         → ui.targets.search (confident hits only)
 *   sel:a||b          → a plan built from Learn selectors (+ the step route)
 */
export async function resolvePlan(request: RequestFn, target: string | null | undefined, route?: string | null): Promise<RevealPlanLike | null> {
  if (!target) {
    return route ? { targetId: `route:${route}`, title: route, kind: "page", route, reveal: [], selectors: [] } : null;
  }
  try {
    if (target.startsWith("sel:")) {
      const selectors = target.slice(4).split("||").map((s) => s.trim()).filter(Boolean);
      // With a route it's a place on another page: "page" makes the runner open the route
      // first instead of matching a look-alike element on the current screen.
      return { targetId: target, title: "this", kind: route ? "page" : "control", ...(route ? { route } : {}), reveal: [], selectors };
    }
    if (target.startsWith("id:")) {
      const r = rec(await request("ui.targets.get", { id: target.slice(3) }));
      const plan = rec(r.plan);
      return Array.isArray(plan.selectors) ? (plan as unknown as RevealPlanLike) : null;
    }
    if (target.startsWith("q:")) {
      const r = rec(await request("ui.targets.search", { query: target.slice(2), limit: 3 }));
      const best = rec(r.best);
      const conf = typeof best.confidence === "number" ? best.confidence : 0;
      const plan = rec(best.plan);
      return conf >= 0.55 && Array.isArray(plan.selectors) ? (plan as unknown as RevealPlanLike) : null;
    }
  } catch {
    /* older gateway / offline: Jet just explains in place */
  }
  return null;
}

export type DoItResult =
  | { status: "done"; summary: string }
  | { status: "approval"; summary: string; approvalId?: string }
  | { status: "agent"; summary: string }
  | { status: "error"; summary: string };

/**
 * "Do it for me": ui_find the step's words; a confident action with no
 * missing required params runs through ui_do (owner gate + approvals are
 * enforced server-side exactly as for the button). Anything fuzzier goes to
 * the agent with the full context.
 */
export async function doItForMe(request: RequestFn, words: string): Promise<DoItResult | null> {
  try {
    const found = await invokeTool(request, "ui_find", { query: words, limit: 3 });
    const top = arr<Rec>(found.actions)[0];
    if (!top || (typeof top.confidence === "number" && top.confidence < 0.6)) return null;
    // ui_find describes params as "name*:type, other:type" (* = required).
    if (typeof top.params === "string" && /\*:/.test(top.params)) return null;
    const out = await invokeTool(request, "ui_do", { action: str(top.id), show: true }, 60_000);
    const status = str(out.status);
    if (status === "approval_required") {
      return { status: "approval", summary: str(out.tellUser) || "That needs your OK first — check Approvals.", ...(str(out.approvalId) ? { approvalId: str(out.approvalId) } : {}) };
    }
    if (out.ok === false || status === "error") return { status: "error", summary: str(out.error) || "That didn't work." };
    return { status: "done", summary: str(out.summary) || str(out.message) || `Done: ${str(top.title) || str(top.id)}.` };
  } catch (e) {
    return { status: "error", summary: String((e as Error)?.message ?? e) };
  }
}

/** Jet's own chat thread with the agent (separate from the user's chats). */
export function jetSessionKey(agentId: string | null | undefined): string {
  const id = (agentId || "main").trim() || "main";
  return `agent:${id}:jet`;
}

export async function sendToAgent(request: RequestFn, sessionKey: string, message: string): Promise<string> {
  const runId = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `jet-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await request("chat.send", { sessionKey, message, deliver: false, idempotencyKey: runId });
  return runId;
}

/** Prefix that frames a free question for the agent (Jet persona + rules). */
export function agentPrompt(question: string, screen: { route: string; title?: string }): string {
  return [
    `[Jet · in-app guide] The user asked Jet (the floating helper) on ${screen.route}${screen.title ? ` (${screen.title})` : ""}.`,
    `Answer from infinibot_help (+ live state). If it's about a place, call ui_navigate so it's highlighted on screen; to change something use ui_find + ui_do (normal approvals).`,
    `Reply in 1-3 short, friendly sentences — no JSON, no tool names.`,
    ``,
    `User: ${question}`,
  ].join("\n");
}
