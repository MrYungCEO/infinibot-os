/**
 * Voice desktop intents — a deterministic parser for the simple window
 * commands people actually say on a call:
 *
 *   "open Google Calendar in Chrome"            launch (site in a browser)
 *   "open Chrome on screen 2"                   launch + place
 *   "move it to screen 2" / "…to the ASUS"      move (canonical screen map)
 *   "move Chrome to the left"                   move to the neighbouring screen
 *   "snap it to the right half"                 move + half
 *   "focus / switch to / bring up Slack"        focus
 *   "maximize it" / "make it full screen"       maximize / fullscreen
 *   "minimize that", "close Chrome"             minimize / close
 *   "highlight / point at the calendar"         highlight (orb ring)
 *
 * Up to three simple steps joined by "and" / "then" parse as a sequence.
 * Anything else returns null — the caller falls back to the voice brain's tiny
 * desktop schema, then to delegation. The parser never decides WHICH window
 * or screen: it returns phrases; resolve.ts does that against live state.
 */

export type DesktopAction =
  | "launch"
  | "focus"
  | "move"
  | "maximize"
  | "fullscreen"
  | "minimize"
  | "close"
  | "highlight";

export const DESKTOP_ACTIONS: readonly DesktopAction[] = [
  "launch",
  "focus",
  "move",
  "maximize",
  "fullscreen",
  "minimize",
  "close",
  "highlight",
];

export type TargetPhrase = { kind: "it" } | { kind: "named"; phrase: string };

export interface DesktopStep {
  action: DesktopAction;
  /** Window the action is about (not for launch). */
  target?: TargetPhrase;
  /** launch: app / site / URL phrase. */
  app?: string;
  /** launch: "in Chrome". */
  browser?: string;
  /** Screen phrase ("screen 2", "the ASUS", "main"). */
  screen?: string;
  /** move: neighbouring screen ("to the left"). */
  direction?: "left" | "right";
  /** move: half of the screen. */
  half?: "left-half" | "right-half";
  /** focus-or-launch ("pull up Slack"). */
  orLaunch?: boolean;
}

export interface ParsedDesktopCommand {
  steps: DesktopStep[];
  /** The normalised utterance (debug / logs). */
  text: string;
}

const FILLER =
  /^(?:(?:hey|ok|okay|yo|so|um+|uh+|alright|all right)[\s,]+)*(?:(?:infini|infinibot|jarvis|bot)[\s,]+)?(?:(?:can|could|would|will) you\s+|please\s+|i want you to\s+|i need you to\s+|go ahead and\s+|just\s+|quickly\s+|now\s+)*/i;
const TAIL = /(?:\s+(?:for me|please|real quick|right now|now|thanks|thank you|quickly|again))+$/i;

const IT =
  /^(?:it|that|this|that one|this one|that window|this window|the window|the same window|that app|this app|that tab|this tab)$/;
const BROWSERS = "chrome|google chrome|firefox|brave|edge|the browser|my browser|a browser|browser";
const SCREEN_WORD = /\b(?:screen|monitor|display)s?\b/;

/** Lower-case, drop politeness and trailing punctuation. */
export function normaliseUtterance(raw: string): string {
  let t = String(raw ?? "")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?,;:]+$/g, "")
    .toLowerCase();
  t = t.replace(FILLER, "").replace(TAIL, "").trim();
  return t.replace(/^(?:and|then|also)\s+/, "");
}

function target(phrase: string): TargetPhrase | null {
  const p = phrase
    .trim()
    .replace(/^(?:the|my)\s+/, "")
    .replace(/\s+(?:window|app|application|tab)$/, "")
    .trim();
  if (!p) return null;
  if (IT.test(phrase.trim()) || IT.test(p)) return { kind: "it" };
  if (p.split(" ").length > 5) return null;
  return { kind: "named", phrase: p };
}

/** "screen 2" / "the second monitor" / "the asus" / "main screen" (screen phrase test). */
export type ScreenPhraseTest = (phrase: string) => boolean;

const VENDOR_WORD =
  /^(?:the\s+)?(?:(?:big|bigger|large|small|smaller|little)\s+)?(?:asus|lg|aoc|dell|samsung|benq|acer|hp|lenovo|msi|gigabyte|viewsonic|philips|apple)(?:\s+(?:one|screen|monitor|display))?$/;
const defaultScreenTest: ScreenPhraseTest = (p) =>
  SCREEN_WORD.test(p) ||
  /^(?:the\s+)?(?:main|primary)$/.test(p.trim()) ||
  VENDOR_WORD.test(p.trim());

function parseDestination(
  dest: string,
  isScreen: ScreenPhraseTest,
): Pick<DesktopStep, "screen" | "direction" | "half"> | null {
  const d = dest.trim().replace(/^(?:the|my)\s+/, "");
  // A destination is a short phrase: "screen 2", "the big LG", never a clause.
  if (/,|\band\b|\bthen\b/.test(d) || d.split(" ").length > 5) return null;
  const half = /^(left|right)(?:\s+(?:half|side))(?:\s+of\s+(?:the\s+)?(.+))?$/.exec(d);
  if (half) {
    return {
      half: half[1] === "left" ? "left-half" : "right-half",
      ...(half[2] ? { screen: half[2] } : {}),
    };
  }
  const dir = /^(?:(?:next|other)\s+)?(left|right)(?:\s+one)?$/.exec(d);
  if (dir) return { direction: dir[1] as "left" | "right" };
  if (/^(?:next|other)(?:\s+(?:screen|monitor|display))?$/.test(d)) return { direction: "right" };
  if (isScreen(d) || isScreen(dest.trim())) return { screen: d };
  return null;
}

type StepParser = (t: string, isScreen: ScreenPhraseTest) => DesktopStep | null;

const LAUNCH_VERBS =
  "open(?:\\s+up)?|launch|start(?:\\s+up)?|fire\\s+up|load(?:\\s+up)?|go\\s+to|navigate\\s+to|head\\s+to";
const FOCUS_OR_LAUNCH_VERBS = "pull\\s+up|bring\\s+up";
const FOCUS_VERBS =
  "focus(?:\\s+on)?|switch\\s+to|jump\\s+to|activate|bring\\s+(?:back\\s+)?|go\\s+back\\s+to|tab\\s+to|select";

function splitScreen(
  rest: string,
  isScreen: ScreenPhraseTest,
): { body: string; screen?: string; half?: DesktopStep["half"] } {
  // "… on screen 2", "… on the asus", "… to the right half"
  const m = /^(.*)\s+(?:on|onto|to|in)\s+((?:the\s+|my\s+)?.+)$/.exec(rest);
  if (m) {
    const dest = parseDestination(m[2], isScreen);
    if (dest?.screen && !dest.direction)
      return { body: m[1], screen: dest.screen, ...(dest.half ? { half: dest.half } : {}) };
    if (dest?.half) return { body: m[1], half: dest.half };
  }
  return { body: rest };
}

const parseLaunch: StepParser = (t, isScreen) => {
  const m = new RegExp(`^(${LAUNCH_VERBS}|${FOCUS_OR_LAUNCH_VERBS})\\s+(.+)$`).exec(t);
  if (!m) return null;
  const orLaunch = new RegExp(`^(?:${FOCUS_OR_LAUNCH_VERBS})$`).test(m[1]);
  let rest = m[2].trim();
  let screen: string | undefined;
  let half: DesktopStep["half"];
  let browser: string | undefined;
  // Screen may come before or after the browser clause.
  for (let i = 0; i < 2; i++) {
    const s = splitScreen(rest, isScreen);
    if (s.screen || s.half) {
      rest = s.body;
      screen ??= s.screen;
      half ??= s.half;
    }
    const b = new RegExp(
      `^(.*?)\\s+(?:in|on|with|using|via)\\s+(?:a\\s+(?:new\\s+)?)?(${BROWSERS})(?:\\s+(?:window|tab))?$`,
    ).exec(rest);
    if (b) {
      rest = b[1];
      browser = b[2].replace(/^(?:the|my|a)\s+/, "");
      if (browser === "browser") browser = undefined;
    }
  }
  rest = rest
    .replace(/^(?:a\s+)?new\s+/, "")
    .replace(/\s+(?:window|tab)$/, "")
    .trim();
  if (!rest || IT.test(rest)) return null;
  if (rest.split(" ").length > 6) return null;
  return {
    action: orLaunch ? "focus" : "launch",
    ...(orLaunch
      ? { target: { kind: "named", phrase: rest.replace(/^(?:the|my)\s+/, "") }, orLaunch: true }
      : {}),
    app: rest,
    ...(browser ? { browser } : {}),
    ...(screen ? { screen } : {}),
    ...(half ? { half } : {}),
  };
};

const parseMove: StepParser = (t, isScreen) => {
  // "move it to screen 2", "put chrome on the asus", "send that over to the left"
  const m =
    /^(?:move|put|send|throw|toss|shift|push|drag|slide|bring|take|place)\s+(.+?)\s+(?:over\s+)?(?:to|onto|on|into|over to|across to)\s+(.+)$/.exec(
      t,
    );
  if (m) {
    const tg = target(m[1]);
    const dest = parseDestination(m[2], isScreen);
    if (tg && dest) return { action: "move", target: tg, ...dest };
  }
  // "move it left", "move chrome right", "move it over"
  const d = /^(?:move|put|send|shift|push|slide)\s+(.+?)\s+(?:over\s+)?(left|right)$/.exec(t);
  if (d) {
    const tg = target(d[1]);
    if (tg) return { action: "move", target: tg, direction: d[2] as "left" | "right" };
  }
  // "snap it to the left" → half
  const s = /^snap\s+(.+?)\s+(?:to\s+)?(?:the\s+)?(left|right)(?:\s+(?:half|side))?$/.exec(t);
  if (s) {
    const tg = target(s[1]);
    if (tg)
      return { action: "move", target: tg, half: s[2] === "left" ? "left-half" : "right-half" };
  }
  return null;
};

const parseFocus: StepParser = (t) => {
  const m = new RegExp(
    `^(?:${FOCUS_VERBS})\\s+(.+?)(?:\\s+(?:to\\s+(?:the\\s+)?front|forward|up))?$`,
  ).exec(t);
  if (!m) return null;
  const tg = target(m[1]);
  return tg ? { action: "focus", target: tg } : null;
};

const parseState: StepParser = (t, isScreen) => {
  let m = /^(?:maximi[sz]e|max out|max)\s+(.+?)(?:\s+(?:on|to)\s+(.+))?$/.exec(t);
  if (m) {
    const tg = target(m[1]);
    const dest = m[2] ? parseDestination(m[2], isScreen) : null;
    if (tg && (!m[2] || dest?.screen))
      return { action: "maximize", target: tg, ...(dest?.screen ? { screen: dest.screen } : {}) };
  }
  if (/^maximi[sz]e$/.test(t)) return { action: "maximize", target: { kind: "it" } };
  m = /^(?:make|go|put)\s+(.+?)\s+(full\s?screen|fullscreen|maximi[sz]ed|bigger|big|max)$/.exec(t);
  if (m) {
    const tg = target(m[1]);
    if (tg) return { action: /full/.test(m[2]) ? "fullscreen" : "maximize", target: tg };
  }
  m = /^(?:full\s?screen|fullscreen)\s+(.+)$/.exec(t);
  if (m) {
    const tg = target(m[1]);
    if (tg) return { action: "fullscreen", target: tg };
  }
  if (/^(?:go\s+)?full\s?screen$/.test(t)) return { action: "fullscreen", target: { kind: "it" } };
  m = /^(?:minimi[sz]e|hide|tuck away)\s+(.+)$/.exec(t);
  if (m) {
    const tg = target(m[1]);
    if (tg) return { action: "minimize", target: tg };
  }
  if (/^minimi[sz]e$/.test(t)) return { action: "minimize", target: { kind: "it" } };
  m = /^(?:close|quit|exit|kill|shut)(?:\s+down)?\s+(.+?)(?:\s+down)?$/.exec(t);
  if (m) {
    const tg = target(m[1]);
    if (tg) return { action: "close", target: tg };
  }
  m =
    /^(?:highlight|point (?:at|to)|show me where|where(?:'s| is)|circle|ring|flash)\s+(.+?)(?:\s+is)?$/.exec(
      t,
    );
  if (m) {
    const tg = target(m[1]);
    if (tg) return { action: "highlight", target: tg };
  }
  return null;
};

const PARSERS: StepParser[] = [parseMove, parseState, parseFocus, parseLaunch];

export function parseDesktopStep(
  text: string,
  isScreen: ScreenPhraseTest = defaultScreenTest,
): DesktopStep | null {
  const t = normaliseUtterance(text);
  if (!t) return null;
  for (const p of PARSERS) {
    const step = p(t, isScreen);
    if (step) return step;
  }
  return null;
}

/**
 * Parse a whole utterance into ≤3 simple steps, or null (not a simple desktop
 * command — the caller tries the brain's tiny schema, then delegation).
 */
export function parseDesktopCommand(
  raw: string,
  isScreen: ScreenPhraseTest = defaultScreenTest,
): ParsedDesktopCommand | null {
  const text = normaliseUtterance(raw);
  if (!text || text.length > 220) return null;
  const hasJoin = /,|\band\b|\bthen\b/.test(text);
  const whole = hasJoin ? null : parseDesktopStep(text, isScreen);
  if (whole) return { steps: [whole], text };
  const parts = text
    .split(/\s*(?:,\s*)?(?:\band then\b|\bthen\b|\band also\b|\band\b|,)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2 || parts.length > 3) {
    const single = hasJoin ? parseDesktopStep(text, isScreen) : null;
    return single ? { steps: [single], text } : null;
  }
  const steps: DesktopStep[] = [];
  for (const part of parts) {
    const s = parseDesktopStep(part, isScreen);
    if (!s) {
      // "open Google Calendar and Gmail": one step whose app phrase has an "and".
      const single = parseDesktopStep(text, isScreen);
      return single ? { steps: [single], text } : null;
    }
    steps.push(s);
  }
  return { steps, text };
}

/**
 * Cheap "this is about windows / screens / apps" signal: worth one tiny
 * brain call (or a desktop-operator delegation) when the parser said no.
 */
export function looksLikeDesktopRequest(raw: string): boolean {
  const t = normaliseUtterance(raw);
  if (!t || t.split(" ").length > 30) return false;
  const verb =
    /\b(open|launch|start|close|quit|move|put|send|snap|tile|arrange|swap|focus|switch|maximi[sz]e|minimi[sz]e|full\s?screen|resize|drag|highlight|point|bring|pull up)\b/;
  const noun =
    /\b(window|windows|screen|screens|monitor|monitors|display|tab|chrome|firefox|brave|browser|terminal|desktop|workspace|vs code|spotify|discord|slack|calendar|gmail|youtube|asus|lg|aoc)\b/;
  return verb.test(t) && noun.test(t);
}

export type DesktopUtteranceClass =
  /** ≤3 window steps the fast path runs itself (parseDesktopCommand ≠ null). */
  | "simple"
  /** Window/screen/app work the parser could not split (arrange, swap, "put my calendar and gmail side by side"). */
  | "window-multi"
  /** Work INSIDE apps (click, type, search, scroll, fill, play…) — the desktop operator's job. */
  | "complex-desktop"
  | "none";

const IN_APP =
  /\b(click|double[-\s]?click|right[-\s]?click|tap|type|enter|write|fill(?: in| out)?|search(?: for)?|look up|scroll|select|highlight the text|copy|paste|save|download|upload|log ?in|sign ?in|play|pause|skip|mute|unmute|reply|compose|send|press|hit|drag|zoom|go back|refresh|reload|bookmark|join the|create a new|add a)\b/;

/**
 * Where a desktop utterance should go. Shared by the voice fast path and the
 * desktop-operator branch so routing is decided in ONE place.
 */
export function classifyDesktopUtterance(
  raw: string,
  isScreen?: ScreenPhraseTest,
): DesktopUtteranceClass {
  if (parseDesktopCommand(raw, isScreen)) return "simple";
  const t = normaliseUtterance(raw);
  if (!t) return "none";
  const desktop = looksLikeDesktopRequest(raw);
  const inApp = IN_APP.test(t);
  const appNoun =
    /\b(window|tab|chrome|firefox|brave|browser|terminal|vs code|spotify|discord|slack|calendar|gmail|youtube|app|page|screen|desktop|settings|file|folder)\b/.test(
      t,
    );
  if (inApp && (desktop || appNoun)) return "complex-desktop";
  if (desktop) return "window-multi";
  return "none";
}
