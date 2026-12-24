/**
 * Voice transcript → Chat page turns. Pure (no DOM): tested in node.
 *
 * The Voice page draws its transcript exactly like the Chat page
 * (<webchat-view>): same turn markup (chat/wc-turns.ts) and the same
 * stylesheet (views/webchat-styles.ts). This maps a call's transcript lines +
 * live state to the turns the Chat page draws:
 *   user       one caller utterance = one user bubble (`interim` = still being recognised)
 *   assistant  consecutive agent lines = one agent reply (markdown blocks), plus
 *              `streaming` (being written/spoken: caret), `thinking` (status
 *              row with the Chat page's dots) and `tools` (tool chips)
 *   listening  the mic is open and waiting for the caller
 */

import type { CallPhase, TranscriptLine } from "./console-state.js";
import type { AgentVoiceState, ToolStatus } from "./live-state.js";

export type VoiceChatInput = {
  transcript: TranscriptLine[];
  phase: CallPhase;
  agentState: AgentVoiceState | null;
  tool: ToolStatus | null;
  muted: boolean;
};

export type VoiceChatTurn =
  | {
      kind: "user";
      key: string;
      text: string;
      at: number;
      interim: boolean;
      /** Interim only (streaming STT): leading words already stable — the model is warming on them. */
      stable?: string;
    }
  | { kind: "assistant"; key: string; texts: string[]; at: number; streaming: boolean; thinking: boolean; tools: string[] }
  | { kind: "listening"; key: "listening" };

const live = (phase: CallPhase) => phase === "active" || phase === "connecting";

export function buildVoiceChatTurns(input: VoiceChatInput): VoiceChatTurn[] {
  const lines = input.transcript.filter((l) => l.text.trim().length > 0);
  const isLive = live(input.phase);
  const last = lines[lines.length - 1];
  // Only the newest line can still be in progress (an earlier non-final line was superseded).
  const pending = last && !last.final && isLive ? last : null;
  const turns: VoiceChatTurn[] = [];
  const tail = () => turns[turns.length - 1];

  for (const line of lines) {
    if (line.who === "you") {
      const interim = line === pending;
      turns.push({
        kind: "user",
        key: `u-${line.id}`,
        text: line.text,
        at: line.at,
        interim,
        ...(interim && line.stable?.trim() ? { stable: line.stable.trim() } : {}),
      });
      continue;
    }
    const prev = tail();
    if (prev?.kind === "assistant") prev.texts.push(line.text);
    else turns.push({ kind: "assistant", key: `a-${line.id}`, texts: [line.text], at: line.at, streaming: false, thinking: false, tools: [] });
    if (line === pending) (tail() as Extract<VoiceChatTurn, { kind: "assistant" }>).streaming = true;
  }

  if (!isLive || pending?.who === "you") return turns;

  const tools = input.tool?.used ? input.tool.names.filter(Boolean) : [];
  const thinking = input.agentState === "thinking" && !pending;
  if (tools.length > 0 || thinking) {
    let reply = tail();
    // The agent is working on a reply to the caller's last words: that reply's turn (new when none yet).
    if (reply?.kind !== "assistant" || (!reply.streaming && thinking)) {
      reply = { kind: "assistant", key: `a-live-${last?.id ?? "0"}`, texts: [], at: last?.at ?? Date.now(), streaming: false, thinking: false, tools: [] };
      turns.push(reply);
    }
    reply.tools = tools;
    reply.thinking = thinking;
  } else if (input.agentState === "listening" && !input.muted && !pending && input.phase === "active") {
    turns.push({ kind: "listening", key: "listening" });
  }
  return turns;
}
