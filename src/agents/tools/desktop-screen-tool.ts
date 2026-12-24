/**
 * desktop_screen — see and point at the user's screen DURING A VOICE CALL,
 * only while they share it (desktop orb › "Share screen", per call).
 *
 *   look       the monitor under the user's cursor as an image (private windows
 *              blacked out); coordinates of later highlights are pixels of it
 *   highlight  ring / pulse a rect of the last look on the real screen (gold
 *              overlay, auto-clears)
 *   clear      remove this tool's highlights
 *   status     is a share live, and with whom
 *
 * Nothing is stored: each look goes straight into this tool result.
 */

import { Type } from "@sinclair/typebox";
import { stringEnum } from "../schema/typebox.js";
import {
  type AnyAgentTool,
  imageResult,
  jsonResult,
  readNumberParam,
  readStringParam,
} from "./common.js";

const Schema = Type.Object({
  action: stringEnum(["look", "highlight", "clear", "status"], {
    description:
      "look = screenshot of the shared screen; highlight = mark a rect of the last look; clear = remove marks; status = is the screen shared.",
  }),
  x: Type.Optional(
    Type.Number({ description: "highlight: left, in pixels of the last look image" }),
  ),
  y: Type.Optional(
    Type.Number({ description: "highlight: top, in pixels of the last look image" }),
  ),
  width: Type.Optional(Type.Number({ description: "highlight: width in image pixels" })),
  height: Type.Optional(Type.Number({ description: "highlight: height in image pixels" })),
  label: Type.Optional(
    Type.String({ description: "highlight: short caption shown on the mark (≤ 40 chars)" }),
  ),
  style: Type.Optional(
    stringEnum(["ring", "pulse", "fill"], { description: "highlight style (default pulse)" }),
  ),
  seconds: Type.Optional(
    Type.Number({ description: "highlight: auto-clear after N seconds (default 8, max 60)" }),
  ),
});

const ACTIVE = new Map<string, ReturnType<typeof setTimeout>>();
let seq = 0;

export function createDesktopScreenTool(opts: { agentSessionKey?: string } = {}): AnyAgentTool {
  return {
    label: "Desktop Screen",
    name: "desktop_screen",
    description: [
      "See and point at the user's screen during a voice call — ONLY while they share it from the desktop orb (per-call opt-in, they can stop any time).",
      "action 'look' returns an image of the monitor under their cursor (private windows blacked out).",
      "action 'highlight' {x,y,width,height,label?} marks a rect of the LAST look image on their real screen (gold, auto-clears).",
      "If the screen is not shared, ask the user to tap 'Share screen' in the call — never try to capture another way.",
    ].join(" "),
    parameters: Schema,
    execute: async (_id, args) => {
      const p = args as Record<string, unknown>;
      const action = readStringParam(p, "action") ?? "status";
      const share = await import("../../desktop/orb/screen-share.js");
      const caller = { sessionKey: opts.agentSessionKey ?? null };
      try {
        if (action === "status") {
          const s = share.currentShare();
          return jsonResult({
            ok: true,
            shared: Boolean(s),
            withYou: share.shareAllows(s, caller),
            with: s?.label ?? null,
            startedAt: s?.startedAt ?? null,
          });
        }
        if (action === "look") {
          const f = await share.lookAtScreen(caller);
          const hidden = f.privateHidden
            ? ` ${f.privateHidden} private window(s) are blacked out.`
            : "";
          return await imageResult({
            label: "desktop_screen",
            path: `screen://${f.monitor.name}`,
            base64: f.data,
            mimeType: f.mimeType,
            extraText: `The user's screen (${f.monitor.name}), ${f.width}×${f.height} px.${hidden} To point at something call desktop_screen {action:"highlight", x, y, width, height, label} in THESE image pixels.`,
            details: { monitor: f.monitor, width: f.width, height: f.height },
          });
        }
        if (action === "highlight") {
          if (!share.shareAllows(share.currentShare(), caller))
            throw new Error("The screen is not shared with you right now.");
          const rect = {
            x: readNumberParam(p, "x") ?? 0,
            y: readNumberParam(p, "y") ?? 0,
            width: readNumberParam(p, "width") ?? 0,
            height: readNumberParam(p, "height") ?? 0,
          };
          if (rect.width <= 0 || rect.height <= 0)
            throw new Error("highlight needs x, y, width and height (pixels of the last look)");
          const geometry = share.imageRectToScreen(rect);
          const { getOverlayClient } =
            await import("../../desktop/backends/hyprland/overlay-client.js");
          const overlay = await getOverlayClient();
          const id = `ds-${Date.now().toString(36)}-${++seq}`;
          const style =
            (readStringParam(p, "style") as "ring" | "pulse" | "fill" | undefined) ?? "pulse";
          const label = (readStringParam(p, "label") ?? "").slice(0, 40) || undefined;
          await overlay.addHighlight(
            id,
            geometry,
            {
              type: style,
              color: "#d9b657",
              thickness: 4,
              label,
              badge_position: "corner",
              badge_style: "pill",
            },
            { global: true },
          );
          const secs = Math.max(1, Math.min(60, readNumberParam(p, "seconds") ?? 8));
          const t = setTimeout(() => {
            ACTIVE.delete(id);
            void overlay.clearHighlight(id).catch(() => undefined);
          }, secs * 1000);
          t.unref?.();
          ACTIVE.set(id, t);
          return jsonResult({ ok: true, highlightId: id, screen: geometry, clearsInSeconds: secs });
        }
        if (action === "clear") {
          const { getOverlayClient } =
            await import("../../desktop/backends/hyprland/overlay-client.js");
          const overlay = await getOverlayClient();
          for (const [id, t] of ACTIVE) {
            clearTimeout(t);
            await overlay.clearHighlight(id).catch(() => undefined);
          }
          const n = ACTIVE.size;
          ACTIVE.clear();
          return jsonResult({ ok: true, cleared: n });
        }
        return jsonResult({ ok: false, error: `unknown action ${action}` });
      } catch (err) {
        return jsonResult({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  };
}
