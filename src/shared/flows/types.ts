/**
 * Flow graphs: InfiniBot's typed node-based workflows.
 *
 * A flow is a workflow (src/workflows/types.ts) with `kind: "flow"` and a
 * `graph`. Trigger nodes map onto the existing trigger system
 * (src/workflows/triggers), so webhooks, schedules, app events and manual
 * runs work the same as for markdown workflows. Everything else is executed
 * node by node by src/flows/engine.ts on the member's own InfiniBot.
 *
 * This module is shared by the gateway, the Lit builder (<ib-flow-builder>)
 * and KinglyVault (vendored bundle). Keep it dependency-free.
 */

export const FLOW_SCHEMA_VERSION = 1;

export type FlowNodeCategory =
  | "trigger"
  | "file"
  | "parse"
  | "transform"
  | "logic"
  | "ai"
  | "action"
  | "output";

export type FlowNodeType =
  // triggers
  | "trigger.manual"
  | "trigger.schedule"
  | "trigger.webhook"
  | "trigger.file"
  | "trigger.kv_event"
  | "trigger.app_event"
  // files
  | "file.input"
  // parse
  | "parse.csv"
  | "parse.json"
  | "parse.text"
  | "parse.pdf"
  | "parse.image"
  // transform
  | "transform.set"
  | "transform.filter"
  | "transform.sort"
  | "transform.limit"
  | "transform.aggregate"
  | "code.js"
  // logic
  | "logic.if"
  | "logic.approval"
  // ai
  | "ai.prompt"
  // actions
  | "http.request"
  | "action.email"
  // output
  | "output.file";

export interface FlowNode {
  id: string;
  type: FlowNodeType;
  label?: string;
  x: number;
  y: number;
  /** Per-type config (see catalog.ts `fields`). Never holds secret values: secrets are `secretRef` names. */
  config: Record<string, unknown>;
  /** Disabled nodes pass their input through unchanged. */
  disabled?: boolean;
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  /** Output port on the source: "out" (default), or "true"/"false" for logic.if. */
  sourcePort?: string;
}

export interface FlowGraph {
  schema: number;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

/** One item flowing between nodes (n8n-style). */
export interface FlowItem {
  json: Record<string, unknown>;
  /** Attached file (only on file.input / output.file / parse inputs). */
  file?: FlowFileRef;
}

export interface FlowFileRef {
  name: string;
  mime: string;
  size: number;
  sha256?: string;
  /** Local path on the InfiniBot host (never sent to KV). */
  localPath?: string;
  /** KV storage object path (set once uploaded to the member's private KV bucket). */
  kvPath?: string;
}

export type FlowNodeRunStatus =
  | "pending"
  | "running"
  | "done"
  | "error"
  | "skipped"
  | "waiting_approval";

export interface FlowNodeRun {
  nodeId: string;
  type: FlowNodeType;
  status: FlowNodeRunStatus;
  startedAt?: string;
  finishedAt?: string;
  itemsIn: number;
  itemsOut: number;
  /** Short preview (first items, truncated, secrets redacted). */
  preview?: string;
  error?: string;
  attempts?: number;
}

export interface FlowRunOutputFile {
  nodeId: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  /** Set when pushed to KV storage. */
  kvPath?: string;
  kvFileId?: string;
}

export interface FlowRunDetail {
  graphVersion: number;
  nodes: FlowNodeRun[];
  outputs: FlowRunOutputFile[];
  /** Approval ids raised by risky nodes during the run. */
  approvals?: Array<{
    nodeId: string;
    approvalId: string;
    status: "pending" | "approved" | "denied" | "expired";
  }>;
}

/** Validation issue for the builder + gateway save. */
export interface FlowIssue {
  nodeId?: string;
  severity: "error" | "warning";
  message: string;
}

// ── Limits (shared so the UI shows the same numbers the engine enforces) ──

export const FLOW_LIMITS = {
  maxNodes: 40,
  maxEdges: 80,
  maxItems: 5000,
  maxInputFileBytes: 10 * 1024 * 1024,
  maxOutputFileBytes: 10 * 1024 * 1024,
  maxCodeChars: 8000,
  codeTimeoutMs: 2000,
  codeMemoryMb: 64,
  httpTimeoutMs: 15000,
  httpMaxRetries: 5,
  maxRunMs: 10 * 60 * 1000,
  approvalTimeoutMs: 24 * 60 * 60 * 1000,
} as const;

/** File types a flow may read. Uploaded content is only ever parsed, never executed. */
export const FLOW_INPUT_MIME: Record<string, string> = {
  csv: "text/csv",
  json: "application/json",
  txt: "text/plain",
  md: "text/markdown",
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

/** File types a flow may produce. */
export const FLOW_OUTPUT_FORMATS = ["csv", "json", "md", "txt", "pdf", "zip"] as const;
export type FlowOutputFormat = (typeof FLOW_OUTPUT_FORMATS)[number];
export const FLOW_OUTPUT_MIME: Record<FlowOutputFormat, string> = {
  csv: "text/csv",
  json: "application/json",
  md: "text/markdown",
  txt: "text/plain",
  pdf: "application/pdf",
  zip: "application/zip",
};

/** KV events a flow can listen to (delivered through the KinglyVault relay). */
export const KV_FLOW_EVENTS = [
  {
    type: "kv.lesson.completed",
    label: "Lesson completed",
    sample: { lessonId: 175, courseId: 2, title: "Webhooks & Triggers" },
  },
  {
    type: "kv.form.submitted",
    label: "Form submitted",
    sample: { formId: "contact", fields: { email: "ada@example.com" } },
  },
  {
    type: "kv.file.uploaded",
    label: "File uploaded to KinglyVault",
    sample: { fileId: "uuid", name: "leads.csv", size: 1234 },
  },
] as const;
