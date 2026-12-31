/**
 * `instance_transfer` — Backup & Transfer for agents.
 *
 * Lets an agent move a user's InfiniBot to another instance (desktop, Linux,
 * Windows, Cloud workspace) or make a backup, using the same gateway RPCs as
 * Settings › Backup & Transfer (src/gateway/server-methods/transfer.ts):
 *
 *   inventory       what would move + sizes (no file written)
 *   export          make a .ibbundle (preset or component list); dryRun = inventory
 *   import_inspect  bundle → plan table (per-component modes, channels, checks)
 *   import_apply    rewrite THIS instance from a bundle            (approval card)
 *   receive         make a receive code + addresses + "Test connection"
 *   send            send this instance to a receive code            (approval card)
 *   status          job progress / import report / pairing state
 *   undo            roll an import back by import id                (approval card)
 *   use_incoming    plugin data an import kept from this instance → take the
 *                   incoming copy instead (replace; undoable)       (approval card)
 *   guide           the two-machine flow: which side does what
 *
 * Safety:
 * - Never in shared rooms (Discord servers, Telegram groups, public channels):
 *   the tool refuses there, for every action.
 * - The passphrase is never a tool argument. The agent asks for it with
 *   `request_secret` (named secret) and passes the vault reference; the value
 *   is read here, sent to the gateway, and scrubbed from every tool result.
 * - import_apply / send / undo create an approval (Approvals inbox + Telegram)
 *   showing the plan; the identical call runs once it is approved. One
 *   approval covers exactly one call.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { Type } from "@sinclair/typebox";

import {
  createApprovalRequest,
  getApprovalRequest,
  type ApprovalRecord,
} from "../../autonomy/approval-registry.js";
import { resolveGatewayPort, resolveSharedDir } from "../../config/paths.js";
import { isSaasMode } from "../../open-core/hosted-compat/config.js";
import { COMPONENTS, PRESETS } from "../../transfer/components.js";
import { decodeCode } from "../../transfer/direct.js";
import { agentSecretRef, getAgentSecret, isAgentSecretRef } from "../agent-secret-store.js";
import { isSharedSessionKey } from "../owner-access.js";
import { stringEnum } from "../schema/typebox.js";
import type { AnyAgentTool } from "./common.js";
import { callGatewayTool } from "./gateway.js";

export const INSTANCE_TRANSFER_TOOL = "instance_transfer";

export const TRANSFER_ACTIONS = [
  "inventory",
  "export",
  "import_inspect",
  "import_apply",
  "receive",
  "send",
  "status",
  "undo",
  "use_incoming",
  "fix_logins",
  "guide",
] as const;
type TransferAction = (typeof TRANSFER_ACTIONS)[number];

/** Actions that change this instance or send it away: approval first. */
export const APPROVAL_ACTIONS: ReadonlySet<TransferAction> = new Set([
  "import_apply",
  "send",
  "undo",
  "use_incoming",
  "fix_logins",
]);

const COMPONENT_MODES = ["auto", "merge", "replace", "skip"] as const;
const CHANNEL_MODES = ["move", "copy", "skip"] as const;
const DEFAULT_PRESET = "essentials";
const DEFAULT_WAIT_SEC = 90;
const MAX_WAIT_SEC = 600;
const PASSPHRASE_SECRET = "transfer-passphrase";

// NOTE: flattened object schema (no top-level anyOf/oneOf) — see gateway-tool.ts.
export const InstanceTransferSchema = Type.Object({
  action: stringEnum(TRANSFER_ACTIONS, {
    description:
      "inventory | export | import_inspect | import_apply | receive | send | status | undo | guide",
  }),
  preset: Type.Optional(
    stringEnum(["full", "essentials", "settings-only"], {
      description:
        'What to include. "essentials" (default) = everything except approvals/verification/media/reports; "full" = everything; "settings-only" = config, plugins, MCP, skills, secrets.',
    }),
  ),
  components: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "Explicit component ids instead of a preset (config, agents, workspace, memory, notes, reports, files, workflows, skills, mcp, plugins, custom-plugins, plugin-data, voice, business, channel-state, users, approvals, verification, media, other-state, secrets).",
    }),
  ),
  exclude: Type.Optional(
    Type.Array(Type.String(), {
      description: 'Component ids to leave out of the preset, e.g. ["plugin-data"].',
    }),
  ),
  includeSecrets: Type.Optional(
    Type.Boolean({
      description:
        "inventory: count the secrets as if a passphrase were set. Secrets only ever travel encrypted with a passphrase.",
    }),
  ),
  passphraseRef: Type.Optional(
    Type.String({
      description:
        'Vault reference returned by request_secret (e.g. "vault://agents/main/transfer-passphrase"). NEVER pass the passphrase itself.',
    }),
  ),
  passphraseSecret: Type.Optional(
    Type.String({
      description: `Name of the request_secret named secret holding the passphrase (default lookup name "${PASSPHRASE_SECRET}").`,
    }),
  ),
  dryRun: Type.Optional(
    Type.Boolean({
      description:
        "export: report only, no file. send: the receiver inspects without changing anything.",
    }),
  ),
  file: Type.Optional(
    Type.String({
      description:
        "import_inspect/import_apply: bundle name in the uploads folder (from the Backup & Transfer page), or an export name from this instance.",
    }),
  ),
  path: Type.Optional(
    Type.String({
      description:
        "import_inspect/import_apply: absolute path of a .ibbundle/.zip file on this machine (copied into the uploads folder).",
    }),
  ),
  modes: Type.Optional(
    Type.Record(Type.String(), stringEnum(COMPONENT_MODES), {
      description:
        'Per-component import mode: auto (default: replace if the target has nothing for it, else merge), merge, replace, skip. e.g. {"plugin-data":"skip"}.',
    }),
  ),
  defaultMode: Type.Optional(stringEnum(COMPONENT_MODES)),
  channels: Type.Optional(
    Type.Record(Type.String(), stringEnum(CHANNEL_MODES), {
      description:
        'Per-channel: move (live on the new instance, turned off here), copy (arrives turned OFF; default), skip. e.g. {"telegram":"move"}.',
    }),
  ),
  code: Type.Optional(
    Type.String({ description: "send/status: the receive code made on the other instance." }),
  ),
  intent: Type.Optional(
    stringEnum(["move", "copy"], {
      description:
        'send: "move" (default) = this PC hands over: channels move, Infinitrade pauses here (kill switch + Telegram disconnected, NOT logged out) right before the new PC applies; "copy" = both keep running (warn about the shared Telegram login).',
    }),
  ),
  stopInfinitrade: Type.Optional(
    Type.Boolean({ description: "send + move: pause Infinitrade on this PC (default true)." }),
  ),
  ttlMinutes: Type.Optional(
    Type.Number({ description: "receive: how long the code stays valid (default 60)." }),
  ),
  manualAddresses: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "receive: extra addresses the other machine can reach this one at (http(s)://host:port).",
    }),
  ),
  jobId: Type.Optional(Type.String({ description: "status: job id from export/import/send." })),
  importId: Type.Optional(
    Type.String({ description: "undo/status: import id (imp-…) from the import report." }),
  ),
  pairingId: Type.Optional(Type.String({ description: "status: receive pairing id." })),
  pluginId: Type.Optional(
    Type.String({ description: "use_incoming: only this plugin's kept files (e.g. infinitrade)." }),
  ),
  files: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "use_incoming: only these kept files (plugin-data/<id>/… paths from keptPluginData).",
    }),
  ),
  scenario: Type.Optional(
    Type.String({
      description:
        'guide: e.g. "desktop to cloud", "old pc to new pc", "windows", "backup". Free text.',
    }),
  ),
  approvalId: Type.Optional(
    Type.String({
      description: "Approval id from a previous approval_required result (optional on the retry).",
    }),
  ),
  waitSec: Type.Optional(
    Type.Number({
      description: `How long to wait for a running job before returning its id (default ${DEFAULT_WAIT_SEC}, max ${MAX_WAIT_SEC}).`,
    }),
  ),
});

export type TransferGatewayCall = (
  method: string,
  params: Record<string, unknown>,
  timeoutMs: number,
) => Promise<unknown>;

export type InstanceTransferDeps = {
  /** Gateway RPC (default: callGatewayTool over the local gateway). */
  call?: TransferGatewayCall;
  /** State dir of the gateway the RPCs act on (default: resolveSharedDir()). */
  stateDir?: () => string;
  /** Job poll interval (tests). */
  pollMs?: number;
  /** Public base URL for download links (default FLEET_PUBLIC_URL, else loopback). */
  baseUrl?: () => string;
};

type Args = Record<string, unknown>;
type Json = Record<string, unknown>;

// ── small helpers ───────────────────────────────────────────────────────────

function s(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function strArr(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x): x is string => typeof x === "string" && x.trim() !== "");
  return out.length ? out.map((x) => x.trim()) : undefined;
}

function rec<T extends string>(v: unknown, allowed: readonly T[]): Record<string, T> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, T> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === "string" && (allowed as readonly string[]).includes(val)) out[k] = val as T;
  }
  return Object.keys(out).length ? out : undefined;
}

export function fmtBytes(n: unknown): string {
  const b = typeof n === "number" && Number.isFinite(n) ? n : 0;
  if (b < 1024) return `${b} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = b / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

const LABEL = new Map(COMPONENTS.map((c) => [c.id, c.label]));

/** preset/components/exclude → the component list the RPC gets. */
export function resolveComponents(args: Args): string[] {
  const explicit = strArr(args.components);
  const preset = s(args.preset) ?? (explicit ? undefined : DEFAULT_PRESET);
  const base = new Set<string>();
  for (const id of [...(preset ? [preset] : []), ...(explicit ?? [])]) {
    if (PRESETS[id]) PRESETS[id].forEach((x) => base.add(x));
    else base.add(id);
  }
  for (const x of strArr(args.exclude) ?? []) base.delete(x);
  const known = new Set(COMPONENTS.map((c) => c.id));
  const unknown = [...base].filter((x) => !known.has(x));
  if (unknown.length)
    throw new Error(
      `unknown component(s): ${unknown.join(", ")}. Known: ${[...known].filter((k) => k !== "machine").join(", ")}`,
    );
  return [...base].filter((x) => x !== "machine");
}

/** Replace every occurrence of the secret values in any output. */
function scrubber(secrets: (string | undefined)[]) {
  const vals = secrets.filter((x): x is string => typeof x === "string" && x.length >= 4);
  return (text: string) => {
    let out = text;
    for (const v of vals) out = out.split(v).join("[passphrase hidden]");
    return out;
  };
}

// ── approval gate (self-gated: runs in every session, not only owner ones) ──

const pendingByFingerprint = new Map<string, string>();
const consumedApprovals = new Set<string>();

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([k, v]) => k !== "approvalId" && k !== "waitSec" && v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function transferFingerprint(agentId: string | undefined, args: Args): string {
  return crypto
    .createHash("sha256")
    .update(`${agentId ?? ""}\n${INSTANCE_TRANSFER_TOOL}\n${stable(args)}`)
    .digest("hex")
    .slice(0, 32);
}

type GateOutcome =
  | { run: true; approvalId: string }
  | { run: false; result: Json; record?: ApprovalRecord };

function checkApproval(params: {
  args: Args;
  agentId?: string;
  sessionKey?: string;
}): { run: true; approvalId: string } | { run: false; record: ApprovalRecord | null } {
  const fp = transferFingerprint(params.agentId, params.args);
  const provided = s(params.args.approvalId) ?? "";
  const known = provided || pendingByFingerprint.get(fp) || "";
  let record = known ? getApprovalRequest(known) : null;
  if (record && record.sourceRef?.fingerprint !== fp) record = null;
  if (record && consumedApprovals.has(record.id)) record = null;
  if (record?.status === "approved") {
    consumedApprovals.add(record.id);
    pendingByFingerprint.delete(fp);
    return { run: true, approvalId: record.id };
  }
  return { run: false, record };
}

function requestApproval(params: {
  args: Args;
  agentId?: string;
  sessionKey?: string;
  title: string;
  summary: string;
  plan: string;
  risk: "high" | "critical";
}): GateOutcome {
  const fp = transferFingerprint(params.agentId, params.args);
  const gate = checkApproval(params);
  if (gate.run) return gate;
  const rec0 = gate.record;
  if (rec0?.status === "pending") {
    return {
      run: false,
      record: rec0,
      result: {
        status: "pending",
        approvalId: rec0.id,
        tellUser: `Still waiting for your OK: ${params.title} (Approvals inbox in the top bar, or Telegram).`,
        instruction: `Call wait_approval with approvalId ${rec0.id}, then repeat this exact instance_transfer call.`,
      },
    };
  }
  if (rec0 && (rec0.status === "denied" || rec0.status === "redirected")) {
    pendingByFingerprint.delete(fp);
    return {
      run: false,
      record: rec0,
      result: {
        status: rec0.status,
        approvalId: rec0.id,
        note: rec0.note ?? null,
        tellUser:
          rec0.status === "denied"
            ? "You declined, so nothing was changed."
            : `You redirected this: ${rec0.note ?? ""}`,
        instruction:
          rec0.status === "denied"
            ? "Do not run it. Tell the user nothing changed and offer a safer option (e.g. a dry run or fewer components)."
            : "Do NOT run it as proposed; follow the user's note.",
      },
    };
  }
  const created = createApprovalRequest({
    source: "tool-gate",
    requester: {
      sessionKey: params.sessionKey ?? null,
      agentId: params.agentId ?? null,
      label: params.agentId ? `Agent ${params.agentId}` : "Agent",
    },
    title: `Approve: ${params.title}`,
    summary: params.summary,
    details: params.plan,
    risk: params.risk,
    sourceRef: {
      fingerprint: fp,
      tool: INSTANCE_TRANSFER_TOOL,
      action: String(params.args.action),
    },
    resumable: true,
    resolverPolicy: { approveVia: ["telegram", "ui"] },
  });
  pendingByFingerprint.set(fp, created.id);
  return {
    run: false,
    record: created,
    result: {
      status: "approval_required",
      approvalId: created.id,
      plan: params.plan,
      tellUser: `${params.summary} Approve it in the Approvals inbox (top bar) or on Telegram.`,
      instruction:
        "Not a refusal. FIRST show the user the plan in plain words (what moves, channel modes, that LIVE trading arrives disarmed, the backup/undo note) and where to approve (tellUser). Then call wait_approval with approvalId. If approved, repeat this exact call; if denied, leave it.",
    },
  };
}

export function resetInstanceTransferApprovalsForTests() {
  pendingByFingerprint.clear();
  consumedApprovals.clear();
}

// ── plain-words formatting ──────────────────────────────────────────────────

type ComponentRow = {
  id: string;
  label?: string;
  class?: string;
  included?: boolean;
  files?: number;
  bytes?: number;
  note?: string;
};

function inventoryTable(components: ComponentRow[]): string {
  const rows = components
    .filter((c) => c.class !== "machine")
    .map(
      (c) =>
        `| ${c.label ?? LABEL.get(c.id) ?? c.id} | ${c.included ? "yes" : "no"} | ${c.files ?? 0} | ${fmtBytes(c.bytes)} |${c.note ? ` ${c.note}` : ""}`,
    );
  return ["| What | Included | Files | Size |", "|---|---|---|---|", ...rows].join("\n");
}

type ReportComponent = {
  id: string;
  label?: string;
  mode?: string;
  expected?: number;
  written?: number;
  same?: number;
  keptTarget?: number;
  status?: string;
  note?: string;
  pending?: number;
};

type ReportLike = {
  importId?: string;
  ok?: boolean;
  dryRun?: boolean;
  complete?: boolean;
  rolledBack?: boolean;
  error?: string;
  keptPluginData?: {
    pluginId: string;
    files: { rel: string; how: string; reason: string; appliedAt?: string }[];
  }[];
  source?: { infinibotVersion?: string | null; platform?: string; instanceKind?: string };
  checks?: { id: string; label?: string; status: string; detail?: string }[];
  components?: ReportComponent[];
  channels?: { id: string; mode: string; enabledOnTarget?: boolean; note?: string }[];
  plugins?: {
    id: string;
    enabled?: boolean;
    paid?: boolean;
    check?: { available?: boolean; how?: string; needsEntitlement?: boolean; reason?: string };
    error?: string;
  }[];
  infinitrade?: {
    present?: boolean;
    disarmedFlags?: number;
    armedOnTarget?: number;
    note?: string;
  };
  integrity?: { ok?: boolean; mismatches?: string[]; missing?: string[] };
  warnings?: string[];
  restartRequired?: boolean;
  memory?: { reembed?: boolean; detail?: string };
};

const CHANNEL_WORDS: Record<string, string> = {
  move: "MOVE: goes live on the new instance and is turned off on the old one",
  copy: "COPY: arrives turned OFF (turn it on only after the old one is off)",
  skip: "SKIP: not brought over",
};

export function planTable(r: ReportLike): string {
  const lines: string[] = [];
  const comps = r.components ?? [];
  if (comps.length) {
    lines.push("| What | Mode | Files | Status |", "|---|---|---|---|");
    for (const c of comps) {
      const n = c.expected ?? 0;
      lines.push(
        `| ${c.label ?? LABEL.get(c.id) ?? c.id} | ${c.mode ?? "auto"} | ${n} | ${c.status ?? "-"}${c.note ? ` — ${c.note}` : ""} |`,
      );
    }
  }
  if (r.channels?.length) {
    lines.push("", "Channels (one bot token can only be live on ONE instance at a time):");
    for (const ch of r.channels)
      lines.push(
        `- ${ch.id}: ${CHANNEL_WORDS[ch.mode] ?? ch.mode}${ch.note ? ` (${ch.note})` : ""}`,
      );
  }
  if (r.infinitrade?.present)
    lines.push(
      "",
      `Infinitrade: copier settings come over with LIVE trading DISARMED (${r.infinitrade.disarmedFlags ?? 0} flag(s) cleared). Re-arm on the new instance with the typed phrase.`,
    );
  const needs = (r.plugins ?? []).filter((p) => p.enabled && p.check && !p.check.available);
  if (needs.length)
    lines.push(
      "",
      `Plugins to install on this instance: ${needs.map((p) => `${p.id}${p.check?.needsEntitlement ? " (licence needed)" : ""}`).join(", ")}`,
    );
  const fails = (r.checks ?? []).filter((c) => c.status !== "ok");
  if (fails.length) {
    lines.push("", "Checks:");
    for (const c of fails)
      lines.push(`- ${c.status.toUpperCase()} ${c.label ?? c.id}: ${c.detail ?? ""}`);
  }
  if (r.memory?.reembed)
    lines.push("", `Memory: ${r.memory.detail ?? "re-embedded on this instance"}`);
  return lines.join("\n");
}

const UNDO_NOTE =
  'Safety net: before anything is overwritten, InfiniBot keeps a backup of every file it changes (rollback journal). If something looks wrong afterwards, say "undo the import" and it is put back exactly as it was. InfiniBot restarts itself once the import is done.';

/** Read a failed/partial report and say what to do next, in plain words. */
export function adviseOnReport(r: ReportLike, ctx: { components?: string[] } = {}): string[] {
  const out: string[] = [];
  const checks = r.checks ?? [];
  const failed = (id: string) => checks.some((c) => c.id === id && c.status === "fail");
  const err = String(r.error ?? "");
  if (r.rolledBack) out.push("Nothing was changed: the import rolled itself back.");
  if (failed("infinitrade") || /infinitrade/i.test(err)) {
    out.push(
      'The Infinitrade check failed. Option 1: retry WITHOUT plugin data (exclude ["plugin-data"] or modes {"plugin-data":"skip"}); the rest moves now and the Infinitrade settings can follow later. Option 2: update InfiniBot on the receiving side (gateway update.run) so both run the same version, then retry.',
    );
  }
  if (failed("secrets") || /passphrase|decrypt|auth tag/i.test(err)) {
    out.push(
      "The passphrase did not open the secrets. Ask the user again with request_secret (the passphrase they set when exporting) and retry, or retry without secrets (they will need to reconnect accounts).",
    );
  }
  if (failed("integrity") || failed("checksums") || (r.integrity && r.integrity.ok === false)) {
    out.push(
      "The bundle is damaged or incomplete (checksum mismatch). Make a fresh export / send it again; do not import this file.",
    );
  }
  if (failed("disk") || /ENOSPC|disk|space/i.test(err)) {
    out.push(
      "Not enough free disk space on this instance. Free space, or move less (e.g. exclude media/verification/reports), then retry.",
    );
  }
  if (failed("format") || failed("migration")) {
    out.push(
      "This InfiniBot is older than the one that made the bundle. Update this instance (gateway update.run, or Settings › Updates) and retry.",
    );
  }
  if (failed("config")) {
    out.push(
      'The settings file did not pass validation after the merge. Retry with {"config":"skip"} to bring everything else, then fix settings by hand, or update both instances to the same version.',
    );
  }
  if (failed("in-use") || r.restartRequired) {
    out.push(
      "Some files were in use; they are put in place on the next InfiniBot restart (automatic). Check status after the restart.",
    );
  }
  for (const p of r.plugins ?? []) {
    if (p.enabled && p.check?.needsEntitlement && !p.check.available)
      out.push(
        `${p.id} needs its licence on this instance: sign in with the same account in Plugins (or buy/restore it), then retry or install it from the marketplace.`,
      );
  }
  if (!out.length && r.ok === false)
    out.push(
      `The import did not finish (${err || "see checks"}). Read the checks above, fix the first failing one, and retry; nothing was left half-done because failed imports roll back.`,
    );
  if (ctx.components?.includes("plugin-data") && failed("infinitrade") && !out.length)
    out.push('Retry with exclude ["plugin-data"].');
  return out;
}

// ── guided two-machine flow ─────────────────────────────────────────────────

export function guideText(scenario: string | undefined, here: { cloud: boolean }): Json {
  const sc = (scenario ?? "").toLowerCase();
  const toCloud = /cloud/.test(sc);
  const backup = /backup|back up|save/.test(sc) && !/move|new|transfer|migrat/.test(sc);
  if (backup) {
    return {
      flow: "backup",
      steps: [
        "1. Ask for a passphrase with request_secret {name:'transfer-passphrase'} (so passwords/accounts are included, encrypted). Skip it to back up without secrets.",
        "2. instance_transfer {action:'inventory'} — tell the user what will be saved and how big it is.",
        "3. instance_transfer {action:'export', preset:'full', passphraseRef} — give them the download link.",
        "To restore later: upload the file in Settings › Backup & Transfer (or pass its path) → import_inspect → import_apply.",
      ],
    };
  }
  return {
    flow: "two-machine",
    newMachine: [
      `On the NEW instance${toCloud ? " (the Cloud workspace)" : ""} (where InfiniBot should end up): open InfiniBot, ask its agent to "receive my InfiniBot" → it runs instance_transfer {action:'receive'} and shows a code. Or Settings › Backup & Transfer › Receive.`,
      "The code includes this machine's addresses (Tailscale/LAN/Cloud URL) and a 'Test connection' result. Copy the code to the old machine (it works for 60 minutes).",
    ],
    oldMachine: [
      'On the OLD instance (where the data is now): ask its agent to "send my InfiniBot" with the code.',
      "The agent runs instance_transfer {action:'send', code, dryRun:true} first (nothing changes; the new side reports the plan), explains it, then the real send after the approval.",
      "No passphrase needed for a direct move: accounts/keys travel sealed with the key inside the code (receivers 2026.11.22+). Older receiver → request_secret {name:'transfer-passphrase'}.",
      "MOVE (default) pauses Infinitrade on the old PC (Telegram disconnected, not logged out) right before the new PC applies — so one Telegram login never runs twice.",
      "Channels: COPY by default (bots arrive turned off on the new side). Choose MOVE for a channel to switch it over in one go (it turns off here). Never run the same bot on both at once.",
    ],
    afterwards: [
      "The new instance restarts by itself. LIVE trading arrives DISARMED: re-arm there with the typed phrase.",
      "Paid plugins re-download on the new side through the marketplace (same account).",
      "If something is wrong: instance_transfer {action:'undo', importId} on the NEW instance puts it back.",
    ],
    thisInstance: here.cloud
      ? "You are on a Cloud workspace: its receive code uses the workspace's public URL, so any machine with internet can send to it."
      : "You are on a self-hosted/desktop instance: for another machine to reach this one, both should be on the same Tailscale network or LAN (receive shows which addresses work; on Windows allow the firewall prompt).",
    ifStuck:
      "If send says it can't reach the code: run receive again on the new side and check its 'Test connection' + warnings (Tailscale off, firewall, wrong network); paste a manual address with manualAddresses.",
  };
}

// ── the tool ────────────────────────────────────────────────────────────────

function sharedRoomRefusal(): Json {
  return {
    status: "unavailable_here",
    tellUser:
      "Backup & Transfer only runs in your private chat with your agent (not in group chats or public channels), because it handles your whole instance and its secrets. Ask me again in a direct chat.",
  };
}

export function createInstanceTransferTool(
  opts: { agentSessionKey?: string; agentId?: string } = {},
  deps: InstanceTransferDeps = {},
): AnyAgentTool {
  const call: TransferGatewayCall =
    deps.call ?? ((method, params, timeoutMs) => callGatewayTool(method, { timeoutMs }, params));
  const stateDir = deps.stateDir ?? (() => resolveSharedDir());
  const pollMs = deps.pollMs ?? 1000;
  const baseUrl =
    deps.baseUrl ??
    (() => {
      const pub = process.env.FLEET_PUBLIC_URL?.trim();
      if (pub) return pub.replace(/\/+$/, "");
      return `http://127.0.0.1:${resolveGatewayPort()}`;
    });
  const agentId = opts.agentId;
  const sessionKey = opts.agentSessionKey;

  async function waitJob(jobId: string, waitSec: number): Promise<Json> {
    const deadline = Date.now() + waitSec * 1000;
    for (;;) {
      const res = (await call("transfer.jobs.get", { id: jobId }, 15_000)) as { job?: Json };
      const job = res?.job ?? {};
      if (job.status !== "running" || Date.now() >= deadline) return job;
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  function jobRunning(job: Json, what: string): Json {
    return {
      status: "running",
      jobId: job.id,
      phase: job.phase,
      progress: job.total ? `${job.done}/${job.total} files` : undefined,
      tellUser: `${what} is still running (${String(job.phase ?? "working")}). I'll check on it.`,
      instruction: `Call instance_transfer {action:'status', jobId:'${String(job.id)}'} to follow it.`,
    };
  }

  function resolvePassphrase(args: Args): { value?: string; ref?: string; error?: Json } {
    if (args.passphrase !== undefined) {
      return {
        error: {
          status: "error",
          error: "passphrase_in_arguments",
          instruction:
            "Never put the passphrase in a tool call. Ask with request_secret {name:'transfer-passphrase', hint:'At least 8 characters. You need it again to import.'} and pass the returned ref as passphraseRef.",
        },
      };
    }
    const ref =
      s(args.passphraseRef) ??
      (s(args.passphraseSecret) && agentId
        ? agentSecretRef(agentId, s(args.passphraseSecret) as string)
        : undefined);
    if (!ref) return {};
    if (!isAgentSecretRef(ref))
      return {
        error: {
          status: "error",
          error: "bad_passphrase_ref",
          instruction: "passphraseRef must be the vault:// reference request_secret returned.",
        },
      };
    const value = getAgentSecret(ref);
    if (!value)
      return {
        error: {
          status: "error",
          error: "passphrase_not_stored",
          instruction:
            "Nothing is stored under that reference yet. Call request_secret {name:'transfer-passphrase'} and wait_user_input until it is stored, then retry.",
        },
      };
    if (value.length < 8)
      return {
        error: {
          status: "error",
          error: "passphrase_too_short",
          instruction:
            "The passphrase must be at least 8 characters. Ask again with request_secret.",
        },
      };
    return { value, ref };
  }

  /** Bring a bundle into the uploads folder; returns its upload name. */
  function stageBundle(args: Args): { name?: string; error?: string } {
    const uploads = path.join(stateDir(), "transfer", "uploads");
    const exportsDir = path.join(stateDir(), "transfer", "exports");
    const file = s(args.file);
    const p = s(args.path);
    if (file) {
      if (!/^[\w.-]+\.(ibbundle|zip)$/.test(file))
        return { error: "file must be a bundle name like infinibot-2026-…ibbundle" };
      if (fs.existsSync(path.join(uploads, file))) return { name: file };
      const exp = path.join(exportsDir, file);
      if (fs.existsSync(exp)) return copyIn(exp, uploads);
      return {
        error: `no uploaded bundle named ${file}. Upload it in Settings › Backup & Transfer › Import, or give its path on this machine.`,
      };
    }
    if (p) {
      const abs = path.resolve(p.replace(/^~(?=$|\/)/, process.env.HOME ?? "~"));
      if (!/\.(ibbundle|zip)$/i.test(abs))
        return { error: "path must point at a .ibbundle or .zip file" };
      if (!fs.existsSync(abs)) return { error: `no file at ${abs}` };
      return copyIn(abs, uploads);
    }
    return { error: "give file (an uploaded bundle name) or path (a bundle file on this machine)" };
  }

  function copyIn(src: string, uploads: string): { name: string } {
    fs.mkdirSync(uploads, { recursive: true });
    const base = path.basename(src).replace(/[^\w.-]/g, "_");
    const dest = path.join(uploads, base);
    if (path.resolve(src) !== path.resolve(dest)) {
      try {
        fs.rmSync(dest, { force: true });
        fs.linkSync(src, dest);
      } catch {
        fs.copyFileSync(src, dest);
      }
    }
    return { name: base };
  }

  function importParams(args: Args, name: string, passphrase?: string): Json {
    const comps =
      strArr(args.components) || s(args.preset) || strArr(args.exclude)
        ? resolveComponents(args)
        : undefined;
    return {
      file: name,
      ...(passphrase ? { passphrase } : {}),
      ...(comps ? { components: comps } : {}),
      ...(rec(args.modes, COMPONENT_MODES) ? { modes: rec(args.modes, COMPONENT_MODES) } : {}),
      ...(rec(args.channels, CHANNEL_MODES) ? { channels: rec(args.channels, CHANNEL_MODES) } : {}),
      ...(s(args.defaultMode) &&
      (COMPONENT_MODES as readonly string[]).includes(s(args.defaultMode)!)
        ? { defaultMode: s(args.defaultMode) }
        : {}),
    };
  }

  function waitSecOf(args: Args, dflt = DEFAULT_WAIT_SEC): number {
    const w =
      typeof args.waitSec === "number" && Number.isFinite(args.waitSec) ? args.waitSec : dflt;
    return Math.max(0, Math.min(MAX_WAIT_SEC, w));
  }

  function inventorySummary(m: Json, comps: string[]): Json {
    const components = (m.components as ComponentRow[] | undefined) ?? [];
    const totals = (m.totals as { files?: number; bytes?: number }) ?? {};
    const secrets = (m.secrets as Json) ?? {};
    const machine =
      ((m.skipped as Json)?.machine as Record<string, { files: number; bytes: number }>) ?? {};
    const skippedBytes = Object.values(machine).reduce((a, x) => a + (x?.bytes ?? 0), 0);
    const it = (m.infinitrade as Json) ?? {};
    const channels = (m.channels as { id: string; enabled: boolean; hasToken: boolean }[]) ?? [];
    const plugins = (m.plugins as { id: string; paid?: boolean; enabled?: boolean }[]) ?? [];
    const explain: string[] = [
      `${totals.files ?? 0} files, ${fmtBytes(totals.bytes)} would move (${comps.length} parts).`,
      secrets.encrypted || comps.includes("secrets")
        ? secrets.files || secrets.configSecrets
          ? `Secrets (keys, connected accounts, bot tokens): ${secrets.files ?? 0} files + ${secrets.configSecrets ?? 0} settings values${secrets.encrypted ? ", encrypted with your passphrase" : " — only included with a passphrase (request_secret)"}.`
          : "No secrets found."
        : "Secrets are NOT included (no 'secrets' part selected).",
      `Machine-only files (logs, caches, device identity) stay here: ${fmtBytes(skippedBytes)}.`,
    ];
    if (channels.length)
      explain.push(
        `Channels: ${channels.map((c) => `${c.id}${c.enabled ? "" : " (off)"}`).join(", ")} — choose move / copy / skip per channel when sending (copy = arrives turned off).`,
      );
    if (it.present)
      explain.push(
        `Infinitrade: ${it.routes ?? 0} route(s), ${it.strategies ?? 0} strategy(ies)${Number(it.armedOnSource) > 0 ? `; ${String(it.armedOnSource)} LIVE-armed here` : ""} — LIVE trading always arrives DISARMED.`,
      );
    const paid = plugins.filter((p) => p.paid && p.enabled).map((p) => p.id);
    if (paid.length)
      explain.push(
        `Paid plugins re-download on the other side with the same account: ${paid.join(", ")}.`,
      );
    return {
      components: comps,
      table: inventoryTable(components),
      totals: { files: totals.files ?? 0, bytes: totals.bytes ?? 0, size: fmtBytes(totals.bytes) },
      secrets: {
        files: secrets.files ?? 0,
        configValues: secrets.configSecrets ?? 0,
        willBeEncrypted: Boolean(secrets.encrypted),
        skippedReason: secrets.skippedReason ?? null,
      },
      channels,
      plugins: plugins.map((p) => ({
        id: p.id,
        paid: Boolean(p.paid),
        enabled: p.enabled !== false,
      })),
      infinitrade: it,
      machineOnly: { bytes: skippedBytes, size: fmtBytes(skippedBytes) },
      uncovered: m.uncovered ?? [],
      warnings: m.warnings ?? [],
      explain,
    };
  }

  type ApprovalPlan = { title: string; summary: string; plan: string; risk: "high" | "critical" };
  /**
   * null → approved, run now. Otherwise the result to return (approval card,
   * still pending, declined, or the plan builder's own error).
   */
  async function gated(
    args: Args,
    build: () => Promise<ApprovalPlan | { error: Json }>,
  ): Promise<Json | null> {
    const gate = checkApproval({ args, agentId, sessionKey });
    if (gate.run) return null;
    const existing = gate.record?.status;
    const plan =
      existing === "pending" || existing === "denied" || existing === "redirected"
        ? { title: "the transfer", summary: "", plan: "", risk: "high" as const }
        : await build();
    if ("error" in plan) return plan.error;
    const g = requestApproval({ args, agentId, sessionKey, ...plan });
    return g.run ? null : g.result;
  }

  async function run(args: Args): Promise<Json> {
    const action = s(args.action) as TransferAction | undefined;
    if (!action || !(TRANSFER_ACTIONS as readonly string[]).includes(action))
      return { status: "error", error: `action must be one of ${TRANSFER_ACTIONS.join(", ")}` };
    if (isSharedSessionKey(sessionKey)) return sharedRoomRefusal();

    if (action === "guide")
      return guideText(s(args.scenario), {
        cloud: isSaasMode() || Boolean(process.env.FLEET_PUBLIC_URL),
      });

    if (action === "inventory" || (action === "export" && args.dryRun === true)) {
      const comps = resolveComponents(args);
      const pass = resolvePassphrase(args);
      if (pass.error) return pass.error;
      const m = (await call(
        "transfer.inventory",
        {
          components: comps,
          ...(args.includeSecrets === true || pass.value ? { passphrase: "dry-run" } : {}),
        },
        180_000,
      )) as Json;
      return {
        status: "ok",
        dryRun: true,
        nothingWritten: true,
        ...inventorySummary(m, comps),
        next:
          action === "export"
            ? "To make the real file: the same call without dryRun (add passphraseRef from request_secret to include secrets)."
            : "To move it: guide → receive on the new instance, then send here. To just save a backup: export.",
      };
    }

    if (action === "export") {
      const comps = resolveComponents(args);
      const pass = resolvePassphrase(args);
      if (pass.error) return pass.error;
      const started = (await call(
        "transfer.export",
        { components: comps, ...(pass.value ? { passphrase: pass.value } : {}) },
        30_000,
      )) as { jobId: string };
      const job = await waitJob(started.jobId, waitSecOf(args, 300));
      if (job.status === "running") return jobRunning(job, "The export");
      return exportResult(job, comps, Boolean(pass.value));
    }

    if (action === "import_inspect" || action === "import_apply") {
      const staged = stageBundle(args);
      if (!staged.name) return { status: "error", error: staged.error };
      const pass = resolvePassphrase(args);
      if (pass.error) return pass.error;
      const params = importParams(args, staged.name, pass.value);

      if (action === "import_apply") {
        let inspected: Json | null = null;
        const blocked = await gated(args, async () => {
          // The approval shows exactly what the dry run says will happen.
          const plan = await inspect(params, args);
          inspected = plan;
          if (plan.status !== "ok") return { error: plan };
          const src = (plan.source as Json) ?? {};
          return {
            title: `rewrite this InfiniBot from ${staged.name}`,
            summary: `Your agent wants to import ${staged.name} into THIS instance (from a ${String(src.instanceKind ?? "")} instance, InfiniBot ${String(src.infinibotVersion ?? "?")}). It changes settings, agents and data here.`,
            plan: `${String(plan.plan)}\n\n${UNDO_NOTE}`,
            risk: "critical",
          };
        });
        if (blocked) {
          const i = inspected as Json | null;
          return i && blocked.status === "approval_required"
            ? {
                ...blocked,
                inspect: { plan: i.plan, checks: i.checks, wouldSucceed: i.wouldSucceed },
              }
            : blocked;
        }
        const started = (await call("transfer.import.apply", params, 30_000)) as { jobId: string };
        const job = await waitJob(started.jobId, waitSecOf(args, 300));
        if (job.status === "running") return jobRunning(job, "The import");
        return reportResult(job, args, "import");
      }
      return inspect(params, args);
    }

    if (action === "receive") {
      const res = (await call(
        "transfer.pair.create",
        {
          purpose: "import",
          ttlMinutes: typeof args.ttlMinutes === "number" ? args.ttlMinutes : 60,
          // This (receiving) side's per-component choices win over the sender's.
          ...(rec(args.modes, COMPONENT_MODES) ? { modes: rec(args.modes, COMPONENT_MODES) } : {}),
          ...(typeof args.defaultMode === "string" &&
          (COMPONENT_MODES as readonly string[]).includes(args.defaultMode)
            ? { defaultMode: args.defaultMode }
            : {}),
          ...(strArr(args.manualAddresses) ? { manual: strArr(args.manualAddresses) } : {}),
          ...(process.env.FLEET_PUBLIC_URL ? { urls: [process.env.FLEET_PUBLIC_URL] } : {}),
        },
        60_000,
      )) as Json;
      const code = String(res.code ?? "");
      let probe: Json | null = null;
      try {
        probe = (await call("transfer.probe", { code }, 45_000)) as Json;
      } catch (e) {
        probe = { ok: false, message: e instanceof Error ? e.message : String(e) };
      }
      const addresses = (
        (res.addresses as { url: string; kind?: string; label?: string }[]) ?? []
      ).map((a) => a.url ?? a);
      const local = ((res.localAddresses as { url: string }[]) ?? []).map((a) => a.url ?? a);
      const pairing = (res.pairing as Json) ?? {};
      return {
        status: "ok",
        code,
        pairingId: pairing.id,
        expiresAt: pairing.expiresAt,
        addresses,
        sameMachineOnly: local,
        testConnection: probe
          ? (() => {
              const results = (probe.results as Json[]) ?? [];
              // Probing our own code: "self" means the address answered as THIS
              // instance, i.e. the listener is up there. Not a failure.
              const selfUrls = results
                .filter((r) => r.outcome === "self" && r.scope !== "local")
                .map((r) => String(r.url));
              const ok = Boolean(probe.ok) || selfUrls.length > 0;
              return {
                ok,
                answeringHere: selfUrls,
                message:
                  !probe.ok && selfUrls.length
                    ? `This instance answers on ${selfUrls.join(", ")}. The final check happens when the other machine sends (it tests every address in the code).`
                    : probe.message,
                results: results.map((r) => ({
                  url: r.url,
                  outcome: r.outcome,
                  detail: r.detail,
                })),
                advice: ok && !probe.ok ? [] : (probe.advice ?? []),
              };
            })()
          : null,
        warnings: res.warnings ?? [],
        firewall: res.firewall ?? null,
        tellUser: [
          "This instance is ready to receive. Copy this code to the OLD machine and ask its agent to send your InfiniBot with it:",
          code,
          addresses.length
            ? `The code tells the other machine to reach this one at: ${addresses.join(", ")}.`
            : "Warning: no address another machine can reach was found (only this machine). Connect both to the same Tailscale network or LAN, or add manualAddresses.",
          `It expires at ${String(pairing.expiresAt ?? "in 60 minutes")}. Nothing changes here until the send arrives; the import then shows its own plan.`,
        ].join("\n"),
        instruction:
          "The receive code is a one-time key (not a password the user chose): show it so they can copy it. Then follow progress with status {pairingId}.",
      };
    }

    if (action === "send") {
      const code = s(args.code);
      if (!code)
        return {
          status: "error",
          error: "code required",
          instruction:
            "Get the receive code from the NEW instance first (its agent runs instance_transfer receive, or Settings › Backup & Transfer › Receive).",
        };
      const comps = resolveComponents(args);
      const pass = resolvePassphrase(args);
      if (pass.error) return pass.error;
      const intent = args.intent === "copy" ? "copy" : "move";
      // Codes from 2026.11.22+ carry an end-to-end key: accounts & keys travel sealed
      // with it, so no passphrase is needed for a direct move.
      const e2e = (() => {
        try {
          return Boolean(decodeCode(code).k);
        } catch {
          return false;
        }
      })();
      const sendParams: Json = {
        code,
        components: comps,
        intent,
        stopInfinitrade: intent === "move" && args.stopInfinitrade !== false,
        ...(pass.value ? { passphrase: pass.value } : {}),
        ...(args.dryRun === true ? { dryRun: true } : {}),
        ...(rec(args.modes, COMPONENT_MODES) ? { modes: rec(args.modes, COMPONENT_MODES) } : {}),
        ...(rec(args.channels, CHANNEL_MODES)
          ? { channels: rec(args.channels, CHANNEL_MODES) }
          : {}),
      };
      const blocked = await gated(args, async () => {
        const probe = (await call("transfer.probe", { code }, 45_000).catch((e: unknown) => ({
          ok: false,
          message: e instanceof Error ? e.message : String(e),
        }))) as Json;
        if (!probe.ok)
          return {
            error: {
              status: "unreachable",
              testConnection: probe,
              tellUser: `I can't reach the receiving instance yet: ${String(probe.message ?? "")}`,
              instruction:
                "Nothing was sent. Read testConnection.advice, tell the user the fix in plain words (same Tailscale/LAN, firewall, make a new code), then retry.",
            },
          };
        const m = (await call(
          "transfer.inventory",
          { components: comps, ...(pass.value ? { passphrase: "dry-run" } : {}) },
          180_000,
        )) as Json;
        const inv = inventorySummary(m, comps);
        const chanModes = rec(args.channels, CHANNEL_MODES) ?? {};
        const chans = (inv.channels as { id: string }[]).map(
          (c) => `- ${c.id}: ${CHANNEL_WORDS[chanModes[c.id] ?? "copy"]}`,
        );
        const plan = [
          `Send to: ${String((probe.picked as Json)?.url ?? probe.message ?? "receiving instance")}${args.dryRun === true ? " (DRY RUN: the receiver only reports what it would do)" : ""}`,
          "",
          String(inv.table),
          "",
          ...(inv.explain as string[]),
          ...(chans.length ? ["", "Channels:", ...chans] : []),
          "",
          pass.value
            ? "Secrets travel encrypted with your passphrase; the receiver needs nothing else."
            : e2e
              ? "Accounts & keys (Telegram login, broker logins, API keys) travel locked end-to-end with the key inside the code — no passphrase needed."
              : "No passphrase: keys and connected accounts stay here (reconnect them on the new side). (The receiving InfiniBot is older than 2026.11.22.)",
          intent === "move"
            ? `MOVE: ${args.stopInfinitrade === false ? "Infinitrade keeps running here (you chose that)" : "Infinitrade pauses here (kill switch + Telegram disconnected, NOT logged out) right before the new PC takes over; undone automatically if the new PC fails"}.`
            : "COPY: both PCs keep the same Telegram login — pause Infinitrade on one of them so Telegram doesn't sign it out.",
          "The receiver keeps a backup of everything it overwrites (undo with instance_transfer undo there).",
        ].join("\n");
        return {
          title: `send this InfiniBot (${String((inv.totals as Json).size)}) to another instance`,
          summary: `Your agent wants to send ${comps.length} parts of this InfiniBot (${String((inv.totals as Json).size)}) to ${String((probe.picked as Json)?.url ?? "the receiving instance")}.`,
          plan,
          risk: "high" as const,
        };
      });
      if (blocked) return blocked;
      const started = (await call("transfer.send", sendParams, 30_000)) as { jobId: string };
      const job = await waitJob(started.jobId, waitSecOf(args, 600));
      if (job.status === "running") return jobRunning(job, "The send");
      return reportResult(job, args, "send");
    }

    if (action === "status") {
      const jobId = s(args.jobId);
      if (jobId) {
        const job = (await call("transfer.jobs.get", { id: jobId }, 15_000)) as { job?: Json };
        const j = job.job ?? {};
        if (j.status === "running") return jobRunning(j, "It");
        if (j.kind === "export") return exportResult(j, [], false);
        return reportResult(j, args, String(j.kind ?? "job"));
      }
      const pairingId = s(args.pairingId);
      if (pairingId) {
        const r = (await call("transfer.pair.get", { id: pairingId }, 15_000)) as {
          pairing?: Json;
        };
        const p = r.pairing ?? {};
        const report = p.report as ReportLike | null;
        return {
          status: "ok",
          pairing: {
            id: p.id,
            status: p.status,
            expiresAt: p.expiresAt,
            received: p.received,
            error: p.error,
          },
          ...(report && typeof report === "object" && "components" in report
            ? { plan: planTable(report), advice: adviseOnReport(report) }
            : {}),
        };
      }
      const [jobs, imports, pairings] = await Promise.all([
        call("transfer.jobs.list", {}, 15_000) as Promise<{ jobs?: Json[] }>,
        call("transfer.imports.list", {}, 15_000) as Promise<{ imports?: Json[] }>,
        call("transfer.pair.list", {}, 15_000) as Promise<{ pairings?: Json[] }>,
      ]);
      return {
        status: "ok",
        jobs: (jobs.jobs ?? []).slice(-10),
        imports: (imports.imports ?? []).slice(0, 10),
        pairings: (pairings.pairings ?? []).slice(-10),
        instruction:
          "Pass jobId, pairingId or importId for details. undo takes an importId from imports.",
      };
    }

    if (action === "undo") {
      const importId = s(args.importId);
      if (!importId || !/^imp-[\w-]+$/.test(importId))
        return {
          status: "error",
          error: "importId required (imp-…)",
          instruction: "Find it with instance_transfer {action:'status'} → imports.",
        };
      const list = (await call("transfer.imports.list", {}, 15_000)) as { imports?: Json[] };
      const entry = (list.imports ?? []).find((i) => i.importId === importId);
      if (!entry) return { status: "error", error: `no import ${importId} on this instance` };
      if (entry.rolledBack) return { status: "ok", alreadyUndone: true, importId };
      const blocked = await gated(args, async () => ({
        title: `undo import ${importId}`,
        summary: `Your agent wants to undo the import ${importId}: every file it changed goes back to how it was before, files it added are removed, then InfiniBot restarts.`,
        plan: `Import: ${importId}\nResult then: ${entry.ok ? "succeeded" : `failed (${String(entry.error ?? "")})`}\nSource: ${JSON.stringify(entry.source ?? {})}\n\nAnything you changed on this instance AFTER that import, in the same files, is replaced by the pre-import copy.`,
        risk: "high" as const,
      }));
      if (blocked) return blocked;
      const res = (await call("transfer.rollback", { importId }, 300_000)) as Json;
      return {
        status: "ok",
        importId,
        undone: res,
        tellUser: `Done: the import ${importId} is undone and InfiniBot is restarting with the previous data.`,
      };
    }

    if (action === "fix_logins") {
      const importId = s(args.importId);
      if (!importId || !/^imp-[\w-]+$/.test(importId))
        return { status: "error", error: "importId required (imp-…)" };
      const blocked = await gated(args, async () => ({
        title: `fix the moved logins of import ${importId}`,
        summary: `Your agent wants to put the moved key + sealed logins (Telegram, brokers) of import ${importId} in place on this instance so they open here. The current files are kept in the import's journal.`,
        plan: "Writes the incoming .key and its sealed files as one set; this instance's other sealed files are re-sealed with that key. Then every file is decrypted to check it.",
        risk: "high" as const,
      }));
      if (blocked) return blocked;
      const res = (await call("transfer.vault.repair", { importId }, 60_000)) as Json;
      return {
        status: res.ok ? "ok" : "failed",
        result: res,
        tellUser: res.ok
          ? "Fixed: the moved logins open on this PC now. InfiniBot restarts to load them."
          : "Couldn't fix the logins automatically — log in to Telegram again in Infinitrade › Signal Copier › Telegram (QR login).",
      };
    }

    if (action === "use_incoming") {
      const importId = s(args.importId);
      if (!importId || !/^imp-[\w-]+$/.test(importId))
        return {
          status: "error",
          error: "importId required (imp-…)",
          instruction: "Use the importId of the import whose report lists keptPluginData.",
        };
      const res = (await call("transfer.import.kept", { importId }, 15_000)) as {
        keptPluginData?: ReportLike["keptPluginData"];
      };
      const pluginId = s(args.pluginId);
      const only = strArr(args.files);
      const groups = (res.keptPluginData ?? []).filter((g) => !pluginId || g.pluginId === pluginId);
      const files = groups.flatMap((g) =>
        g.files
          .filter((f) => !only?.length || only.includes(f.rel))
          .map((f) => ({ ...f, pluginId: g.pluginId })),
      );
      if (!files.length)
        return {
          status: "error",
          error: `import ${importId} kept no matching plugin data on this instance`,
        };
      const blocked = await gated(args, async () => ({
        title: `use the incoming plugin data from import ${importId}`,
        summary: `Your agent wants to replace ${files.length} plugin file(s) on this instance with the version that came in with import ${importId} (${[...new Set(files.map((f) => f.pluginId))].join(", ")}). This instance's own copy is backed up first.`,
        plan: [
          ...files.map(
            (f) =>
              `- ${f.rel} (${f.how === "merged" ? "now merged: replace with the incoming copy only" : "kept from this instance: replace with the incoming copy"})`,
          ),
          "",
          "LIVE trading stays disarmed. Undo with instance_transfer undo on the import id this returns.",
        ].join("\n"),
        risk: "high" as const,
      }));
      if (blocked) return blocked;
      const out = (await call(
        "transfer.import.useIncoming",
        { importId, ...(pluginId ? { pluginId } : {}), ...(only?.length ? { files: only } : {}) },
        120_000,
      )) as Json;
      return {
        status: out.ok ? "ok" : "failed",
        result: out,
        tellUser: out.ok
          ? `Done: ${(out.applied as unknown[] | undefined)?.length ?? 0} file(s) now use the incoming version (LIVE disarmed). InfiniBot restarts so the plugin reloads them. Undo: "undo import ${String(out.importId)}".`
          : `It did not apply: ${String(out.error ?? "")}. Nothing changed (rolled back).`,
      };
    }

    return { status: "error", error: `unhandled action ${action}` };
  }

  async function inspect(params: Json, args: Args): Promise<Json> {
    const started = (await call("transfer.import.inspect", params, 30_000)) as { jobId: string };
    const job = await waitJob(started.jobId, waitSecOf(args, 180));
    if (job.status === "running") return jobRunning(job, "Checking the bundle");
    if (job.status === "failed")
      return {
        status: "failed",
        error: job.error,
        advice: adviseOnReport({ ok: false, error: String(job.error ?? "") }),
      };
    const r = (job.result ?? {}) as ReportLike;
    const failing = (r.checks ?? []).filter((c) => c.status === "fail");
    return {
      status: "ok",
      dryRun: true,
      nothingChanged: true,
      source: r.source ?? null,
      plan: planTable(r),
      components: (r.components ?? []).map((c) => ({
        id: c.id,
        mode: c.mode,
        files: c.expected,
        status: c.status,
        note: c.note,
      })),
      channels: r.channels ?? [],
      checks: r.checks ?? [],
      wouldSucceed: failing.length === 0,
      advice: failing.length
        ? adviseOnReport({ ...r, ok: false }, { components: params.components as string[] })
        : [],
      explain: [
        "Modes: auto = replace when this instance has nothing for it, else merge. merge keeps what is here and adds the bundle's; replace swaps it; skip leaves it.",
        "Channels default to COPY (arrive turned off). Use channels {id:'move'} only if the old instance stops using that bot.",
        UNDO_NOTE,
      ],
    };
  }

  function exportResult(job: Json, comps: string[], withSecrets: boolean): Json {
    if (job.status === "failed")
      return {
        status: "failed",
        error: job.error,
        instruction:
          "Tell the user the export failed and why in plain words. Common fixes: free disk space; exclude large parts (media, verification); retry.",
      };
    const r = (job.result ?? {}) as Json;
    const file = String(r.file ?? "");
    const manifest = (r.manifest as Json) ?? {};
    const secrets = (manifest.secrets as Json) ?? {};
    const filePath = path.join(stateDir(), "transfer", "exports", file);
    return {
      status: "ok",
      file,
      filePath,
      bytes: r.bytes,
      size: fmtBytes(r.bytes),
      download: r.download,
      downloadUrl: `${baseUrl()}${String(r.download ?? "")}`,
      components: comps.length ? comps : (manifest.selection ?? []),
      secretsIncluded: Boolean(secrets.encrypted),
      tellUser: [
        `Export ready: ${file} (${fmtBytes(r.bytes)}).`,
        `Download it from Settings › Backup & Transfer, or ${baseUrl()}${String(r.download ?? "")} (needs you signed in).`,
        withSecrets || secrets.encrypted
          ? "Your keys and connected accounts are inside, encrypted with your passphrase — keep the passphrase; you need it to import."
          : "Keys and connected accounts are NOT inside (no passphrase); you will reconnect them after importing.",
        "Only the 3 newest exports are kept on this instance.",
      ].join("\n"),
    };
  }

  function reportResult(job: Json, args: Args, kind: string): Json {
    if (job.status === "failed") {
      const err = String(job.error ?? "");
      return {
        status: "failed",
        error: err,
        advice: adviseOnReport({ ok: false, error: err }, { components: strArr(args.components) }),
        instruction: "Explain the failure in plain words and propose the advice as the next step.",
      };
    }
    const raw = (job.result ?? {}) as Json;
    const r = (kind === "send" ? (raw.report as ReportLike | null) : (raw as ReportLike)) ?? null;
    if (!r)
      return {
        status: "ok",
        result: raw,
        tellUser: raw.stored
          ? `Sent and stored as ${String(raw.stored)} on the other side.`
          : "Sent.",
      };
    const ok = r.ok === true && r.complete !== false;
    const kept = (r.keptPluginData ?? [])
      .map((g) => ({
        pluginId: g.pluginId,
        kept: g.files.filter((f) => f.how === "kept" && !f.appliedAt).map((f) => f.rel),
        merged: g.files.filter((f) => f.how === "merged" && !f.appliedAt).map((f) => f.rel),
      }))
      .filter((g) => g.kept.length || g.merged.length);
    const keptNote =
      kept.length && r.importId && !r.dryRun
        ? ` Plugin data: ${kept.map((g) => `${g.pluginId} ${g.merged.length ? `${g.merged.length} merged` : ""}${g.merged.length && g.kept.length ? ", " : ""}${g.kept.length ? `${g.kept.length} kept from this instance` : ""}`).join("; ")}. To use the incoming version instead: instance_transfer {action:'use_incoming', importId:'${String(r.importId)}', pluginId} on ${kind === "send" ? "the receiving instance" : "this instance"}.`
        : "";
    const comps = (() => {
      try {
        return resolveComponents(args);
      } catch {
        return [];
      }
    })();
    const checklist = (
      r as {
        checklist?: { label: string; status: string; detail: string; fix?: { label: string } }[];
      }
    ).checklist;
    const checkNote = checklist?.length
      ? ` Checklist: ${checklist
          .filter((c) => c.status !== "na")
          .map(
            (c) =>
              `${c.label} ${c.status === "ok" ? "✓" : c.status === "fail" ? "✕" : "!"}${c.status !== "ok" ? ` (${c.detail}${c.fix ? ` — fix: ${c.fix.label}` : ""})` : ""}`,
          )
          .join(", ")}.`
      : "";
    const fixNote = checklist?.some((c) => c.fix && c.status === "fail")
      ? ` To fix logins that don't open: instance_transfer {action:'fix_logins', importId:'${String(r.importId)}'} on ${kind === "send" ? "the receiving instance" : "this instance"}.`
      : "";
    return {
      status: ok ? "ok" : r.ok ? "partial" : "failed",
      ...(checklist ? { checklist } : {}),
      ...(kind === "send" ? { via: raw.viaLabel ?? raw.via, handoff: raw.handoff ?? null } : {}),
      importId: r.importId,
      dryRun: r.dryRun === true,
      plan: planTable(r),
      rolledBack: r.rolledBack === true,
      error: r.error,
      channelsReleased: kind === "send" ? (raw.channelsReleased ?? []) : undefined,
      restartRequired: r.restartRequired === true,
      ...(kept.length ? { keptPluginData: kept } : {}),
      advice: ok ? [] : adviseOnReport(r, { components: comps }),
      tellUser: ok
        ? r.dryRun
          ? "Dry run done: nothing was changed. Here is what would happen."
          : `Done: ${kind === "send" ? `sent${raw.viaLabel ? ` via ${String(raw.viaLabel)}` : ""} and imported on the other instance` : "imported"} (import id ${String(r.importId)}). InfiniBot restarts by itself. LIVE trading is disarmed; re-arm it with the typed phrase if you trade.${r.importId ? ` If anything is wrong: "undo import ${String(r.importId)}".` : ""}${keptNote}${checkNote}${fixNote}`
        : `The ${kind} did not finish: ${String(r.error ?? "see checks")}.`,
    };
  }

  return {
    label: "Backup & Transfer",
    name: INSTANCE_TRANSFER_TOOL,
    description: [
      "Move, back up or restore the user's whole InfiniBot (Settings › Backup & Transfer) — use when they say move / transfer / migrate / copy / back up / restore my InfiniBot, or go to a new PC / Cloud / Windows.",
      "Actions: guide (who does what on which machine) · inventory (what would move + sizes, nothing written) · export (a .ibbundle file + download link; dryRun = inventory) · import_inspect (bundle → plan, nothing changes) · import_apply (rewrite THIS instance; approval) · receive (code for the NEW instance + its addresses + Test connection) · send (old instance → code; approval; dryRun first) · status (jobId / pairingId / recent) · undo (importId; approval) · use_incoming (importId [+pluginId/files]; approval: plugin data the import kept/merged from this instance → the incoming copy, e.g. the Infinitrade copier).",
      "Modes: receive and send both accept modes (per component auto/merge/replace/skip); the receiving side's modes win.",
      "Move to another PC (direct): codes from 2026.11.22+ carry an end-to-end key, so accounts & keys (Telegram login, broker logins) come along with NO passphrase; connectivity is automatic (Tailscale → secure Tailscale link → encrypted relay). send intent:'move' (default) pauses Infinitrade here; the result has a checklist (Agents/Chats/Telegram login/Copier sources/Broker logins/Live trading off) — fix_logins {importId} on the new PC if a login doesn't open.",
      "Passphrase (file backups / older receivers only): NEVER in the call. Ask with request_secret {name:'transfer-passphrase'} and pass passphraseRef. Without it, keys/accounts stay out of a FILE.",
      "Defaults: preset essentials, channels copy (arrive off; move = switch over, never both live), LIVE trading always arrives disarmed. Explain choices in plain words; on failure read advice and propose it.",
    ].join("\n"),
    parameters: InstanceTransferSchema,
    async execute(_toolCallId: string, rawArgs: unknown) {
      const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Args;
      // Collect secret values (for scrubbing) without echoing them anywhere.
      let secretVal: string | undefined;
      try {
        const ref =
          s(args.passphraseRef) ??
          (s(args.passphraseSecret) && agentId
            ? agentSecretRef(agentId, s(args.passphraseSecret)!)
            : undefined);
        secretVal = ref && isAgentSecretRef(ref) ? (getAgentSecret(ref) ?? undefined) : undefined;
      } catch {
        secretVal = undefined;
      }
      const scrub = scrubber([
        secretVal,
        typeof args.passphrase === "string" ? args.passphrase : undefined,
      ]);
      let out: Json;
      try {
        out = await run(args);
      } catch (e) {
        out = {
          status: "error",
          error: e instanceof Error ? e.message : String(e),
          instruction:
            "Tell the user what failed in plain words. If it is a gateway timeout, check status in a moment (the job keeps running).",
        };
      }
      const text = scrub(JSON.stringify(out, null, 2));
      return { content: [{ type: "text" as const, text }], details: JSON.parse(text) as unknown };
    },
  };
}
