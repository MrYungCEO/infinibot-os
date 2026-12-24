/**
 * `fleet` agent tool — the orchestrator's view of every connected machine so
 * it can delegate to the right one.
 *
 *   list    → each device: CPU load, free RAM, disk, GPU VRAM, ready coder
 *             CLIs/capabilities, running federation work, score, and which
 *             device node:"auto" would pick now (with the reason)
 *   sync    → per-device sync health (link, round trip, live view, offline copy)
 *   offload → read or set automatic load balancing (off | when-busy | prefer-satellite)
 *   work    → recent cross-device runs (fedw- ids) with the device, state,
 *             attempts and fallback reason
 */
import { Type } from "@sinclair/typebox";
import { stringEnum, optionalStringEnum } from "../schema/typebox.js";
import { type AnyAgentTool, jsonResult, readStringParam } from "./common.js";
import { callGatewayTool } from "./gateway.js";

const ACTIONS = ["list", "sync", "offload", "work"] as const;
const MODES = ["off", "when-busy", "prefer-satellite"] as const;

const Schema = Type.Object({
  action: stringEnum(ACTIONS),
  /** list: rank devices for this backend (claude | codex | opencode). */
  backend: Type.Optional(Type.String()),
  /** list: capabilities the task needs (e.g. "gpu", "ollama"). */
  requires: Type.Optional(Type.Array(Type.String())),
  /** list: re-probe devices first (slower, fresher). */
  refresh: Type.Optional(Type.Boolean()),
  /** offload: set the automatic load-balancing mode. Omit to read it. */
  mode: optionalStringEnum(MODES),
});

export function createFleetTool(): AnyAgentTool {
  return {
    name: "fleet",
    label: "Fleet (connected machines)",
    description:
      "See every connected InfiniBot machine (master + federation satellites) with live CPU/RAM/disk/GPU load, " +
      "which coder CLIs it has ready, its running work and sync health, then delegate to the right one. " +
      'Actions: "list" (backend?, requires?, refresh?) → devices + autoPick {nodeName, reason}; ' +
      '"sync" → per-device sync status; "offload" (mode?) → read/set automatic load balancing ' +
      '(when-busy = offload only when this master is busy); "work" → recent cross-device runs. ' +
      'To delegate: claude_coder/codex_coder/opencode_coder with mode:"detach" and node:"auto" (best machine) or ' +
      'node:"<device name>"; sessions_spawn with node:"<device>". Heavy research/builds → node:"auto". ' +
      "A satellite run that fails every attempt, or finds no device for 2 min, falls back to the master once under the same fedw- id.",
    parameters: Schema,
    execute: async (_id, args) => {
      const p = args as Record<string, unknown>;
      const action = readStringParam(p, "action", { required: true });
      const gw = {};
      try {
        if (action === "list") {
          return jsonResult(
            await callGatewayTool("federation.fleet.load", gw, {
              backend: readStringParam(p, "backend"),
              requires: Array.isArray(p.requires) ? p.requires : undefined,
              refresh: p.refresh === true,
            }),
          );
        }
        if (action === "sync")
          return jsonResult(await callGatewayTool("federation.sync.status", gw, {}));
        if (action === "offload") {
          const mode = readStringParam(p, "mode");
          return jsonResult(
            mode
              ? await callGatewayTool("federation.offload.set", gw, { mode })
              : await callGatewayTool("federation.offload.get", gw, {}),
          );
        }
        if (action === "work") {
          const res = (await callGatewayTool("federation.work.list", gw, {})) as {
            tasks?: Array<Record<string, unknown>>;
          };
          const tasks = (res?.tasks ?? []).slice(-20).map((t) => {
            const attempts = (t.attempts as Array<Record<string, unknown>> | undefined) ?? [];
            const last = attempts.at(-1);
            return {
              id: t.id,
              title: (t.spec as { title?: string } | undefined)?.title,
              state: t.state,
              device: last?.nodeName ?? null,
              attempts: attempts.length,
              lastError: t.lastError ?? null,
              fallback: t.fallback ?? null,
              resultBranch: t.finalBranch ?? null,
            };
          });
          return jsonResult({ tasks });
        }
        return jsonResult({ error: `unknown action ${action}` });
      } catch (err) {
        return jsonResult({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  };
}
