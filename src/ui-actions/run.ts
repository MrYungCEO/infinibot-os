/**
 * ui_do executor. One action, the same backing the UI uses:
 *
 *   resolve params (entities: "Alex" → source id, "both groups" → every source)
 *   → gate (ownerOnly in shared rooms, risk:"approval" → owner approval card,
 *     plus the backing tool's own owner-gate rule)
 *   → run (gateway RPC | gated agent tool | UIControlBus action), once per id when fanning out
 *   → `ui.sync` event (open UIs refresh) → open the place that shows the result
 *     (or return a deep link when no InfiniBot window is open: Telegram / voice).
 *
 * Dependencies are injected so it runs in tests and in the eval dry-run.
 */

import {
  deepMerge,
  fillDeep,
  nestPath,
  resolveEntities,
  validateParams,
  type Caller,
} from "./params.js";
import type { UiActionSpec, UiSyncPayload } from "./types.js";

export type GateBlock = {
  status: string;
  approvalId?: string;
  reason?: string;
  tellUser?: string;
  instruction?: string;
};

export type RunDeps = {
  callRpc: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  /** Execute a registered agent tool; undefined when the tool isn't available to this agent. */
  callTool: (name: string, args: Record<string, unknown>) => Promise<unknown> | undefined;
  /** Browser-side UIControlBus dispatch in the user's active window. */
  dispatchUi: (
    view: string,
    op: string,
    args: Record<string, unknown>,
  ) => Promise<{ ok: boolean; error?: string; result?: unknown }>;
  /** Owner approval gate (src/agents/owner-access.ts checkOwnerGate). */
  gate: (toolName: string, args: Record<string, unknown>, reason?: string) => GateBlock | null;
  /** Open + highlight the result place; returns what happened (or a deep link). */
  show: (target: string, text: string) => Promise<Record<string, unknown>>;
  broadcast: (payload: UiSyncPayload) => void;
  /** Tab id for a target (sync payload). */
  tabOf?: (target: string) => Promise<string | undefined>;
  shared: boolean;
  dryRun?: boolean;
  by?: string;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** Tool results ({content:[{text}], details}) → plain data. */
export function unwrapToolResult(r: unknown): unknown {
  if (!isRecord(r)) return r;
  if (r.details !== undefined) return r.details;
  const c = Array.isArray(r.content) ? r.content : [];
  const text = c.find(
    (x): x is { type: string; text: string } => isRecord(x) && typeof x.text === "string",
  )?.text;
  if (text === undefined) return r;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Keep results small for the model. */
export function compact(v: unknown, max = 2400): unknown {
  const s = JSON.stringify(v ?? null);
  if (!s || s.length <= max) return v;
  return { truncated: true, preview: s.slice(0, max) };
}

function failedResult(res: unknown): string | null {
  if (!isRecord(res)) return null;
  if (res.ok === false) return String(res.error ?? res.message ?? "failed");
  const st = res.status;
  if (st === "approval_required" || st === "pending" || st === "denied" || st === "redirected")
    return null;
  return null;
}

function blockedByBacking(res: unknown): GateBlock | null {
  if (!isRecord(res)) return null;
  const st = res.status;
  if (
    st === "approval_required" ||
    st === "pending" ||
    st === "denied" ||
    st === "redirected" ||
    res.needsApproval === true
  )
    return res as GateBlock;
  const ch = isRecord(res.change) ? res.change : null;
  if (ch && ch.status === "pending")
    return {
      status: "approval_required",
      approvalId: String(ch.approvalId ?? ch.id ?? ""),
      tellUser: String(
        res.tellUser ??
          res.note ??
          "This change raises risk, so it waits for your OK (Approvals inbox or Telegram).",
      ),
      instruction: String(
        res.instruction ??
          "Tell the user it is waiting for their approval; wait for it, then confirm the change.",
      ),
    };
  return null;
}

export type UiDoResult = Record<string, unknown> & { ok: boolean };

export async function runUiAction(
  action: UiActionSpec,
  input: Record<string, unknown>,
  deps: RunDeps,
): Promise<UiDoResult> {
  // 1. Shared rooms (group chats, channels) never change owner-only things.
  if (deps.shared && action.ownerOnly) {
    return {
      ok: false,
      code: "OWNER_ONLY",
      error: `"${action.title}" can only be changed from the owner's own chat, not from a shared room.`,
    };
  }
  // 2. Validate + resolve names → ids.
  const v = validateParams(action.params, input);
  if (v.errors.length)
    return { ok: false, code: "INVALID_PARAMS", error: v.errors.join("; "), params: action.params };
  const call: Caller = async (s) => {
    if (s.rpc) return deps.callRpc(s.rpc, s.params ?? {});
    if (s.tool) {
      const r = deps.callTool(s.tool, s.params ?? {});
      if (!r) throw new Error(`tool ${s.tool} unavailable`);
      return unwrapToolResult(await r);
    }
    return undefined;
  };
  const ent = await resolveEntities(action.entities, v.params, call);
  if (!ent.ok)
    return {
      ok: false,
      code: "AMBIGUOUS",
      error: ent.error,
      param: ent.param,
      candidates: ent.candidates,
      instruction:
        "Pick the right one from candidates (or ask the user with ask_user), then call ui_do again with its id.",
    };

  // 3. Fan out ("both groups" → one call per id).
  const fan = action.fanOut;
  const fanIds = fan ? ent.resolved[fan]?.ids : undefined;
  const runs: Array<Record<string, unknown>> =
    fan && fanIds && fanIds.length > 1
      ? fanIds.map((id) => ({ ...ent.params, [fan]: id }))
      : [ent.params];

  // 4. Owner approval for risky actions (one card covering every fan-out run).
  const gateArgs = { action: action.id, params: ent.params };
  const isWrite = !action.read;
  if (isWrite && (action.risk === "approval" || (deps.shared && action.risk === "confirm"))) {
    const block = deps.gate(
      "ui_do",
      gateArgs,
      action.title.charAt(0).toLowerCase() + action.title.slice(1),
    );
    if (block) return { ok: false, ...block, action: action.id };
  }

  const results: Array<Record<string, unknown>> = [];
  for (const p of runs) {
    // Backing params: fixed defaults (+ caller params) → renames → {path,value} → nested patch.
    const { show: _show, ...callerParams } = p;
    void _show;
    // Fixed params win (an action id fixes what it does: {enabled:true}, {action:"settings_set"}).
    let backing: Record<string, unknown> = deepMerge(callerParams, fillDeep(action.fixed ?? {}, p));
    for (const [from, to] of Object.entries(action.map ?? {})) {
      if (from in backing && to !== from) {
        backing[to] = backing[from];
        delete backing[from];
      }
    }
    if (action.pathValueInto && typeof backing.path === "string") {
      const prev = backing[action.pathValueInto];
      const nested = nestPath(backing.path, backing.value);
      backing[action.pathValueInto] =
        prev && typeof prev === "object" && !Array.isArray(prev)
          ? deepMerge(prev as Record<string, unknown>, nested)
          : nested;
      delete backing.path;
      delete backing.value;
    }

    // The backing tool's own owner-gate rule (destructive verbs etc.).
    if (isWrite && action.tool) {
      const block = deps.gate(action.tool, backing);
      if (block) return { ok: false, ...block, action: action.id };
    }
    if (deps.dryRun && isWrite) {
      results.push({
        dryRun: true,
        wouldCall: action.rpc ?? action.tool ?? action.ui,
        params: backing,
      });
      continue;
    }
    let res: unknown;
    try {
      if (action.rpc) res = await deps.callRpc(action.rpc, backing);
      else if (action.tool) {
        const r = deps.callTool(action.tool, backing);
        if (!r)
          return {
            ok: false,
            code: "TOOL_UNAVAILABLE",
            error: `This agent doesn't have the ${action.tool} tool; delegate to an agent that has it.`,
          };
        res = unwrapToolResult(await r);
      } else if (action.ui) {
        const r = await deps.dispatchUi(action.ui.view, action.ui.action, backing);
        if (!r.ok)
          return {
            ok: false,
            code: "UI_DISPATCH",
            error: r.error ?? "the open InfiniBot window did not accept it",
          };
        res = r.result ?? { ok: true };
      }
    } catch (err) {
      return {
        ok: false,
        code: "RPC_ERROR",
        error: err instanceof Error ? err.message : String(err),
        action: action.id,
        ...(results.length ? { partial: results } : {}),
      };
    }
    const held = blockedByBacking(res);
    if (held) return { ok: false, ...held, action: action.id, result: compact(res) };
    // A backing that reports it changed nothing did not do what was asked.
    if (
      isWrite &&
      isRecord(res) &&
      isRecord(res.change) &&
      Array.isArray(res.change.diff) &&
      res.change.diff.length === 0
    )
      return {
        ok: false,
        code: "NO_CHANGE",
        error:
          "The setting was not changed (nothing matched). Check the path with the plugin's settings schema.",
        action: action.id,
        result: compact(res),
      };
    const fail = failedResult(res);
    if (fail)
      return { ok: false, code: "FAILED", error: fail, action: action.id, result: compact(res) };
    results.push(
      isRecord(res) || Array.isArray(res)
        ? (compact(res) as Record<string, unknown>)
        : { value: res },
    );
  }

  const labels = Object.fromEntries(
    Object.entries(ent.resolved).map(([k, r]) => [k, r.labels.join(" + ")]),
  );
  const say = (action.doneText ?? `${action.title}: done.`).replace(/\{(\w+)\}/g, (_m, k: string) =>
    String(labels[k] ?? ent.params[k] ?? input[k] ?? ""),
  );

  // 5. Live sync + show the result where the user is looking.
  let shown: Record<string, unknown> | undefined;
  if (isWrite && !deps.dryRun) {
    const target = action.target
      ? fillDeep(action.target, {
          ...ent.params,
          ...(fan && fanIds?.length ? { [fan]: fanIds[0] } : {}),
        })
      : undefined;
    try {
      deps.broadcast({
        actionId: action.id,
        rpc: action.rpc,
        tool: action.tool,
        pluginId: action.pluginId,
        target,
        tab: target && deps.tabOf ? await deps.tabOf(target) : undefined,
        at: Date.now(),
        by: deps.by,
      });
    } catch {
      /* best effort */
    }
    if (target && input.show !== false) {
      try {
        shown = await deps.show(target, say);
      } catch (err) {
        shown = { ok: false, error: String(err) };
      }
    }
  }
  return {
    ok: true,
    action: action.id,
    ...(deps.dryRun && isWrite ? { dryRun: true } : {}),
    runs: results.length,
    ...(Object.keys(labels).length ? { resolved: labels } : {}),
    result: results.length === 1 ? results[0] : results,
    ...(shown ? { shown } : {}),
    say,
  };
}
