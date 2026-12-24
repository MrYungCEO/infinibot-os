/**
 * Proximity-voice focus: WHICH agent hears the user right now.
 *
 * Pure maths (no three.js, no DOM) so it is unit-tested directly:
 *   - nearest agent to the LISTENER point (camera in Walk, the look point in
 *     Overview / Room / Follow), measured on the floor plane;
 *   - in Walk, agents inside a ~35° cone of where you face win over nearer
 *     ones behind you;
 *   - a max range (default 8 m) — beyond it nobody is in focus;
 *   - hysteresis so focus doesn't flicker between two agents at similar range;
 *   - a PIN (click / E on an agent) holds focus until you walk out of range;
 *   - a LOCK (set at the start of an utterance) holds focus until the
 *     utterance has been sent, wherever you move meanwhile.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface FocusCandidate {
  id: string;
  /** Agent head / anchor in world space. */
  pos: Vec3;
  /** A wall stands between you and this agent: it can't hear you (a pin still holds). */
  blocked?: boolean;
}

export interface FocusInput {
  listener: Vec3;
  /** Camera forward (any length; only x/z are used). */
  forward: Vec3;
  /** Walk = first person: the facing cone applies. */
  walk: boolean;
  agents: readonly FocusCandidate[];
  /** Focus from the previous frame (hysteresis). */
  current?: string | null;
  /** Click / E pin. Held while it stays within pinRange. */
  pinned?: string | null;
  /** Locked for an in-flight utterance: always wins while present. */
  locked?: string | null;
  opts?: Partial<FocusOptions>;
}

export interface FocusOptions {
  /** Max distance (m) at which an agent can hear you. */
  range: number;
  /** Half-angle (deg) of the Walk facing cone. */
  coneDeg: number;
  /** A new candidate must be this much "closer" (score ratio) to steal focus. */
  hysteresis: number;
  /** Extra metres the current focus may drift past `range` before it drops. */
  rangeSlack: number;
  /** Penalty multiplier for agents outside the facing cone (Walk). */
  offConePenalty: number;
  /** A pin holds while the agent is within range × this. */
  pinRangeFactor: number;
}

export const FOCUS_DEFAULTS: FocusOptions = {
  range: 8,
  coneDeg: 35,
  hysteresis: 0.8,
  rangeSlack: 0.75,
  offConePenalty: 1.9,
  pinRangeFactor: 1.25,
};

export interface FocusResult {
  id: string | null;
  /** Floor distance (m) to the focused agent (Infinity when none). */
  distance: number;
  /** 1 = clearly heard … 0 = at the range edge (drives the reach ring + outline). */
  reach: number;
  /** Why this agent: nearest / facing / pinned / locked / held (hysteresis). */
  reason: "none" | "nearest" | "facing" | "pinned" | "locked" | "held";
  /** Nearest agent even when out of range (for the "move closer" hint). */
  nearestId: string | null;
  nearestDistance: number;
  /** Pin dropped this frame (walked away) — the caller clears its pin. */
  pinDropped?: boolean;
}

export function floorDistance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/** Angle (deg) between the forward vector and the direction to `p`, on the floor. */
export function facingAngleDeg(listener: Vec3, forward: Vec3, p: Vec3): number {
  const fx = forward.x;
  const fz = forward.z;
  const dx = p.x - listener.x;
  const dz = p.z - listener.z;
  const fl = Math.hypot(fx, fz);
  const dl = Math.hypot(dx, dz);
  if (fl < 1e-6 || dl < 1e-6) return 0;
  const c = Math.max(-1, Math.min(1, (fx * dx + fz * dz) / (fl * dl)));
  return (Math.acos(c) * 180) / Math.PI;
}

/** 1 inside the comfortable half of the range, easing to 0 at the edge. */
export function reachFor(distance: number, range: number): number {
  if (!Number.isFinite(distance) || distance >= range) return 0;
  const start = range * 0.45;
  if (distance <= start) return 1;
  const t = (distance - start) / (range - start);
  return 1 - t * t * (3 - 2 * t);
}

export function selectFocus(input: FocusInput): FocusResult {
  const o: FocusOptions = { ...FOCUS_DEFAULTS, ...input.opts };
  const scored = input.agents.map((a) => {
    const d = floorDistance(input.listener, a.pos);
    const ang = input.walk ? facingAngleDeg(input.listener, input.forward, a.pos) : 0;
    const inCone = !input.walk || ang <= o.coneDeg || d < 1.2;
    return { id: a.id, d, inCone, blocked: !!a.blocked, score: inCone ? d : d * o.offConePenalty };
  });
  let nearestId: string | null = null;
  let nearestDistance = Infinity;
  for (const s of scored) {
    if (!s.blocked && s.d < nearestDistance) {
      nearestDistance = s.d;
      nearestId = s.id;
    }
  }
  const base = { nearestId, nearestDistance };
  const result = (id: string, d: number, reason: FocusResult["reason"], extra: Partial<FocusResult> = {}): FocusResult => ({
    id,
    distance: d,
    reach: reachFor(d, o.range),
    reason,
    ...base,
    ...extra,
  });
  const byId = new Map(scored.map((s) => [s.id, s]));

  // 1) An utterance in flight keeps its addressee, wherever you've moved.
  if (input.locked) {
    const s = byId.get(input.locked);
    return result(input.locked, s?.d ?? Infinity, "locked");
  }
  // 2) A pin holds until you walk away from that agent.
  let pinDropped = false;
  if (input.pinned) {
    const s = byId.get(input.pinned);
    if (s && s.d <= o.range * o.pinRangeFactor) return result(s.id, s.d, "pinned");
    pinDropped = true;
  }
  // 3) Best scored candidate within range.
  const inRange = scored.filter((s) => s.d <= o.range && !s.blocked).sort((a, b) => a.score - b.score);
  const best = inRange[0];
  const cur = input.current ? byId.get(input.current) : undefined;
  const curOk = cur && !cur.blocked && cur.d <= o.range + o.rangeSlack;
  if (!best) {
    if (curOk) return result(cur.id, cur.d, "held", { pinDropped });
    return { id: null, distance: Infinity, reach: 0, reason: "none", ...base, pinDropped };
  }
  if (curOk && cur.id !== best.id && best.score > cur.score * o.hysteresis) {
    return result(cur.id, cur.d, "held", { pinDropped });
  }
  return result(best.id, best.d, input.walk && best.inCone && scored.some((s) => s.d < best.d && !s.inCone) ? "facing" : "nearest", { pinDropped });
}
