/**
 * Spoken app / site names → launch specs and URLs for the operator.
 * (The voice fast path keeps its own richer catalogue; this is the small set
 * the operator needs to start, focus or open things on its own.)
 */

import type { LaunchSpec, WindowRef } from "../control/adapter.js";

export interface AppDef {
  label: string;
  /** Spoken names. */
  names: string[];
  linux: LaunchSpec["command"][];
  win: string[];
  /** Matches a window's app (class / process). */
  match: RegExp;
  browser?: boolean;
}

export const APPS: AppDef[] = [
  {
    label: "Chrome",
    names: ["chrome", "google chrome", "browser", "the browser"],
    linux: ["google-chrome", "google-chrome-stable", "chromium"],
    win: ["chrome.exe"],
    match: /chrom/i,
    browser: true,
  },
  {
    label: "Firefox",
    names: ["firefox"],
    linux: ["firefox"],
    win: ["firefox.exe"],
    match: /firefox/i,
    browser: true,
  },
  {
    label: "Text Editor",
    names: ["notes", "note", "text editor", "editor", "notepad", "gedit"],
    linux: ["gnome-text-editor", "gedit", "mousepad", "kate"],
    win: ["notepad.exe"],
    match: /text-?editor|gedit|mousepad|kate|notepad/i,
  },
  {
    label: "Files",
    names: ["files", "file manager", "explorer", "nautilus"],
    linux: ["nautilus", "thunar", "dolphin"],
    win: ["explorer.exe"],
    match: /nautilus|thunar|dolphin|explorer/i,
  },
  {
    label: "Calculator",
    names: ["calculator", "calc"],
    linux: ["gnome-calculator", "kcalc"],
    win: ["calc.exe"],
    match: /calculator|kcalc|calc/i,
  },
  {
    label: "Terminal",
    names: ["terminal", "console"],
    linux: ["kitty", "foot", "alacritty", "gnome-terminal"],
    win: ["wt.exe", "cmd.exe"],
    match: /kitty|foot|alacritty|terminal|windowsterminal|cmd/i,
  },
  {
    label: "VS Code",
    names: ["vs code", "vscode", "code"],
    linux: ["code"],
    win: ["code.exe"],
    match: /^code$/i,
  },
];

export const SITES: Record<string, string> = {
  gmail: "https://mail.google.com/",
  "google mail": "https://mail.google.com/",
  youtube: "https://www.youtube.com/",
  "google calendar": "https://calendar.google.com/",
  calendar: "https://calendar.google.com/",
  "google drive": "https://drive.google.com/",
  drive: "https://drive.google.com/",
  github: "https://github.com/",
  google: "https://www.google.com/",
  twitter: "https://x.com/",
  x: "https://x.com/",
  reddit: "https://www.reddit.com/",
  stripe: "https://dashboard.stripe.com/",
  notion: "https://www.notion.so/",
  wikipedia: "https://www.wikipedia.org/",
};

/** Extra names → URLs for this install (tests point "mail" at a local page). */
export function siteTable(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const extra: Record<string, string> = {};
  try {
    const j = env.INFINIBOT_OPERATOR_SITES
      ? (JSON.parse(env.INFINIBOT_OPERATOR_SITES) as Record<string, string>)
      : {};
    for (const [k, v] of Object.entries(j)) if (typeof v === "string") extra[k.toLowerCase()] = v;
  } catch {
    /* ignore */
  }
  return { ...SITES, ...extra };
}

export function findApp(name: string): AppDef | undefined {
  const n = name
    .toLowerCase()
    .trim()
    .replace(/^the\s+/, "");
  return (
    APPS.find((a) => a.names.includes(n) || a.label.toLowerCase() === n) ??
    APPS.find((a) => a.names.some((x) => x.length > 3 && n.includes(x)))
  );
}

export function launchSpec(
  app: AppDef,
  platform: NodeJS.Platform,
  args: string[] = [],
  env: NodeJS.ProcessEnv = process.env,
): LaunchSpec {
  const override = env[`INFINIBOT_OPERATOR_LAUNCH_${app.label.toUpperCase().replace(/\W+/g, "_")}`];
  if (override) {
    const parts = override.split(/\s+/).filter(Boolean);
    return {
      command: parts[0],
      args: [...parts.slice(1), ...args],
      matchApp: app.match,
      label: app.label,
    };
  }
  const cmd = platform === "win32" ? app.win[0] : app.linux[0];
  return { command: cmd, args, matchApp: app.match, label: app.label };
}

export function windowOfApp(ws: WindowRef[], app: AppDef): WindowRef | undefined {
  return ws.find((w) => app.match.test(w.app));
}

/** "example.com", "https://x.y/z", or a known site name → URL. */
export function toUrl(s: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const t = s
    .trim()
    .toLowerCase()
    .replace(/[.!?,]+$/, "");
  const sites = siteTable(env);
  if (sites[t]) return sites[t];
  if (/^https?:\/\//.test(t)) return s.trim();
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/.test(t)) return `https://${t}`;
  const spoken = t.replace(/\s+dot\s+/g, ".").replace(/\s+/g, "");
  if (/^[a-z0-9-]+(\.[a-z]{2,})+$/.test(spoken)) return `https://${spoken}`;
  return null;
}
