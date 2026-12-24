/**
 * Skydive-style live strip for the orb (pure, unit-tested):
 *   - the caller's live partial transcript (stable words + tentative tail),
 *     from the voice call's streaming STT (local-call-session.ts)
 *   - "interrupted": the caller barged in over the agent (the session cancels
 *     TTS on the first real words and drops back to listening)
 *   - the agent's current action line, from the gateway's desktopOrb.action
 *     event (src/desktop/orb/orb-actions.ts), and whether the orb should
 *     relay it to the desktop host (glide + ring)
 */

export type LiveLine = { who: "you" | "agent"; text: string; final: boolean; stable?: string };

export interface PartialWords {
  stable: string;
  tentative: string;
}

/** The caller's line still being spoken (last line, "you", not final) → words. */
export function livePartial(lines: readonly LiveLine[]): PartialWords | null {
  const last = lines[lines.length - 1];
  if (!last || last.who !== "you" || last.final || !last.text.trim()) return null;
  const text = last.text.trim();
  const stable = (last.stable ?? "").trim();
  if (stable && text.startsWith(stable)) return { stable, tentative: text.slice(stable.length).trim() };
  return { stable: "", tentative: text };
}

/**
 * Barge-in detection from call-state transitions: the agent was speaking (or
 * thinking with audio about to play) and drops to listening while the caller's
 * partial line is live → interrupted. Speaking → listening without a live
 * partial is just the end of a reply.
 */
export function detectBargeIn(prevAgentState: string | null, nextAgentState: string | null, lines: readonly LiveLine[]): boolean {
  if (nextAgentState !== "listening") return false;
  if (prevAgentState !== "speaking" && prevAgentState !== "thinking") return false;
  return livePartial(lines) !== null;
}

export interface OrbActionEventLite {
  phase: "start" | "end";
  toolCallId: string;
  label?: string;
  agentId?: string;
  sessionKey?: string;
  tool?: string;
  target?: { x: number; y: number; width: number; height: number };
  point?: boolean;
  holdMs?: number;
  isError?: boolean;
}

export function parseOrbAction(raw: unknown): OrbActionEventLite | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if ((o.phase !== "start" && o.phase !== "end") || typeof o.toolCallId !== "string") return null;
  return o as unknown as OrbActionEventLite;
}

/** Does this action belong to what the orb is showing? */
export function actionIsOurs(ev: OrbActionEventLite, callAgentId: string | null): boolean {
  // Something is being done on the user's screen: always shown.
  if (ev.target) return true;
  if (!callAgentId) return false;
  return ev.agentId === callAgentId;
}

/**
 * The current action line: the newest started-but-not-ended action, shown for
 * at least `minMs` so fast tools are still readable.
 */
export class ActionTracker {
  private open = new Map<string, { label: string; at: number }>();
  private shownAt = 0;
  private shown = "";

  constructor(private readonly minMs = 900) {}

  apply(ev: OrbActionEventLite, now: number): void {
    if (ev.phase === "start") {
      this.open.set(ev.toolCallId, { label: ev.label || "Working…", at: now });
      this.shown = ev.label || "Working…";
      this.shownAt = now;
    } else this.open.delete(ev.toolCallId);
  }

  /** The line to show now ("" = nothing). */
  label(now: number): string {
    let newest: { label: string; at: number } | null = null;
    for (const v of this.open.values()) if (!newest || v.at >= newest.at) newest = v;
    if (newest) return newest.label;
    return now - this.shownAt < this.minMs ? this.shown : "";
  }

  /** When the line may change next (for a re-render timer); null = stable. */
  nextChangeAt(): number | null {
    return this.open.size === 0 && this.shown ? this.shownAt + this.minMs : null;
  }

  reset(): void {
    this.open.clear();
    this.shown = "";
    this.shownAt = 0;
  }
}

/** The host "act" message for an action event (null when nothing moves on screen). */
export function hostActMessage(ev: OrbActionEventLite, reducedMotion: boolean): Record<string, unknown> | null {
  if (ev.phase === "start" && !ev.target) return null;
  return {
    phase: ev.phase,
    id: ev.toolCallId,
    label: ev.label ?? "",
    ...(ev.target ? { target: ev.target } : {}),
    ...(ev.point ? { point: true } : {}),
    ...(ev.holdMs ? { holdMs: ev.holdMs } : {}),
    reducedMotion,
  };
}
