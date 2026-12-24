/**
 * Desktop orb settings — <stateDir>/desktop-orb.json (not infinibot.json, so a
 * schema change can never block config loads). Everything is OFF by default.
 */

import fs from "node:fs";
import path from "node:path";
import { resolveStateDir } from "../../config/paths.js";
import { normalizeHotkey } from "./hotkey.js";

export const QUICK_ACTION_KINDS = ["note", "task", "idea", "project", "log"] as const;
export type QuickActionKind = (typeof QUICK_ACTION_KINDS)[number];

export interface DesktopOrbSettings {
  /** Master switch: hotkeys are bound and the orb can open. */
  enabled: boolean;
  /** Opens / closes the orb. Electron accelerator format. */
  hotkey: string;
  /** Lasso: draw around anything on screen and send it to an agent. */
  lassoEnabled: boolean;
  lassoHotkey: string;
  /** Quick voice actions shown as circles (same kinds as the phone's quick voice). */
  quickActions: QuickActionKind[];
  /** Phase 2: agents may see the screen during a voice call — still opt-in per call. */
  screenContext: { enabled: boolean; maxFps?: number };
  /** Phase 3: data cards appear while agents act. */
  overlays: { enabled: boolean };
  /** Windows that are never captured (blacked out in lassos / screen context). */
  privacy: { denyClasses: string[]; denyTitles: string[] };
  /**
   * The default voice agent for the orb's lasso → voice and quick talk (shared
   * with hand control, which keeps the same id in localStorage
   * "infinibot.voice.defaultAgent.v1"). "main" = Infini.
   */
  voiceAgentId: string;
  /** After a lasso lands, start listening right away (voice call with the clip). */
  lassoAutoListen: boolean;
  updatedAt: number;
}

export const DEFAULT_DENY_CLASSES = [
  "keepassxc",
  "1password",
  "bitwarden",
  "org.gnome.seahorse",
  "seahorse",
  "polkit",
  "pinentry",
  "kwalletmanager",
  "authy",
];
export const DEFAULT_DENY_TITLES = [
  "password",
  "private browsing",
  "incognito",
  "sign in",
  "log in",
  "2fa",
  "one-time code",
];

/**
 * Orb hotkey that is free by default on each OS: Super+Space is Spotlight on
 * macOS (Cmd+Space) and the input-language switch on Windows.
 */
export function defaultOrbHotkey(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return "Alt+Space";
  if (platform === "win32") return "Ctrl+Alt+Space";
  return "Super+Space";
}

export const DEFAULT_ORB_SETTINGS: DesktopOrbSettings = {
  enabled: false,
  hotkey: defaultOrbHotkey(),
  lassoEnabled: true,
  lassoHotkey: "Super+Shift+X",
  quickActions: ["note", "task", "idea", "project", "log"],
  screenContext: { enabled: false },
  overlays: { enabled: false },
  privacy: { denyClasses: DEFAULT_DENY_CLASSES, denyTitles: DEFAULT_DENY_TITLES },
  voiceAgentId: "main",
  lassoAutoListen: false,
  updatedAt: 0,
};

export function desktopOrbSettingsPath(stateDir: string = resolveStateDir()): string {
  return path.join(stateDir, "desktop-orb.json");
}

function strList(v: unknown, fallback: string[], max = 40): string[] {
  if (!Array.isArray(v)) return fallback;
  return v
    .map((x) => String(x ?? "").trim())
    .filter(Boolean)
    .slice(0, max);
}

/** Merge a partial/untrusted object onto `base`, validating every field. Throws on a bad hotkey. */
export function mergeOrbSettings(base: DesktopOrbSettings, patch: unknown): DesktopOrbSettings {
  const p = (patch && typeof patch === "object" ? patch : {}) as Record<string, unknown>;
  const next: DesktopOrbSettings = {
    ...base,
    screenContext: { ...base.screenContext },
    overlays: { ...base.overlays },
    privacy: { ...base.privacy },
  };
  if (typeof p.enabled === "boolean") next.enabled = p.enabled;
  if (typeof p.lassoEnabled === "boolean") next.lassoEnabled = p.lassoEnabled;
  if (typeof p.lassoAutoListen === "boolean") next.lassoAutoListen = p.lassoAutoListen;
  if (typeof p.voiceAgentId === "string") {
    const id = p.voiceAgentId.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id))
      throw new Error("voiceAgentId: not an agent id");
    next.voiceAgentId = id;
  }
  if (typeof p.hotkey === "string") next.hotkey = normalizeHotkey(p.hotkey);
  if (typeof p.lassoHotkey === "string") next.lassoHotkey = normalizeHotkey(p.lassoHotkey);
  if (Array.isArray(p.quickActions)) {
    const kinds = p.quickActions.filter((k): k is QuickActionKind =>
      (QUICK_ACTION_KINDS as readonly string[]).includes(String(k)),
    );
    next.quickActions = [...new Set(kinds)];
  }
  const sc = p.screenContext as Record<string, unknown> | undefined;
  if (sc && typeof sc === "object") {
    if (typeof sc.enabled === "boolean") next.screenContext.enabled = sc.enabled;
    if (typeof sc.maxFps === "number" && Number.isFinite(sc.maxFps))
      next.screenContext.maxFps = Math.max(0.05, Math.min(2, sc.maxFps));
  }
  const ov = p.overlays as Record<string, unknown> | undefined;
  if (ov && typeof ov === "object" && typeof ov.enabled === "boolean")
    next.overlays.enabled = ov.enabled;
  const pr = p.privacy as Record<string, unknown> | undefined;
  if (pr && typeof pr === "object") {
    next.privacy.denyClasses = strList(pr.denyClasses, next.privacy.denyClasses);
    next.privacy.denyTitles = strList(pr.denyTitles, next.privacy.denyTitles);
  }
  if (next.hotkey === next.lassoHotkey)
    throw new Error("the orb hotkey and the lasso hotkey must differ");
  return next;
}

export function loadOrbSettings(file: string = desktopOrbSettingsPath()): DesktopOrbSettings {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf-8")) as unknown;
    try {
      return mergeOrbSettings(DEFAULT_ORB_SETTINGS, raw);
    } catch {
      // A hand-edited bad hotkey must not brick the feature: keep the rest, reset keys.
      const r = { ...(raw as Record<string, unknown>) };
      delete r.hotkey;
      delete r.lassoHotkey;
      return mergeOrbSettings(DEFAULT_ORB_SETTINGS, r);
    }
  } catch {
    return { ...DEFAULT_ORB_SETTINGS };
  }
}

export function saveOrbSettings(
  next: DesktopOrbSettings,
  file: string = desktopOrbSettingsPath(),
): DesktopOrbSettings {
  const out = { ...next, updatedAt: Date.now() };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return out;
}
