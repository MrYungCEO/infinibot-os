/**
 * Canonical `screen` for the hyprland_* tools.
 *
 * The tools' own `display` is Hyprland's 0-based monitor.id. Agents (and
 * people) say "screen 2" meaning the second screen from the left — the two
 * disagreed, so "Screen 2" was DP-3 in one reply and DP-4 in the next. This
 * wrapper gives every hyprland tool a `screen` param that goes through the ONE
 * canonical map (src/desktop/screen-map.ts: Screen 1..N left to right, owner
 * order / labels / aliases), converts it to `display` before the tool runs,
 * and tags results with the canonical screen so replies use the same number.
 */

import type { AnyAgentTool } from "./common.js";

type ScreenMap = import("../../desktop/screen-map.js").ScreenMap;

export const SCREEN_PARAM_DESCRIPTION =
  'Canonical screen: Screen number (1 = leftmost, counting left to right, owner-editable in Settings › Desktop orb › Screens) or a name/alias ("2", "the ASUS", "main", "big LG"). Prefer this over `display`. Always call screens by these numbers when talking to the user.';

const SCREEN_SCHEMA = {
  anyOf: [{ type: "number" }, { type: "string" }],
  description: SCREEN_PARAM_DESCRIPTION,
};

async function liveMap(): Promise<{
  map: ScreenMap;
  osIndexOf: (id: string) => number | undefined;
}> {
  const [{ listMonitors }, { hyprMonitorToScreen }, sm] = await Promise.all([
    import("../../desktop/backends/hyprland/ipc.js"),
    import("../../desktop/control/hyprland.js"),
    import("../../desktop/screen-map.js"),
  ]);
  const mons = (await listMonitors()).map(hyprMonitorToScreen);
  const map = sm.buildScreenMap(mons, sm.loadDesktopVoiceSettings().screens);
  return { map, osIndexOf: (id) => mons.find((m) => m.id === id)?.osIndex };
}

/** "2" / 2 / "the asus" → Hyprland display id, or an error listing the real screens. */
export async function canonicalScreenToDisplay(
  screen: unknown,
  load: typeof liveMap = liveMap,
): Promise<
  { display: number; number: number; name: string } | { error: string; screens: string[] }
> {
  const { resolveScreen } = await import("../../desktop/screen-map.js");
  const { map, osIndexOf } = await load();
  const r = resolveScreen(map, String(screen));
  const screens = map.screens.map((s) => s.title);
  if (!r.ok) {
    return {
      error:
        r.reason === "ambiguous"
          ? `"${String(screen)}" matches more than one screen: ${r.candidates.map((s) => s.title).join("; ")}`
          : `no screen "${String(screen)}"`,
      screens,
    };
  }
  const display = osIndexOf(r.screen.id);
  if (display === undefined)
    return { error: `screen ${r.screen.number} has no Hyprland monitor id`, screens };
  return { display, number: r.screen.number, name: r.screen.name };
}

function withScreenProp(parameters: unknown, nested?: string): unknown {
  const p = structuredClone(parameters) as { properties?: Record<string, unknown> };
  if (!p || typeof p !== "object") return parameters;
  p.properties = { ...p.properties };
  if (nested) {
    const inner = structuredClone(p.properties[nested]) as
      | { properties?: Record<string, unknown> }
      | undefined;
    if (inner && typeof inner === "object") {
      inner.properties = { ...inner.properties, screen: SCREEN_SCHEMA };
      p.properties[nested] = inner;
    }
  } else {
    p.properties.screen = SCREEN_SCHEMA;
  }
  return p;
}

function textResult(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    details: payload,
  };
}

/**
 * Wrap one hyprland_* tool. `nested` = the object param that carries
 * display (hyprland_highlight's `target`).
 */
export function withCanonicalScreen(
  tool: AnyAgentTool,
  opts: { nested?: string; load?: typeof liveMap } = {},
): AnyAgentTool {
  const orig = tool.execute;
  return {
    ...tool,
    description: `${tool.description ?? ""} Screens: pass \`screen\` (canonical Screen number, 1 = leftmost) — \`display\` is Hyprland's raw 0-based monitor.id and does NOT match what the user calls "screen N".`,
    parameters: withScreenProp(tool.parameters, opts.nested) as AnyAgentTool["parameters"],
    execute: async (id: string, rawArgs: unknown, ...rest: unknown[]) => {
      const args = { ...((rawArgs ?? {}) as Record<string, unknown>) };
      const holder = opts.nested
        ? ((args[opts.nested] = {
            ...((args[opts.nested] ?? {}) as Record<string, unknown>),
          }) as Record<string, unknown>)
        : args;
      let tag: { number: number; name: string } | undefined;
      if (holder.screen !== undefined && holder.screen !== null && holder.screen !== "") {
        const r = await canonicalScreenToDisplay(holder.screen, opts.load).catch((e: unknown) => ({
          error: e instanceof Error ? e.message : String(e),
          screens: [] as string[],
        }));
        if ("error" in r) return textResult({ error: r.error, screens: r.screens }) as never;
        holder.display = r.display;
        delete holder.screen;
        tag = { number: r.number, name: r.name };
      }
      const res = await (orig as (...a: unknown[]) => Promise<unknown>).call(
        tool,
        id,
        args,
        ...rest,
      );
      const action = String(args.action ?? "");
      if (!tag && action !== "list") return res as never;
      // Tag the result: the reply must use the canonical number.
      try {
        const details = (res as { details?: unknown }).details;
        if (details && typeof details === "object" && !Array.isArray(details)) {
          const extra: Record<string, unknown> = {};
          if (tag)
            extra.screen = { number: tag.number, name: tag.name, say: `Screen ${tag.number}` };
          if (action === "list") {
            const { map } = await (opts.load ?? liveMap)();
            extra.screens = map.screens.map((s) => ({
              number: s.number,
              name: s.name,
              monitor: s.id,
              main: s.main,
            }));
          }
          return textResult({ ...(details as Record<string, unknown>), ...extra }) as never;
        }
      } catch {
        /* keep the original result */
      }
      return res as never;
    },
  } as AnyAgentTool;
}
