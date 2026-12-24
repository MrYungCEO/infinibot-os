/**
 * Desktop operator safety rules (pure).
 *
 *  - Sensitive-window guard: password managers, banking, sign-in / 2FA / polkit
 *    prompts. Uses the orb's privacy denyClasses / denyTitles (Setup › Desktop
 *    orb) plus a built-in list that cannot be switched off. A guarded window is
 *    neither read nor acted on.
 *  - No typing secrets: never into a password field, never text that looks like
 *    a key, token, card number or one-time code.
 *  - Risk of each action: "prep" (undoable: launch, focus, open a URL, read),
 *    "normal", "side_effect" (send, post, submit, save-as-overwrite, close),
 *    "destructive" (delete, pay, purchase, transfer, discard). Side effects wait
 *    for the FINAL transcript; destructive / external acts also need an
 *    explicit "yes".
 */

import type { WindowRef } from "../control/adapter.js";
import type { ActionRisk, OpAction, OpElement } from "./types.js";

export const BUILTIN_DENY_CLASSES = [
  "keepassxc",
  "1password",
  "bitwarden",
  "seahorse",
  "polkit",
  "pinentry",
  "kwalletmanager",
  "authy",
  "gcr-prompter",
  "lxpolkit",
  "credentialuibroker", // Windows credential prompt
  "consent", // Windows UAC
  "keychain",
  "enpass",
  "dashlane",
  "lastpass",
  "proton pass",
];

export const BUILTIN_DENY_TITLES = [
  "password",
  "passphrase",
  "sign in",
  "log in",
  "login",
  "2fa",
  "two-factor",
  "2-step",
  "one-time code",
  "verification code",
  "authenticator",
  "authentication required",
  "user account control",
  "online banking",
  "bank login",
  "private browsing",
  "incognito",
];

/** Banking / payments sites by host, for browser pages. */
export const SENSITIVE_HOSTS = [
  /(^|\.)paypal\.com$/,
  /(^|\.)chase\.com$/,
  /(^|\.)bankofamerica\.com$/,
  /(^|\.)wellsfargo\.com$/,
  /(^|\.)citi\.com$/,
  /(^|\.)hsbc\./,
  /(^|\.)barclays\./,
  /(^|\.)revolut\.com$/,
  /(^|\.)wise\.com$/,
  /(^|\.)coinbase\.com$/,
  /(^|\.)binance\.com$/,
  /(^|\.)kasikornbank\.com$/,
  /(^|\.)scb\.co\.th$/,
  /(^|\.)bangkokbank\.com$/,
  /^accounts\.google\.com$/,
  /^login\.microsoftonline\.com$/,
  /^appleid\.apple\.com$/,
  /(^|\.)bank/,
];

export interface GuardConfig {
  denyClasses: string[];
  denyTitles: string[];
}

export function guardConfig(orb?: { denyClasses?: string[]; denyTitles?: string[] }): GuardConfig {
  const low = (xs: string[] = []) => xs.map((x) => x.toLowerCase().trim()).filter(Boolean);
  return {
    denyClasses: [...new Set([...BUILTIN_DENY_CLASSES, ...low(orb?.denyClasses)])],
    denyTitles: [...new Set([...BUILTIN_DENY_TITLES, ...low(orb?.denyTitles)])],
  };
}

/** Why a window is off limits, or null. */
export function sensitiveWindowReason(
  w: Pick<WindowRef, "app" | "title">,
  cfg: GuardConfig,
  url?: string,
): string | null {
  const app = (w.app || "").toLowerCase();
  const title = (w.title || "").toLowerCase();
  const c = cfg.denyClasses.find((d) => app.includes(d));
  if (c) return `"${w.app}" is a protected app (${c})`;
  const t = cfg.denyTitles.find((d) => title.includes(d));
  if (t) return `the window "${w.title}" looks like a sign-in, password or private window`;
  if (url) {
    let host = "";
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      host = "";
    }
    if (host && SENSITIVE_HOSTS.some((re) => re.test(host)))
      return `${host} is a banking / sign-in site`;
  }
  return null;
}

const SECRET_PATTERNS: RegExp[] = [
  /\b(sk|pk|rk)[-_](live|test|proj|ant)?[-_]?[A-Za-z0-9]{16,}/, // API keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}/, // GitHub tokens
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/, // Slack
  /\bAKIA[0-9A-Z]{16}\b/, // AWS
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:\d[ -]?){13,19}\b/, // card numbers
  /\b(password|passcode|pin|otp|cvv|cvc)\s*[:=]\s*\S+/i,
  /\b[A-Za-z0-9+/]{40,}={0,2}\b/, // long opaque blobs
];

/** Text the operator must never type (secrets). */
export function secretTextReason(text: string): string | null {
  if (SECRET_PATTERNS.some((re) => re.test(text)))
    return "that text looks like a secret (key, token, card or password)";
  if (/^\s*\d{6}\s*$/.test(text)) return "that looks like a one-time code";
  return null;
}

/** Refuse typing into a field that is a secret input or labelled like one. */
export function secretFieldReason(
  el: Pick<OpElement, "role" | "name" | "secret"> | undefined,
): string | null {
  if (!el) return null;
  if (el.secret || /password/i.test(el.role)) return "that is a password field";
  if (
    /\b(password|passcode|one-time|otp|2fa|verification code|cvv|cvc|card number|pin)\b/i.test(
      el.name,
    )
  )
    return `the field "${el.name}" asks for a secret`;
  return null;
}

const DESTRUCTIVE =
  /\b(delete|remove|erase|discard|trash|bin|wipe|destroy|uninstall|format|reset|empty|pay|purchase|buy|checkout|check out|place order|order now|subscribe|transfer|withdraw|confirm payment|don'?t save|close without saving|revoke|cancel subscription)\b/i;
const SIDE_EFFECT =
  /\b(send|reply|forward|post|publish|tweet|share|submit|save|apply|accept|approve|decline|book|reserve|sign|upload|invite|merge|deploy|close|quit|exit|log ?out|sign ?out)\b/i;

/** Risk of an action given its target element. */
export function actionRisk(a: OpAction, el?: Pick<OpElement, "name" | "role">): ActionRisk {
  switch (a.do) {
    case "launch":
    case "focus":
    case "open_url":
    case "wait":
    case "scroll":
    case "done":
    case "fail":
    case "confirm":
      return "prep";
    case "window":
      return a.op === "close" ? "side_effect" : "prep";
    case "key": {
      const k = a.keys.toLowerCase().replace(/\s+/g, "");
      if (/^(alt\+f4|ctrl\+w|ctrl\+q|ctrl\+shift\+w|super\+q|shift\+delete|delete)$/.test(k))
        return "destructive";
      if (/^(ctrl\+s|ctrl\+enter|ctrl\+return)$/.test(k)) return "side_effect";
      if (k === "enter" || k === "return") return "normal";
      return "normal";
    }
    case "type":
      return a.enter && el && SIDE_EFFECT.test(el.name) ? "side_effect" : "normal";
    case "click":
    case "menu": {
      const label = a.do === "menu" ? a.path.join(" ") : (el?.name ?? "");
      if (DESTRUCTIVE.test(label)) return "destructive";
      if (SIDE_EFFECT.test(label)) return "side_effect";
      return "normal";
    }
    case "drag":
      return "normal";
    default:
      return "normal";
  }
}

/** Destructive or external: send / post / pay / delete need an explicit yes. */
export function needsExplicitConfirm(risk: ActionRisk, el?: Pick<OpElement, "name">): boolean {
  if (risk === "destructive") return true;
  if (
    risk === "side_effect" &&
    el &&
    /\b(send|reply|forward|post|publish|tweet|share|submit|invite|deploy|merge)\b/i.test(el.name)
  )
    return true;
  return false;
}

/** The user said yes to a pending confirmation. */
export function isAffirmative(text: string): boolean {
  return /^\s*(yes|yeah|yep|yup|sure|ok(ay)?|go( ahead)?|do it|confirm(ed)?|send it|delete it|proceed|correct|affirmative)\b/i.test(
    text,
  );
}

/** "stop" / "cancel" / "never mind" spoken while the operator runs. */
export function isStopUtterance(text: string): boolean {
  return (
    /^\s*(stop|cancel|abort|halt|wait|never ?mind|no+|hold on|pause)\b[\s.!]*$/i.test(text) ||
    /^\s*stop\b/i.test(text)
  );
}
