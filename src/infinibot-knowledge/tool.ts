/**
 * Agent tools: `infinibot_help` (product knowledge + live diagnosis +
 * navigation hint) and `infinibot_state` (the redacted live state).
 * Registered in src/agents/infinibot-tools.ts; reaches MCP clients through the
 * normal agent tool list.
 */

import { Type } from "@sinclair/typebox";

import { type AnyAgentTool, jsonResult } from "../agents/tools/common.js";
import { EXPERT_KNOWLEDGE } from "./generated/expert-knowledge.generated.js";
import { answerExpert, chunkOut, renderPack } from "./expert/answer.js";
import { embedQueryFast, getExpertIndex } from "./expert/runtime.js";
import { answerHelp } from "./help.js";
import { getInfinibotState, type InfinibotState } from "./live-state.js";
import { getKnowledgeBase } from "./runtime.js";
import { detectUiControlCaps, loadUiTargets, type UiControlCaps } from "./targets.js";

export type HelpToolOptions = {
  /** Live tool list of the agent (lazy: tools are assembled after this one). */
  tools?: () => Array<{ name: string; description?: string; parameters?: unknown }>;
};

function caps(opts: HelpToolOptions): UiControlCaps {
  const ui = opts.tools?.().find((t) => t.name === "ui_control");
  return detectUiControlCaps(ui?.parameters);
}

async function stateOrNull(): Promise<InfinibotState | null> {
  try {
    return await Promise.race([
      getInfinibotState(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 8_000).unref?.()),
    ]);
  } catch {
    return null;
  }
}

/** The setup guide that fits the question (best effort, ≤1.5 s). */
async function guideFor(question: string): Promise<Record<string, unknown> | null> {
  try {
    const run = (async () => {
      const [{ getLiveGuideCatalog }, { searchGuides }] = await Promise.all([
        import("../guides/runtime.js"),
        import("../guides/catalog.js"),
      ]);
      const hit = searchGuides((await getLiveGuideCatalog()).guides, question, 1)[0];
      if (!hit || hit.score < 4 || hit.guide.source === "learn") return null;
      return {
        id: hit.guide.id,
        title: hit.guide.title,
        steps: hit.guide.steps.length,
        call: { tool: "guide_start", args: { guideId: hit.guide.id } },
        hint: "To walk the user through it visibly in their InfiniBot window, call guide_start with this guideId, then guide_status {wait:60} until each step completes.",
      };
    })();
    return await Promise.race([
      run,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_500).unref?.()),
    ]);
  } catch {
    return null;
  }
}

/** Exact chunk / pack lookups (follow-ups from `expert.more` or a pack's topic list). */
function lookup(p: { id?: string; plugin?: string }, opts: HelpToolOptions) {
  const index = getExpertIndex(getKnowledgeBase(), opts.tools?.());
  if (p.id) {
    const ids = p.id
      .split(/[,\s]+/)
      .filter(Boolean)
      .slice(0, 6);
    const found = ids.map((id) => index.byId.get(id) ?? index.byId.get(`fact:${id}`));
    return {
      ok: true,
      chunks: found.filter(Boolean).map((c) => chunkOut(c!)),
      missing: ids.filter((_, i) => !found[i]),
    };
  }
  const meta = EXPERT_KNOWLEDGE.packs[p.plugin ?? ""];
  if (!meta)
    return {
      ok: false,
      error: `Unknown plugin "${p.plugin}". Known: ${Object.keys(EXPERT_KNOWLEDGE.packs).join(", ")}`,
    };
  return { ok: true, plugin: meta.id, pack: renderPack(meta, index, { maxFacts: 80 }) };
}

/** Which deployment the answer is for (cloud vs local). */
function surfaceOf(state: InfinibotState | null): "cloud" | "desktop" | "selfhost" | undefined {
  if (!state) return undefined;
  if (state.deployment === "cloud") return "cloud";
  return process.versions.electron || process.env.INFINIBOT_DESKTOP ? "desktop" : undefined;
}

/** Like jsonResult, without pretty-print whitespace (≈25% fewer tokens per answer). */
function compactJsonResult(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload) }], details: payload };
}

/**
 * Order + trim the answer for the reader (often a small model): live facts,
 * then the expert chunks, then where it is / how to open it. Redundant
 * fields (alsoRelevant ≈ expert.more, empty steps, summary ≈ place) dropped.
 */
export function compactHelpResult(
  answer: ReturnType<typeof answerHelp>,
  expert: ReturnType<typeof answerExpert>,
  guide: Record<string, unknown> | null,
): Record<string, unknown> {
  return {
    ok: true,
    ...(answer.diagnosis.length ? { diagnosis: answer.diagnosis } : {}),
    answerFrom:
      "Answer from these chunks ONLY: lead with the fix/fact of the most relevant chunk, quoting its labels, breadcrumbs and numbers exactly, then where it is; say which update it needs when a chunk has update/since. Do NOT add buttons, menus, paths, versions or causes that aren't written here — leave unknown details out. If nothing here answers it, say InfiniBot has no such setting/feature (or you can't confirm it) and offer the closest real option.",
    expert: {
      chunks: expert.chunks,
      ...(expert.pack ? { pack: expert.pack } : {}),
      ...(expert.more.length ? { more: expert.more } : {}),
    },
    ...(answer.place
      ? {
          place: {
            id: answer.place.id,
            title: answer.place.title,
            breadcrumb: answer.place.breadcrumb,
            ...(answer.place.route ? { route: answer.place.route } : {}),
          },
        }
      : {}),
    ...(answer.steps.length ? { steps: answer.steps } : {}),
    ...(answer.navigate
      ? {
          navigate: {
            call: answer.navigate.call,
            ...(answer.navigate.highlight ? { highlight: answer.navigate.highlight } : {}),
            ...(answer.navigate.thenLookFor ? { thenLookFor: answer.navigate.thenLookFor } : {}),
          },
        }
      : {}),
    ...(answer.state ? { state: answer.state } : {}),
    ...(guide ? { guide } : {}),
    stateAvailable: answer.stateAvailable,
    reminders: answer.reminders,
  };
}

export function createInfinibotHelpTool(opts: HelpToolOptions = {}): AnyAgentTool {
  return {
    label: "InfiniBot help",
    name: "infinibot_help",
    description: [
      "Expert answers about InfiniBot ITSELF — every page, sub-tab, setting, plugin, setup flow and agent tool as it exists right now — combined with the user's LIVE state (which plugins are on, Solatrix agent access, setup checks, connected channels, coders, voice, cloud/local).",
      'Call it BEFORE answering any where/how/why question about InfiniBot ("where do I add an API key", "how do I connect Gmail", "enable Solatrix", "why can\'t you read my wallet", "turn on Telegram approvals") and whenever a tool says something is off or unavailable.',
      "Returns: diagnosis (facts — say them first), place.breadcrumb (the exact UI path — use it verbatim, never invent one), steps, navigate.call (the exact ui_control call that opens the place) and suggestedAction.",
      "Also returns expert.chunks: the most precise knowledge chunks (settings with defaults, RPCs, tools, troubleshooting, limitations, which update is needed — desktop / plugin / cloud — and what changed per version), each with exact ids; plus a plugin expert pack when the question is about one plugin.",
      'For "navigate there" / "open it" pass the question plus `context` = your previous reply; then call ui_control with navigate.call immediately.',
      "Follow-ups: {id} fetches chunks by id (from expert.more or a pack's topic list); {plugin} returns that plugin's full expert pack.",
    ].join(" "),
    parameters: Type.Object({
      question: Type.Optional(Type.String({ description: "The user's question in their words." })),
      id: Type.Optional(
        Type.String({ description: "Fetch knowledge chunk(s) by id (comma-separated)." }),
      ),
      plugin: Type.Optional(
        Type.String({ description: "Plugin id: return its full expert pack (e.g. infinitrade)." }),
      ),
      context: Type.Optional(
        Type.String({
          description:
            "Recent conversation (e.g. your previous reply) — resolves 'navigate there' / 'open it'.",
        }),
      ),
      includeState: Type.Optional(
        Type.Boolean({ description: "Include live state (default true)." }),
      ),
    }),
    execute: async (_id, args) => {
      const p = (args ?? {}) as {
        question?: string;
        context?: string;
        includeState?: boolean;
        id?: string;
        plugin?: string;
      };
      const question = String(p.question ?? "").trim();
      if (!question && (p.id || p.plugin)) return compactJsonResult(lookup(p, opts));
      if (!question) return jsonResult({ ok: false, error: "question is required" });
      const kb = getKnowledgeBase();
      const [state, guide, queryVector] = await Promise.all([
        p.includeState === false ? null : stateOrNull(),
        guideFor(question),
        embedQueryFast(question),
      ]);
      const expert = answerExpert(getExpertIndex(kb, opts.tools?.()), EXPERT_KNOWLEDGE, {
        question,
        context: p.context,
        queryVector,
        // All plugins stay answerable ("how do I get X"); diagnosis says what's on.
        enabledPacks: null,
        surface: surfaceOf(state),
      });
      const answer = answerHelp(
        { question, context: p.context, placeHints: expert.chunks.flatMap((c) => c.nav ?? []) },
        { kb, state, caps: caps(opts), registry: loadUiTargets(), tools: opts.tools?.() },
      );
      return compactJsonResult(compactHelpResult(answer, expert, guide));
    },
  };
}

export function createInfinibotStateTool(): AnyAgentTool {
  return {
    label: "InfiniBot state",
    name: "infinibot_state",
    description:
      "The user's LIVE InfiniBot state (redacted, cached 20s): deployment (cloud/local), plugins (enabled/loaded/errors), setup checks that aren't ready, model provider, connected channels, Telegram approvals, voice, installed coders, Solatrix agent access/permissions/wallet count/RPC, and the main agent's tool allowlist. Read-only; contains no secrets.",
    parameters: Type.Object({
      refresh: Type.Optional(Type.Boolean({ description: "Bypass the 20s cache." })),
    }),
    execute: async (_id, args) => {
      const refresh = Boolean((args as { refresh?: boolean } | undefined)?.refresh);
      try {
        return jsonResult({ ok: true, state: await getInfinibotState({ force: refresh }) });
      } catch (err) {
        return jsonResult({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  };
}
