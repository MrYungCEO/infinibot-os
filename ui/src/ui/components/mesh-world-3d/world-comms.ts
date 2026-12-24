/**
 * Office comms parity for the 3D mesh world. Pure (no three.js / DOM), unit-tested.
 *
 * The Agent Office (views/office3d) turns real gateway frames into signals
 * (comms-model.ts `normalizeFrame`: spawn, complete, reviewing, verdict,
 * continue, message). This maps the same signals onto the mesh world's
 * existing pools: beams between agents and rings at an agent.
 *
 *   spawn      → (already drawn by the world's own spawn hand-off beam)
 *   reviewing  → purple "in audit" ring at the run
 *   verdict    → verdict-coloured ring at the run; VERIFIED / ACCEPTED also
 *                beam a gold report from the run to the agent that spawned it
 *   message    → beam sender → receiver, coloured by channel (operator,
 *                agent mail, Auditor review)
 */
import type { CommsSignal } from "../../views/office3d/comms-model";
import { VERDICT_CSS, isGoodVerdict } from "../../views/office3d/run-phase";

export const AUDIT_HEX = 0xb48bff;
export const REPORT_HEX = 0xf5c542;
export const CHANNEL_HEX: Record<string, number> = { subagent_message: 0xff9f43, agent_bus: 0xf472b6, sessions_send: 0xf472b6, review: AUDIT_HEX };

export type WorldCommsVisual =
  | { kind: "beam"; from: string; to: string; color: number; lift: number; label: string }
  | { kind: "ring"; at: string; color: number; scale: number; label: string };

/**
 * `place(key)` returns the world key of the avatar that stands for a session
 * key (the run itself, the spawner's agent, …) or undefined when nobody is on
 * the map; "__core" means the hub (operator / unknown sender).
 */
export function worldCommsVisuals(sig: CommsSignal, place: (key: string | undefined) => string | undefined): WorldCommsVisual[] {
  switch (sig.kind) {
    case "reviewing": {
      const at = place(sig.key);
      return at ? [{ kind: "ring", at, color: AUDIT_HEX, scale: 2.4, label: `${sig.label ?? "Run"} → Auditor` }] : [];
    }
    case "verdict": {
      const at = place(sig.key);
      if (!at) return [];
      const out: WorldCommsVisual[] = [{ kind: "ring", at, color: Number.parseInt(VERDICT_CSS[sig.verdict].slice(1), 16), scale: 3, label: `${sig.label ?? "Run"}: ${sig.verdict}` }];
      const to = isGoodVerdict(sig.verdict) ? place(sig.parentKey) : undefined;
      if (to && to !== at) out.push({ kind: "beam", from: at, to, color: REPORT_HEX, lift: 1.8, label: `Report → spawner` });
      return out;
    }
    case "message": {
      const from = place(sig.from) ?? "__core";
      const to = place(sig.to);
      if (!to || from === to) return [];
      return [{ kind: "beam", from, to, color: CHANNEL_HEX[sig.via] ?? CHANNEL_HEX.agent_bus!, lift: 1.3, label: sig.text.slice(0, 60) }];
    }
    default:
      return [];
  }
}
