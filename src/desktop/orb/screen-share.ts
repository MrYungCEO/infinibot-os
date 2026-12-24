/**
 * Voice-call screen context (desktop orb phase 2).
 *
 * Privacy contract:
 *   - OFF unless Setup › Desktop orb › "Allow screen context" is on, AND the
 *     user taps "Share screen" in that call (per-call opt-in, never sticky).
 *   - While a share is live the orb shell shows the "Screen shared · Stop" pill
 *     on top of everything; one click stops it.
 *   - Only the agent the call is with (its session) can look. A look grabs the
 *     monitor under the cursor, blacks out private windows, and goes straight
 *     into the tool result — nothing is written to disk or cached here.
 *   - A share ends on Stop, when the call ends, or after 30 minutes.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  detectPlatform,
  ensureShellConfig,
  findOrbShellScript,
  orbRuntimeDir,
  shellRequestRaw,
} from "./controller.js";
import { loadOrbSettings } from "./settings.js";

export const SHARE_MAX_MS = 30 * 60_000;

export interface ScreenShare {
  agentId: string;
  sessionKey: string | null;
  label: string;
  startedAt: number;
  expiresAt: number;
}

export interface ScreenFrame {
  mimeType: string;
  data: string;
  width: number;
  height: number;
  monitor: { name: string; x: number; y: number; width: number; height: number };
  imageToLogical: number;
  privateHidden: number;
}

let share: ScreenShare | null = null;
let lastFrame: Pick<ScreenFrame, "monitor" | "imageToLogical" | "width" | "height"> | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
let clock = () => Date.now();

/** Tests. */
export function __setScreenShareClockForTest(fn: (() => number) | null): void {
  clock = fn ?? (() => Date.now());
}
export function __resetScreenShareForTest(): void {
  share = null;
  lastFrame = null;
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimer = null;
}

export function currentShare(): ScreenShare | null {
  if (share && clock() >= share.expiresAt) {
    void stopScreenShare("expired");
  }
  return share;
}

/** agent:<id>:<rest> → id (lower-case). */
export function agentIdOfSessionKey(key: string | null | undefined): string | null {
  const m = /^agent:([^:]+):/i.exec(String(key ?? ""));
  return m ? m[1].toLowerCase() : null;
}

/** Is `caller` (the tool's session) the agent this share is with? */
export function shareAllows(
  s: ScreenShare | null,
  caller: { sessionKey?: string | null; agentId?: string | null },
): boolean {
  if (!s) return false;
  const callerAgent = (
    caller.agentId ??
    agentIdOfSessionKey(caller.sessionKey) ??
    ""
  ).toLowerCase();
  if (s.sessionKey && caller.sessionKey && s.sessionKey === caller.sessionKey) return true;
  return Boolean(callerAgent) && callerAgent === s.agentId.toLowerCase();
}

async function pillMessage(msg: Record<string, unknown>): Promise<void> {
  if (detectPlatform().platform !== "hyprland") return;
  // Starts the shell when needed: the pill must be visible for the whole share.
  if (msg.op === "share-off") {
    const port = Number(process.env.INFINIBOT_GATEWAY_PORT) || 18789;
    if (!fs.existsSync(path.join(orbRuntimeDir(null), `${port}.sock`))) return;
  }
  await shellRequestRaw(msg).catch(() => undefined);
}

export async function startScreenShare(opts: {
  agentId: string;
  sessionKey?: string | null;
  label?: string;
}): Promise<ScreenShare> {
  const settings = loadOrbSettings();
  if (!settings.screenContext.enabled) {
    throw new Error(
      "Screen context is off — turn on “Allow screen context” in Setup › Desktop orb first.",
    );
  }
  const agentId = String(opts.agentId ?? "").trim();
  if (!agentId) throw new Error("agentId is required");
  const now = clock();
  share = {
    agentId,
    sessionKey: opts.sessionKey ? String(opts.sessionKey) : null,
    label: String(opts.label ?? agentId).slice(0, 60),
    startedAt: now,
    expiresAt: now + SHARE_MAX_MS,
  };
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimer = setTimeout(() => void stopScreenShare("expired"), SHARE_MAX_MS);
  expiryTimer.unref?.();
  await pillMessage({ op: "share-on", label: share.label });
  return share;
}

export async function stopScreenShare(_reason = "stopped"): Promise<void> {
  const was = share;
  share = null;
  lastFrame = null;
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimer = null;
  if (was) await pillMessage({ op: "share-off" });
}

/** Grab the screen for the sharing agent. Throws when not allowed. */
export async function lookAtScreen(caller: {
  sessionKey?: string | null;
  agentId?: string | null;
}): Promise<ScreenFrame> {
  const s = currentShare();
  if (!s)
    throw new Error(
      "The user is not sharing their screen. Ask them to tap “Share screen” in the call (the desktop orb).",
    );
  if (!shareAllows(s, caller))
    throw new Error(`The screen is shared with ${s.label}, not with this agent.`);
  const cfg = ensureShellConfig(); // privacy lists must be in place before any capture
  const frame = await new Promise<ScreenFrame>((resolve, reject) => {
    execFile(
      "python3",
      [findOrbShellScript(), "--config", cfg, "capture"],
      {
        env: { ...process.env, GDK_BACKEND: "wayland" },
        timeout: 15_000,
        maxBuffer: 32 * 1024 * 1024,
      },
      (err, stdout) => {
        if (err) return reject(new Error(`screen capture failed: ${err.message}`));
        try {
          const r = JSON.parse(String(stdout)) as ScreenFrame & { ok: boolean; error?: string };
          if (!r.ok) return reject(new Error(r.error ?? "screen capture failed"));
          resolve(r);
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      },
    );
  });
  lastFrame = {
    monitor: frame.monitor,
    imageToLogical: frame.imageToLogical,
    width: frame.width,
    height: frame.height,
  };
  return frame;
}

/** Map a rect in the last look's image pixels to global logical screen pixels. */
export function imageRectToScreen(rect: { x: number; y: number; width: number; height: number }): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  if (!lastFrame)
    throw new Error(
      'Look at the screen first (desktop_screen action "look"); highlight coordinates are pixels of that image.',
    );
  const k = lastFrame.imageToLogical;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const x = clamp(rect.x, 0, lastFrame.width);
  const y = clamp(rect.y, 0, lastFrame.height);
  const w = clamp(rect.width, 4, lastFrame.width - x);
  const h = clamp(rect.height, 4, lastFrame.height - y);
  return {
    x: Math.round(lastFrame.monitor.x + x * k),
    y: Math.round(lastFrame.monitor.y + y * k),
    width: Math.max(4, Math.round(w * k)),
    height: Math.max(4, Math.round(h * k)),
  };
}

/** Tests: set the frame geometry without capturing. */
export function __setLastFrameForTest(f: typeof lastFrame): void {
  lastFrame = f;
}

/** One line for voice turns while a share is live (the agent learns it can look). */
export function screenContextHint(caller: {
  sessionKey?: string | null;
  agentId?: string | null;
}): string | null {
  const s = currentShare();
  if (!s || !shareAllows(s, caller)) return null;
  return '[Screen context: the user is sharing their screen with you during this call. Call desktop_screen {action:"look"} to see it when it helps, and desktop_screen {action:"highlight"} to point at something. Don\'t describe the screen unprompted.]';
}
