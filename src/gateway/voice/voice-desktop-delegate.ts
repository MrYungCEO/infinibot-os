/**
 * Lean "desktop-windows" delegate — the background job for desktop requests
 * the fast path could not do in one go ("put Gmail and the calendar side by
 * side on the LG", "close all the Chrome windows on screen 3").
 *
 * Instead of a full agent run (session store, ~667 skills, ~30 tool schemas,
 * a 30k-token prompt: ~15 s before the model is asked), this is a small tool
 * loop on the voice brain: a ~250-token prompt with the canonical screen map,
 * TWO tools (desktop_state, desktop_steps), and a rule to trust tool results
 * instead of re-checking them. Setup is one model resolve (cached) — well
 * under the 3 s target.
 */

import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  Model,
  ToolCall,
  ToolResultMessage,
} from "@mariozechner/pi-ai";
import { Type } from "@sinclair/typebox";

import type { DesktopAdapter } from "../../desktop/control/adapter.js";
import {
  buildScreenMap,
  describeScreenMap,
  loadDesktopVoiceSettings,
  type DesktopVoiceSettings,
} from "../../desktop/screen-map.js";
import {
  runDesktopSteps,
  windowLabel,
  type OrbActionSignal,
} from "../../desktop/voice-desktop/execute.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import {
  DESKTOP_BRAIN_TOOLS,
  DESKTOP_STEPS_TOOL,
  stepsFromBrain,
} from "./voice-desktop-fastpath.js";

const log = createSubsystemLogger("voice/desktop-delegate");

export const DESKTOP_STATE_TOOL = "desktop_state";
const MAX_ROUNDS = 6;

export type LeanModel = { model: Model<Api>; apiKey: string; ref: string };

export interface LeanDesktopDeps {
  adapter?: () => Promise<DesktopAdapter>;
  settings?: () => DesktopVoiceSettings;
  model: () => Promise<LeanModel>;
  /** One model round (default: streamSimpleLocalAware → final message). */
  complete?: (m: LeanModel, ctx: Context, signal?: AbortSignal) => Promise<AssistantMessage>;
  publish?: (ev: OrbActionSignal) => void;
}

export function leanDesktopPrompt(screenLine: string): string {
  return [
    "You operate the owner's desktop windows for a live voice call. Be fast.",
    `Tools: ${DESKTOP_STATE_TOOL} (screens + open windows) and ${DESKTOP_STEPS_TOOL} (1-3 window steps: launch, focus, move, maximize, fullscreen, minimize, close, highlight).`,
    "Call desktop_state once only if you need to know which windows are open, then act. A step that returns ok DID happen: do not check it again, do not re-read state to confirm.",
    "Name screens only by their canonical numbers. When done, reply with ONE short spoken sentence of what changed (no markdown). If something cannot be done with these tools, say so in one sentence.",
    screenLine,
  ].join("\n");
}

async function defaultComplete(
  m: LeanModel,
  ctx: Context,
  signal?: AbortSignal,
): Promise<AssistantMessage> {
  const { streamSimpleLocalAware } = await import("../../local-runtimes/local-complete.js");
  const events = streamSimpleLocalAware(m.model, ctx, {
    apiKey: m.apiKey,
    signal,
    maxTokens: 500,
    temperature: 0.2,
    ...(m.model.reasoning ? { reasoning: "minimal" as const } : {}),
  });
  let final: AssistantMessage | undefined;
  for await (const ev of events as AsyncIterable<AssistantMessageEvent>) {
    if (ev.type === "done") final = ev.message;
    else if (ev.type === "error") throw new Error(ev.error.errorMessage || "model error");
  }
  if (!final) throw new Error("model returned nothing");
  return final;
}

function toolResult(call: ToolCall, text: string, isError = false): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: call.id,
    toolName: call.name,
    content: [{ type: "text", text }],
    isError,
    timestamp: Date.now(),
  };
}

function textOf(m: AssistantMessage): string {
  return m.content
    .filter((c): c is { type: "text"; text: string } => c.type === "text")
    .map((c) => c.text)
    .join("")
    .trim();
}

/**
 * Run one delegated desktop job. Returns the agent-run payload shape
 * ({ payloads: [{ text }] }) so voice-delegate's tracker speaks the result.
 */
export async function runLeanDesktopDelegate(
  p: { task: string; context?: string; sessionKey: string; signal?: AbortSignal },
  deps: LeanDesktopDeps,
): Promise<{
  payloads: Array<{ text: string }>;
  meta: { rounds: number; setupMs: number; tools: string[] };
}> {
  const t0 = Date.now();
  if (!deps.adapter && (process.env.VITEST || process.env.NODE_ENV === "test"))
    return {
      payloads: [{ text: "Desktop control is off in tests." }],
      meta: { rounds: 0, setupMs: 0, tools: [] },
    };
  const settings = (deps.settings ?? loadDesktopVoiceSettings)();
  const adapter = await (
    deps.adapter ??
    (async () => (await import("../../desktop/control/adapter.js")).getDesktopAdapter())
  )();
  if (!adapter.supported) {
    return {
      payloads: [{ text: adapter.reason ?? "Desktop control isn't available here." }],
      meta: { rounds: 0, setupMs: 0, tools: [] },
    };
  }
  const [model, monitors] = await Promise.all([deps.model(), adapter.monitors()]);
  const map = buildScreenMap(monitors, settings.screens);
  const ctx: Context = {
    systemPrompt: leanDesktopPrompt(describeScreenMap(map)),
    messages: [
      {
        role: "user",
        content: [p.context ? `Conversation so far:\n${p.context}\n` : "", `Do this now: ${p.task}`]
          .filter(Boolean)
          .join("\n"),
        timestamp: Date.now(),
      },
    ],
    tools: [
      {
        name: DESKTOP_STATE_TOOL,
        description: "List the canonical screens and the open windows (most recent first).",
        parameters: Type.Object({}),
      },
      DESKTOP_BRAIN_TOOLS[0],
    ],
  };
  const setupMs = Date.now() - t0;
  log.info(`lean desktop delegate setup ${setupMs}ms (${model.ref}): ${p.task.slice(0, 80)}`);
  const complete = deps.complete ?? defaultComplete;
  const tools: string[] = [];
  let lastSay = "";
  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (p.signal?.aborted) break;
    const msg = await complete(model, ctx, p.signal);
    ctx.messages.push(msg);
    const calls = msg.content.filter((c): c is ToolCall => c.type === "toolCall");
    if (!calls.length) {
      const text = textOf(msg) || lastSay || "Done.";
      return { payloads: [{ text }], meta: { rounds: round + 1, setupMs, tools } };
    }
    for (const call of calls) {
      tools.push(call.name);
      if (call.name === DESKTOP_STATE_TOOL) {
        const windows = await adapter.listWindows().catch(() => []);
        const lines = windows.slice(0, 20).map((w) => {
          const s = map.screens.find((x) => x.id === w.monitorId);
          return `- ${windowLabel(w)} — "${w.title.slice(0, 60)}"${s ? ` on Screen ${s.number}` : ""}${w.focused ? " (focused)" : ""}${w.minimized ? " (minimized)" : ""}`;
        });
        ctx.messages.push(
          toolResult(call, `${describeScreenMap(map)}\nWindows:\n${lines.join("\n") || "(none)"}`),
        );
      } else if (call.name === DESKTOP_STEPS_TOOL) {
        const steps = stepsFromBrain((call.arguments ?? {}) as Record<string, unknown>);
        if (!steps) {
          ctx.messages.push(toolResult(call, "error: invalid steps", true));
          continue;
        }
        const r = await runDesktopSteps(steps, {
          adapter,
          sessionKey: p.sessionKey,
          settings,
          os: adapter.platform === "windows" ? "windows" : "linux",
          onAction:
            deps.publish ??
            ((ev) => {
              void import("./voice-desktop-fastpath.js")
                .then((m) => m.publishDesktopOrbAction({ ...ev, sessionKey: p.sessionKey }))
                .catch(() => undefined);
            }),
        });
        const text =
          r.status === "done"
            ? `ok: ${r.say}`
            : r.status === "unresolved"
              ? `error: ${r.reason}`
              : `${r.status}: ${r.say}`;
        if (r.status === "done") lastSay = r.say;
        ctx.messages.push(toolResult(call, text, r.status !== "done"));
      } else {
        ctx.messages.push(toolResult(call, `error: unknown tool ${call.name}`, true));
      }
    }
  }
  return {
    payloads: [{ text: lastSay || "I couldn't finish that." }],
    meta: { rounds: MAX_ROUNDS, setupMs, tools },
  };
}
