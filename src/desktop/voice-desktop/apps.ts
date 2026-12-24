/**
 * Spoken app / site names → what to launch and how to recognise its window.
 *
 * Deterministic on purpose: "open Google Calendar in Chrome" must not need a
 * model to know that Google Calendar is https://calendar.google.com and that
 * Chrome's window class is google-chrome / chrome.exe.
 *
 * Owner overrides: <stateDir>/desktop-voice.json `apps` (alias → { url |
 * command | windowsExe, match }) and the existing /apps aliases (apps.json).
 */

import type { DesktopVoiceSettings } from "../screen-map.js";
import type { LaunchSpec } from "../control/adapter.js";

export type OsKind = "linux" | "windows" | "macos";

export interface AppDef {
  /** Spoken name used in replies. */
  label: string;
  linux?: string;
  windows?: string;
  /** Window class / process name pattern. */
  match: RegExp;
  browser?: boolean;
}

export interface SiteDef {
  label: string;
  url: string;
  /** Window-title hint ("Calendar") to find the site's window later. */
  title: RegExp;
}

export const APPS: Record<string, AppDef> = {
  chrome: {
    label: "Chrome",
    linux: "google-chrome",
    windows: "chrome.exe",
    match: /chrom/i,
    browser: true,
  },
  "google chrome": {
    label: "Chrome",
    linux: "google-chrome",
    windows: "chrome.exe",
    match: /chrom/i,
    browser: true,
  },
  firefox: {
    label: "Firefox",
    linux: "firefox",
    windows: "firefox.exe",
    match: /firefox/i,
    browser: true,
  },
  brave: {
    label: "Brave",
    linux: "brave-browser",
    windows: "brave.exe",
    match: /brave/i,
    browser: true,
  },
  edge: {
    label: "Edge",
    linux: "microsoft-edge",
    windows: "msedge.exe",
    match: /edge/i,
    browser: true,
  },
  terminal: {
    label: "the terminal",
    linux: "kitty",
    windows: "wt.exe",
    match: /kitty|alacritty|foot|terminal|windowsterminal/i,
  },
  kitty: { label: "the terminal", linux: "kitty", match: /kitty/i },
  files: {
    label: "Files",
    linux: "nautilus",
    windows: "explorer.exe",
    match: /nautilus|thunar|dolphin|explorer/i,
  },
  "file manager": {
    label: "Files",
    linux: "nautilus",
    windows: "explorer.exe",
    match: /nautilus|thunar|dolphin|explorer/i,
  },
  "vs code": {
    label: "VS Code",
    linux: "code",
    windows: "code.exe",
    match: /^code$|code-oss|vscode/i,
  },
  "visual studio code": {
    label: "VS Code",
    linux: "code",
    windows: "code.exe",
    match: /^code$|code-oss|vscode/i,
  },
  vscode: {
    label: "VS Code",
    linux: "code",
    windows: "code.exe",
    match: /^code$|code-oss|vscode/i,
  },
  spotify: { label: "Spotify", linux: "spotify", windows: "spotify.exe", match: /spotify/i },
  discord: { label: "Discord", linux: "discord", windows: "discord.exe", match: /discord/i },
  slack: { label: "Slack", linux: "slack", windows: "slack.exe", match: /slack/i },
  obsidian: { label: "Obsidian", linux: "obsidian", windows: "obsidian.exe", match: /obsidian/i },
  telegram: {
    label: "Telegram",
    linux: "telegram-desktop",
    windows: "telegram.exe",
    match: /telegram/i,
  },
  steam: { label: "Steam", linux: "steam", windows: "steam.exe", match: /steam/i },
  calculator: {
    label: "the calculator",
    linux: "gnome-calculator",
    windows: "calc.exe",
    match: /calculator|calc/i,
  },
  notepad: {
    label: "Notepad",
    linux: "gnome-text-editor",
    windows: "notepad.exe",
    match: /notepad|text-editor/i,
  },
  "text editor": {
    label: "the text editor",
    linux: "gnome-text-editor",
    windows: "notepad.exe",
    match: /notepad|text-editor/i,
  },
  obs: { label: "OBS", linux: "obs", windows: "obs64.exe", match: /obs/i },
};

export const SITES: Record<string, SiteDef> = {
  "google calendar": {
    label: "Google Calendar",
    url: "https://calendar.google.com",
    title: /calendar/i,
  },
  calendar: { label: "Google Calendar", url: "https://calendar.google.com", title: /calendar/i },
  gmail: { label: "Gmail", url: "https://mail.google.com", title: /gmail|inbox/i },
  "my email": { label: "Gmail", url: "https://mail.google.com", title: /gmail|inbox/i },
  email: { label: "Gmail", url: "https://mail.google.com", title: /gmail|inbox/i },
  "google docs": { label: "Google Docs", url: "https://docs.google.com", title: /google docs/i },
  "google drive": {
    label: "Google Drive",
    url: "https://drive.google.com",
    title: /google drive|my drive/i,
  },
  "google sheets": {
    label: "Google Sheets",
    url: "https://sheets.google.com",
    title: /google sheets/i,
  },
  "google meet": { label: "Google Meet", url: "https://meet.google.com", title: /meet/i },
  google: { label: "Google", url: "https://www.google.com", title: /google/i },
  youtube: { label: "YouTube", url: "https://www.youtube.com", title: /youtube/i },
  github: { label: "GitHub", url: "https://github.com", title: /github/i },
  chatgpt: { label: "ChatGPT", url: "https://chatgpt.com", title: /chatgpt/i },
  claude: { label: "Claude", url: "https://claude.ai", title: /claude/i },
  twitter: { label: "X", url: "https://x.com", title: /\/ x$| on x|^x$/i },
  x: { label: "X", url: "https://x.com", title: /\/ x$| on x|^x$/i },
  reddit: { label: "Reddit", url: "https://www.reddit.com", title: /reddit/i },
  notion: { label: "Notion", url: "https://www.notion.so", title: /notion/i },
  linkedin: { label: "LinkedIn", url: "https://www.linkedin.com", title: /linkedin/i },
  instagram: { label: "Instagram", url: "https://www.instagram.com", title: /instagram/i },
  tradingview: { label: "TradingView", url: "https://www.tradingview.com", title: /tradingview/i },
  "whatsapp web": { label: "WhatsApp", url: "https://web.whatsapp.com", title: /whatsapp/i },
  whatsapp: { label: "WhatsApp", url: "https://web.whatsapp.com", title: /whatsapp/i },
};

export const DEFAULT_BROWSER = "chrome";

export type ResolvedApp =
  | { kind: "app"; key: string; app: AppDef }
  | { kind: "site"; key: string; site: SiteDef }
  | { kind: "url"; url: string; label: string };

export function normAppPhrase(s: string): string {
  return s
    .toLowerCase()
    .replace(/[“”"'`’]/g, "")
    .replace(
      /(?<![\w-])(the|my|a|an|app|application|window|program|website|site|page|tab)(?![\w-])/g,
      " ",
    )
    .replace(/[^a-z0-9.:/\- ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const DOMAIN = /^(?:https?:\/\/)?([a-z0-9-]+(?:\s?(?:\.|dot)\s?[a-z0-9-]+)+)(\/\S*)?$/i;

/** "example dot com" / "example.com" / "https://x.y/z" → URL. */
export function spokenUrl(phrase: string): string | undefined {
  const t = phrase.trim().toLowerCase();
  const m = DOMAIN.exec(t);
  if (!m) return undefined;
  const host = m[1].replace(/\s?dot\s?/g, ".").replace(/\s+/g, "");
  if (!/\.(com|net|org|io|ai|app|dev|co|so|gg|tv|me|us|uk|de|xyz|info|edu|gov|ly|to)$/.test(host))
    return undefined;
  return `https://${host}${m[2] ?? ""}`;
}

/** Resolve a spoken app/site name (owner overrides first). */
export function resolveApp(
  phraseRaw: string,
  settings?: Pick<DesktopVoiceSettings, "apps">,
  userAliases?: Record<string, { path: string; args?: string }>,
): ResolvedApp | undefined {
  const phrase = normAppPhrase(phraseRaw);
  if (!phrase) return undefined;
  const custom = settings?.apps?.[phrase];
  if (custom) {
    if (custom.url) {
      return {
        kind: "site",
        key: phrase,
        site: {
          label: phraseRaw.trim(),
          url: custom.url,
          title: new RegExp(escapeRe(custom.match ?? phrase), "i"),
        },
      };
    }
    return {
      kind: "app",
      key: phrase,
      app: {
        label: phraseRaw.trim(),
        linux: custom.command,
        windows: custom.windowsExe ?? custom.command,
        match: new RegExp(escapeRe(custom.match ?? phrase.split(" ")[0]), "i"),
      },
    };
  }
  if (SITES[phrase]) return { kind: "site", key: phrase, site: SITES[phrase] };
  if (APPS[phrase]) return { kind: "app", key: phrase, app: APPS[phrase] };
  const user = userAliases?.[phrase];
  if (user) {
    return {
      kind: "app",
      key: phrase,
      app: {
        label: phraseRaw.trim(),
        linux: [user.path, user.args].filter(Boolean).join(" "),
        windows: user.path,
        match: new RegExp(escapeRe(phrase.split(" ")[0]), "i"),
      },
    };
  }
  const url = spokenUrl(phraseRaw);
  if (url) return { kind: "url", url, label: url.replace(/^https:\/\//, "") };
  return undefined;
}

export function browserDef(
  name: string | undefined,
  settings?: Pick<DesktopVoiceSettings, "apps">,
): AppDef {
  const key = normAppPhrase(name ?? "") || DEFAULT_BROWSER;
  const def = APPS[key]?.browser ? APPS[key] : APPS[DEFAULT_BROWSER];
  const resolvedKey = APPS[key]?.browser ? key : DEFAULT_BROWSER;
  // Owner override of the browser command (e.g. a different profile / binary).
  const o = settings?.apps?.[resolvedKey];
  if (o?.command || o?.windowsExe) {
    return {
      ...def,
      ...(o.command ? { linux: o.command } : {}),
      ...(o.windowsExe ? { windows: o.windowsExe } : {}),
      ...(o.match ? { match: new RegExp(escapeRe(o.match), "i") } : {}),
    };
  }
  return def;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Shell-free argv split for owner commands ("kitty --class x"). */
function splitCmd(cmd: string): { command: string; args: string[] } {
  const parts = cmd.match(/"[^"]*"|'[^']*'|\S+/g) ?? [cmd];
  const clean = parts.map((p) => p.replace(/^["']|["']$/g, ""));
  return { command: clean[0], args: clean.slice(1) };
}

/** What to actually run on this OS. */
export function launchSpecFor(
  target: ResolvedApp,
  os: OsKind,
  browser?: string,
  settings?: Pick<DesktopVoiceSettings, "apps">,
): LaunchSpec | { error: string } {
  if (target.kind === "app") {
    const cmd = os === "windows" ? target.app.windows : target.app.linux;
    if (!cmd) return { error: `I don't know how to start ${target.app.label} here.` };
    const { command, args } = splitCmd(cmd);
    return { command, args, matchApp: target.app.match, label: target.app.label };
  }
  const url = target.kind === "site" ? target.site.url : target.url;
  const label = target.kind === "site" ? target.site.label : target.label;
  const b = browserDef(browser, settings);
  const cmd = os === "windows" ? b.windows : b.linux;
  if (!cmd) return { error: `I don't know how to start ${b.label} here.` };
  const { command, args } = splitCmd(cmd);
  return { command, args: [...args, "--new-window", url], matchApp: b.match, label };
}
