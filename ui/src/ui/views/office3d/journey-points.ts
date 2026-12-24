/**
 * Where each journey stage happens on the floor: review spots in the Auditor
 * room, the spot next to the spawner, the way out. Shared by the web scene and
 * the native one.
 */
import type { Errand } from "./agents";
import type { JourneyStage } from "./comms-model";
import type { Verdict } from "./run-phase";
import { roomWithRole } from "./role-rooms";
import type { BuiltOffice } from "./scene-builder";
import type { OfficeLayout } from "./types";

/** Journey stage per occupant (view → scene): where it should physically be. */
export interface JourneyCue {
  id: string;
  stage: JourneyStage;
  /** Occupant to report to (spawner). */
  spawnerId?: string;
  verdict?: Verdict | null;
}

/** Review spots in front of the Auditor room's verdict screen. */
export function auditSpotsFor(layout: OfficeLayout, office: BuiltOffice): Array<{ x: number; z: number; rot: number }> {
  const audit = roomWithRole(layout, "audit");
  const out: Array<{ x: number; z: number; rot: number }> = [];
  if (!audit) return out;
  const cols = Math.max(2, Math.min(5, Math.floor((audit.w - 1.2) / 1.1)));
  for (let row = 0; row < 2; row++)
    for (let c = 0; c < cols; c++) {
      const x = audit.x + 0.9 + ((audit.w - 1.8) * (c + 0.5)) / cols;
      const z = audit.z + 1.55 + row * 0.95;
      const free = office.nav.walkable(x, z) ? [x, z] : office.nav.nearestFree(x, z, 2);
      if (free) out.push({ x: free[0]!, z: free[1]!, rot: Math.PI });
    }
  return out;
}

/** Just inside the entrance (or the lobby centre): where runs walk in and leave. */
export function exitPointFor(layout: OfficeLayout, office: BuiltOffice): { x: number; z: number } | null {
  const lobby = roomWithRole(layout, "command") ?? layout.rooms.find((r) => r.kind === "lobby");
  const entrance = office.walls.find((w) => w.doors.some((d) => d.entrance));
  if (entrance) {
    const d = entrance.doors.find((x) => x.entrance)!;
    const mid = (d.from + d.to) / 2;
    const out = entrance.outward ?? { x: 0, z: 1 };
    return entrance.axis === "x" ? { x: mid, z: entrance.at - out.z * 0.9 } : { x: entrance.at - out.x * 0.9, z: mid };
  }
  return lobby ? { x: lobby.x + lobby.w / 2, z: lobby.z + lobby.d / 2 } : null;
}

export function errandForCue(
  c: JourneyCue,
  slot: number,
  auditSpots: ReadonlyArray<{ x: number; z: number; rot: number }>,
  exit: { x: number; z: number } | null,
  positionOf: (id: string) => { x: number; z: number } | null,
): Errand | null {
  switch (c.stage) {
    case "to-audit":
    case "audit":
    case "verdict": {
      const sp = auditSpots[slot % Math.max(1, auditSpots.length)];
      if (!sp) return null;
      return { stage: "to-audit", x: sp.x, z: sp.z, rot: sp.rot, label: c.stage === "verdict" ? "Verdict in" : "In the Auditor room", pose: "stand" };
    }
    case "to-spawner":
    case "report": {
      const p = c.spawnerId ? positionOf(c.spawnerId) : null;
      const me = positionOf(c.id);
      if (!p || !me) return null;
      const dx = me.x - p.x;
      const dz = me.z - p.z;
      const d = Math.hypot(dx, dz) || 1;
      const x = p.x + (dx / d) * 1.0;
      const z = p.z + (dz / d) * 1.0;
      return { stage: "to-spawner", x, z, rot: Math.atan2(p.x - x, p.z - z), label: "Reporting back", pose: c.stage === "report" ? "wave" : "stand" };
    }
    case "leave":
      return exit ? { stage: "leave", x: exit.x, z: exit.z, rot: 0, label: "Heading out" } : null;
    default:
      return null;
  }
}
