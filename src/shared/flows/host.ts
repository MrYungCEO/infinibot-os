/**
 * FlowHost: the only thing <ib-flow-builder> talks to.
 *
 * InfiniBot's control UI implements it with gateway RPCs (`flows.*`).
 * KinglyVault implements it with its `kv-flows` edge function + the relay,
 * so the SAME element (same canvas, catalog, styles) runs in both apps and
 * every run executes on the member's own InfiniBot.
 */
import type { FlowGraph, FlowIssue, FlowRunDetail } from "./types.js";

export type FlowRunStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "cancelled"
  | "timeout";

export interface FlowTriggerState {
  nodeId: string;
  type: string;
  enabled: boolean;
  /** ISO time of the next scheduled fire (schedule triggers). */
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  lastStatus?: string | null;
  /** Public webhook URL (KV proxy for local instances, or the Cloud host). */
  hookUrl?: string | null;
}

export interface FlowSummary {
  id: string;
  name: string;
  description?: string;
  version: number;
  updatedAt: string;
  triggers: FlowTriggerState[];
  lastRun?: { id: string; status: FlowRunStatus; startedAt: string } | null;
  /** InfiniBot side: the KinglyVault flow this one is linked to. */
  kvFlowId?: string | null;
  /** KV only: lesson/template this flow came from. */
  templateKey?: string | null;
}

export interface FlowDoc extends FlowSummary {
  graph: FlowGraph;
  versions: Array<{ version: number; savedAt: string }>;
}

export interface FlowRunOutput {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** Present when the host can produce a download link. */
  downloadable: boolean;
}

export interface FlowRunSummary {
  id: string;
  flowId: string;
  status: FlowRunStatus;
  trigger: string;
  startedAt: string;
  finishedAt?: string | null;
  error?: string | null;
  detail?: FlowRunDetail | null;
  outputs: FlowRunOutput[];
  /** Cross-links between the KinglyVault and InfiniBot run records. */
  kvRunId?: string | null;
  kvFlowId?: string | null;
}

export interface FlowHookLogEntry {
  id: string;
  at: string;
  method: string;
  status: number;
  outcome: string;
  bytes: number;
  headers: Record<string, string>;
  runId?: string | null;
}

export interface FlowFileEntry {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: "input" | "output" | "export";
  createdAt: string;
  expiresAt?: string | null;
  runId?: string | null;
}

export interface FlowHostCapabilities {
  /** false = simulated preview (not connected): the builder still edits + simulates. */
  live: boolean;
  files: boolean;
  webhookLog: boolean;
  /** Message to show when not live (e.g. "Connect your InfiniBot"). */
  offlineReason?: string;
  connectUrl?: string;
  /** Plan limits for display. */
  limits?: { flows?: number; runsPerMonth?: number; storageBytes?: number; plan?: string };
}

export interface FlowHost {
  capabilities(): FlowHostCapabilities;
  listFlows(): Promise<FlowSummary[]>;
  getFlow(id: string): Promise<FlowDoc>;
  saveFlow(input: {
    id?: string;
    name: string;
    description?: string;
    graph: FlowGraph;
    templateKey?: string;
  }): Promise<{ flow: FlowDoc; issues: FlowIssue[] }>;
  deleteFlow(id: string): Promise<void>;
  runFlow(
    id: string,
    opts?: { payload?: Record<string, unknown>; inputFileIds?: string[] },
  ): Promise<FlowRunSummary>;
  listRuns(flowId: string, limit?: number): Promise<FlowRunSummary[]>;
  getRun(runId: string): Promise<FlowRunSummary>;
  setTriggerEnabled(flowId: string, nodeId: string, enabled: boolean): Promise<void>;
  /** Returns the plaintext signing secret to THIS browser only (never stored by the host). */
  revealHookSecret?(
    flowId: string,
    nodeId: string,
    rotate?: boolean,
  ): Promise<{ secret: string; hookUrl: string }>;
  listHookLog?(flowId: string, nodeId: string): Promise<FlowHookLogEntry[]>;
  listFiles?(): Promise<FlowFileEntry[]>;
  uploadFile?(file: File): Promise<FlowFileEntry>;
  downloadUrl?(fileId: string): Promise<string>;
  deleteFile?(fileId: string): Promise<void>;
  exportFlowJson?(flowId: string): Promise<FlowFileEntry | null>;
}

/** Webhook signing scheme (KV proxy + InfiniBot `/hooks/wf/<id>` with signatureVersion v1). */
export const FLOW_HOOK_HEADERS = {
  timestamp: "x-kv-timestamp",
  nonce: "x-kv-nonce",
  signature: "x-kv-signature",
  token: "x-kv-token",
} as const;
export const FLOW_HOOK_WINDOW_SECONDS = 300;
/** signature = "v1=" + hex(HMAC_SHA256(secret, `v1:${timestamp}:${nonce}:${rawBody}`)) */
export function flowHookSigningString(timestamp: string, nonce: string, rawBody: string): string {
  return `v1:${timestamp}:${nonce}:${rawBody}`;
}
