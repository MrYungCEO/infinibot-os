/**
 * Avatar pose maths — joint targets per pose and the status-ring pulse. Pure,
 * shared by the web avatar (avatars.ts) and the instanced native one
 * (native/avatar-lite.ts) so both walk, type and wave the same way.
 */
export type AvatarPose = "stand" | "walk" | "sit" | "type" | "think" | "wave" | "raise" | "slump";

const SEATED: ReadonlySet<AvatarPose> = new Set(["sit", "type", "think", "raise", "slump"]);
export const isSeatedPose = (p: AvatarPose): boolean => SEATED.has(p);

/** Desk pose for a run phase: the state is readable from across the room. */
export function deskPose(status: string, phase?: string): AvatarPose {
  if (phase === "approval") return "raise";
  if (phase === "blocked" || phase === "failed" || status === "error") return "slump";
  if (status === "waiting") return "raise";
  if (status === "working") return "type";
  if (status === "thinking") return "think";
  return "sit";
}

/** Standing hip height (m). */
export const HIP_H = 0.9;

export const SKIN_TONES = [0xf2d0b5, 0xe7b897, 0xc99872, 0xa87452, 0x7d5236, 0x5a3a26];

export const STATUS_COLORS: Record<string, number> = {
  working: 0x3ddc84,
  thinking: 0xffb547,
  idle: 0x8fa6c4,
  waiting: 0xb48bff,
  error: 0xff5a5a,
  // Office run phases (run-phase.ts PHASE_CSS)
  tool: 0xe9c46a,
  approval: 0xffb547,
  blocked: 0xff5a5a,
  failed: 0xff4d4d,
  audit: 0xb48bff,
  done: 0x3ddc84,
};

export interface RigPose {
  hipL: number; hipR: number; kneeL: number; kneeR: number;
  shL: number; shR: number; elL: number; elR: number;
  shLz: number; shRz: number;
  bob: number; lean: number; head: number; y: number;
}

export const newRigPose = (): RigPose => ({ hipL: 0, hipR: 0, kneeL: 0, kneeR: 0, shL: 0, shR: 0, elL: 0, elR: 0, shLz: 0, shRz: 0, bob: 0, lean: 0, head: 0, y: 0 });

/** Joint targets for a pose at time `t` (gait from `phase`). */
export function solvePose(o: RigPose, p: AvatarPose, t: number, phase: number, seatY: number): RigPose {
  const sitting = isSeatedPose(p);
  o.hipL = o.hipR = o.kneeL = o.kneeR = o.shL = o.shR = 0;
  o.shLz = -0.08;
  o.shRz = 0.08;
  o.elL = o.elR = -0.15;
  o.bob = 0;
  o.lean = 0;
  o.head = Math.sin(t * 0.7) * 0.03;
  if (p === "walk") {
    const s = Math.sin(phase);
    o.hipL = s * 0.55;
    o.hipR = -s * 0.55;
    o.kneeL = Math.max(0, -s) * 0.9 + 0.1;
    o.kneeR = Math.max(0, s) * 0.9 + 0.1;
    o.shL = -s * 0.5;
    o.shR = s * 0.5;
    o.elL = o.elR = -0.45;
    o.bob = Math.abs(Math.cos(phase)) * 0.045;
    o.lean = 0.05;
  } else if (sitting) {
    o.hipL = o.hipR = -1.5;
    o.kneeL = o.kneeR = 1.45;
    if (p === "type") {
      o.shL = -0.75 + Math.sin(t * 11) * 0.04;
      o.shR = -0.75 + Math.sin(t * 13 + 1) * 0.04;
      o.elL = o.elR = -0.9;
      o.shLz = -0.18;
      o.shRz = 0.18;
      o.lean = 0.12;
      o.head = 0.12 + Math.sin(t * 0.9) * 0.03;
    } else if (p === "think") {
      o.shR = -1.2;
      o.elR = -2.2;
      o.shRz = 0.35;
      o.head = -0.12 + Math.sin(t * 0.6) * 0.05;
    } else if (p === "raise") {
      // Hand up: this agent needs an answer.
      o.shR = -2.75 + Math.sin(t * 2.2) * 0.08;
      o.shRz = 0.12 + Math.sin(t * 2.2) * 0.1;
      o.elR = -0.25;
      o.shL = -0.6;
      o.elL = -0.9;
      o.lean = -0.02;
      o.head = -0.1;
    } else if (p === "slump") {
      // Head in hands: blocked or failed.
      o.shL = o.shR = -1.05;
      o.elL = o.elR = -1.95;
      o.shLz = 0.12;
      o.shRz = -0.12;
      o.lean = 0.3 + Math.sin(t * 0.8) * 0.015;
      o.head = 0.42;
    } else {
      o.shL = o.shR = -0.35;
      o.elL = o.elR = -0.7;
      o.lean = -0.08;
    }
  } else if (p === "wave") {
    o.shR = -0.3;
    o.shRz = 2.5 + Math.sin(t * 8) * 0.25;
    o.elR = -0.4;
  } else {
    // stand: breathing + weight shift
    o.bob = Math.sin(t * 1.6) * 0.006;
    o.shLz = -0.1 + Math.sin(t * 1.6) * 0.02;
    o.shRz = 0.1 - Math.sin(t * 1.6) * 0.02;
  }
  o.y = sitting ? seatY + 0.47 - HIP_H : 0;
  return o;
}

/** Status ring under the feet: running phases pop, idle agents stay dim. */
export function ringPulse(st: string, t: number, selected: boolean): { opacity: number; scale: number } {
  const pulse =
    st === "working" || st === "tool" ? 0.8 + Math.sin(t * 4) * 0.2
    : st === "thinking" ? 0.7 + Math.sin(t * 2.5) * 0.25
    : st === "approval" || st === "waiting" ? 0.55 + Math.abs(Math.sin(t * 3.2)) * 0.45
    : st === "audit" ? 0.75 + Math.sin(t * 2) * 0.25
    : st === "blocked" || st === "failed" || st === "error" ? 0.6 + Math.abs(Math.sin(t * 6)) * 0.4
    : st === "done" ? 1
    : 0.28;
  const grow = st === "approval" || st === "waiting" ? 1.08 + Math.abs(Math.sin(t * 3.2)) * 0.18 : st === "audit" || st === "done" ? 1.15 : st === "idle" ? 0.9 : 1;
  return selected ? { opacity: 1, scale: 1.25 + Math.sin(t * 5) * 0.05 } : { opacity: pulse, scale: grow };
}
