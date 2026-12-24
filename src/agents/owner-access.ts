/**
 * Owner full access (`tools.profile: "owner"`).
 *
 * The owner's own chat agents (main, Acme CEO, product managers…) may use every
 * registered tool, including plugin tools installed later; no hand-kept
 * allowlist can go stale. An explicit `deny` still wins. Instead of refusing
 * risky work, the gate below turns it into an approval request (Approvals
 * inbox + Telegram): the agent tells the user, waits with wait_approval, and
 * the same call goes through once approved.
 *
 * Owner access is for the OWNER only. It applies to the agent's direct
 * sessions (web chat, voice, the owner's DMs, sub-agents it spawns). Group and
 * channel sessions (a Discord server, a Telegram group with other people)
 * fall back to the agent's previous `tools.allow` list, so public channels and
 * other people never get full access.
 */
import crypto from "node:crypto";

import {
  createApprovalRequest,
  getApprovalRequest,
  type ApprovalRecord,
} from "../autonomy/approval-registry.js";
import type { AnyAgentTool } from "./tools/common.js";

export const OWNER_PROFILE = "owner";

/** Session keys of shared rooms: `<channel>:group:<id>` / `<channel>:channel:<id>`. */
export function isSharedSessionKey(sessionKey?: string | null): boolean {
  const raw = (sessionKey ?? "").trim().toLowerCase();
  if (!raw) return false;
  const parts = raw.split(":").filter(Boolean);
  let body = parts[0] === "agent" ? parts.slice(2) : parts;
  if (body[0] === "subagent") body = body.slice(1);
  for (let i = 1; i < body.length - 1; i++) {
    if (body[i] === "group" || body[i] === "channel") return true;
  }
  return false;
}

/** Owner access applies: the agent's profile is "owner" and this is not a shared room. */
export function isOwnerAccessSession(profile: string | undefined, sessionKey?: string | null) {
  return profile === OWNER_PROFILE && !isSharedSessionKey(sessionKey);
}

// ── Risky actions → approval instead of refusal ───────────────────────────

/** Tools that run their own approval flow (copier risk-up, browser sites, approvals). */
const SELF_GATED = new Set([
  "infinitrade_copier",
  "browser",
  "request_approval",
  "channel_access",
  "wait_approval",
  "ask_user",
  "wait_user_input",
  "request_secret",
  // Approval card with the import/send plan inside the tool (instance-transfer-tool.ts).
  "instance_transfer",
  // Storage add-on purchase: approval card inside the tool (cloud-storage-tool.ts).
  "cloud_storage",
  // AI-first actions gate per action (registry risk + the backing tool's own gate).
  "ui_do",
]);

export const SELF_GATED_TOOLS: ReadonlySet<string> = SELF_GATED;

const RISKY_ACTIONS: Record<string, Record<string, string>> = {
  gateway: {
    restart: "restart the InfiniBot gateway",
    "config.apply": "replace the InfiniBot config",
    "config.patch": "change the InfiniBot config",
    "update.run": "update InfiniBot and restart it",
  },
  knowledge_graph: {
    merge: "merge knowledge-graph nodes (the duplicates are deleted)",
  },
  tailscale_control: {
    enable: "change Tailscale remote access",
    disable: "turn off Tailscale remote access",
  },
};

const DESTRUCTIVE_RE = /(^|[._-])(delete|remove|purge|wipe|destroy|uninstall|drop|reset)([._-]|$)/i;
const BULK_SEND_THRESHOLD = 5;

function actionOf(args: Record<string, unknown>): string {
  const a = args.action ?? args.op ?? args.operation;
  return typeof a === "string" ? a.trim() : "";
}

/** Why this call needs the owner's OK, or null to run it now. */
export function ownerGateReason(toolName: string, args: Record<string, unknown>): string | null {
  const tool = toolName.trim().toLowerCase();
  if (SELF_GATED.has(tool)) return null;
  const action = actionOf(args);
  const named = RISKY_ACTIONS[tool]?.[action];
  if (named) return named;
  if (action && DESTRUCTIVE_RE.test(action))
    return `${action.replace(/[._-]+/g, " ")} with ${tool}`;
  // Sending to many external recipients at once.
  for (const key of ["targets", "recipients", "to"]) {
    const v = args[key];
    if (Array.isArray(v) && v.length > BULK_SEND_THRESHOLD) {
      return `send a message to ${v.length} recipients with ${tool}`;
    }
  }
  return null;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([k, v]) => k !== "approvalId" && v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function ownerGateFingerprint(params: {
  agentId?: string;
  toolName: string;
  args: Record<string, unknown>;
}): string {
  return crypto
    .createHash("sha256")
    .update(`${params.agentId ?? ""}\n${params.toolName}\n${stable(params.args)}`)
    .digest("hex")
    .slice(0, 32);
}

/** fingerprint → approval id, so the identical retry finds its approval (no schema change). */
const pendingByFingerprint = new Map<string, string>();

export type OwnerGateBlock = {
  status: "approval_required" | "pending" | "denied" | "redirected";
  approvalId: string;
  reason: string;
  tellUser: string;
  instruction: string;
};

/**
 * null → run the tool now. Otherwise the call is held for the owner's OK.
 * An approval is one-shot: it covers exactly one identical call.
 */
export function checkOwnerGate(params: {
  toolName: string;
  args: Record<string, unknown>;
  sessionKey?: string;
  agentId?: string;
  /** Explicit reason (ui_do: the registry says this action needs approval). */
  reason?: string;
}): OwnerGateBlock | null {
  const reason = params.reason ?? ownerGateReason(params.toolName, params.args);
  if (!reason) return null;
  const fingerprint = ownerGateFingerprint({
    agentId: params.agentId,
    toolName: params.toolName,
    args: params.args,
  });
  const provided = typeof params.args.approvalId === "string" ? params.args.approvalId.trim() : "";
  const knownId = provided || pendingByFingerprint.get(fingerprint) || "";
  let record: ApprovalRecord | null | undefined = knownId ? getApprovalRequest(knownId) : undefined;
  if (record && record.sourceRef?.fingerprint !== fingerprint) record = null;
  if (record?.status === "approved") {
    pendingByFingerprint.delete(fingerprint);
    return null;
  }
  if (record && record.status === "pending") {
    return {
      status: "pending",
      approvalId: record.id,
      reason,
      tellUser: `Still waiting for your OK to ${reason} (Approvals inbox in the top bar, or Telegram).`,
      instruction: `Call wait_approval with id ${record.id}, then repeat this exact call.`,
    };
  }
  if (record && (record.status === "denied" || record.status === "redirected")) {
    pendingByFingerprint.delete(fingerprint);
    return {
      status: record.status,
      approvalId: record.id,
      reason,
      tellUser: `You declined: ${reason}. I left it as it was.`,
      instruction:
        "Do not run this action. Tell the user it was declined and offer an alternative.",
    };
  }
  const created = createApprovalRequest({
    source: "tool-gate",
    requester: {
      sessionKey: params.sessionKey ?? null,
      agentId: params.agentId ?? null,
      label: params.agentId ? `Agent ${params.agentId}` : "Agent",
    },
    title: `Approve: ${reason}`,
    summary: `Your agent asked to ${reason}. Nothing happens unless you approve.`,
    details: JSON.stringify({ tool: params.toolName, args: params.args }, null, 2).slice(0, 4000),
    risk: "high",
    sourceRef: { fingerprint },
    resumable: true,
    resolverPolicy: { approveVia: ["telegram", "ui"] },
  });
  pendingByFingerprint.set(fingerprint, created.id);
  return {
    status: "approval_required",
    approvalId: created.id,
    reason,
    tellUser: `I need your OK to ${reason}: approve it in the Approvals inbox (top bar) or on Telegram.`,
    instruction:
      "This is not a refusal: you have access. FIRST tell the user in one sentence what you need approved and where (use tellUser). Then call wait_approval with approvalId. If approved, repeat this exact call (same arguments) and it will run; if denied, leave it.",
  };
}

function blockResult(block: OwnerGateBlock) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(block, null, 2) }],
    details: block,
  };
}

/**
 * Wrap every tool so risky calls ask the owner first (owner-access sessions only).
 * Run it LAST: wrapped copies are not keys of the plugin-tool meta map.
 */
export function applyOwnerGates<T extends AnyAgentTool>(
  tools: T[],
  ctx: { sessionKey?: string; agentId?: string },
): T[] {
  return tools.map((tool) => {
    const name = (tool as { name?: string }).name ?? "";
    if (!name || SELF_GATED.has(name) || typeof tool.execute !== "function") return tool;
    const execute = tool.execute.bind(tool);
    const wrapped = {
      ...tool,
      execute: async (toolCallId: string, args: unknown, ...rest: unknown[]) => {
        const a = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
        const block = checkOwnerGate({ toolName: name, args: a, ...ctx });
        if (block) return blockResult(block) as never;
        return (execute as (...x: unknown[]) => unknown)(toolCallId, args, ...rest) as never;
      },
    } as T;
    return wrapped;
  });
}

export function resetOwnerGatesForTests(): void {
  pendingByFingerprint.clear();
}
