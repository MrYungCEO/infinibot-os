/**
 * Voice orb visuals: pure helpers behind the call view / docked strip orb.
 * The orb itself is CSS (transform + opacity only); these map call state to
 * one visual state and turn raw mic / reply levels into smooth 0..1 values.
 */

export type VoiceOrbState = "idle" | "starting" | "listening" | "hearing" | "thinking" | "speaking" | "interrupted" | "error";

/** Call stage (+ the agent's own state) → the orb's visual state. */
export function voiceOrbStateOf(stage: string | null | undefined, agentState: string | null | undefined): VoiceOrbState {
  if (stage === "error") return "error";
  if (stage === "speaking" || agentState === "speaking") return "speaking";
  if (stage === "thinking" || stage === "transcribing" || agentState === "thinking") return "thinking";
  if (stage === "hearing") return "hearing";
  if (stage === "starting") return "starting";
  if (stage === "listening" || agentState === "listening") return "listening";
  return "idle";
}

/** Fast attack, slow release: rings jump with a syllable and settle softly. */
export function smoothLevel(prev: number, target: number, attack = 0.55, release = 0.14): number {
  const t = Number.isFinite(target) ? Math.min(1, Math.max(0, target)) : 0;
  const p = Number.isFinite(prev) ? Math.min(1, Math.max(0, prev)) : 0;
  const next = p + (t - p) * (t > p ? attack : release);
  return next < 0.001 ? 0 : next;
}

const MIN_BAR = 0.08;

/** Mic analyser bars (4..36 px scale) → 0..1 bar heights. */
export function micBarsScale(bars: readonly number[], count = 12): number[] {
  if (!bars.length) return Array(count).fill(MIN_BAR);
  return bars.map((h) => Math.max(MIN_BAR, Math.min(1, (h - 4) / 32)));
}

/** Reply waveform from the real reply level: centre-weighted, gently moving. */
export function agentBars(level: number, nowMs: number, count = 12): number[] {
  const lv = Math.min(1, Math.max(0, level));
  const mid = (count - 1) / 2;
  return Array.from({ length: count }, (_, i) => {
    const shape = 1 - (Math.abs(i - mid) / count) * 0.9;
    const wobble = 0.62 + 0.38 * Math.sin(nowMs / 95 + i * 0.85);
    return Math.max(MIN_BAR, Math.min(1, lv * shape * wobble * 1.25));
  });
}

/** Write bar heights straight to the meter (no re-render per frame). */
export function writeMeterBars(root: ParentNode | null | undefined, values: readonly number[]): void {
  const bars = root?.querySelectorAll?.<HTMLElement>(".meter i");
  if (!bars) return;
  bars.forEach((el, i) => el.style.setProperty("--h", (values[i] ?? MIN_BAR).toFixed(3)));
}
