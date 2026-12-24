/**
 * Canonical screen numbering — ONE map shared by every desktop tool, the voice
 * desktop fast path, spoken replies and delegated agents.
 *
 * Why: Hyprland's monitor.id is 0-based and Windows' \\.\DISPLAYn numbering
 * follows the driver, so "screen 2" meant DP-3 in one reply and DP-4 in the
 * next. Here Screen 1..N is fixed: left-to-right by x (then top-to-bottom),
 * unless the owner set an explicit order in Settings › Desktop orb › Screens.
 *
 * Every screen also answers to aliases: its connector name ("DP-3"), make /
 * model ("the ASUS", "VG289", "LG"), "main" / "primary", ordinals ("second
 * screen", "left", "right", "middle"), the raw OS index ("Hyprland monitor 2")
 * and the owner's own labels. Ambiguous aliases ("the LG" with two LGs) are
 * reported as ambiguous instead of guessed; "big LG" / "small LG" break the tie.
 *
 * Persistence: <stateDir>/desktop-voice.json (`screens`), next to
 * desktop-orb.json and for the same reason — a schema change there can never
 * block config loads.
 */

import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../config/paths.js";

/** One physical monitor as an OS adapter reports it (logical / DIP coordinates). */
export interface ScreenMonitor {
  /** Stable OS id: connector name on Linux ("DP-3"), device name on Windows ("\\\\.\\DISPLAY2"). */
  id: string;
  /** The OS's own index (Hyprland monitor.id, Windows DISPLAYn number). */
  osIndex?: number;
  make?: string;
  model?: string;
  description?: string;
  /** Logical rect (Hyprland layout px / Windows DIPs). */
  x: number;
  y: number;
  width: number;
  height: number;
  scale?: number;
  primary?: boolean;
  focused?: boolean;
}

export interface ScreenMapSettings {
  /** Monitor ids in Screen order (Screen 1 first). Unlisted monitors follow, left-to-right. */
  order?: string[];
  /** Owner labels per monitor id ("Trading", "Left AOC"). Also spoken aliases. */
  labels?: Record<string, string>;
  /** Extra spoken aliases per monitor id. */
  aliases?: Record<string, string[]>;
  /** The monitor that "main" / "primary" means (default: OS primary, else Screen 1). */
  main?: string;
}

export interface Screen {
  /** 1-based canonical number. */
  number: number;
  id: string;
  osIndex?: number;
  /** "Screen 2 · ASUS VG289 (DP-3)". */
  title: string;
  /** Short spoken name: the owner's label, else make+model, else the id. */
  name: string;
  label?: string;
  make?: string;
  model?: string;
  rect: { x: number; y: number; width: number; height: number };
  scale?: number;
  main: boolean;
  /** Lower-case aliases this screen answers to (unique ones only resolve directly). */
  aliases: string[];
}

export interface ScreenMap {
  screens: Screen[];
  /** True when the owner set an order (else left-to-right default). */
  custom: boolean;
}

export type ScreenResolution =
  | { ok: true; screen: Screen }
  | { ok: false; reason: "ambiguous"; candidates: Screen[] }
  | { ok: false; reason: "unknown"; screens: Screen[] };

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  first: 1,
  "1st": 1,
  two: 2,
  second: 2,
  "2nd": 2,
  to: 2, // STT hears "screen two" as "screen to"
  too: 2,
  three: 3,
  third: 3,
  "3rd": 3,
  four: 4,
  fourth: 4,
  for: 4, // "screen for"
  "4th": 4,
  five: 5,
  fifth: 5,
  "5th": 5,
  six: 6,
  sixth: 6,
  "6th": 6,
};

const VENDOR_SHORT: Array<[RegExp, string]> = [
  [/asus(tek)?/i, "asus"],
  [/\blg\b|lg electronics|goldstar/i, "lg"],
  [/\baoc\b/i, "aoc"],
  [/dell/i, "dell"],
  [/samsung/i, "samsung"],
  [/benq/i, "benq"],
  [/acer/i, "acer"],
  [/\bhp\b|hewlett/i, "hp"],
  [/lenovo/i, "lenovo"],
  [/msi|micro-star/i, "msi"],
  [/gigabyte/i, "gigabyte"],
  [/viewsonic/i, "viewsonic"],
  [/philips/i, "philips"],
  [/apple/i, "apple"],
];

export function vendorShort(make: string | undefined): string | undefined {
  if (!make) return undefined;
  for (const [re, short] of VENDOR_SHORT) if (re.test(make)) return short;
  const first = make.trim().split(/\s+/)[0];
  return first ? first.toLowerCase() : undefined;
}

function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[“”"'`’]/g, "")
    .replace(/(?<![\w-])(the|my|a|an|that|this)(?![\w-])/g, " ")
    .replace(/[^a-z0-9.\- ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** "LG ULTRAGEAR" with make "LG Electronics" → "LG ULTRAGEAR"; "ASUS VG289" stays. */
function displayName(m: ScreenMonitor): string {
  const v = vendorShort(m.make);
  const model = (m.model ?? "").trim();
  if (model) {
    if (v && !model.toLowerCase().startsWith(v)) return `${v.toUpperCase()} ${model}`;
    return model;
  }
  return m.description?.trim() || m.id;
}

/** Default order: left-to-right, then top-to-bottom (rows by overlap). */
export function defaultScreenOrder(monitors: ScreenMonitor[]): ScreenMonitor[] {
  return [...monitors].sort((a, b) => a.x - b.x || a.y - b.y || a.id.localeCompare(b.id));
}

/** Build the canonical map from the adapter's monitors and the owner's settings. */
export function buildScreenMap(
  monitors: ScreenMonitor[],
  settings: ScreenMapSettings = {},
): ScreenMap {
  const byId = new Map(monitors.map((m) => [m.id, m]));
  const ordered: ScreenMonitor[] = [];
  const order = (settings.order ?? []).filter((id) => byId.has(id));
  for (const id of order) {
    const m = byId.get(id);
    if (m && !ordered.includes(m)) ordered.push(m);
  }
  for (const m of defaultScreenOrder(monitors)) if (!ordered.includes(m)) ordered.push(m);

  const mainId =
    (settings.main && byId.has(settings.main) ? settings.main : undefined) ??
    monitors.find((m) => m.primary)?.id ??
    ordered[0]?.id;

  // Vendor counts decide which vendor aliases are unique.
  const n = ordered.length;
  const screens: Screen[] = ordered.map((m, i) => {
    const number = i + 1;
    const label = settings.labels?.[m.id]?.trim() || undefined;
    const name = label ?? displayName(m);
    const aliases = new Set<string>();
    aliases.add(`screen ${number}`);
    aliases.add(`monitor ${number}`);
    aliases.add(`display ${number}`);
    aliases.add(String(number));
    aliases.add(norm(m.id));
    if (label) aliases.add(norm(label));
    for (const a of settings.aliases?.[m.id] ?? []) if (norm(a)) aliases.add(norm(a));
    const v = vendorShort(m.make);
    if (v) aliases.add(v);
    if (m.model) {
      aliases.add(norm(m.model));
      for (const tok of norm(m.model).split(" "))
        if (/\d/.test(tok) && tok.length >= 3) aliases.add(tok);
    }
    if (typeof m.osIndex === "number") {
      aliases.add(`hyprland monitor ${m.osIndex}`);
      aliases.add(`monitor id ${m.osIndex}`);
      aliases.add(`windows display ${m.osIndex}`);
    }
    if (m.id === mainId) {
      aliases.add("main");
      aliases.add("primary");
      aliases.add("main screen");
      aliases.add("primary screen");
    }
    if (i === 0) {
      aliases.add("left");
      aliases.add("leftmost");
      aliases.add("far left");
    }
    if (i === n - 1 && n > 1) {
      aliases.add("right");
      aliases.add("rightmost");
      aliases.add("far right");
      aliases.add("last");
    }
    if (n === 3 && i === 1) aliases.add("middle");
    return {
      number,
      id: m.id,
      ...(typeof m.osIndex === "number" ? { osIndex: m.osIndex } : {}),
      title: `Screen ${number} · ${name}${name === m.id ? "" : ` (${m.id})`}`,
      name,
      ...(label ? { label } : {}),
      ...(m.make ? { make: m.make } : {}),
      ...(m.model ? { model: m.model } : {}),
      rect: { x: m.x, y: m.y, width: m.width, height: m.height },
      ...(m.scale ? { scale: m.scale } : {}),
      main: m.id === mainId,
      aliases: [...aliases],
    };
  });

  // Same-vendor tie-breakers: "big lg" / "small lg" (by logical area).
  const byVendor = new Map<string, Screen[]>();
  for (const s of screens) {
    const v = vendorShort(s.make);
    if (!v) continue;
    byVendor.set(v, [...(byVendor.get(v) ?? []), s]);
  }
  for (const [v, list] of byVendor) {
    if (list.length < 2) continue;
    const areas = list.map((s) => s.rect.width * s.rect.height);
    const max = Math.max(...areas);
    const min = Math.min(...areas);
    if (max === min) continue;
    for (const s of list) {
      const a = s.rect.width * s.rect.height;
      if (a === max) s.aliases.push(`big ${v}`, `bigger ${v}`, `large ${v}`, `larger ${v}`);
      if (a === min) s.aliases.push(`small ${v}`, `smaller ${v}`, `little ${v}`);
    }
  }
  return { screens, custom: order.length > 0 };
}

/** "screen two" / "the second monitor" / "the ASUS" / "Hyprland monitor 2" → screen. */
export function resolveScreen(map: ScreenMap, phrase: string): ScreenResolution {
  const raw = norm(phrase)
    .replace(/\b(screen|monitor|display)s?\b/g, (w) => w.replace(/s$/, ""))
    .trim();
  const screens = map.screens;
  if (!raw) return { ok: false, reason: "unknown", screens };

  // Raw OS index phrasing wins first (explicitly NOT the canonical number).
  const os = raw.match(/\b(?:hyprland monitor|monitor id|windows display)\s+(\d+)\b/);
  if (os) {
    const idx = Number(os[1]);
    const s = screens.find((x) => x.osIndex === idx);
    return s ? { ok: true, screen: s } : { ok: false, reason: "unknown", screens };
  }

  // "screen 2", "2", "second screen", "screen two", "number two".
  const numMatch = raw.match(
    /^(?:(?:screen|monitor|display|number)\s+)?([a-z0-9]+)(?:\s+(?:screen|monitor|display))?$/,
  );
  if (numMatch) {
    const tok = numMatch[1];
    const hasNoun = raw !== tok;
    // "to" / "too" / "for" are STT homophones of numbers only next to "screen".
    const homophone = tok === "to" || tok === "too" || tok === "for";
    const num = /^\d+$/.test(tok)
      ? Number(tok)
      : homophone && !hasNoun
        ? undefined
        : NUMBER_WORDS[tok];
    if (num) {
      const s = screens.find((x) => x.number === num);
      if (s) return { ok: true, screen: s };
      return { ok: false, reason: "unknown", screens };
    }
  }

  const stripped = raw
    .replace(/\b(screen|monitor|display|one)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (const key of [raw, stripped]) {
    if (!key) continue;
    const hits = screens.filter((s) => s.aliases.includes(key));
    if (hits.length === 1) return { ok: true, screen: hits[0] };
    if (hits.length > 1) return { ok: false, reason: "ambiguous", candidates: hits };
  }
  // Partial: every word of the phrase appears in one screen's aliases / name.
  const words = stripped.split(" ").filter((w) => w.length >= 2);
  if (words.length) {
    const hits = screens.filter((s) => {
      const hay = `${s.aliases.join(" ")} ${norm(s.name)} ${norm(s.id)}`;
      return words.every((w) => hay.split(/[\s]+/).includes(w));
    });
    if (hits.length === 1) return { ok: true, screen: hits[0] };
    if (hits.length > 1) return { ok: false, reason: "ambiguous", candidates: hits };
  }
  return { ok: false, reason: "unknown", screens };
}

/** The screen containing a point (window centre), else the nearest one. */
export function screenAt(map: ScreenMap, x: number, y: number): Screen | undefined {
  const inside = map.screens.find(
    (s) =>
      x >= s.rect.x && x < s.rect.x + s.rect.width && y >= s.rect.y && y < s.rect.y + s.rect.height,
  );
  if (inside) return inside;
  let best: Screen | undefined;
  let bestD = Infinity;
  for (const s of map.screens) {
    const cx = s.rect.x + s.rect.width / 2;
    const cy = s.rect.y + s.rect.height / 2;
    const d = (cx - x) ** 2 + (cy - y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

export function screenById(map: ScreenMap, id: string | undefined): Screen | undefined {
  return id ? map.screens.find((s) => s.id === id) : undefined;
}

/** One prompt line every agent gets: "Screen 1 = AOC 27G1G4 (HDMI-A-5, left) …". */
export function describeScreenMap(map: ScreenMap): string {
  if (!map.screens.length) return "No screens detected.";
  const parts = map.screens.map((s) => {
    const tags = [s.id, s.main ? "main" : ""].filter(Boolean).join(", ");
    return `Screen ${s.number} = ${s.name} (${tags})`;
  });
  return `Screens (canonical, left to right${map.custom ? ", owner order" : ""}): ${parts.join("; ")}. Always say and use these Screen numbers.`;
}

// ── persistence ────────────────────────────────────────────────────────────────

export interface DesktopVoiceSettings {
  screens: ScreenMapSettings;
  /** Spoken app / site aliases → what to launch (see app-aliases.ts). */
  apps?: Record<string, { url?: string; command?: string; windowsExe?: string; match?: string }>;
  /** The voice desktop fast path (default on). */
  fastPath?: boolean;
  updatedAt: number;
}

export function desktopVoiceSettingsPath(stateDir: string = resolveStateDir()): string {
  return path.join(stateDir, "desktop-voice.json");
}

const ID_RE = /^[\w.\\:\- ]{1,64}$/;

function cleanStr(v: unknown, max = 48): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : undefined;
}

/** Validate an untrusted patch onto `base`. Throws on malformed input. */
export function mergeDesktopVoiceSettings(
  base: DesktopVoiceSettings,
  patch: unknown,
): DesktopVoiceSettings {
  const p = (patch && typeof patch === "object" ? patch : {}) as Record<string, unknown>;
  const next: DesktopVoiceSettings = {
    ...base,
    screens: {
      ...base.screens,
      labels: { ...base.screens.labels },
      aliases: { ...base.screens.aliases },
    },
    ...(base.apps ? { apps: { ...base.apps } } : {}),
  };
  if (typeof p.fastPath === "boolean") next.fastPath = p.fastPath;
  const s = p.screens as Record<string, unknown> | undefined;
  if (s && typeof s === "object") {
    if (s.order !== undefined) {
      if (s.order === null) delete next.screens.order;
      else if (!Array.isArray(s.order))
        throw new Error("screens.order must be a list of monitor ids");
      else {
        const ids = s.order.map((x) => String(x ?? "").trim()).filter(Boolean);
        if (ids.some((id) => !ID_RE.test(id))) throw new Error("screens.order: bad monitor id");
        if (new Set(ids).size !== ids.length)
          throw new Error("screens.order: duplicate monitor id");
        next.screens.order = ids.slice(0, 16);
      }
    }
    if (s.main !== undefined) {
      if (s.main === null || s.main === "") delete next.screens.main;
      else {
        const id = String(s.main).trim();
        if (!ID_RE.test(id)) throw new Error("screens.main: bad monitor id");
        next.screens.main = id;
      }
    }
    if (s.labels && typeof s.labels === "object") {
      const labels: Record<string, string> = {};
      for (const [id, v] of Object.entries(s.labels as Record<string, unknown>)) {
        if (!ID_RE.test(id)) throw new Error("screens.labels: bad monitor id");
        const l = cleanStr(v, 32);
        if (l) labels[id] = l;
      }
      next.screens.labels = labels;
    }
    if (s.aliases && typeof s.aliases === "object") {
      const aliases: Record<string, string[]> = {};
      for (const [id, v] of Object.entries(s.aliases as Record<string, unknown>)) {
        if (!ID_RE.test(id)) throw new Error("screens.aliases: bad monitor id");
        const list = (Array.isArray(v) ? v : String(v ?? "").split(","))
          .map((a) => cleanStr(a, 32))
          .filter((a): a is string => !!a)
          .slice(0, 8);
        if (list.length) aliases[id] = list;
      }
      next.screens.aliases = aliases;
    }
  }
  const apps = p.apps as Record<string, unknown> | undefined;
  if (apps && typeof apps === "object") {
    const out: NonNullable<DesktopVoiceSettings["apps"]> = {};
    for (const [alias, v] of Object.entries(apps)) {
      const key = norm(alias);
      if (!key || key.length > 40 || !v || typeof v !== "object") continue;
      const o = v as Record<string, unknown>;
      const url = cleanStr(o.url, 300);
      if (url && !/^https?:\/\//i.test(url)) throw new Error(`apps.${alias}.url must be http(s)`);
      const entry = {
        ...(url ? { url } : {}),
        ...(cleanStr(o.command, 200) ? { command: cleanStr(o.command, 200) } : {}),
        ...(cleanStr(o.windowsExe, 200) ? { windowsExe: cleanStr(o.windowsExe, 200) } : {}),
        ...(cleanStr(o.match, 60) ? { match: cleanStr(o.match, 60) } : {}),
      };
      if (Object.keys(entry).length) out[key] = entry;
    }
    next.apps = out;
  }
  next.updatedAt = Date.now();
  return next;
}

export const DEFAULT_DESKTOP_VOICE_SETTINGS: DesktopVoiceSettings = { screens: {}, updatedAt: 0 };

let cache: { at: number; file: string; value: DesktopVoiceSettings } | null = null;
const CACHE_MS = 2_000;

export function loadDesktopVoiceSettings(
  file: string = desktopVoiceSettingsPath(),
): DesktopVoiceSettings {
  if (cache && cache.file === file && Date.now() - cache.at < CACHE_MS) return cache.value;
  let value = DEFAULT_DESKTOP_VOICE_SETTINGS;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    value = mergeDesktopVoiceSettings(DEFAULT_DESKTOP_VOICE_SETTINGS, raw);
    value.updatedAt = (raw as { updatedAt?: number })?.updatedAt ?? 0;
  } catch {
    value = DEFAULT_DESKTOP_VOICE_SETTINGS;
  }
  cache = { at: Date.now(), file, value };
  return value;
}

export function saveDesktopVoiceSettings(
  patch: unknown,
  file: string = desktopVoiceSettingsPath(),
): DesktopVoiceSettings {
  const next = mergeDesktopVoiceSettings(loadDesktopVoiceSettings(file), patch);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
  cache = { at: Date.now(), file, value: next };
  return next;
}

export function clearDesktopVoiceSettingsCacheForTests(): void {
  cache = null;
}
