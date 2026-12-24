/** Default AgentSkin per agent id — pure (no three.js), shared by the 3D rig and the data binding. */
import type { AgentSkin } from "./types";

export function hashId(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export const HAIR_TONES = ["#1b1410", "#3b2416", "#6b4423", "#b98a4e", "#d9c08a", "#8a8a8a", "#2a2a33"];

/** Deterministic default skin for an agent id (used when the layout has none). */
export function defaultSkin(agentId: string, name?: string): AgentSkin {
  const h = hashId(agentId);
  const outfits: AgentSkin["outfit"][] = ["suit", "hoodie", "casual", "streetwear", "lab", "suit", "casual"];
  const accessories: NonNullable<AgentSkin["accessory"]>[] = ["none", "glasses", "headset", "none", "watch", "cap", "chain", "glasses"];
  const palette = ["#2f4f8f", "#8f2f3a", "#2f7a5a", "#5a3f8f", "#c98a2e", "#2a2a2e", "#3a6f8f", "#7a5a3a", "#b0476a", "#456b2f"];
  return {
    agentId,
    displayName: name,
    bodyColor: palette[h % palette.length]!,
    outfit: outfits[(h >>> 4) % outfits.length]!,
    hair: HAIR_TONES[(h >>> 8) % HAIR_TONES.length],
    accessory: accessories[(h >>> 12) % accessories.length],
  };
}
