/**
 * The app / site a (partial) desktop utterance is about (pure; shared by
 * act-while-talking prep and the operator's own first step).
 */

import { findApp, toUrl, type AppDef } from "./apps.js";

export interface EarlyIntent {
  app?: AppDef;
  url?: string;
  /** Normalized key (dedupe across partials). */
  key: string;
}

const APP_WORDS =
  "chrome|google chrome|firefox|the browser|browser|notes|text editor|the text editor|editor|notepad|files|file manager|calculator|terminal|vs code";

/**
 * The app / site a (partial) desktop utterance is about, once it is stable.
 * Only complete tokens count: "open gm" never matches.
 */
export function detectEarlyIntent(
  stable: string,
  env: NodeJS.ProcessEnv = process.env,
): EarlyIntent | null {
  const t = ` ${stable
    .toLowerCase()
    .replace(/[,!?]/g, " ")
    .replace(/\.(?=\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim()} `;
  let app: AppDef | undefined;
  let url: string | undefined;
  const inApp = new RegExp(`\\b(?:in|on|with|using|into|inside)\\s+(${APP_WORDS})\\b`).exec(t);
  if (inApp) app = findApp(inApp[1]);
  const verb =
    /\b(?:open|launch|start|go to|goto|switch to|bring up|pull up|show me|navigate to)\s+(?:up\s+)?([a-z0-9.\-/ ]+?)\s(?=(?:in|on|with|and|then|to|so)\b|$)/.exec(
      t,
    );
  if (verb) {
    const target = verb[1].trim().replace(/^(the|my)\s+/, "");
    const asApp = findApp(target);
    const asUrl = toUrl(target, env);
    if (asUrl) url = asUrl;
    else if (asApp) app = app ?? asApp;
  }
  if (url && !app) app = findApp("chrome");
  if (!app && !url) return null;
  return {
    ...(app ? { app } : {}),
    ...(url ? { url } : {}),
    key: `${app?.label ?? ""}|${url ?? ""}`,
  };
}
