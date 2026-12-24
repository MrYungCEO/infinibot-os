/**
 * Guided walkthrough RPCs (src/guides):
 *
 *   guides.list    read   the catalog (setup guides + Learn tours)
 *   guides.active  read   a (re)connected tab asks "is a guide running?" → the
 *                         gateway re-shows the current step in that tab
 *   guides.event   write  the user pressed Next / Back / Skip / Exit / a
 *                         roadblock action, or the browser saw the step's
 *                         check pass (complete)
 *   guides.start   write  start a guide from the UI (Learn, a setup card)
 */

import { searchGuides } from "../../guides/catalog.js";
import type { AdvanceAction } from "../../guides/engine.js";
import { getGuideEngine, getLiveGuideCatalog } from "../../guides/runtime.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestHandlers } from "./types.js";

const USER_EVENTS = new Set<AdvanceAction>([
  "next",
  "back",
  "skip",
  "exit",
  "complete",
  "retry",
  "action",
  "goto",
]);

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function connIdOf(client: unknown): string | undefined {
  return (client as { connId?: string } | null)?.connId;
}

export const guidesHandlers: GatewayRequestHandlers = {
  "guides.list": async ({ params, respond }) => {
    const cat = await getLiveGuideCatalog();
    const q = str(params.query);
    const list = q ? searchGuides(cat.guides, q, 30).map((m) => m.guide) : cat.guides;
    respond(true, {
      total: cat.guides.length,
      guides: list.map((g) => ({
        id: g.id,
        title: g.title,
        summary: g.summary,
        plugin: g.pluginId ?? null,
        steps: g.steps.length,
        kind: g.source === "learn" ? "tour" : "setup",
      })),
    });
  },

  "guides.active": async ({ params, respond, client }) => {
    const res = await getGuideEngine().reshow({
      sessionId: str(params.sessionId),
      connId: connIdOf(client),
    });
    respond(true, res);
  },

  "guides.event": async ({ params, respond, client }) => {
    const event = str(params.event) as AdvanceAction | undefined;
    const sessionId = str(params.sessionId);
    if (!event || !USER_EVENTS.has(event) || !sessionId) {
      respond(
        false,
        undefined,
        errorShape(
          ErrorCodes.INVALID_REQUEST,
          "sessionId and event (next|back|skip|exit|complete|retry|action|goto) required",
        ),
      );
      return;
    }
    const res = await getGuideEngine().advance({
      sessionId,
      action: event,
      by: "user",
      connId: connIdOf(client),
      ...(typeof params.index === "number" ? { index: params.index } : {}),
      ...(str(params.actionId) ? { actionId: str(params.actionId) } : {}),
      ...(params.step !== undefined ? { step: params.step as string | number } : {}),
      // The user saying "done" on a manual step is enough; gateway checks still run on next.
      force: event === "next" && params.force === true,
    });
    respond(true, res);
  },

  "guides.start": async ({ params, respond, client }) => {
    const guideId = str(params.guideId);
    const feature = str(params.feature);
    if (!guideId && !feature) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "guideId or feature required"),
      );
      return;
    }
    const res = await getGuideEngine().start({
      guideId,
      feature,
      connId: connIdOf(client),
      agentName: "InfiniBot",
    });
    respond(true, res);
  },
};
