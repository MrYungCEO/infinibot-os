/**
 * overlay_cards — show InfiniBot data as glass cards on the user's desktop
 * while you work (desktop orb phase 3). Needs Setup › Desktop orb › "Data
 * overlays" (off by default). kind = projects | tasks | clients | apps | notes
 * fetches live data (optionally filtered by query / projectId); kind = custom
 * shows the items you pass.
 */

import { Type } from "@sinclair/typebox";
import { stringEnum } from "../schema/typebox.js";
import { type AnyAgentTool, jsonResult, readNumberParam, readStringParam } from "./common.js";

const Schema = Type.Object({
  action: Type.Optional(
    stringEnum(["show", "clear"], { description: "show (default) or clear the cards" }),
  ),
  kind: Type.Optional(
    stringEnum(["projects", "tasks", "clients", "apps", "notes", "custom"], {
      description: "What to show. custom = the items you pass.",
    }),
  ),
  title: Type.Optional(Type.String({ description: "Card title (default from kind)" })),
  query: Type.Optional(Type.String({ description: "Filter the fetched rows by text" })),
  projectId: Type.Optional(Type.String({ description: "tasks: only this project's tasks" })),
  items: Type.Optional(
    Type.Array(
      Type.Object({
        title: Type.String(),
        subtitle: Type.Optional(Type.String()),
        meta: Type.Optional(Type.String()),
        status: Type.Optional(Type.String({ description: "ok | warn | anything else = neutral" })),
      }),
      { description: "custom: up to 5 rows" },
    ),
  ),
  seconds: Type.Optional(
    Type.Number({ description: "Auto-dismiss after N seconds (default 9, max 60)" }),
  ),
});

export function createOverlayCardsTool(opts: { agentSessionKey?: string } = {}): AnyAgentTool {
  return {
    label: "Overlay Cards",
    name: "overlay_cards",
    description:
      "Show InfiniBot data (projects, tasks, clients, connected apps, notes — or custom rows) as glass cards on the user's desktop while you work on it. Only when the user turned on Data overlays in Setup › Desktop orb.",
    parameters: Schema,
    execute: async (_id, args) => {
      const p = args as Record<string, unknown>;
      const { loadOrbSettings } = await import("../../desktop/orb/settings.js");
      if (!loadOrbSettings().overlays.enabled) {
        return jsonResult({
          ok: false,
          error:
            "Data overlays are off (Setup › Desktop orb › Data overlays). Answer in chat instead.",
        });
      }
      const { showCards } = await import("../../desktop/orb/overlay-cards.js");
      if (readStringParam(p, "action") === "clear") {
        const { shellRequestRaw } = await import("../../desktop/orb/controller.js");
        return jsonResult(await shellRequestRaw({ op: "cards-clear" }));
      }
      const kind = (readStringParam(p, "kind") ?? (Array.isArray(p.items) ? "custom" : "tasks")) as
        | "projects"
        | "tasks"
        | "clients"
        | "apps"
        | "notes"
        | "custom";
      const agent = /^agent:([^:]+):/.exec(opts.agentSessionKey ?? "")?.[1];
      const secs = Math.max(2, Math.min(60, readNumberParam(p, "seconds") ?? 9));
      const ok = await showCards([
        {
          id: `tool-${Date.now().toString(36)}`,
          kind,
          title: readStringParam(p, "title"),
          agent,
          query: readStringParam(p, "query"),
          projectId: readStringParam(p, "projectId"),
          items: Array.isArray(p.items)
            ? (p.items as Array<{ title: string }>).slice(0, 5)
            : undefined,
          ttlMs: secs * 1000,
        },
      ]);
      return jsonResult(
        ok
          ? { ok: true, shown: kind, seconds: secs }
          : {
              ok: false,
              error:
                "No desktop overlay surface available (Linux/Hyprland desktop orb only for now).",
            },
      );
    },
  };
}
