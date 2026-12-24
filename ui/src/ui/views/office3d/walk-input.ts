/**
 * First-person "Walk" input state machine for the 3D Agent Office.
 *
 * Pure logic (no three.js, no DOM globals) so it can be unit-tested:
 *   - phases: off → free (mouse visible) ⇄ look (pointer locked, mouse turns the view)
 *   - Ctrl toggles free/look, a click on the 3D view re-captures, Esc exits
 *   - key routing: ignores typing targets (incl. inside shadow DOM via composedPath),
 *     tells the caller which keys to swallow so global app hotkeys don't fire
 *   - collision helpers: slide along walls, find a guaranteed-walkable spawn
 */

export type WalkPhase = "off" | "free" | "look";
export type WalkAction = "none" | "exit" | "free" | "capture" | "interact";

/** Keys that move the walker (normalised names). */
export const MOVE_KEYS = new Set(["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", "shift"]);

export const LOOK_SENSITIVITY = 0.0022; // rad per mouse count
export const PITCH_LIMIT = 1.35; // ~77°
/** Chrome sometimes reports a huge movementX/Y on the first event after locking — drop those. */
const SPIKE = 250;

type KeyLike = Pick<KeyboardEvent, "key" | "code" | "repeat" | "ctrlKey" | "metaKey" | "altKey"> & { composedPath?: () => EventTarget[] };

/** Normalised key name: layout-independent for letters (uses `code`), "space", "control", "shift", "escape". */
export function keyName(e: Pick<KeyboardEvent, "key" | "code">): string {
  const code = e.code || "";
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (code === "Space" || e.key === " ") return "space";
  if (code.startsWith("Shift") || e.key === "Shift") return "shift";
  if (code.startsWith("Control") || e.key === "Control") return "control";
  if (code.startsWith("Arrow")) return code.toLowerCase();
  return (e.key || code).toLowerCase();
}

/** True when the event comes from something the user types into (input, textarea, select, contenteditable) — even inside shadow roots. */
export function isTypingTarget(e: { composedPath?: () => EventTarget[]; target?: EventTarget | null }): boolean {
  const path = e.composedPath?.() ?? (e.target ? [e.target] : []);
  for (const n of path) {
    const el = n as Partial<HTMLElement> & { tagName?: string; isContentEditable?: boolean; getAttribute?: (k: string) => string | null };
    if (!el || typeof el.tagName !== "string") continue;
    const tag = el.tagName.toUpperCase();
    if (tag === "TEXTAREA" || tag === "SELECT") return true;
    if (tag === "INPUT") {
      const type = (el.getAttribute?.("type") || "text").toLowerCase();
      if (!["button", "checkbox", "radio", "range", "reset", "submit", "color", "file", "image"].includes(type)) return true;
    }
    if (el.isContentEditable) return true;
    const ce = el.getAttribute?.("contenteditable");
    if (ce != null && ce !== "false") return true;
  }
  return false;
}

export class WalkInput {
  phase: WalkPhase = "off";
  readonly keys = new Set<string>();
  /** Set when WE release the pointer lock (Ctrl / exit) so the lock-change isn't read as the user's Esc. */
  private expectUnlock = false;

  get active(): boolean {
    return this.phase !== "off";
  }

  /** Enter walk mode. Starts "free"; becomes "look" once the pointer lock actually engages. */
  enter(): void {
    this.phase = "free";
    this.keys.clear();
    this.expectUnlock = false;
  }

  /** Leave walk mode. Returns true when the caller should release the pointer lock. */
  exit(): boolean {
    const wasLocked = this.phase === "look";
    this.phase = "off";
    this.keys.clear();
    this.expectUnlock = wasLocked;
    return wasLocked;
  }

  /** Ask to free the mouse (e.g. to type in a chat popover). Returns true when the lock must be released. */
  free(): boolean {
    if (this.phase !== "look") return false;
    this.phase = "free";
    this.expectUnlock = true;
    return true;
  }

  /**
   * Route a keydown. `handled` → the caller must preventDefault + stopImmediatePropagation
   * (so app-wide hotkeys never see it); `action` → what the camera should do.
   */
  keyDown(e: KeyLike): { handled: boolean; action: WalkAction } {
    if (!this.active) return { handled: false, action: "none" };
    if (isTypingTarget(e)) return { handled: false, action: "none" };
    const k = keyName(e);
    if (k === "control") {
      if (e.repeat) return { handled: true, action: "none" };
      if (this.phase === "look") {
        this.free();
        return { handled: true, action: "free" };
      }
      return { handled: true, action: "capture" };
    }
    // Browser / OS shortcuts (Ctrl+C, Cmd+R, Alt+Tab…) pass through untouched.
    if (e.metaKey || e.altKey || (e.ctrlKey && !MOVE_KEYS.has(k))) return { handled: false, action: "none" };
    if (k === "escape") return { handled: true, action: "exit" };
    if (k === "space" || k === "e") return { handled: true, action: e.repeat ? "none" : "interact" };
    if (MOVE_KEYS.has(k)) {
      this.keys.add(k);
      return { handled: true, action: "none" };
    }
    // Tab (focus HUD) and F-keys keep working; every other plain key is swallowed during Walk.
    if (k === "tab" || /^f\d{1,2}$/.test(k)) return { handled: false, action: "none" };
    return { handled: true, action: "none" };
  }

  keyUp(e: Pick<KeyboardEvent, "key" | "code">): boolean {
    const k = keyName(e);
    const had = this.keys.delete(k);
    return this.active && (had || MOVE_KEYS.has(k) || k === "control");
  }

  /** Blur / tab hidden: never leave a key "stuck down". */
  releaseAll(): void {
    this.keys.clear();
  }

  /**
   * Pointer-lock state changed. An unlock we didn't ask for means the browser ate Esc
   * (it never delivers Esc to the page while locked) → exit; if the window lost focus → just free.
   */
  lockChanged(locked: boolean, pageFocused: boolean): WalkAction {
    if (!this.active) {
      this.expectUnlock = false;
      return "none";
    }
    if (locked) {
      this.phase = "look";
      this.expectUnlock = false;
      return "none";
    }
    if (this.expectUnlock) {
      this.expectUnlock = false;
      this.phase = "free";
      return "none";
    }
    if (this.phase === "look") {
      this.phase = "free";
      this.keys.clear();
      return pageFocused ? "exit" : "none";
    }
    return "none";
  }

  /** Mouse delta (pointer-locked movementX/Y) → new yaw/pitch. No-op unless looking. */
  look(yaw: number, pitch: number, dx: number, dy: number, sens = LOOK_SENSITIVITY): { yaw: number; pitch: number } {
    if (this.phase !== "look" || !Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) > SPIKE || Math.abs(dy) > SPIKE) return { yaw, pitch };
    return { yaw: yaw - dx * sens, pitch: clampPitch(pitch - dy * sens) };
  }

  /** Desired move in camera space: forward (+ = ahead), strafe (+ = right), run. */
  intent(touch: { x: number; y: number } = { x: 0, y: 0 }): { forward: number; strafe: number; run: boolean } {
    const k = this.keys;
    let forward = (k.has("w") || k.has("arrowup") ? 1 : 0) - (k.has("s") || k.has("arrowdown") ? 1 : 0) - touch.y;
    let strafe = (k.has("d") || k.has("arrowright") ? 1 : 0) - (k.has("a") || k.has("arrowleft") ? 1 : 0) + touch.x;
    const len = Math.hypot(forward, strafe);
    if (len > 1) {
      forward /= len;
      strafe /= len;
    }
    return { forward, strafe, run: k.has("shift") };
  }
}

export function clampPitch(p: number): number {
  return Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, p));
}

/**
 * Move (x,z) by (dx,dz) with wall sliding: full move if free, else the axis that is free,
 * else stay. If the start is already blocked (stuck in a footprint), any move is allowed so
 * the walker can always step out.
 */
export function slideMove(x: number, z: number, dx: number, dz: number, blocked: (x: number, z: number) => boolean): [number, number] {
  if (blocked(x, z)) return [x + dx, z + dz];
  if (!blocked(x + dx, z + dz)) return [x + dx, z + dz];
  // Slide: keep the component that is free (prefer the larger one).
  const tryX = (): [number, number] | null => (dx !== 0 && !blocked(x + dx, z) ? [x + dx, z] : null);
  const tryZ = (): [number, number] | null => (dz !== 0 && !blocked(x, z + dz) ? [x, z + dz] : null);
  const r = Math.abs(dx) >= Math.abs(dz) ? (tryX() ?? tryZ()) : (tryZ() ?? tryX());
  return r ?? [x, z];
}

/** Nearest point (on a `step` grid, spiralling out to `maxRadius` m) where the walker isn't blocked. */
export function findClearSpot(x: number, z: number, blocked: (x: number, z: number) => boolean, step = 0.25, maxRadius = 8): [number, number] | null {
  if (!blocked(x, z)) return [x, z];
  const rings = Math.ceil(maxRadius / step);
  for (let r = 1; r <= rings; r++) {
    let best: [number, number] | null = null;
    let bestD = Infinity;
    for (let i = -r; i <= r; i++)
      for (let j = -r; j <= r; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
        const px = x + i * step;
        const pz = z + j * step;
        if (blocked(px, pz)) continue;
        const d = i * i + j * j;
        if (d < bestD) {
          bestD = d;
          best = [px, pz];
        }
      }
    if (best) return best;
  }
  return null;
}
