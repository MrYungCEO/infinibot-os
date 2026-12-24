/**
 * Chat-first onboarding: setup happens as a conversation inside /webchat.
 *
 * Every user lands straight in the chat with the composer focused. A new
 * install (or a hosted member whose workspace isn't set up yet) sees the
 * setup as assistant messages with inline choices in the chat thread instead
 * of a full-screen wizard that blocks the app:
 *
 *   - local / desktop: <ib-onboarding-flow layout="chat"> (every step of the
 *     Setup › Get started console, same RPCs, same progress store);
 *   - hosted (SaaS gateway): the workspace quickstart in its chat layout
 *     (views/saas-onboarding.ts renderSaasOnboardingChat), fed by the gate in
 *     saas-onboarding-gate.ts, which no longer takes over the screen.
 *
 * This module is the small shared state between those producers and the chat
 * view: whether the setup conversation is showing, "set up later", the
 * message a user typed before a brain was connected (sent once it is), and the
 * hosted quickstart slot. The decisions are pure so they can be tested
 * without a browser.
 */

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** "Set up later" was picked: the conversation folds into a "Finish setup" chip. */
export const CHAT_SETUP_LATER_KEY = "infinibot.chatSetup.later.v1";
/** Setup was asked for (Setup › Get started, ?onboarding=1, the checklist). */
export const CHAT_SETUP_REQUEST_KEY = "infinibot.chatSetup.requested.v1";
/** Fired on window whenever anything below changes; the chat view re-renders. */
export const CHAT_SETUP_CHANGED_EVENT = "ib:chat-setup-changed";

function store(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function emit(): void {
  try {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(CHAT_SETUP_CHANGED_EVENT));
  } catch {
    /* no window (tests) */
  }
  for (const fn of listeners) fn();
}

const listeners = new Set<() => void>();
export function onChatSetupChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ── "Set up later" / explicit request ─────────────────────────────────────

export function isChatSetupLater(s: StorageLike | null = store()): boolean {
  try {
    return s?.getItem(CHAT_SETUP_LATER_KEY) === "1";
  } catch {
    return false;
  }
}

export function setChatSetupLater(later: boolean, s: StorageLike | null = store()): void {
  try {
    if (later) s?.setItem(CHAT_SETUP_LATER_KEY, "1");
    else s?.removeItem(CHAT_SETUP_LATER_KEY);
  } catch {
    /* storage blocked: the choice lasts for this page only */
  }
  memLater = later;
  emit();
}

let memLater: boolean | null = null;
let memRequested = false;

/** Ask the chat to show the setup conversation (and open /webchat). */
export function requestChatSetup(s: StorageLike | null = store()): void {
  memRequested = true;
  memLater = false;
  try {
    s?.setItem(CHAT_SETUP_REQUEST_KEY, "1");
    s?.removeItem(CHAT_SETUP_LATER_KEY);
  } catch {
    /* page-local only */
  }
  emit();
}

export function isChatSetupRequested(s: StorageLike | null = store()): boolean {
  if (memRequested) return true;
  try {
    return s?.getItem(CHAT_SETUP_REQUEST_KEY) === "1";
  } catch {
    return false;
  }
}

/** Setup finished (or the explicit request was answered): forget the request. */
export function clearChatSetupRequest(s: StorageLike | null = store()): void {
  memRequested = false;
  try {
    s?.removeItem(CHAT_SETUP_REQUEST_KEY);
  } catch {
    /* nothing to clear */
  }
  emit();
}

function laterNow(s: StorageLike | null): boolean {
  return memLater ?? isChatSetupLater(s);
}

/** "Set up later" is in effect (this page or a previous one). */
export function chatSetupLaterNow(): boolean {
  return laterNow(store());
}

// ── Local (desktop / self-hosted) decision ─────────────────────────────────

export type LocalChatSetupInput = {
  /** controllers/first-run.ts status: "active" only for a brand-new install. */
  firstRun: "active" | "dismissed" | "complete" | "established" | null;
  /** Setup › Get started was finished in this browser (onboarding-flow progress). */
  finished: boolean;
  /** Setup was asked for explicitly (Get started, ?onboarding=1, checklist). */
  requested: boolean;
  /** "Set up later" was picked. */
  later: boolean;
};

export type ChatSetupMode =
  /** Show the conversation in the empty chat. */
  | "open"
  /** Folded: a "Finish setup" chip near the composer. */
  | "chip"
  /** Nothing: an existing/finished install. */
  | "none";

/**
 * Existing installs with history ("established") and finished setups are
 * never re-onboarded unless the user asks; a brand-new install gets the
 * conversation until it's finished or folded away.
 */
export function localChatSetupMode(i: LocalChatSetupInput): ChatSetupMode {
  if (i.requested) return i.later ? "chip" : "open";
  if (i.finished) return "none";
  if (i.firstRun !== "active") return "none";
  return i.later ? "chip" : "open";
}

export function currentLocalChatSetupMode(input: Omit<LocalChatSetupInput, "requested" | "later">): ChatSetupMode {
  const s = store();
  return localChatSetupMode({ ...input, requested: isChatSetupRequested(s), later: laterNow(s) });
}

// ── Hosted (SaaS) quickstart slot ──────────────────────────────────────────

export type SaasChatSetupPhase = "loading" | "required" | "error";

/** What the SaaS gate hands the chat view (opaque payloads stay typed at the edges). */
export type SaasChatSetupSlot = {
  phase: SaasChatSetupPhase;
  /** Error text for phase "error". */
  error?: string;
  retry?: () => void;
  /** Phase "required": draws the quickstart conversation. */
  render?: (opts: { onLater: () => void; held: string | null; onFinished: () => void }) => unknown;
  /** True once a chat-model provider is connected (a message can be answered after finishing). */
  hasChatProvider?: () => boolean;
  /** Finish setup now with what's been entered (name, keys); resolves true when done. */
  finishNow?: () => Promise<boolean>;
  /** Jump the conversation to the model-provider step; true once it did (false: still loading). */
  focusBrain?: () => boolean | void;
};

/** /setup?step=model asked for the brain step before the setup conversation was ready. */
let pendingBrainFocus = false;

/**
 * Open the setup conversation ON its AI brain step (a /setup?step=model link,
 * a "connect a brain" action). Hosted: jumps the quickstart once it's loaded;
 * local: the conversation listens for CHAT_SETUP_FOCUS_BRAIN_EVENT.
 */
export function requestChatSetupBrain(): void {
  pendingBrainFocus = true;
  requestChatSetup();
  consumeBrainFocus();
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(CHAT_SETUP_FOCUS_BRAIN_EVENT));
}

function consumeBrainFocus(): void {
  const slot = saasSlot;
  if (!pendingBrainFocus || slot?.phase !== "required" || !slot.focusBrain) return;
  if (slot.focusBrain() === true) {
    pendingBrainFocus = false;
    dropStepParam();
  }
}

/** sessionStorage: when a /setup?step=model link was last used (ms). */
export const BRAIN_LINK_KEY = "infinibot.setup.brainLinkAt";
const BRAIN_LINK_TTL_MS = 60_000;

/**
 * A /setup?step=model link was used within the last minute. Survives the
 * ?step= param being dropped, so a quickstart that initialises late (a lazy
 * chunk re-imported after a slow fetch) still opens on the AI brain step.
 */
export function brainLinkRecent(now = Date.now()): boolean {
  try {
    const at = Number(window.sessionStorage.getItem(BRAIN_LINK_KEY) ?? 0);
    return at > 0 && now - at < BRAIN_LINK_TTL_MS;
  } catch {
    return false;
  }
}

/** The member moved on from the step the link opened: forget it. */
export function clearBrainLink(): void {
  try {
    window.sessionStorage.removeItem(BRAIN_LINK_KEY);
  } catch {
    /* storage blocked */
  }
}

/** The ?step= of a /setup?step=model link has been used: a later reload resumes normally. */
function dropStepParam(): void {
  try {
    window.sessionStorage.setItem(BRAIN_LINK_KEY, String(Date.now()));
  } catch {
    /* storage blocked */
  }
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("step")) return;
    url.searchParams.delete("step");
    window.history.replaceState(window.history.state, "", url.toString());
  } catch {
    /* no window (tests) */
  }
}

/** Test hook. */
export function brainFocusPending(): boolean {
  return pendingBrainFocus;
}

let saasSlot: SaasChatSetupSlot | null = null;

/** Something inside the setup conversation changed (typing, a saved key): redraw the chat. */
export function notifyChatSetupChanged(): void {
  emit();
}

export function setSaasChatSetup(slot: SaasChatSetupSlot | null): void {
  saasSlot = slot;
  if (!slot) pendingBrainFocus = false;
  emit();
  if (pendingBrainFocus) queueMicrotask(consumeBrainFocus);
}

export function getSaasChatSetup(): SaasChatSetupSlot | null {
  return saasSlot;
}

// ── The first message, held until a brain is connected ─────────────────────

let held: string | null = null;

/** Fired with a held message: the local setup conversation jumps to its brain step. */
export const CHAT_SETUP_FOCUS_BRAIN_EVENT = "ib:chat-setup-focus-brain";

export function holdFirstMessage(text: string): void {
  held = text;
  emit();
}

export function heldFirstMessage(): string | null {
  return held;
}

/** Take (and clear) the held message, to send it now. */
export function takeHeldFirstMessage(): string | null {
  const t = held;
  held = null;
  if (t !== null) emit();
  return t;
}

export type SendGate =
  /** Send as usual. */
  | "send"
  /** No brain yet: keep the message, open setup at the brain step. */
  | "hold"
  /** Hosted: a key is connected but setup isn't finished — finish, then send. */
  | "finish-then-send";

/**
 * What a send does while setup is pending. Only blocks when we KNOW there's no
 * brain (an unknown check never holds a message back).
 */
export function sendGate(i: {
  saasRequired: boolean;
  saasHasChatProvider: boolean;
  /** Local: true = a model is configured, false = known missing, null = unknown. */
  localProvider: boolean | null;
  localSetupShowing: boolean;
}): SendGate {
  if (i.saasRequired) return i.saasHasChatProvider ? "finish-then-send" : "hold";
  if (i.localSetupShowing && i.localProvider === false) return "hold";
  return "send";
}

/** Test hook. */
export function _resetChatSetupForTests(): void {
  memLater = null;
  memRequested = false;
  saasSlot = null;
  held = null;
  listeners.clear();
}
