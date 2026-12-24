/**
 * The ONE composer for everything the voice layer says while work is going on:
 * progress, long waits, delays and holds (slow tool, background hand-off,
 * retry, error recovery, queued, waiting on the owner), blockers, questions,
 * results and failures.
 *
 * Why it exists: callers heard the same canned lines over and over ("Quick
 * update on this", "Sorry, this is going to take a little bit longer, I'll get
 * back to you", "Hang tight"). Every interim line now comes from real facts
 * (the step that is running, the file or page, elapsed time, what is next,
 * the blocker or the result) and is checked in code before it is spoken:
 *
 *   - no stock filler (BANNED_UPDATE_PHRASES), no apology, no markdown/emoji;
 *   - at least one concrete detail (a step, a number, a file/page, a result,
 *     a time) or the update is skipped;
 *   - never the owner's request spoken back (echo guard);
 *   - never the same template, the same first three words, or a near-copy
 *     (token overlap) of anything the call already heard;
 *   - nothing new since the last update = silence;
 *   - at most one interim update per `minGapMs` (default 45 s); long waits
 *     escalate in detail at growing milestones instead of repeating;
 *   - the active persona's tone shapes the wording (its own template set
 *     first), its "never say" list is honoured, private-only (18+) personas
 *     get their looser lines only when the audience gate already allowed them.
 *
 * Zero latency: a bank of structurally different templates filled with facts,
 * no model call. Brain-independent: it runs in the voice layer.
 */

import { isPrivateOnlyPersona } from "./persona/persona-audience.js";
import type { VoicePersona, VoicePersonaTone } from "./persona/persona-types.js";

// ── facts ────────────────────────────────────────────────────────────────────

export type VoiceWorkActivity =
  | "tests"
  | "building"
  | "committing"
  | "editing"
  | "reading"
  | "searching"
  | "researching"
  | "browsing"
  | "planning"
  | "command"
  | "messaging"
  | "generating"
  | "working";

export type UpdateSituation =
  /** Background work was started (a coder, a sub-agent, a goal run…). */
  | "started"
  /** The work moved to a new step, or the run reported something. */
  | "progress"
  /** Same step for a long time: escalating detail at growing milestones. */
  | "long-wait"
  /** The turn's speak budget ran out: the work continues in the background. */
  | "handoff"
  /** A tool of the current turn is slow. */
  | "slow-tool"
  /** Trying again after a failure or timeout. */
  | "retry"
  /** An error happened and another path takes over. */
  | "recovering"
  /** The request waits behind other work. */
  | "queued"
  /** Nothing moves until the owner answers. */
  | "waiting-owner"
  | "blocked"
  | "need-input"
  | "finished"
  | "failed";

export type UpdateFacts = {
  situation: UpdateSituation;
  /** Who does the work, spoken ("the coder", "Claude Code"). */
  who?: string;
  worker?: "coder" | "sub-agent" | "goal" | "queue" | "cli" | "agent";
  activity?: VoiceWorkActivity;
  /** File, page, test, query or host the current step is about. */
  target?: string;
  /** The run's own words (a progress note, a milestone reply). */
  note?: string;
  /** Total time the work has run. */
  elapsedMs?: number;
  /** Time spent on the current step. */
  stepElapsedMs?: number;
  /** A real ETA, when one is known. Never invented. */
  etaMin?: number;
  /** What follows the current step. */
  next?: string;
  blocker?: string;
  question?: string;
  result?: string;
  /** Why it is slow, failed or being retried. */
  reason?: string;
  /** What it does instead (recovery). */
  instead?: string;
  attempt?: number;
  maxAttempts?: number;
  /** Runs still going. */
  running?: number;
  /** Tool in flight (slow-tool). */
  tool?: string;
  /** Position in a queue (queued). */
  queuePos?: number;
};

/** What of a persona shapes update wording. */
export type UpdatePersona = {
  tone?: VoicePersonaTone;
  /** "Never say" phrases. */
  avoid?: string[];
  /** Private-only (18+) persona that already passed its audience gate. */
  privateOnly?: boolean;
  name?: string;
};

/**
 * The update-wording view of a persona. Pass only a persona that already
 * passed its audience gate (gatePersonaForAudience): a private-only (18+)
 * persona then gets its looser lines.
 */
export function updatePersonaOf(p: VoicePersona | undefined | null): UpdatePersona | undefined {
  if (!p) return undefined;
  return { tone: p.tone, avoid: p.avoid, privateOnly: isPrivateOnlyPersona(p), name: p.name };
}

export type ComposedUpdate = { text: string; templateId: string };
export type SkippedUpdate = { skip: SkipReason };
export type SkipReason =
  | "too-soon"
  | "nothing-new"
  | "nothing-concrete"
  | "no-fresh-wording"
  | "not-yet-milestone";

// ── rules ─────────────────────────────────────────────────────────────────────

/** Stock filler: never spoken by the voice layer, never by the brain (prompt). */
export const BANNED_UPDATE_PHRASES: ReadonlyArray<RegExp> = [
  /\bquick update\b/i,
  /\bsorry\b/i,
  /\bapologi[sz]e\b|\bapologies\b/i,
  /\b(?:a )?(?:little|lil|tiny|tad|wee)(?: bit)? longer\b/i,
  /\b(?:a )?bit longer\b/i,
  /\bget back to you\b/i,
  /\bhang (?:tight|on|in there)\b/i,
  /\bhold (?:on|tight)\b/i,
  /\bone (?:moment|sec(?:ond)?)\b/i,
  /\b(?:just )?a (?:sec|second|moment|jiffy)\b/i,
  /\bgive me a (?:sec|second|moment|minute)\b/i,
  /\bworking on it\b/i,
  /\bstill working\b/i,
  /\bstill on it\b/i,
  /\bkeep you posted\b/i,
  /\blet you know\b/i,
  /\bupdate you\b/i,
  /\bbear with me\b/i,
  /\bstay tuned\b/i,
  /\bplease wait\b/i,
  /\b(?:almost|nearly) (?:there|done)\b/i,
  /\bwon'?t be long\b/i,
  /\bshould(?:n'?t| not) be (?:much )?long(?:er)?\b/i,
  /\bany (?:second|minute) now\b/i,
  /\blet me (?:check|see)(?: that| this)?[.!?]?$/i,
  /\bin a bit\b/i,
];

export function containsBannedPhrase(text: string): boolean {
  return BANNED_UPDATE_PHRASES.some((re) => re.test(text));
}

/** Prompt rule for every voice brain: it must not produce stock filler itself. */
export const NO_STOCK_FILLER_RULE =
  "Never say stock filler or hold lines: no 'quick update', 'sorry', 'a little longer', 'I'll get back to you', 'hang tight', 'hang on', 'one moment', 'one sec', 'working on it', 'still working', 'keep you posted', 'almost there'. The voice system speaks progress, delay and hold updates by itself from real facts. If you mention ongoing work, say something concrete (the step, the file or page, a number, a time, or the result) in one sentence, and never repeat the caller's request back to them.";

const STOP = new Set(
  "the a an and or but to of for in on at by with from this that these those it its is are was were be been being i you me my your we our us they them their he she his her can could would should will shall do does did have has had please just also then than so as into about up out over some any all now still".split(
    " ",
  ),
);

function contentWords(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9']+/g) ?? []).filter((w) => w.length > 2 && !STOP.has(w));
}

const PARROT =
  /\b(?:you (?:asked|wanted|told|said|requested)|as (?:you )?requested|your request(?: to)?|you'd like me to|you want me to|asked me to)\b/i;

/** True when `line` mostly repeats the caller's request back to them. */
export function echoesRequest(line: string, request: string | undefined): boolean {
  if (PARROT.test(line)) return true;
  if (!request) return false;
  const req = new Set(contentWords(request));
  if (req.size === 0) return false;
  const words = contentWords(line);
  if (!words.length) return false;
  const shared = words.filter((w) => req.has(w)).length;
  // Three or more of the request's own words, making up half the line.
  return shared >= 3 && shared / words.length > 0.5;
}

export function normalizeUpdate(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** First `n` words, normalized (the "opener" two updates must never share). */
export function openingWords(text: string, n = 3): string {
  return normalizeUpdate(text).split(" ").slice(0, n).join(" ");
}

/**
 * Words of an update's opening the call may hear only once. Two, not three:
 * the ear catches "The coder ..." / "We're ..." repeating long before a
 * three-word match.
 */
export const OPENER_WORDS = 2;

/** Jaccard overlap of content words (0..1). */
export function tokenOverlap(a: string, b: string): number {
  const A = new Set(contentWords(a));
  const B = new Set(contentWords(b));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

const NUMBER_WORD =
  /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|half|first|second|third|fourth|fifth)\b/i;
const TIME_WORD = /\b(?:seconds?|minutes?|hours?|a minute)\b/i;
const FILE_LIKE = /\b[\w-]+\.(?:[cm]?[jt]sx?|md|json|ya?ml|py|go|rs|css|html|sql|sh|toml|txt)\b/i;
const STEP_WORD =
  /\b(?:tests?|build(?:ing)?|compil\w+|commit\w*|edit\w*|read\w*|search\w*|research\w*|brows\w*|deploy\w*|install\w*|lint\w*|command|script|plan\w*|messag\w*|generat\w*|render\w*|upload\w*|download\w*|blocked|blocker|failed|error|approv\w*|queue\w*|retry\w*|attempt|coder|sub-agent|goal run|board|kanban|page|site|file|branch|result|draft\w*)\b/i;

/**
 * True when the line says something concrete: a number or time, a file, a
 * real step, or one of the facts' own words.
 */
export function hasConcreteDetail(text: string, facts?: Partial<UpdateFacts>): boolean {
  if (/\d/.test(text) || NUMBER_WORD.test(text) || TIME_WORD.test(text)) return true;
  if (FILE_LIKE.test(text) || STEP_WORD.test(text)) return true;
  if (!facts) return false;
  const words = new Set(contentWords(text));
  for (const v of [
    facts.target,
    facts.note,
    facts.result,
    facts.blocker,
    facts.reason,
    facts.instead,
    facts.question,
    facts.tool,
  ]) {
    if (!v) continue;
    if (contentWords(v).some((w) => words.has(w))) return true;
  }
  return false;
}

// ── activity / step description ───────────────────────────────────────────────

export function classifyActivity(text: string): VoiceWorkActivity {
  const l = text.toLowerCase();
  if (/\b(?:test|tests|vitest|jest|pytest|playwright|spec)\b/.test(l)) return "tests";
  if (/\b(?:build|building|tsc|compile|compiling|bundle)\b/.test(l)) return "building";
  if (/\bgit (?:commit|push)\b|\bgh pr\b|pull request|\bcommit(?:ting)?\b/.test(l))
    return "committing";
  if (
    /\b(?:edit|editing|write|writing|multiedit|notebookedit|apply_patch|patch|updating)\b/.test(l)
  )
    return "editing";
  if (/\b(?:grep|glob|search|searching|find)\b/.test(l)) return "searching";
  if (/\b(?:read|reading|ls|looking|view)\b/.test(l)) return "reading";
  if (/\b(?:web|research|websearch|web_search)\b/.test(l)) return "researching";
  if (/\b(?:fetch|browse|browsing|navigate|browser)\b/.test(l)) return "browsing";
  if (/\btodo|plan(?:ning)?\b/.test(l)) return "planning";
  if (/\b(?:telegram|message|send|email|gmail)\b/.test(l)) return "messaging";
  if (/\b(?:image|video|render|generate|flypic)\b/.test(l)) return "generating";
  return "working";
}

function basename(p: string): string {
  const clean = p.trim().replace(/^["'`]+|["'`]+$/g, "");
  const b = clean.split(/[\\/]/).filter(Boolean).pop() ?? clean;
  return b.length > 40 ? "" : b;
}

const SIMPLE = /^[\w .,'-]{2,48}$/;

/**
 * A run's tool activity ("Read: src/a/b.ts", "Bash: pnpm vitest run x.test.ts",
 * "WebSearch: best tts") as a speakable step: what kind of step, and its
 * target when one can be said out loud.
 */
export function describeStep(
  kind: string,
  label = "",
): { activity: VoiceWorkActivity; target?: string } | null {
  const k = kind.toLowerCase();
  const sep = label.indexOf(": ");
  const arg = (sep >= 0 ? label.slice(sep + 2) : label).trim();
  if (/^(?:boot|done|error|tool_error|reasoning|result)$/.test(k)) return null;
  const fileOf = (s: string) => {
    for (const raw of s.split(/[\s"'`,()]+/)) {
      const tok = raw.replace(/[:;]+$/, "");
      if (!tok || tok.startsWith("-") || /^https?:/.test(tok)) continue;
      if (/[\w-]\.[a-z]{1,5}$/i.test(tok)) return basename(tok) || undefined;
    }
    return undefined;
  };
  if (/^(?:read|view|cat|notebookread)$/.test(k))
    return { activity: "reading", target: fileOf(arg) };
  if (/^(?:edit|write|multiedit|notebookedit|apply_patch|patch|update|create)$/.test(k))
    return { activity: "editing", target: fileOf(arg) };
  if (/^(?:grep|glob|search|find|ls|list)$/.test(k)) {
    const q = arg.replace(/^["']|["']$/g, "");
    return { activity: "searching", target: SIMPLE.test(q) && !/[*\\^$]/.test(q) ? q : undefined };
  }
  if (/^(?:web_?search|websearch|search_web)$/.test(k))
    return { activity: "researching", target: SIMPLE.test(arg) ? arg : undefined };
  if (/^(?:web_?fetch|webfetch|fetch|browser|navigate|web_read)$/.test(k)) {
    const host = /https?:\/\/([^/\s]+)/.exec(arg)?.[1]?.replace(/^www\./, "");
    return { activity: "browsing", target: host };
  }
  if (k.startsWith("todo")) return { activity: "planning" };
  if (/^(?:bash|shell|exec|exec_command|command|run|terminal|local_shell)$/.test(k)) {
    const a = arg.toLowerCase();
    if (/\b(?:vitest|jest|pytest|playwright|test)\b/.test(a)) {
      const f = fileOf(arg);
      return {
        activity: "tests",
        target: f?.replace(/\.(?:test|spec|e2e)\.[a-z]+$/i, "").replace(/\.[a-z]+$/i, ""),
      };
    }
    if (/\b(?:tsc|build|compile|bundle)\b/.test(a)) return { activity: "building" };
    if (/\bgit (?:commit|push)\b|\bgh pr\b/.test(a)) return { activity: "committing" };
    const words = arg.split(/\s+/).slice(0, 2).join(" ");
    return { activity: "command", target: SIMPLE.test(words) ? words : undefined };
  }
  if (/^(?:telegram_send|message|gmail|sessions_send)$/.test(k)) return { activity: "messaging" };
  if (/flypic|image|video|render/.test(k)) return { activity: "generating" };
  if (k === "assistant" || k === "progress") {
    const a = classifyActivity(label);
    return a === "working" ? null : { activity: a, target: fileOf(label) };
  }
  const a = classifyActivity(`${k} ${label}`);
  return a === "working" ? null : { activity: a, target: fileOf(arg) };
}

// ── spoken pieces ─────────────────────────────────────────────────────────────

const ONES = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** Small numbers as words (TTS-friendly); larger ones stay numeric. */
export function spellNumber(n: number): string {
  const v = Math.round(n);
  if (v < 0 || v >= 100) return String(v);
  if (v < 20) return ONES[v];
  const t = Math.floor(v / 10);
  const o = v % 10;
  return o ? `${TENS[t]}-${ONES[o]}` : TENS[t];
}

const ORDINAL = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh"];

/** "forty seconds", "a minute", "a minute and a half", "seven minutes", "an hour and ten minutes". */
export function spokenDuration(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms) || ms < 5_000) return null;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${spellNumber(Math.max(5, Math.round(s / 5) * 5))} seconds`;
  if (s < 90) return "a minute";
  if (s < 120) return "a minute and a half";
  const m = Math.floor(s / 60);
  if (m < 60) return `${spellNumber(m)} minutes`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  const hours = h === 1 ? "an hour" : `${spellNumber(h)} hours`;
  return r >= 5 ? `${hours} and ${spellNumber(r)} minutes` : hours;
}

const STEP_GERUND: Record<VoiceWorkActivity, (t?: string) => string | null> = {
  tests: (t) => (t ? `running the ${t} tests` : "running the tests"),
  building: (t) => (t ? `building ${t}` : "building the project"),
  committing: () => "committing the changes",
  editing: (t) => (t ? `editing ${t}` : "making the code edits"),
  reading: (t) => (t ? `reading ${t}` : "reading through the code"),
  searching: (t) => (t ? `searching the code for ${t}` : "searching the code"),
  researching: (t) => (t ? `researching ${t}` : "researching sources online"),
  browsing: (t) => (t ? `going through ${t}` : "working through a web page"),
  planning: () => "laying out the steps",
  command: (t) => (t ? `running ${t}` : null),
  messaging: (t) => (t ? `sending the message to ${t}` : "sending the message"),
  generating: (t) => (t ? `generating ${t}` : "generating the media"),
  working: () => null,
};

const STEP_NOUN: Record<VoiceWorkActivity, (t?: string) => string | null> = {
  tests: (t) => (t ? `the ${t} tests` : "the test run"),
  building: (t) => (t ? `the ${t} build` : "the build"),
  committing: () => "the commit",
  editing: (t) => (t ? `the edits to ${t}` : "the code edits"),
  reading: (t) => (t ? `the read-through of ${t}` : "the code read-through"),
  searching: (t) => (t ? `the search for ${t}` : "the code search"),
  researching: (t) => (t ? `the research on ${t}` : "the web research"),
  browsing: (t) => (t ? `the ${t} page` : "the web page"),
  planning: () => "the step plan",
  command: (t) => (t ? `the ${t} command` : null),
  messaging: () => "the message",
  generating: (t) => (t ? t : "the media render"),
  working: () => null,
};

/** The usual next step after an activity (a plain sequencing hint, not an ETA). */
const NEXT_STEP: Partial<Record<VoiceWorkActivity, string>> = {
  reading: "the edits",
  searching: "the fix",
  planning: "the first edits",
  editing: "the tests",
  building: "the tests",
  tests: "the commit",
  committing: "the final report",
  researching: "the write-up",
  browsing: "the summary",
};

const WORKER_NAME: Record<NonNullable<UpdateFacts["worker"]>, string> = {
  coder: "a coder",
  "sub-agent": "a sub-agent",
  goal: "a goal run",
  queue: "a queued run",
  cli: "the terminal session",
  agent: "the main agent",
};

/** Speakable tool name ("web_search" → "the web search"). */
export function spokenTool(name: string | undefined): string | null {
  if (!name) return null;
  const n = name
    .replace(/^mcp__\w+__/, "")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  if (!n) return null;
  if (/coder/.test(n)) return "the coder launch";
  if (/web search|search web/.test(n)) return "the web search";
  if (/web (?:fetch|read)/.test(n)) return "the page fetch";
  if (/kanban/.test(n)) return "the board lookup";
  if (/memory/.test(n)) return "the memory search";
  if (/browser/.test(n)) return "the browser step";
  if (/exec|bash|shell|terminal/.test(n)) return "the shell command";
  return `the ${n.split(" ").slice(0, 3).join(" ")} call`;
}

/** Plain, short fact text: no markdown, emoji, links or leading filler. */
export function scrubFact(text: string | undefined, maxWords = 22): string | undefined {
  if (!text) return undefined;
  let t = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "")
    .replace(/(\*\*|__|`+|^#{1,6}\s+|^\s*[-*•>]\s+)/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/\s+/g, " ")
    .trim();
  t = t.replace(/^(?:still working|update|progress|status|note)\s*[:,-]\s*/i, "");
  for (const re of BANNED_UPDATE_PHRASES) t = t.replace(new RegExp(re.source, "gi"), "");
  t = t
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/^[,;:.\s-]+/, "")
    .trim();
  const words = t.split(" ");
  if (words.length > maxWords)
    t = `${words
      .slice(0, maxWords)
      .join(" ")
      .replace(/[,;:]$/, "")}`;
  t = t.replace(/[.!?…]+$/, "").trim();
  return t || undefined;
}

// ── templates ─────────────────────────────────────────────────────────────────

type Slots = {
  who: string;
  Who: string;
  step: string | null;
  Step: string | null;
  noun: string | null;
  Noun: string | null;
  next: string | null;
  mins: string | null;
  Mins: string | null;
  secs: string | null;
  Secs: string | null;
  stepMins: string | null;
  eta: string | null;
  note: string | null;
  Note: string | null;
  result: string | null;
  resultLc: string | null;
  reason: string | null;
  Reason: string | null;
  instead: string | null;
  Instead: string | null;
  blocker: string | null;
  question: string | null;
  worker: string | null;
  Worker: string | null;
  tool: string | null;
  Tool: string | null;
  running: string | null;
  Running: string | null;
  attempt: string | null;
  attemptOrd: string | null;
  max: string | null;
  queuePos: string | null;
};

type Need = keyof Slots;

type Template = {
  id: string;
  sit: UpdateSituation[];
  needs: Need[];
  tones?: VoicePersonaTone[];
  /** Private-only (18+) personas only. */
  privateOnly?: boolean;
  /** long-wait escalation level (0 = first milestone). */
  level?: number;
  r: (s: Slots) => string;
};

const T = (
  id: string,
  sit: UpdateSituation | UpdateSituation[],
  needs: Need[],
  r: (s: Slots) => string,
  extra: Partial<Pick<Template, "tones" | "privateOnly" | "level">> = {},
): Template => ({ id, sit: Array.isArray(sit) ? sit : [sit], needs, r, ...extra });

const P: UpdateSituation = "progress";

/* eslint-disable @typescript-eslint/no-non-null-assertion */
const SHARED: Template[] = [
  // progress: a step
  T("p.rightnow", P, ["step"], (s) => `Right now ${s.who} is ${s.step}.`),
  T(
    "p.steplead",
    P,
    ["Step", "next"],
    (s) => `${s.Step} is the current step, and ${s.next} comes after.`,
  ),
  T("p.current", P, ["noun"], (s) => `Current step: ${s.noun}.`),
  T("p.minsin", P, ["Mins", "noun"], (s) => `${s.Mins} in, ${s.who} has moved on to ${s.noun}.`),
  T("p.check", P, ["step"], (s) => `Progress check: ${s.who} is ${s.step}.`),
  T("p.nextup", P, ["noun", "next"], (s) => `Next up after ${s.noun} is ${s.next}.`),
  T("p.reached", P, ["noun", "next"], (s) => `Work has reached ${s.noun}, then ${s.next}.`),
  T("p.atpoint", P, ["step"], (s) => `At this point ${s.who} is ${s.step}.`),
  T("p.moving", P, ["step"], (s) => `Moving along, ${s.who} is now ${s.step}.`),
  T("p.newstep", P, ["step"], (s) => `New step: ${s.step}.`),
  T("p.weareon", P, ["noun", "next"], (s) => `We're on ${s.noun} now, with ${s.next} after that.`),
  T("p.switched", P, ["step"], (s) => `${s.Who} just switched to ${s.step}.`),
  T("p.stands", P, ["step"], (s) => `Here's where it stands: ${s.who} is ${s.step}.`),
  T("p.sofar", P, ["step"], (s) => `So far so good, ${s.who} is ${s.step}.`),
  T("p.meanwhile", P, ["step"], (s) => `Meanwhile, ${s.who} is ${s.step}.`),
  T("p.asofnow", P, ["step"], (s) => `As of now, ${s.who} is ${s.step}.`),
  T("p.status", P, ["step", "mins"], (s) => `Status: ${s.step}, ${s.mins} in.`),
  T("p.mark", P, ["noun", "mins"], (s) => `Clocking ${s.mins}, it's on ${s.noun}.`),
  T("p.good", P, ["noun"], (s) => `Good progress, ${s.who} has reached ${s.noun}.`),
  T("p.checkin", P, ["step"], (s) => `Checking in from the run: ${s.who} is ${s.step}.`),
  T("p.where", P, ["noun", "next"], (s) => `Where things are: ${s.noun}, then ${s.next}.`),
  T("p.from", P, ["step"], (s) => `Word from ${s.who}: ${s.step}.`),
  T("p.overon", P, ["step"], (s) => `Over on the run, ${s.who} is ${s.step}.`),
  T("p.stretch", P, ["noun", "next"], (s) => `This stretch is ${s.noun}, then ${s.next}.`),
  T("p.forward", P, ["step"], (s) => `Things moved forward, ${s.who} is ${s.step} now.`),
  T("p.upnow", P, ["noun"], (s) => `Up now: ${s.noun}.`),
  T("p.latest", P, ["noun"], (s) => `Latest step is ${s.noun}.`),
  T("p.further", P, ["step"], (s) => `One step further, ${s.who} is ${s.step}.`),
  T("p.headsup", P, ["step"], (s) => `Heads up, ${s.who} is ${s.step}.`),
  T(
    "p.clock",
    P,
    ["mins", "step"],
    (s) => `That's ${s.mins} on the clock, and ${s.who} is ${s.step}.`,
  ),
  T("p.sofarmins", P, ["mins", "step"], (s) => `Progress so far: ${s.mins} in, now ${s.step}.`),
  T("p.eta", P, ["step", "eta"], (s) => `${s.Who} is ${s.step}, roughly ${s.eta} to go.`),
  T("p.inprog", P, ["noun"], (s) => `In progress now: ${s.noun}.`),
  T("p.justnow", P, ["step"], (s) => `Just now ${s.who} started ${s.step}.`),
  T("p.fresh", P, ["noun", "next"], (s) => `Fresh step: ${s.noun}, with ${s.next} lined up.`),
  T("p.looking", P, ["step"], (s) => `Looking good, ${s.who} is ${s.step}.`),
  T("p.steady", P, ["noun"], (s) => `Steady progress: ${s.noun} is underway.`),
  T("p.behind", P, ["step"], (s) => `Behind the scenes, ${s.who} is ${s.step}.`),
  T("p.partof", P, ["noun"], (s) => `Part of the job right now is ${s.noun}.`),
  T("p.ticked", P, ["noun", "mins"], (s) => `Ticked over to ${s.noun} after ${s.mins}.`),
  // progress: the run's own note
  T("n.says", P, ["note"], (s) => `${s.Who} says: ${s.note}.`),
  T("n.latest", P, ["note"], (s) => `Latest from ${s.who}: ${s.note}.`),
  T("n.word", P, ["note"], (s) => `Word from the run, ${s.note}.`),
  T("n.fresh", P, ["note"], (s) => `Fresh note from ${s.who}: ${s.note}.`),
  T("n.justnow", P, ["note"], (s) => `From ${s.who}, just now: ${s.note}.`),
  T("n.lead", P, ["Note"], (s) => `${s.Note}, according to ${s.who}.`),
  T("n.report", P, ["note"], (s) => `Report from ${s.who}: ${s.note}.`),
  T("n.here", P, ["note"], (s) => `Here's the latest, ${s.note}.`),
  T("n.runreports", P, ["note"], (s) => `The run reports: ${s.note}.`),
  T("n.new", P, ["note"], (s) => `New from ${s.who}: ${s.note}.`),
  T("n.at", P, ["note", "mins"], (s) => `At ${s.mins}, ${s.who} reports: ${s.note}.`),

  // started
  T("s.up", "started", ["Worker"], (s) => `${s.Worker} is up and running on this.`),
  T(
    "s.bg",
    "started",
    ["worker"],
    (s) => `Started ${s.worker} in the background; its first real step comes next.`,
  ),
  T("s.kicked", "started", ["worker"], (s) => `Kicked off ${s.worker} just now.`),
  T(
    "s.going",
    "started",
    ["worker"],
    (s) => `There's ${s.worker} going on this now, separate from our call.`,
  ),
  T(
    "s.got",
    "started",
    ["worker"],
    (s) => `Got ${s.worker} started, so the call stays free while it runs.`,
  ),
  T(
    "s.fired",
    "started",
    ["worker"],
    (s) => `Fired up ${s.worker}; you'll hear about its first file or page.`,
  ),
  T("s.launched", "started", ["worker"], (s) => `Launched ${s.worker} for this.`),
  T(
    "s.count",
    "started",
    ["Running", "worker"],
    (s) => `${s.Running} going now, the newest is ${s.worker}.`,
  ),
  T("s.run", "started", ["worker"], (s) => `Background run started: ${s.worker}.`),
  T("s.spun", "started", ["worker"], (s) => `Spun up ${s.worker}, working apart from this call.`),

  // long-wait: escalating
  T(
    "l.stillon",
    "long-wait",
    ["Mins", "noun"],
    (s) => `${s.Mins} in and ${s.who} is still on ${s.noun}.`,
    { level: 0 },
  ),
  T(
    "l.last",
    "long-wait",
    ["mins", "noun"],
    (s) => `It's been ${s.mins}; the last step I saw was ${s.noun}.`,
    { level: 0 },
  ),
  T(
    "l.longone",
    "long-wait",
    ["mins", "step"],
    (s) => `Long one: ${s.mins} in, ${s.who} is ${s.step}.`,
    { level: 0 },
  ),
  T(
    "l.record",
    "long-wait",
    ["mins", "step"],
    (s) => `For the record, ${s.mins} so far and ${s.who} is ${s.step}.`,
    { level: 0 },
  ),
  T(
    "l.slowpart",
    "long-wait",
    ["Noun", "stepMins"],
    (s) => `So far ${s.stepMins} went into ${s.noun} alone, and that's the slow part.`,
    { level: 1 },
  ),
  T(
    "l.past",
    "long-wait",
    ["mins", "noun", "next"],
    (s) => `Past the ${s.mins} mark now; once ${s.noun} wraps, it's on to ${s.next}.`,
    { level: 1 },
  ),
  T(
    "l.clock",
    "long-wait",
    ["mins", "running"],
    (s) => `Clock check: ${s.mins}, with ${s.running} going.`,
    { level: 1 },
  ),
  T(
    "l.timing",
    "long-wait",
    ["mins", "stepMins", "noun"],
    (s) => `Timing so far: ${s.mins} total, ${s.stepMins} of that on ${s.noun}.`,
    { level: 1 },
  ),
  T(
    "l.chat",
    "long-wait",
    ["mins"],
    (s) =>
      `This is a long run, ${s.mins} so far; if the call ends, the full result goes to the chat.`,
    { level: 2 },
  ),
  T(
    "l.stop",
    "long-wait",
    ["mins", "noun"],
    (s) =>
      `No new step for a while: ${s.who} has been on ${s.noun}, ${s.mins} total; say stop if you want to drop it.`,
    { level: 2 },
  ),
  T(
    "l.grind",
    "long-wait",
    ["mins", "noun"],
    (s) => `Big job: ${s.mins} in, grinding through ${s.noun}.`,
    { level: 2 },
  ),
  T(
    "l.nostep",
    "long-wait",
    ["Running", "mins"],
    (s) => `${s.Running} going for ${s.mins} now, with no step reported yet.`,
    { level: 0 },
  ),
  T(
    "l.total",
    "long-wait",
    ["mins"],
    (s) => `Total time so far is ${s.mins}, and the run hasn't reported a step yet.`,
    { level: 0 },
  ),
  T(
    "l.counting",
    "long-wait",
    ["mins"],
    (s) => `Running time is up to ${s.mins}; the result lands in the chat either way.`,
    { level: 1 },
  ),
  T(
    "l.option",
    "long-wait",
    ["mins"],
    (s) =>
      `At ${s.mins} this is one of the long ones; you can say stop, or keep talking while it runs.`,
    { level: 2 },
  ),

  // handoff (speak budget ran out; the work continues in the background)
  T(
    "h.secsin",
    "handoff",
    ["Secs", "step"],
    (s) => `${s.Secs} in and ${s.who} is ${s.step}; the result is spoken here when it lands.`,
  ),
  T(
    "h.needs",
    "handoff",
    ["secs"],
    (s) =>
      `This needs more than ${s.secs}, so ${s.who} keeps going in the background while we talk.`,
  ),
  T(
    "h.moving",
    "handoff",
    ["step"],
    (s) => `Moving this to the background: ${s.who} is ${s.step}.`,
  ),
  T(
    "h.mode",
    "handoff",
    ["step"],
    (s) => `Background mode: ${s.who} is ${s.step}, and you can keep talking to me.`,
  ),
  T(
    "h.bigger",
    "handoff",
    ["step"],
    (s) => `It's a bigger job than a quick answer, so ${s.who} is ${s.step} in the background.`,
  ),
  T(
    "h.rather",
    "handoff",
    ["noun"],
    (s) =>
      `Rather than keep you on the line, ${s.who} carries on with ${s.noun} in the background.`,
  ),
  T(
    "h.past",
    "handoff",
    ["secs"],
    (s) =>
      `${s.Who} is past ${s.secs} on this, so it runs on its own now; ask me anything meanwhile.`,
  ),
  T(
    "h.letting",
    "handoff",
    ["noun"],
    (s) => `Letting this run in the background, ${s.noun} is first.`,
  ),
  T(
    "h.realwork",
    "handoff",
    ["noun"],
    (s) =>
      `The answer needs real work, starting with ${s.noun}, so it continues in the background.`,
  ),
  T(
    "h.parking",
    "handoff",
    ["secs"],
    (s) =>
      `Parking this in the background after ${s.secs}; the result comes to the chat and to this call.`,
  ),
  T(
    "h.taken",
    "handoff",
    ["step"],
    (s) => `I've let ${s.who} take this one in the background; it's ${s.step}.`,
  ),
  T(
    "h.separate",
    "handoff",
    ["noun"],
    (s) => `That one's running separately now, starting with ${s.noun}.`,
  ),
  T(
    "h.offto",
    "handoff",
    ["noun"],
    (s) => `Off to the background with this; ${s.who} started at ${s.noun}.`,
  ),
  T(
    "h.plain",
    "handoff",
    ["secs"],
    (s) => `After ${s.secs} with no answer yet, ${s.who} carries this in the background.`,
  ),

  // slow tool
  T(
    "t.taking",
    "slow-tool",
    ["Tool", "secs"],
    (s) => `${s.Tool} is taking ${s.secs} so far; the answer follows as soon as it returns.`,
  ),
  T(
    "t.slowpart",
    "slow-tool",
    ["tool", "secs"],
    (s) => `The slow part is ${s.tool}, at ${s.secs}.`,
  ),
  T(
    "t.waiting",
    "slow-tool",
    ["tool", "secs"],
    (s) => `Waiting on ${s.tool}, which is at ${s.secs} now.`,
  ),
  T(
    "t.into",
    "slow-tool",
    ["Secs", "tool"],
    (s) => `${s.Secs} into ${s.tool}; the results come straight after.`,
  ),
  T(
    "t.waitfor",
    "slow-tool",
    ["tool", "secs"],
    (s) => `Waiting for ${s.tool} to answer, ${s.secs} in.`,
  ),
  T(
    "t.thispart",
    "slow-tool",
    ["tool", "secs"],
    (s) => `This part is ${s.tool}, ${s.secs} in so far.`,
  ),
  T(
    "t.after",
    "slow-tool",
    ["tool", "secs"],
    (s) => `Right after ${s.tool} finishes you get the answer; it's at ${s.secs}.`,
  ),
  T(
    "t.notyet",
    "slow-tool",
    ["Tool", "secs"],
    (s) => `${s.Tool} hasn't returned yet, ${s.secs} in.`,
  ),
  T(
    "t.running",
    "slow-tool",
    ["tool", "secs"],
    (s) => `Running ${s.tool} now, and it's past ${s.secs}.`,
  ),
  T(
    "t.pending",
    "slow-tool",
    ["tool", "secs"],
    (s) => `Pending: ${s.tool}, ${s.secs} and counting.`,
  ),
  T(
    "t.step",
    "slow-tool",
    ["step", "secs"],
    (s) => `Still in the middle of ${s.step}, ${s.secs} so far.`,
  ),
  T("t.clock", "slow-tool", ["tool", "secs"], (s) => `Clock on ${s.tool} says ${s.secs}.`),

  // retry
  T(
    "r.again",
    "retry",
    ["attempt", "reason"],
    (s) => `Trying again, attempt ${s.attempt}, because ${s.reason}.`,
  ),
  T(
    "r.first",
    "retry",
    ["reason"],
    (s) => `The first try didn't work, ${s.reason}, so it's going again.`,
  ),
  T(
    "r.pass",
    "retry",
    ["attemptOrd", "reason"],
    (s) => `On the ${s.attemptOrd} pass now; last time ${s.reason}.`,
  ),
  T("r.noun", "retry", ["noun", "reason"], (s) => `Retrying ${s.noun}: ${s.reason}.`),
  T("r.of", "retry", ["attempt", "max"], (s) => `Attempt ${s.attempt} of ${s.max} is running.`),
  T("r.another", "retry", ["reason"], (s) => `Another go at it, since ${s.reason}.`),
  T("r.lead", "retry", ["Reason"], (s) => `${s.Reason} the last time, so it's retrying now.`),
  T(
    "r.round",
    "retry",
    ["attempt", "reason"],
    (s) => `Round ${s.attempt} on this, since last time ${s.reason}.`,
  ),
  T("r.redo", "retry", ["attempt"], (s) => `Redoing it, this is attempt ${s.attempt}.`),

  // recovering
  T(
    "v.lead",
    "recovering",
    ["Reason", "instead"],
    (s) => `${s.Reason}, so ${s.instead} takes over.`,
  ),
  T(
    "v.switch",
    "recovering",
    ["instead", "reason"],
    (s) => `Switching to ${s.instead}, since ${s.reason}.`,
  ),
  T(
    "v.planb",
    "recovering",
    ["instead", "reason"],
    (s) => `Plan B is ${s.instead}, since ${s.reason}.`,
  ),
  T(
    "v.recover",
    "recovering",
    ["Instead", "reason"],
    (s) => `${s.Instead} is taking over now that ${s.reason}.`,
  ),
  T(
    "v.path",
    "recovering",
    ["reason", "instead"],
    (s) => `That path stopped because ${s.reason}, so it's trying ${s.instead}.`,
  ),
  T(
    "v.around",
    "recovering",
    ["reason", "instead"],
    (s) => `Getting around it with ${s.instead}, because ${s.reason}.`,
  ),
  T(
    "v.route",
    "recovering",
    ["instead", "reason"],
    (s) => `Route change: ${s.instead}, because ${s.reason}.`,
  ),
  T("v.new", "recovering", ["instead"], (s) => `New approach: ${s.instead}.`),
  T("v.hit", "recovering", ["reason"], (s) => `Another path is up, because ${s.reason}.`),

  // queued
  T("w.ahead", "queued", ["Running"], (s) => `${s.Running} ahead of this one, then it starts.`),
  T("w.behind", "queued", ["noun"], (s) => `Queued behind ${s.noun}; it starts right after.`),
  T("w.line", "queued", ["eta"], (s) => `Next in line after the current task, about ${s.eta} out.`),
  T("w.second", "queued", ["noun"], (s) => `Lined up second; the task in front is ${s.noun}.`),
  T(
    "w.number",
    "queued",
    ["queuePos"],
    (s) => `Your request is queued, number ${s.queuePos} in line.`,
  ),
  T(
    "w.after",
    "queued",
    ["running"],
    (s) => `This starts as soon as the ${s.running} in front finish.`,
  ),
  T(
    "w.waits",
    "queued",
    ["running"],
    (s) => `In the queue for now, with ${s.running} still going first.`,
  ),
  T("w.turn", "queued", ["Running"], (s) => `${s.Running} to clear, then this one's turn.`),
  T("w.pos", "queued", ["queuePos"], (s) => `Spot ${s.queuePos} in the queue right now.`),

  // waiting on the owner
  T(
    "o.answer",
    "waiting-owner",
    ["question"],
    (s) => `Waiting for your answer on this: ${s.question}`,
  ),
  T("o.paused", "waiting-owner", ["question"], (s) => `Paused for you: ${s.question}`),
  T(
    "o.nothing",
    "waiting-owner",
    ["question"],
    (s) => `Nothing moves until you decide: ${s.question}`,
  ),
  T("o.ball", "waiting-owner", ["question"], (s) => `Ball's in your court: ${s.question}`),

  // blocked
  T("b.hit", "blocked", ["blocker"], (s) => `${s.Who} hit a blocker: ${s.blocker}.`),
  T("b.now", "blocked", ["blocker"], (s) => `Blocked right now: ${s.blocker}.`),
  T("b.snag", "blocked", ["blocker"], (s) => `Snag on the run: ${s.blocker}.`),
  T("b.stuck", "blocked", ["blocker"], (s) => `This is stuck on one thing: ${s.blocker}.`),
  T("b.there", "blocked", ["blocker"], (s) => `There's a blocker, ${s.blocker}.`),
  T("b.problem", "blocked", ["blocker"], (s) => `Problem spotted: ${s.blocker}.`),
  T(
    "b.until",
    "blocked",
    ["blocker"],
    (s) => `It can't continue until this is sorted: ${s.blocker}.`,
  ),

  // need input
  T("q.call", "need-input", ["question"], (s) => `${s.Who} needs your call: ${s.question}`),
  T("q.input", "need-input", ["question"], (s) => `Your input's needed: ${s.question}`),
  T("q.decision", "need-input", ["question"], (s) => `Decision for you: ${s.question}`),
  T("q.from", "need-input", ["question"], (s) => `A question from ${s.who}: ${s.question}`),
  T("q.before", "need-input", ["question"], (s) => `Before it goes further: ${s.question}`),
  T("q.waiting", "need-input", ["question"], (s) => `It's waiting on you: ${s.question}`),
  T("q.confirm", "need-input", ["question"], (s) => `Something to confirm: ${s.question}`),

  // finished
  T("f.done", "finished", ["result"], (s) => `Done: ${s.result}.`),
  T("f.after", "finished", ["mins", "result"], (s) => `Finished after ${s.mins}: ${s.result}.`),
  T("f.wrapped", "finished", ["result"], (s) => `That's wrapped up. ${s.result}.`),
  T("f.in", "finished", ["result"], (s) => `Result's in: ${s.result}.`),
  T("f.allset", "finished", ["resultLc"], (s) => `All set, ${s.resultLc}.`),
  T("f.who", "finished", ["result"], (s) => `${s.Who} finished. ${s.result}.`),
  T("f.landed", "finished", ["result"], (s) => `Here's how it landed: ${s.result}.`),
  T("f.completed", "finished", ["result"], (s) => `Completed: ${s.result}.`),
  T("f.through", "finished", ["result"], (s) => `It came through: ${s.result}.`),
  T("f.mins", "finished", ["mins", "result"], (s) => `Wrapped in ${s.mins}: ${s.result}.`),
  T(
    "f.nores",
    "finished",
    ["mins"],
    (s) => `${s.Who} finished after ${s.mins}; the full write-up is in the chat.`,
  ),
  T(
    "f.nores2",
    "finished",
    ["mins"],
    (s) => `Finished in ${s.mins}, and the details are in the chat.`,
  ),

  // failed
  T("x.run", "failed", ["reason"], (s) => `That run failed: ${s.reason}.`),
  T("x.through", "failed", ["reason"], (s) => `It didn't go through: ${s.reason}.`),
  T(
    "x.after",
    "failed",
    ["mins", "reason"],
    (s) => `${s.Who} failed after ${s.mins}: ${s.reason}.`,
  ),
  T("x.luck", "failed", ["reason"], (s) => `No luck this time, ${s.reason}.`),
  T("x.failure", "failed", ["reason"], (s) => `Failure on the run: ${s.reason}.`),
  T("x.broke", "failed", ["reason"], (s) => `It broke on one point: ${s.reason}.`),
  T("x.problem", "failed", ["reason"], (s) => `The run stopped with a problem, ${s.reason}.`),
  T(
    "x.nores",
    "failed",
    ["mins"],
    (s) => `${s.Who} stopped with an error after ${s.mins}; the details are in the chat.`,
  ),
];

const TONED: Template[] = [
  // formal (Butler)
  T("fo.p1", P, ["step"], (s) => `If I may, ${s.who} is presently ${s.step}.`, {
    tones: ["formal"],
  }),
  T("fo.p2", P, ["noun"], (s) => `Permit me to report that ${s.noun} is now in hand.`, {
    tones: ["formal"],
  }),
  T(
    "fo.p3",
    P,
    ["step", "next"],
    (s) => `Presently, ${s.who} is ${s.step}, with ${s.next} to follow.`,
    { tones: ["formal"] },
  ),
  T(
    "fo.p4",
    P,
    ["mins", "step"],
    (s) => `For your information, the clock stands at ${s.mins} and ${s.who} is ${s.step}.`,
    { tones: ["formal"] },
  ),
  T("fo.p5", P, ["noun"], (s) => `I am pleased to report that ${s.who} has reached ${s.noun}.`, {
    tones: ["formal"],
  }),
  T("fo.p6", P, ["step"], (s) => `The matter proceeds: ${s.who} is ${s.step}.`, {
    tones: ["formal"],
  }),
  T("fo.n1", P, ["note"], (s) => `${s.Who} reports, if I may relay it: ${s.note}.`, {
    tones: ["formal"],
  }),
  T(
    "fo.h1",
    "handoff",
    ["noun"],
    (s) => `With your leave, ${s.who} shall continue with ${s.noun} in the background.`,
    { tones: ["formal"] },
  ),
  T(
    "fo.h2",
    "handoff",
    ["secs"],
    (s) => `As ${s.secs} have passed without an answer, the work will continue in the background.`,
    { tones: ["formal"] },
  ),
  T(
    "fo.l1",
    "long-wait",
    ["mins", "noun"],
    (s) => `It is taking its time: ${s.mins} so far, presently on ${s.noun}.`,
    { tones: ["formal"] },
  ),
  T(
    "fo.l2",
    "long-wait",
    ["mins"],
    (s) =>
      `I should mention that ${s.mins} have now elapsed; the result will be delivered to the chat regardless.`,
    { tones: ["formal"], level: 1 },
  ),
  T("fo.f1", "finished", ["result"], (s) => `It is done. ${s.result}.`, { tones: ["formal"] }),
  T("fo.x1", "failed", ["reason"], (s) => `Regrettably, it failed: ${s.reason}.`, {
    tones: ["formal"],
  }),
  T(
    "fo.t1",
    "slow-tool",
    ["Tool", "secs"],
    (s) => `${s.Tool} is being rather slow, at ${s.secs} now.`,
    { tones: ["formal"] },
  ),
  T(
    "fo.r1",
    "retry",
    ["reason"],
    (s) => `A second attempt is underway; on the first, ${s.reason}.`,
    { tones: ["formal"] },
  ),
  T(
    "fo.v1",
    "recovering",
    ["instead", "reason"],
    (s) => `I have taken the liberty of switching to ${s.instead}, as ${s.reason}.`,
    { tones: ["formal"] },
  ),

  // street
  T("st.p1", P, ["noun"], (s) => `Aight, ${s.who} on ${s.noun} now.`, { tones: ["street"] }),
  T("st.p2", P, ["step"], (s) => `Yo, ${s.who} is ${s.step} right now.`, { tones: ["street"] }),
  T("st.p3", P, ["noun"], (s) => `Bet, ${s.noun} is going down.`, { tones: ["street"] }),
  T("st.p4", P, ["mins", "step"], (s) => `Real talk, ${s.mins} in and ${s.who} is ${s.step}.`, {
    tones: ["street"],
  }),
  T("st.p5", P, ["noun"], (s) => `Check it, ${s.who} moved on to ${s.noun}.`, {
    tones: ["street"],
  }),
  T("st.n1", P, ["note"], (s) => `Word is, ${s.note}.`, { tones: ["street"] }),
  T(
    "st.h1",
    "handoff",
    ["step"],
    (s) => `This a bigger one, so ${s.who} is ${s.step} in the background; keep talking to me.`,
    { tones: ["street"] },
  ),
  T("st.l1", "long-wait", ["mins", "noun"], (s) => `Man, ${s.mins} deep and still on ${s.noun}.`, {
    tones: ["street"],
  }),
  T("st.f1", "finished", ["result"], (s) => `We good: ${s.result}.`, { tones: ["street"] }),
  T("st.x1", "failed", ["reason"], (s) => `Nah, that ain't go through: ${s.reason}.`, {
    tones: ["street"],
  }),
  T("st.t1", "slow-tool", ["Tool", "secs"], (s) => `${s.Tool} dragging, ${s.secs} and counting.`, {
    tones: ["street"],
  }),
  T("st.r1", "retry", ["reason"], (s) => `Running it back, 'cause ${s.reason}.`, {
    tones: ["street"],
  }),

  // funny (Sidekick)
  T("fu.p1", P, ["step"], (s) => `Sidekick report: ${s.who} is ${s.step}.`, { tones: ["funny"] }),
  T("fu.p2", P, ["noun"], (s) => `Plot twist, ${s.who} moved on to ${s.noun}.`, {
    tones: ["funny"],
  }),
  T("fu.p3", P, ["noun"], (s) => `Breaking news from the run: ${s.noun} is happening.`, {
    tones: ["funny"],
  }),
  T("fu.p4", P, ["step"], (s) => `In today's episode, ${s.who} is ${s.step}.`, {
    tones: ["funny"],
  }),
  T("fu.p5", P, ["mins", "step"], (s) => `Fun fact: ${s.mins} in and ${s.who} is ${s.step}.`, {
    tones: ["funny"],
  }),
  T("fu.n1", P, ["note"], (s) => `Dispatch from the trenches: ${s.note}.`, { tones: ["funny"] }),
  T(
    "fu.h1",
    "handoff",
    ["step"],
    (s) => `This one's a marathon, not a sprint: ${s.who} is ${s.step} in the background.`,
    { tones: ["funny"] },
  ),
  T(
    "fu.l1",
    "long-wait",
    ["mins", "noun"],
    (s) => `Epic saga, chapter ${s.mins}: currently on ${s.noun}.`,
    { tones: ["funny"] },
  ),
  T("fu.f1", "finished", ["result"], (s) => `Ta-da: ${s.result}.`, { tones: ["funny"] }),
  T("fu.x1", "failed", ["reason"], (s) => `Well, that went sideways: ${s.reason}.`, {
    tones: ["funny"],
  }),
  T(
    "fu.t1",
    "slow-tool",
    ["Tool", "secs"],
    (s) => `${s.Tool} is taking the scenic route, ${s.secs} so far.`,
    { tones: ["funny"] },
  ),

  // dry
  T("dr.p1", P, ["step"], (s) => `In thrilling developments, ${s.who} is ${s.step}.`, {
    tones: ["dry"],
  }),
  T("dr.p2", P, ["noun"], (s) => `Riveting stuff: ${s.noun}.`, { tones: ["dry"] }),
  T(
    "dr.l1",
    "long-wait",
    ["Mins", "noun"],
    (s) => `${s.Mins} in, and the suspense around ${s.noun} is unbearable.`,
    { tones: ["dry"] },
  ),
  T(
    "dr.h1",
    "handoff",
    ["noun"],
    (s) => `This will take a while, so ${s.who} carries on with ${s.noun} without us.`,
    { tones: ["dry"] },
  ),
  T("dr.f1", "finished", ["result"], (s) => `Against all odds, it's done: ${s.result}.`, {
    tones: ["dry"],
  }),

  // hype
  T("hy.p1", P, ["step"], (s) => `Let's go, ${s.who} is ${s.step}!`, { tones: ["hype"] }),
  T("hy.p2", P, ["noun"], (s) => `We're rolling: ${s.noun} is underway.`, { tones: ["hype"] }),
  T(
    "hy.h1",
    "handoff",
    ["step"],
    (s) => `Big one, ${s.who} is ${s.step} in the background and it's moving.`,
    { tones: ["hype"] },
  ),
  T("hy.f1", "finished", ["result"], (s) => `Boom, done: ${s.result}.`, { tones: ["hype"] }),

  // warm
  T("wa.p1", P, ["step"], (s) => `Just so you know, ${s.who} is ${s.step}.`, { tones: ["warm"] }),
  T("wa.p2", P, ["noun"], (s) => `Nice and steady, ${s.noun} is happening now.`, {
    tones: ["warm"],
  }),
  T(
    "wa.h1",
    "handoff",
    ["step"],
    (s) => `No need to wait on the line, ${s.who} is ${s.step} in the background.`,
    { tones: ["warm"] },
  ),
  T("wa.f1", "finished", ["result"], (s) => `Good news, it's done: ${s.result}.`, {
    tones: ["warm"],
  }),

  // calm (Operator)
  T("ca.p1", P, ["noun"], (s) => `Copy, ${s.noun} in progress.`, { tones: ["calm"] }),
  T("ca.p2", P, ["step", "mins"], (s) => `Steady state, ${s.mins}: ${s.step}.`, {
    tones: ["calm"],
  }),
  T("ca.h1", "handoff", ["noun"], (s) => `Background run active: ${s.noun}.`, { tones: ["calm"] }),
  T("ca.f1", "finished", ["result"], (s) => `Complete: ${s.result}.`, { tones: ["calm"] }),

  // exec
  T("ex.p1", P, ["step"], (s) => `Bottom line, ${s.who} is ${s.step}.`, { tones: ["exec"] }),
  T("ex.p2", P, ["noun", "next"], (s) => `Short read: ${s.noun}, then ${s.next}.`, {
    tones: ["exec"],
  }),
  T(
    "ex.h1",
    "handoff",
    ["secs", "noun"],
    (s) => `Moved to background at ${s.secs}; ${s.noun} first.`,
    { tones: ["exec"] },
  ),
  T("ex.l1", "long-wait", ["mins", "noun"], (s) => `Time check: ${s.mins} in, on ${s.noun}.`, {
    tones: ["exec"],
  }),
  T("ex.f1", "finished", ["result"], (s) => `Outcome: ${s.result}.`, { tones: ["exec"] }),
];
/* eslint-enable @typescript-eslint/no-non-null-assertion */

/** Every template (tests, diagnostics). */
export const UPDATE_TEMPLATES: ReadonlyArray<Template> = [...TONED, ...SHARED];

// ── tone polish ───────────────────────────────────────────────────────────────

function polishForTone(text: string, tone: VoicePersonaTone): string {
  if (tone === "formal") {
    return text
      .replace(/\bit's\b/gi, (m) => (m[0] === "I" ? "It is" : "it is"))
      .replace(/\bisn't\b/g, "is not")
      .replace(/\bcan't\b/g, "cannot")
      .replace(/\bhasn't\b/g, "has not")
      .replace(/\bthat's\b/g, "that is");
  }
  if (tone === "street")
    return text.replace(/\bgoing to\b/g, "gonna").replace(/\bbecause\b/g, "'cause");
  return text;
}

function cap(s: string | null | undefined): string | null {
  if (!s) return null;
  return s[0].toUpperCase() + s.slice(1);
}

function lc(s: string | null | undefined): string | null {
  if (!s) return null;
  // Keep acronyms / proper nouns ("API", "Claude") as they are.
  return /^[A-Z][a-z]/.test(s) && !/^(?:I|Claude|Codex|Telegram|GitHub)\b/.test(s)
    ? s[0].toLowerCase() + s.slice(1)
    : s;
}

function slotsFor(f: UpdateFacts): Slots {
  const who =
    f.who?.trim() || (f.worker ? WORKER_NAME[f.worker].replace(/^a /, "the ") : "the agent");
  const act = f.activity && f.activity !== "working" ? f.activity : undefined;
  const target = scrubFact(f.target, 6);
  const step = act ? STEP_GERUND[act](target) : null;
  const noun = act ? STEP_NOUN[act](target) : null;
  const mins = spokenDuration(f.elapsedMs);
  const stepMins = spokenDuration(f.stepElapsedMs);
  const note = scrubFact(f.note, 18) ?? null;
  const result = scrubFact(f.result, 40) ?? null;
  const reason =
    lc(
      scrubFact(
        f.reason ?? (f.situation === "failed" ? f.result : undefined),
        f.situation === "failed" ? 45 : 18,
      ),
    ) ?? null;
  const running =
    f.running && f.running > 0
      ? `${spellNumber(f.running)} ${f.running === 1 ? "run" : "runs"}`
      : null;
  const worker = f.worker ? WORKER_NAME[f.worker] : f.who ? f.who : null;
  const tool = spokenTool(f.tool);
  const question = f.question ? f.question.trim().replace(/\s+/g, " ") : null;
  return {
    who,
    Who: cap(who)!,
    step,
    Step: cap(step),
    noun,
    Noun: cap(noun),
    next: f.next ? (scrubFact(f.next, 8) ?? null) : act ? (NEXT_STEP[act] ?? null) : null,
    mins,
    Mins: cap(mins),
    secs: mins,
    Secs: cap(mins),
    stepMins,
    eta:
      f.etaMin && f.etaMin > 0
        ? f.etaMin === 1
          ? "a minute"
          : `${spellNumber(f.etaMin)} minutes`
        : null,
    note: lc(note),
    Note: cap(note),
    result: cap(result),
    resultLc: lc(result),
    reason,
    Reason: cap(reason),
    instead: lc(scrubFact(f.instead, 10)) ?? null,
    Instead: cap(scrubFact(f.instead, 10)),
    blocker: lc(scrubFact(f.blocker, 20)) ?? null,
    question: question ? (/[?.!]$/.test(question) ? question : `${question}?`) : null,
    worker,
    Worker: cap(worker),
    tool,
    Tool: cap(tool),
    running,
    Running: cap(running),
    attempt: f.attempt && f.attempt > 0 ? spellNumber(f.attempt) : null,
    attemptOrd:
      f.attempt && f.attempt > 1 && f.attempt < ORDINAL.length ? ORDINAL[f.attempt] : null,
    max: f.maxAttempts && f.maxAttempts > 0 ? spellNumber(f.maxAttempts) : null,
    queuePos: f.queuePos && f.queuePos > 0 ? spellNumber(f.queuePos) : null,
  };
}

function tidy(text: string): string {
  const t = text
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/([.!?])\.+$/, "$1")
    .replace(/\.\s*\./g, ".")
    .replace(/:\s*\./g, ".")
    .trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

// ── composer ─────────────────────────────────────────────────────────────────

/** Situations spoken whatever the gap (the caller must hear them). */
const URGENT = new Set<UpdateSituation>([
  "blocked",
  "need-input",
  "waiting-owner",
  "finished",
  "failed",
  "handoff",
  "queued",
]);

/** The fact a line of each situation should carry when it is known. */
const KEY_FACT: Partial<Record<UpdateSituation, Need[]>> = {
  retry: ["reason", "Reason"],
  recovering: ["reason", "Reason"],
  failed: ["reason", "Reason"],
  handoff: ["step", "Step", "noun"],
  "slow-tool": ["tool", "Tool"],
};

/** Long-wait milestones (minutes). Each one escalates the detail level. */
const LONG_WAIT_MILESTONES = [2, 4, 7, 10, 15, 20, 30, 45, 60, 90, 120, 180];

export type ComposerOptions = {
  /** Minimum gap between interim updates (urgent ones excepted). Default 45 s. */
  minGapMs?: number;
  /** Spoken updates remembered for the near-duplicate check. Default 20. */
  memory?: number;
  /** Token overlap at or above which a line counts as a near-duplicate. Default 0.5. */
  maxOverlap?: number;
  now?: () => number;
};

export type ComposeContext = {
  persona?: UpdatePersona;
  /** What the caller asked for (never spoken back). */
  request?: string;
  /** Stream key for "nothing new" (one per task). Default "call". */
  stream?: string;
  /** Ignore the gap (still unique, still concrete). */
  ignoreGap?: boolean;
};

/**
 * One per call: remembers what the call heard (templates, openers, texts) so
 * nothing repeats, and when the last interim update was spoken.
 */
export class VoiceUpdateComposer {
  minGapMs: number;
  private readonly memory: number;
  private readonly maxOverlap: number;
  private readonly now: () => number;
  private readonly usedTemplates = new Set<string>();
  private readonly openers = new Set<string>();
  private readonly heard: string[] = [];
  private readonly heardNorm = new Set<string>();
  private readonly lastFingerprint = new Map<string, string>();
  private readonly milestone = new Map<string, number>();
  private lastInterimAt = Number.NEGATIVE_INFINITY;
  private seq = 0;

  constructor(opts: ComposerOptions = {}) {
    this.minGapMs = opts.minGapMs ?? 45_000;
    this.memory = opts.memory ?? 20;
    this.maxOverlap = opts.maxOverlap ?? 0.5;
    this.now = opts.now ?? Date.now;
  }

  /** Lines this call heard, newest last (bounded). */
  recent(): string[] {
    return [...this.heard];
  }

  /** Something else was said on the call (the agent's reply): never echo it as an update. */
  noteSpoken(text: string): void {
    const t = text.trim();
    if (!t) return;
    this.remember(t);
  }

  private remember(text: string) {
    this.heard.push(text);
    this.heardNorm.add(normalizeUpdate(text));
    while (this.heard.length > this.memory) this.heard.shift();
  }

  private fingerprint(f: UpdateFacts): string {
    return [
      f.situation === "long-wait" ? "progress" : f.situation,
      f.activity ?? "",
      f.target ?? "",
      normalizeUpdate(f.note ?? ""),
      f.blocker ?? "",
      f.question ?? "",
      f.result ? normalizeUpdate(f.result).slice(0, 80) : "",
      f.reason ?? "",
      f.instead ?? "",
      f.attempt ?? "",
      f.tool ?? "",
      f.running ?? "",
    ].join("|");
  }

  /**
   * The first of `lines` this call has not heard (same text, same opener or a
   * near-copy), recorded as heard; "" when every one was used. For the few
   * places that must say *something* even without a concrete fact (a hand-off
   * right at the start of a turn): each line is spoken at most once per call.
   */
  pickFresh(lines: readonly string[]): string {
    for (const raw of lines) {
      const text = tidy(raw);
      if (containsBannedPhrase(text)) continue;
      if (this.heardNorm.has(normalizeUpdate(text))) continue;
      if (this.openers.has(openingWords(text, OPENER_WORDS))) continue;
      if (this.heard.some((h) => tokenOverlap(h, text) >= this.maxOverlap)) continue;
      this.openers.add(openingWords(text, OPENER_WORDS));
      this.remember(text);
      return text;
    }
    return "";
  }

  /**
   * True when `text` repeats (same words) or nearly repeats (token overlap at
   * or above the limit) a line this call already heard. Used by the brain
   * post-filter for status-like sentences.
   */
  alreadyHeard(text: string, nearCopy = false): boolean {
    const norm = normalizeUpdate(text);
    if (!norm) return false;
    if (this.heardNorm.has(norm)) return true;
    return nearCopy && this.heard.some((h) => tokenOverlap(h, text) >= this.maxOverlap);
  }

  /** Why a rendered line may not be spoken (null = fine). */
  rejectReason(text: string, facts: UpdateFacts, ctx: ComposeContext): string | null {
    if (containsBannedPhrase(text)) return "banned";
    if (!hasConcreteDetail(text, facts)) return "not-concrete";
    if (echoesRequest(text, ctx.request)) return "parrot";
    const norm = normalizeUpdate(text);
    if (this.heardNorm.has(norm)) return "repeat";
    if (this.openers.has(openingWords(text, OPENER_WORDS))) return "opener";
    if (this.heard.some((h) => tokenOverlap(h, text) >= this.maxOverlap)) return "near-duplicate";
    const avoid = ctx.persona?.avoid ?? [];
    const lower = text.toLowerCase();
    if (avoid.some((a) => a.trim() && lower.includes(a.trim().toLowerCase())))
      return "persona-avoid";
    if (/[\p{Extended_Pictographic}*_`#]/u.test(text)) return "not-plain";
    return null;
  }

  /**
   * Compose the next spoken update from facts, or say why it is skipped.
   * A composed update is recorded as heard.
   */
  compose(facts: UpdateFacts, ctx: ComposeContext = {}): ComposedUpdate | SkippedUpdate {
    const t = this.now();
    const urgent = URGENT.has(facts.situation);
    if (!urgent && !ctx.ignoreGap && t - this.lastInterimAt < this.minGapMs)
      return { skip: "too-soon" };
    const stream = ctx.stream ?? "call";

    // A note that just repeats the request is no news.
    const f: UpdateFacts = { ...facts };
    if (f.note && (echoesRequest(f.note, ctx.request) || !scrubFact(f.note))) f.note = undefined;

    // Nothing new since this stream's last update: silence (long waits escalate on milestones).
    const fp = this.fingerprint(f);
    let level = 0;
    if (f.situation === "long-wait") {
      const mins = (f.elapsedMs ?? 0) / 60_000;
      const reached = LONG_WAIT_MILESTONES.filter((m) => mins >= m).length;
      const prev = this.milestone.get(stream) ?? 0;
      if (reached === 0 || reached <= prev) return { skip: "not-yet-milestone" };
      level = Math.min(2, reached - 1);
    } else if (!urgent && this.lastFingerprint.get(stream) === fp) {
      return { skip: "nothing-new" };
    }

    const s = slotsFor(f);
    const tone = ctx.persona?.tone ?? "neutral";
    const priv = ctx.persona?.privateOnly === true;
    const fits = (tp: Template) =>
      tp.sit.includes(f.situation) &&
      (!tp.tones || tp.tones.includes(tone)) &&
      (!tp.privateOnly || priv) &&
      tp.needs.every((n) => s[n]);
    const toned = TONED.filter(fits);
    let shared = SHARED.filter(fits);
    if (f.situation === "progress" && s.note) {
      // The run's own words first: they are the freshest facts.
      shared = [
        ...shared.filter((x) => x.id.startsWith("n.")),
        ...shared.filter((x) => !x.id.startsWith("n.")),
      ];
    }
    if (f.situation === "long-wait") {
      const byLevel = (x: Template) => Math.abs((x.level ?? 0) - level);
      shared = [...shared].sort((a, b) => byLevel(a) - byLevel(b));
    }
    if (!toned.length && !shared.length) {
      return { skip: "nothing-concrete" };
    }
    const n = this.seq++;
    const rotate = <X>(arr: X[], by: number) => {
      if (arr.length < 2) return arr;
      const off = ((by % arr.length) + arr.length) % arr.length;
      return [...arr.slice(off), ...arr.slice(0, off)];
    };
    // Persona lines first (the character shows), then the shared bank, each
    // rotated so consecutive updates start from different shapes.
    const order = [
      ...rotate(
        toned.filter((x) => !this.usedTemplates.has(x.id)),
        n,
      ),
      ...(f.situation === "long-wait" ? shared : rotate(shared, n * 7)).filter(
        (x) => !this.usedTemplates.has(x.id),
      ),
    ];
    // Lines that carry the situation's key fact go first (a retry says why).
    const key = KEY_FACT[f.situation];
    const prioritized = key
      ? [
          ...order.filter((x) => x.needs.some((nd) => key.includes(nd))),
          ...order.filter((x) => !x.needs.some((nd) => key.includes(nd))),
        ]
      : order;
    let anyConcrete = false;
    for (const tp of prioritized) {
      const text = tidy(polishForTone(tp.r(s), tone));
      const why = this.rejectReason(text, f, ctx);
      if (why !== "not-concrete") anyConcrete = true;
      if (why) continue;
      return this.accept(text, tp.id, f, stream, urgent);
    }
    // Results and questions must be heard even when the bank is spent.
    if (f.situation === "finished" || f.situation === "failed" || f.situation === "need-input") {
      const fallback = this.finalFallback(f, s, ctx);
      if (fallback) return this.accept(fallback, `${f.situation}.fallback.${n}`, f, stream, urgent);
    }
    return { skip: anyConcrete ? "no-fresh-wording" : "nothing-concrete" };
  }

  private finalFallback(f: UpdateFacts, s: Slots, ctx: ComposeContext): string | null {
    const body =
      f.situation === "need-input"
        ? s.question
        : f.situation === "failed"
          ? (s.Reason ?? s.result)
          : s.result;
    if (!body) return null;
    const leads =
      f.situation === "failed"
        ? ["Failed", "The error", "What went wrong", "Error report", "The failure", "Problem"]
        : f.situation === "need-input"
          ? ["Your answer needed", "Question", "Decide this", "For you"]
          : ["Outcome", "Final result", "End result", "The answer", "Bottom of it", "Summary"];
    for (const lead of leads) {
      const text = tidy(`${lead}: ${body}`);
      if (containsBannedPhrase(text) || this.openers.has(openingWords(text, OPENER_WORDS)))
        continue;
      if (this.heardNorm.has(normalizeUpdate(text)) || echoesRequest(text, ctx.request)) continue;
      return text;
    }
    return tidy(`${leads[0]} ${this.seq}: ${body}`);
  }

  private accept(
    text: string,
    templateId: string,
    f: UpdateFacts,
    stream: string,
    urgent: boolean,
  ): ComposedUpdate {
    this.usedTemplates.add(templateId);
    this.openers.add(openingWords(text, OPENER_WORDS));
    this.remember(text);
    this.lastFingerprint.set(stream, this.fingerprint(f));
    if (f.situation === "long-wait") {
      const mins = (f.elapsedMs ?? 0) / 60_000;
      this.milestone.set(stream, LONG_WAIT_MILESTONES.filter((m) => mins >= m).length);
    }
    if (!urgent) this.lastInterimAt = this.now();
    return { text, templateId };
  }
}

export function isComposed(u: ComposedUpdate | SkippedUpdate): u is ComposedUpdate {
  return "text" in u;
}

// ── per-call registry (every producer of a call shares one memory) ────────────

const MAX_CALLS = 300;
const composers = new Map<string, VoiceUpdateComposer>();

/** The call's composer (created on first use). */
export function callComposer(callKey: string, opts?: ComposerOptions): VoiceUpdateComposer {
  let c = composers.get(callKey);
  if (!c) {
    c = new VoiceUpdateComposer(opts);
    composers.set(callKey, c);
    if (composers.size > MAX_CALLS) composers.delete(composers.keys().next().value!);
  }
  return c;
}

export function dropCallComposer(callKey: string): void {
  composers.delete(callKey);
}

export function resetCallComposersForTests(): void {
  composers.clear();
}

/** Compose on the call's composer; "" when nothing should be said. */
export function composeForCall(
  callKey: string,
  facts: UpdateFacts,
  ctx: ComposeContext = {},
): string {
  const u = callComposer(callKey).compose(facts, ctx);
  return isComposed(u) ? u.text : "";
}

// ── brain post-filter (what the model itself says, before TTS) ────────────────

/** A sentence about the wait itself, not about the work. */
const STATUS_LIKE =
  /\b(?:longer|working|update|progress|still|wait(?:ing)?|minute|moment|second|soon|shortly|done|finish(?:ed|ing)?|running)\b/i;

/**
 * Leading words that may start a hold line ("Alright, this one needs a bit
 * longer", "Sorry, ...", "Quick update ..."). Only a reply that STARTS like
 * this is held to its first sentence end before it is spoken; any other
 * reply streams with no added latency.
 */
export const FILLER_LEAD =
  /^(?:(?:alright|all right|okay|ok|so|yeah|right|got it|cool|bet|aight)[,.!]?\s+)?(?:quick|sorry|apolog\w*|hang|hold|one (?:moment|sec)|just a|give me|bear|still|almost|nearly|this (?:one|is going|needs|might|will|may|could|should|task|job)|it(?:'s| is) (?:going|taking)|that(?:'s| is) (?:going|taking)|working|keep(?:ing)? you|stay tuned|please wait|any (?:second|minute)|won'?t be|in a bit)\b/i;

function stripFillerClauses(sentence: string): string {
  const end = /[.!?…]+["')\]]*\s*$/.exec(sentence)?.[0]?.trim() ?? ".";
  const body = sentence.replace(/[.!?…]+["')\]]*\s*$/, "");
  const kept = body
    .split(/\s*(?:[,;:—–]|\s-\s)\s*/)
    .map((c) => c.trim())
    .filter((c) => c && !containsBannedPhrase(c))
    // a lone interjection / connective left over from a filler line is no content
    .filter(
      (c) =>
        !/^(?:alright|all right|okay|ok|so|and|but|yeah|right|cool|bet|aight|well|now|then)$/i.test(
          c,
        ),
    );
  if (!kept.length) return "";
  let out = kept.join(", ").replace(/^(?:so|and|but)\s+/i, "");
  out = out.charAt(0).toUpperCase() + out.slice(1);
  return `${out}${end}`;
}

/**
 * The brain's own sentence as it may be spoken ("" = drop it):
 *  - stock filler (BANNED_UPDATE_PHRASES) is cut out clause by clause; what is
 *    left is spoken only when it still carries a concrete detail;
 *  - a status-like sentence this call already heard (same words, or a near
 *    copy) is dropped: silence beats a repeat.
 * Everything else passes untouched. Pure string work, no model call.
 */
export function filterSpokenSentence(sentence: string, composer?: VoiceUpdateComposer): string {
  const lead = /^\s*/.exec(sentence)?.[0] ?? "";
  const s = sentence.trim();
  if (!s) return sentence;
  let out = s;
  if (containsBannedPhrase(s)) {
    out = stripFillerClauses(s);
    if (!out || containsBannedPhrase(out) || !hasConcreteDetail(out)) return "";
  }
  if (composer) {
    const n = contentWords(out).length;
    const statusLike = STATUS_LIKE.test(out) && n >= 3 && n <= 14;
    if (n >= 3 && composer.alreadyHeard(out, statusLike)) return "";
    if (statusLike) composer.noteSpoken(out);
  }
  return `${lead}${out}`;
}
