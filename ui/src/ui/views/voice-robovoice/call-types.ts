/**
 * Live audio read-out of the current voice call (mic + agent levels), shared by
 * the local call session and the Voice page views.
 */

import { SILENT_LEVELS, type AudioLevels } from "./live-state.js";

export type RoomLevels = { mic: AudioLevels; agentLevel: number; userSpeaking: boolean; agentSpeaking: boolean };
export const SILENT_ROOM: RoomLevels = { mic: SILENT_LEVELS, agentLevel: 0, userSpeaking: false, agentSpeaking: false };

/** One voice turn as InfiniBot ran it (its share of the latency). */
export type VoiceTurnDiag = {
  at: string;
  agentId: string;
  backend: string;
  trust: string;
  ok: boolean;
  firstTokenMs: number | null;
  totalMs: number;
  error?: string;
  path?: "fast" | "agent" | "fast+agent" | "cli";
  model?: string;
  prepMs?: number;
  firstSentenceMs?: number | null;
  agentPrepMs?: number | null;
  agentFirstTokenMs?: number | null;
  fastError?: string;
  call?: string;
};
