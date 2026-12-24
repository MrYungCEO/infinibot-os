/**
 * Desktop orb hotkeys — one canonical format for every OS.
 *
 * Settings store accelerators in Electron's format ("Super+Space",
 * "Super+Shift+X", "Ctrl+Alt+O") so the same string drives Electron's
 * globalShortcut on Windows/macOS and a Hyprland `bind` on Linux.
 */

export type OrbModifier = "SUPER" | "CTRL" | "ALT" | "SHIFT";

export interface ParsedHotkey {
  mods: OrbModifier[];
  /** Hyprland key name (xkb keysym): SPACE, X, F5, RETURN, … */
  key: string;
}

const MOD_ALIASES: Record<string, OrbModifier> = {
  super: "SUPER",
  meta: "SUPER",
  win: "SUPER",
  cmd: "SUPER",
  command: "SUPER",
  commandorcontrol: "SUPER",
  cmdorctrl: "SUPER",
  ctrl: "CTRL",
  control: "CTRL",
  alt: "ALT",
  option: "ALT",
  shift: "SHIFT",
};

const KEY_ALIASES: Record<string, string> = {
  space: "SPACE",
  " ": "SPACE",
  enter: "RETURN",
  return: "RETURN",
  esc: "ESCAPE",
  escape: "ESCAPE",
  tab: "TAB",
  backspace: "BACKSPACE",
  "`": "GRAVE",
  grave: "GRAVE",
  "/": "SLASH",
  slash: "SLASH",
  ".": "PERIOD",
  period: "PERIOD",
  ",": "COMMA",
  comma: "COMMA",
  ";": "SEMICOLON",
  "-": "MINUS",
  "=": "EQUAL",
};

const MOD_ORDER: OrbModifier[] = ["SUPER", "CTRL", "ALT", "SHIFT"];

/** Parse "Super+Shift+X" → { mods:[SUPER,SHIFT], key:"X" }. Throws on garbage. */
export function parseHotkey(raw: string): ParsedHotkey {
  const parts = String(raw ?? "")
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) throw new Error("hotkey is empty");
  const mods = new Set<OrbModifier>();
  let key: string | null = null;
  for (const part of parts) {
    const mod = MOD_ALIASES[part.toLowerCase()];
    if (mod) {
      mods.add(mod);
      continue;
    }
    if (key) throw new Error(`hotkey "${raw}" has two keys (${key}, ${part})`);
    const alias = KEY_ALIASES[part.toLowerCase()];
    if (alias) key = alias;
    else if (/^[a-z0-9]$/i.test(part)) key = part.toUpperCase();
    else if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(part)) key = part.toUpperCase();
    else throw new Error(`hotkey "${raw}": unsupported key "${part}"`);
  }
  if (!key) throw new Error(`hotkey "${raw}" has no key`);
  if (!mods.size)
    throw new Error(`hotkey "${raw}" needs at least one modifier (Super, Ctrl or Alt)`);
  if (mods.size === 1 && mods.has("SHIFT"))
    throw new Error(`hotkey "${raw}": Shift alone would steal typing`);
  return { mods: MOD_ORDER.filter((m) => mods.has(m)), key };
}

/** Canonical display/storage form: "Super+Shift+X". */
export function formatHotkey(h: ParsedHotkey): string {
  const mod = (m: OrbModifier) =>
    m === "SUPER" ? "Super" : m === "CTRL" ? "Ctrl" : m === "ALT" ? "Alt" : "Shift";
  const key =
    h.key.length === 1 || /^F\d+$/.test(h.key) ? h.key : h.key[0] + h.key.slice(1).toLowerCase();
  return [...h.mods.map(mod), key].join("+");
}

export function normalizeHotkey(raw: string): string {
  return formatHotkey(parseHotkey(raw));
}

/** "SUPER SHIFT, X" — the first two fields of a Hyprland `bind`. */
export function hyprBindSpec(h: ParsedHotkey): string {
  return `${h.mods.join(" ")}, ${h.key}`;
}

/** Hyprland's modmask bits (as `hyprctl binds -j` reports them). */
const MODMASK: Record<OrbModifier, number> = { SHIFT: 1, CTRL: 4, ALT: 8, SUPER: 64 };

export function hyprModmask(h: ParsedHotkey): number {
  return h.mods.reduce((n, m) => n | MODMASK[m], 0);
}

/** A bind from `hyprctl binds -j`. */
export interface HyprBindRow {
  modmask: number;
  key: string;
  dispatcher?: string;
  arg?: string;
}

/** The existing bind (not ours) that already uses this combo, if any. */
export function findBindConflict(
  h: ParsedHotkey,
  binds: HyprBindRow[],
  ownMarker: string,
): HyprBindRow | null {
  const mask = hyprModmask(h);
  for (const b of binds) {
    if (b.modmask !== mask) continue;
    if (String(b.key).toUpperCase() !== h.key.toUpperCase()) continue;
    if (String(b.arg ?? "").includes(ownMarker)) continue;
    return b;
  }
  return null;
}

/** Electron accelerator for the same hotkey (phase 4: Windows/macOS). */
export function electronAccelerator(h: ParsedHotkey): string {
  const mod = (m: OrbModifier) =>
    m === "SUPER" ? "Super" : m === "CTRL" ? "Control" : m === "ALT" ? "Alt" : "Shift";
  const key =
    h.key === "SPACE"
      ? "Space"
      : h.key === "RETURN"
        ? "Enter"
        : h.key === "ESCAPE"
          ? "Escape"
          : h.key;
  return [...h.mods.map(mod), key].join("+");
}
