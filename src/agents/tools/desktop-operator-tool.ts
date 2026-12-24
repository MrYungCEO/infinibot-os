/**
 * desktop_operator — hand a desktop task to the lean desktop operator
 * (structured perception: AT-SPI / Chrome CDP / Windows UIA; ring before every
 * act; tree-delta verification; safety guard + confirmations). One call runs a
 * whole multi-step job ("open gmail in chrome, search invoices from Stripe,
 * open the newest one") and returns what happened plus the action trace path.
 */

import { Type } from "@sinclair/typebox";

import { jsonResult, readStringParam, type AnyAgentTool } from "./common.js";

const Schema = Type.Object({
  task: Type.String({ description: "The desktop task in plain words." }),
  confirm: Type.Optional(
    Type.Boolean({
      description:
        "Set true only after the user explicitly said yes to the operator's last question (send / delete / pay…).",
    }),
  ),
});

let lastPending: { task: string; action: unknown } | null = null;

export function createDesktopOperatorTool(): AnyAgentTool {
  return {
    label: "Desktop operator",
    name: "desktop_operator",
    description:
      "Do a task in desktop apps on this computer (Linux Hyprland/sway or Windows): click buttons, type into fields, use menus, open sites in Chrome, multi-step jobs inside apps. Fast: reads the accessibility tree, not screenshots, and rings each target before acting. Sends, deletes and payments come back as a question: ask the user, then call again with confirm:true. Refuses password managers, banking, sign-in and 2FA windows, and won't type secrets.",
    parameters: Schema,
    execute: async (_id, args) => {
      const p = args as Record<string, unknown>;
      const task = readStringParam(p, "task", { required: true });
      const { runOperator } = await import("../../desktop/operator/operator.js");
      const confirmed =
        p.confirm === true && lastPending && lastPending.task === task ? [lastPending.action] : [];
      const r = await runOperator({ task, confirmedActions: confirmed as never[] });
      lastPending =
        r.status === "needs_confirm" && r.pending ? { task, action: r.pending.action } : null;
      return jsonResult({
        status: r.status,
        say: r.say,
        steps: r.steps,
        modelCalls: r.modelCalls,
        firstActionMs: r.firstActionMs,
        totalMs: r.totalMs,
        ...(r.pending ? { question: r.pending.question } : {}),
        traceFile: r.traceFile,
      });
    },
  };
}
