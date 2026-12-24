/**
 * Agent tools for guided walkthroughs (native agents + every CLI brain over
 * the InfiniBot MCP server — they're in the normal agent tool list):
 *
 *   guide_list     which guides exist (filter by words / plugin)
 *   guide_start    start one in the user's own UI ({guideId} or {feature})
 *   guide_advance  next / back / skip / exit / goto / retry / roadblock / action
 *   guide_status   where the user is; {wait} long-polls until the step completes
 *   ui_locate      feature or question → route, breadcrumb, target ids, guides
 */

import { Type } from "@sinclair/typebox";

import { type AnyAgentTool, jsonResult } from "../agents/tools/common.js";
import { searchGuides } from "./catalog.js";
import type { AdvanceAction, GuideEngine } from "./engine.js";
import type { GuideCatalog } from "./catalog.js";
import type { RoadblockCode } from "./types.js";

export const GUIDE_TOOL_NAMES = [
  "guide_list",
  "guide_start",
  "guide_advance",
  "guide_status",
  "ui_locate",
] as const;

export type GuideToolDeps = {
  engine: () => GuideEngine;
  catalog: () => Promise<GuideCatalog>;
  /** ui_locate: registry search (src/ui-targets). */
  searchTargets?: (q: string, limit: number) => Promise<Array<Record<string, unknown>>>;
  /** ui_locate: product knowledge breadcrumb (src/infinibot-knowledge). */
  knowledge?: (q: string) => Array<{
    id: string;
    title: string;
    breadcrumb: string[];
    route?: string;
    targets: string[];
    summary: string;
  }>;
};

export type GuideToolOptions = {
  agentSessionKey?: string;
  agentName?: string;
  deps?: Partial<GuideToolDeps>;
};

const ADVANCE_ACTIONS = [
  "next",
  "back",
  "skip",
  "exit",
  "complete",
  "goto",
  "retry",
  "roadblock",
  "action",
] as const;
const ROADBLOCK_CODES = [
  "missing-key",
  "invalid-key",
  "oauth-error",
  "broker-login",
  "permission",
  "plan-gate",
  "plugin-disabled",
  "plugin-missing",
  "not-connected",
  "network",
  "rate-limit",
  "cloud-only",
  "local-only",
  "element-missing",
  "page-access",
  "unknown",
] as const;

async function defaultDeps(): Promise<GuideToolDeps> {
  const rt = await import("./runtime.js");
  let knowledge: GuideToolDeps["knowledge"];
  try {
    const [{ getKnowledgeBase, enabledPluginIds }, { searchKnowledge }] = await Promise.all([
      import("../infinibot-knowledge/runtime.js"),
      import("../infinibot-knowledge/search.js"),
    ]);
    knowledge = (q) =>
      searchKnowledge(getKnowledgeBase(), q, { limit: 3, enabledPlugins: enabledPluginIds() }).map(
        (h) => ({
          id: h.entry.id,
          title: h.entry.title,
          breadcrumb: h.entry.breadcrumb,
          route: h.entry.route,
          targets: h.entry.targets,
          summary: h.entry.summary,
        }),
      );
  } catch {
    /* knowledge unavailable */
  }
  return {
    engine: rt.getGuideEngine,
    catalog: rt.getLiveGuideCatalog,
    searchTargets: async (q, limit) => {
      const { searchUiTargets } = await import("../ui-targets/registry.js");
      return (await searchUiTargets(q, { limit })) as Array<Record<string, unknown>>;
    },
    ...(knowledge ? { knowledge } : {}),
  };
}

function makeResolver(opts: GuideToolOptions) {
  let cached: GuideToolDeps | null = null;
  return async (): Promise<GuideToolDeps> => {
    if (cached) return cached;
    const base =
      opts.deps?.engine && opts.deps?.catalog ? ({} as GuideToolDeps) : await defaultDeps();
    cached = { ...base, ...opts.deps } as GuideToolDeps;
    return cached;
  };
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export function createGuideTools(opts: GuideToolOptions = {}): AnyAgentTool[] {
  const deps = makeResolver(opts);
  const sessionKey = opts.agentSessionKey;

  const guideList: AnyAgentTool = {
    label: "Guides",
    name: "guide_list",
    description:
      "List InfiniBot's guided walkthroughs (setup tours for every plugin and feature: AI brain/API keys, Business & Agency connections, Telegram/Discord/WhatsApp, phone/remote access, KinglyVault, FlyPic, Robovoice, Content Intelligence, Solatrix, voice, plus every Learn tour). Filter with `query` (the user's words) or `plugin`. Then guide_start the best one.",
    parameters: Type.Object({
      query: Type.Optional(
        Type.String({ description: "The user's words, e.g. 'connect my broker'." }),
      ),
      plugin: Type.Optional(Type.String({ description: "Plugin id, e.g. 'infinitrade'." })),
      includeTours: Type.Optional(
        Type.Boolean({ description: "Include Learn tours (default: only when query is given)." }),
      ),
      limit: Type.Optional(Type.Number({ description: "Max results (default 25)." })),
    }),
    execute: async (_id, args) => {
      const d = await deps();
      const p = (args ?? {}) as {
        query?: string;
        plugin?: string;
        includeTours?: boolean;
        limit?: number;
      };
      const cat = await d.catalog();
      const limit = Math.max(1, Math.min(200, p.limit ?? 25));
      let list = cat.guides;
      if (p.plugin)
        list = list.filter((g) => g.pluginId === p.plugin || g.covers?.includes(p.plugin!));
      const q = str(p.query);
      const shaped = (
        q
          ? searchGuides(list, q, limit).map((m) => m.guide)
          : list.filter((g) => p.includeTours || g.source !== "learn")
      )
        .slice(0, limit)
        .map((g) => ({
          id: g.id,
          title: g.title,
          summary: g.summary,
          ...(g.pluginId ? { plugin: g.pluginId } : {}),
          steps: g.steps.length,
          kind: g.source === "learn" ? "tour" : "setup",
        }));
      const running = d.engine().find({ sessionKey, anyRunning: true });
      return jsonResult({
        ok: true,
        total: cat.guides.length,
        guides: shaped,
        ...(running
          ? {
              running: {
                id: running.id,
                guideId: running.guideId,
                step: running.index + 1,
                status: running.status,
              },
            }
          : {}),
        next: "Pick one and call guide_start {guideId}. Prefer kind 'setup' for setup requests.",
      });
    },
  };

  const guideStart: AnyAgentTool = {
    label: "Start guide",
    name: "guide_start",
    description: [
      "Start a VISIBLE step-by-step walkthrough in the user's own InfiniBot window: it navigates, spotlights the exact control with a callout (what it is, what to enter, why) and shows Back / Skip / Exit / Next. Works on desktop, Cloud /app and mobile web; survives reloads.",
      "Pass guideId (from guide_list) or feature (the user's words: 'connect stripe', 'add an API key', 'connect telegram').",
      "Returns the current step + `say` (tell the user that, briefly) + any roadblock with its fix and actions. Then STAY with the user: call guide_status {wait:60} repeatedly until it advances; never just describe steps in text.",
    ].join(" "),
    parameters: Type.Object({
      guideId: Type.Optional(Type.String()),
      feature: Type.Optional(
        Type.String({ description: "What the user wants to set up, in their words." }),
      ),
      step: Type.Optional(
        Type.Union([Type.String(), Type.Number()], {
          description: "Start at this step (id or 1-based number) — e.g. to resume.",
        }),
      ),
    }),
    execute: async (_id, args) => {
      const d = await deps();
      const p = (args ?? {}) as { guideId?: string; feature?: string; step?: string | number };
      if (!str(p.guideId) && !str(p.feature))
        return jsonResult({ ok: false, error: "pass guideId or feature" });
      return jsonResult(
        await d.engine().start({
          guideId: str(p.guideId),
          feature: str(p.feature),
          step: p.step,
          sessionKey,
          agentName: opts.agentName,
        }),
      );
    },
  };

  const guideAdvance: AnyAgentTool = {
    label: "Advance guide",
    name: "guide_advance",
    description: [
      "Move the running walkthrough: next (checks the step first; force:true if the user says it's done), back, skip, exit, goto {step}, retry (re-check after a fix), complete.",
      "roadblock {error, code?}: the user hit an error ('No API key found', OAuth error, broker login failed, permission denied, upgrade required, plugin off) → returns the exact fix + actions (request_secret / enable plugin / plans / retry) and shows it on screen. Then perform the first action's tool and retry.",
      "action {actionId}: run a roadblock action shown in the callout.",
    ].join(" "),
    parameters: Type.Object({
      action: Type.Unsafe<AdvanceAction>({ type: "string", enum: [...ADVANCE_ACTIONS] }),
      step: Type.Optional(Type.Union([Type.String(), Type.Number()])),
      error: Type.Optional(
        Type.String({ description: "roadblock: the exact error/status the user sees." }),
      ),
      code: Type.Optional(
        Type.Unsafe<RoadblockCode>({ type: "string", enum: [...ROADBLOCK_CODES] }),
      ),
      actionId: Type.Optional(Type.String()),
      force: Type.Optional(Type.Boolean()),
      sessionId: Type.Optional(Type.String()),
    }),
    execute: async (_id, args) => {
      const d = await deps();
      const p = (args ?? {}) as {
        action?: AdvanceAction;
        step?: string | number;
        error?: string;
        code?: RoadblockCode;
        actionId?: string;
        force?: boolean;
        sessionId?: string;
      };
      if (!p.action || !(ADVANCE_ACTIONS as readonly string[]).includes(p.action))
        return jsonResult({
          ok: false,
          error: `action must be one of ${ADVANCE_ACTIONS.join(", ")}`,
        });
      return jsonResult(
        await d.engine().advance({
          action: p.action,
          step: p.step,
          error: str(p.error),
          code: p.code,
          actionId: str(p.actionId),
          force: p.force === true,
          sessionId: str(p.sessionId),
          sessionKey,
          by: "agent",
        }),
      );
    },
  };

  const guideStatus: AnyAgentTool = {
    label: "Guide status",
    name: "guide_status",
    description:
      "Where the user is in the running walkthrough: current step, whether its check passed (browser: clicked / filled / visible; gateway: plugin on, key stored, channel connected), Back/Skip/Exit they pressed, and any roadblock. wait (seconds, ≤300) blocks until the step changes or completes — use it to stay with the user instead of ending your turn.",
    parameters: Type.Object({
      wait: Type.Optional(
        Type.Number({ description: "Seconds to wait for progress (0–300). 60 is a good default." }),
      ),
      sessionId: Type.Optional(Type.String()),
    }),
    execute: async (_id, args) => {
      const d = await deps();
      const p = (args ?? {}) as { wait?: number; sessionId?: string };
      return jsonResult(
        await d.engine().status({ sessionId: str(p.sessionId), sessionKey, waitSec: p.wait }),
      );
    },
  };

  const uiLocate: AnyAgentTool = {
    label: "Locate in UI",
    name: "ui_locate",
    description:
      "Where is X in InfiniBot? feature or question → the exact place (breadcrumb, route), the UI target ids to highlight, and the guide that sets it up. Use before telling the user where something is; then highlight it (ui_control highlight {target}) or guide_start the guide.",
    parameters: Type.Object({
      feature: Type.Optional(Type.String()),
      question: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Number()),
    }),
    execute: async (_id, args) => {
      const d = await deps();
      const p = (args ?? {}) as { feature?: string; question?: string; limit?: number };
      const q = str(p.feature) ?? str(p.question);
      if (!q) return jsonResult({ ok: false, error: "pass feature or question" });
      const limit = Math.max(1, Math.min(12, p.limit ?? 6));
      const [targets, cat] = await Promise.all([
        d.searchTargets?.(q, limit) ?? Promise.resolve([]),
        d.catalog(),
      ]);
      const guides = searchGuides(cat.guides, q, 3).map((m) => ({
        id: m.guide.id,
        title: m.guide.title,
        summary: m.guide.summary,
        steps: m.guide.steps.length,
      }));
      const kb = d.knowledge?.(q) ?? [];
      const top = targets[0] as
        | { id?: string; title?: string; route?: string; available?: boolean; reason?: string }
        | undefined;
      const place = kb[0]
        ? {
            breadcrumb: kb[0].breadcrumb.join(" › "),
            route: kb[0].route,
            target: kb[0].targets[0] ?? top?.id,
            summary: kb[0].summary,
          }
        : top
          ? { breadcrumb: top.title, route: top.route, target: top.id }
          : null;
      return jsonResult({
        ok: true,
        query: q,
        place,
        targets,
        guides,
        ...(place?.target
          ? {
              highlight: {
                tool: "ui_control",
                args: {
                  action: "highlight",
                  target: place.target,
                  text: `Here: ${place.breadcrumb}`,
                },
              },
            }
          : {}),
        ...(guides[0]
          ? { startGuide: { tool: "guide_start", args: { guideId: guides[0].id } } }
          : {}),
        next: guides[0]
          ? "If the user wants to set it up, call guide_start with startGuide.args. If they only asked where, highlight it."
          : "Highlight the place with ui_control so the user sees it.",
      });
    },
  };

  return [guideList, guideStart, guideAdvance, guideStatus, uiLocate];
}
