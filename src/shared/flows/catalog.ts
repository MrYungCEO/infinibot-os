/**
 * Node catalog for flow graphs. One source of truth for the builder palette,
 * the config form, validation and the engine's risk policy.
 * Wording is plain on purpose (KinglyVault lessons read at a 5th-grade level).
 */
import type { FlowNodeCategory, FlowNodeType } from "./types.js";
import { FLOW_OUTPUT_FORMATS, KV_FLOW_EVENTS } from "./types.js";

export type FlowFieldKind =
  | "text"
  | "textarea"
  | "number"
  | "select"
  | "bool"
  | "code"
  | "json"
  | "secret";

export interface FlowField {
  key: string;
  label: string;
  kind: FlowFieldKind;
  help?: string;
  options?: Array<{ value: string; label: string }>;
  default?: unknown;
  required?: boolean;
  placeholder?: string;
}

export interface FlowNodeSpec {
  type: FlowNodeType;
  category: FlowNodeCategory;
  label: string;
  /** One short plain sentence. */
  blurb: string;
  /** Inline SVG path data, 24x24, stroke = currentColor. */
  icon: string;
  /** Output ports. Triggers have no input. */
  outputs: string[];
  hasInput: boolean;
  fields: FlowField[];
  /** Risky nodes stop and wait for the owner's approval in InfiniBot before they act. */
  risky?: boolean | ((config: Record<string, unknown>) => boolean);
}

const I = {
  bolt: "M13 2.5 4.5 13.5H12l-1 8 8.5-11H12z",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  hook: "M18 16.5a3.5 3.5 0 1 1-3.2-5.2M9 8.5a3.5 3.5 0 1 1 3.3 4.8L9 19M6 16.5h7",
  fileIn:
    "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M12 18v-6M9 15l3 3 3-3",
  fileOut:
    "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M12 12v6M9 15l3-3 3 3",
  table: "M3 5h18v14H3zM3 10h18M3 15h18M9 5v14",
  braces:
    "M8 3H7a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h1M16 3h1a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-1",
  text: "M4 6h16M4 12h16M4 18h10",
  pdf: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M8 13h2.5a1.5 1.5 0 0 1 0 3H8v-3zm0 3v2",
  image: "M4 5h16v14H4zM4 15l4-4 5 5 3-3 4 4M15 9.5a1 1 0 1 0 0-.01",
  pencil: "M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z",
  funnel: "M3 4h18l-7 8.5V19l-4 2v-8.5z",
  sort: "M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4",
  cut: "M4 12h16M4 6h10M4 18h6",
  sum: "M18 5H6l6 7-6 7h12",
  code: "m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14",
  split: "M6 3v6a6 6 0 0 0 6 6h0a6 6 0 0 1 6 6M18 3v6a6 6 0 0 1-6 6",
  shield: "M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6zM9 12l2 2 4-4",
  spark: "M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6",
  globe:
    "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18",
  mail: "M3 6h18v12H3zM3 7l9 6 9-6",
  bell: "M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0",
  school: "M2 9l10-5 10 5-10 5zM6 11v5c3 2 9 2 12 0v-5",
};

const sel = (values: readonly string[]) =>
  values.map((v) => ({ value: v, label: v.toUpperCase() }));

export const FLOW_NODE_SPECS: FlowNodeSpec[] = [
  // ── Triggers ──
  {
    type: "trigger.manual",
    category: "trigger",
    label: "Run button",
    icon: I.bolt,
    outputs: ["out"],
    hasInput: false,
    blurb: "Starts when you press Run.",
    fields: [{ key: "testPayload", label: "Test data (JSON)", kind: "json", default: {} }],
  },
  {
    type: "trigger.schedule",
    category: "trigger",
    label: "On a schedule",
    icon: I.clock,
    outputs: ["out"],
    hasInput: false,
    blurb: "Starts by itself at the times you pick.",
    fields: [
      {
        key: "mode",
        label: "Repeat by",
        kind: "select",
        default: "interval",
        options: [
          { value: "interval", label: "Every few minutes" },
          { value: "cron", label: "Cron time" },
        ],
      },
      {
        key: "intervalSeconds",
        label: "Every (seconds, 60 or more)",
        kind: "number",
        default: 3600,
      },
      { key: "cron", label: "Cron time", kind: "text", placeholder: "0 9 * * 1-5" },
      { key: "timezone", label: "Time zone", kind: "text", placeholder: "America/New_York" },
    ],
  },
  {
    type: "trigger.webhook",
    category: "trigger",
    label: "Webhook",
    icon: I.hook,
    outputs: ["out"],
    hasInput: false,
    blurb: "Starts when another app sends a signed message to your link.",
    fields: [
      {
        key: "auth",
        label: "Check",
        kind: "select",
        default: "hmac",
        options: [
          { value: "hmac", label: "Signature (HMAC)" },
          { value: "token", label: "Secret token" },
        ],
      },
      { key: "requireToken", label: "Also require the secret token", kind: "bool", default: false },
      { key: "maxBodyBytes", label: "Biggest message (bytes)", kind: "number", default: 262144 },
      { key: "rateLimitPerMinute", label: "Most messages per minute", kind: "number", default: 60 },
      { key: "allowIps", label: "Only these IPs (comma list, optional)", kind: "text" },
    ],
  },
  {
    type: "trigger.file",
    category: "trigger",
    label: "File arrives",
    icon: I.fileIn,
    outputs: ["out"],
    hasInput: false,
    blurb: "Starts when a new file is uploaded.",
    fields: [{ key: "accept", label: "File types", kind: "text", default: "csv,json,txt,pdf" }],
  },
  {
    type: "trigger.kv_event",
    category: "trigger",
    label: "KinglyVault event",
    icon: I.school,
    outputs: ["out"],
    hasInput: false,
    blurb: "Starts when something happens in KinglyVault, like finishing a lesson.",
    fields: [
      {
        key: "event",
        label: "Event",
        kind: "select",
        default: "kv.lesson.completed",
        options: KV_FLOW_EVENTS.map((e) => ({ value: e.type, label: e.label })),
      },
    ],
  },
  {
    type: "trigger.app_event",
    category: "trigger",
    label: "InfiniBot event",
    icon: I.bell,
    outputs: ["out"],
    hasInput: false,
    blurb: "Starts when InfiniBot gets a message or an agent finishes.",
    fields: [
      {
        key: "event",
        label: "Event",
        kind: "select",
        default: "channel.message.received",
        options: [
          { value: "channel.message.received", label: "Message received" },
          { value: "subagent.run.finished", label: "Agent finished" },
          { value: "gmail.message.received", label: "New Gmail message" },
          { value: "kanban.task.status_changed", label: "Task status changed" },
        ],
      },
    ],
  },
  // ── Files ──
  {
    type: "file.input",
    category: "file",
    label: "Load a file",
    icon: I.fileIn,
    outputs: ["out"],
    hasInput: true,
    blurb: "Brings in a file: one you uploaded, one from the trigger, or one on your InfiniBot.",
    fields: [
      {
        key: "source",
        label: "Where from",
        kind: "select",
        default: "kv_upload",
        options: [
          { value: "kv_upload", label: "Uploaded in KinglyVault" },
          { value: "trigger", label: "From the trigger" },
          { value: "infinibot", label: "InfiniBot files folder" },
          { value: "inline", label: "Sample text (typed here)" },
        ],
      },
      {
        key: "kvFileId",
        label: "Uploaded file",
        kind: "text",
        help: "Pick a file in the Files panel.",
      },
      {
        key: "path",
        label: "File name in InfiniBot files",
        kind: "text",
        placeholder: "leads.csv",
      },
      { key: "inlineName", label: "Sample file name", kind: "text", default: "sample.csv" },
      { key: "inlineText", label: "Sample text", kind: "textarea" },
    ],
  },
  // ── Parse ──
  {
    type: "parse.csv",
    category: "parse",
    label: "Read CSV",
    icon: I.table,
    outputs: ["out"],
    hasInput: true,
    blurb: "Turns a spreadsheet file into rows.",
    fields: [
      { key: "delimiter", label: "Split on", kind: "text", default: "," },
      { key: "header", label: "First row is names", kind: "bool", default: true },
    ],
  },
  {
    type: "parse.json",
    category: "parse",
    label: "Read JSON",
    icon: I.braces,
    outputs: ["out"],
    hasInput: true,
    blurb: "Turns a JSON file into items.",
    fields: [
      { key: "path", label: "List inside (optional)", kind: "text", placeholder: "data.items" },
    ],
  },
  {
    type: "parse.text",
    category: "parse",
    label: "Read text",
    icon: I.text,
    outputs: ["out"],
    hasInput: true,
    blurb: "Reads a text file, whole or line by line.",
    fields: [
      {
        key: "split",
        label: "Split",
        kind: "select",
        default: "lines",
        options: [
          { value: "lines", label: "One item per line" },
          { value: "none", label: "Whole file" },
        ],
      },
    ],
  },
  {
    type: "parse.pdf",
    category: "parse",
    label: "Read PDF",
    icon: I.pdf,
    outputs: ["out"],
    hasInput: true,
    blurb: "Pulls the words out of a PDF.",
    fields: [{ key: "perPage", label: "One item per page", kind: "bool", default: false }],
  },
  {
    type: "parse.image",
    category: "parse",
    label: "Read image",
    icon: I.image,
    outputs: ["out"],
    hasInput: true,
    blurb: "Reads an image's size and type.",
    fields: [],
  },
  // ── Transform ──
  {
    type: "transform.set",
    category: "transform",
    label: "Set fields",
    icon: I.pencil,
    outputs: ["out"],
    hasInput: true,
    blurb: "Adds or changes fields. Use {{item.name}} to copy values.",
    fields: [
      {
        key: "fields",
        label: "Fields (JSON: name → template)",
        kind: "json",
        default: { status: "new" },
      },
      { key: "keepOthers", label: "Keep the other fields", kind: "bool", default: true },
    ],
  },
  {
    type: "transform.filter",
    category: "transform",
    label: "Keep only",
    icon: I.funnel,
    outputs: ["out"],
    hasInput: true,
    blurb: "Keeps the items that match a rule.",
    fields: [
      { key: "field", label: "Field", kind: "text", placeholder: "score" },
      {
        key: "op",
        label: "Rule",
        kind: "select",
        default: "gte",
        options: [
          { value: "equals", label: "is" },
          { value: "not_equals", label: "is not" },
          { value: "contains", label: "contains" },
          { value: "gt", label: ">" },
          { value: "gte", label: "≥" },
          { value: "lt", label: "<" },
          { value: "lte", label: "≤" },
          { value: "exists", label: "has a value" },
          { value: "is_empty", label: "is empty" },
        ],
      },
      { key: "value", label: "Value", kind: "text" },
    ],
  },
  {
    type: "transform.sort",
    category: "transform",
    label: "Sort",
    icon: I.sort,
    outputs: ["out"],
    hasInput: true,
    blurb: "Puts items in order.",
    fields: [
      { key: "field", label: "Field", kind: "text" },
      {
        key: "dir",
        label: "Order",
        kind: "select",
        default: "desc",
        options: [
          { value: "asc", label: "Small to big" },
          { value: "desc", label: "Big to small" },
        ],
      },
    ],
  },
  {
    type: "transform.limit",
    category: "transform",
    label: "Take first",
    icon: I.cut,
    outputs: ["out"],
    hasInput: true,
    blurb: "Keeps only the first few items.",
    fields: [{ key: "count", label: "How many", kind: "number", default: 10 }],
  },
  {
    type: "transform.aggregate",
    category: "transform",
    label: "Count and total",
    icon: I.sum,
    outputs: ["out"],
    hasInput: true,
    blurb: "Groups items and counts or adds them up.",
    fields: [
      { key: "groupBy", label: "Group by field (optional)", kind: "text" },
      { key: "sumField", label: "Add up field (optional)", kind: "text" },
    ],
  },
  {
    type: "code.js",
    category: "transform",
    label: "Code",
    icon: I.code,
    outputs: ["out"],
    hasInput: true,
    blurb: "Runs a small JavaScript in a locked box (no internet, no files, 2 seconds).",
    fields: [
      {
        key: "code",
        label: "Code (gets `items`, returns items)",
        kind: "code",
        default: "return items.map((i) => ({ ...i, checked: true }));",
      },
    ],
  },
  // ── Logic ──
  {
    type: "logic.if",
    category: "logic",
    label: "If / else",
    icon: I.split,
    outputs: ["true", "false"],
    hasInput: true,
    blurb: "Sends each item down the yes or the no path.",
    fields: [
      { key: "field", label: "Field", kind: "text" },
      {
        key: "op",
        label: "Rule",
        kind: "select",
        default: "equals",
        options: [
          { value: "equals", label: "is" },
          { value: "not_equals", label: "is not" },
          { value: "contains", label: "contains" },
          { value: "gt", label: ">" },
          { value: "gte", label: "≥" },
          { value: "lt", label: "<" },
          { value: "lte", label: "≤" },
          { value: "exists", label: "has a value" },
        ],
      },
      { key: "value", label: "Value", kind: "text" },
    ],
  },
  {
    type: "logic.approval",
    category: "logic",
    label: "Ask me first",
    icon: I.shield,
    outputs: ["out"],
    hasInput: true,
    risky: true,
    blurb: "Stops and waits until you say yes in InfiniBot.",
    fields: [{ key: "message", label: "What to ask", kind: "text", default: "OK to continue?" }],
  },
  // ── AI ──
  {
    type: "ai.prompt",
    category: "ai",
    label: "AI step",
    icon: I.spark,
    outputs: ["out"],
    hasInput: true,
    blurb: "Your InfiniBot's AI writes or checks something for each item.",
    fields: [
      {
        key: "prompt",
        label: "Ask the AI",
        kind: "textarea",
        default: "Write one friendly sentence for {{item.name}}.",
      },
      { key: "outputField", label: "Save the answer in", kind: "text", default: "ai" },
      { key: "maxItems", label: "Most items to send", kind: "number", default: 20 },
    ],
  },
  // ── Actions ──
  {
    type: "http.request",
    category: "action",
    label: "Call a web app",
    icon: I.globe,
    outputs: ["out"],
    hasInput: true,
    blurb: "Sends or gets data from another app. Sending waits for your OK.",
    risky: (c) => String(c.method ?? "GET").toUpperCase() !== "GET",
    fields: [
      {
        key: "method",
        label: "Method",
        kind: "select",
        default: "GET",
        options: sel(["GET", "POST", "PUT", "PATCH", "DELETE"]),
      },
      {
        key: "url",
        label: "Web address (https)",
        kind: "text",
        required: true,
        placeholder: "https://api.example.com/items",
      },
      { key: "headers", label: "Headers (JSON, no secrets)", kind: "json", default: {} },
      { key: "body", label: "Body (template)", kind: "textarea" },
      {
        key: "secretRef",
        label: "Secret name (in InfiniBot vault)",
        kind: "secret",
        help: "Sent as Authorization: Bearer. The value stays on your InfiniBot.",
      },
      { key: "retries", label: "Tries again", kind: "number", default: 3 },
      { key: "backoffMs", label: "First wait (ms)", kind: "number", default: 500 },
      {
        key: "idempotencyKey",
        label: "Same-request key (template)",
        kind: "text",
        default: "{{run.id}}-{{item.index}}",
      },
      { key: "perItem", label: "One call per item", kind: "bool", default: false },
    ],
  },
  {
    type: "action.email",
    category: "action",
    label: "Send email",
    icon: I.mail,
    outputs: ["out"],
    hasInput: true,
    risky: true,
    blurb: "Sends an email from your InfiniBot. Always waits for your OK.",
    fields: [
      { key: "to", label: "To", kind: "text", required: true },
      { key: "subject", label: "Subject", kind: "text" },
      { key: "body", label: "Message (template)", kind: "textarea" },
    ],
  },
  // ── Output ──
  {
    type: "output.file",
    category: "output",
    label: "Save a file",
    icon: I.fileOut,
    outputs: ["out"],
    hasInput: true,
    blurb: "Makes a file you can download (CSV, JSON, PDF, MD, TXT or ZIP).",
    fields: [
      {
        key: "format",
        label: "File type",
        kind: "select",
        default: "csv",
        options: sel(FLOW_OUTPUT_FORMATS),
      },
      { key: "filename", label: "File name", kind: "text", default: "result" },
      { key: "title", label: "Title (PDF / MD)", kind: "text" },
      { key: "columns", label: "Columns (comma list, optional)", kind: "text" },
    ],
  },
];

export const FLOW_NODE_SPEC_BY_TYPE: Record<string, FlowNodeSpec> = Object.fromEntries(
  FLOW_NODE_SPECS.map((s) => [s.type, s]),
);

export const FLOW_CATEGORY_LABEL: Record<FlowNodeCategory, string> = {
  trigger: "Start",
  file: "Files",
  parse: "Read",
  transform: "Change",
  logic: "Decide",
  ai: "AI",
  action: "Do",
  output: "Save",
};

export function isRiskyNode(type: string, config: Record<string, unknown>): boolean {
  const spec = FLOW_NODE_SPEC_BY_TYPE[type];
  if (!spec?.risky) return false;
  return typeof spec.risky === "function" ? spec.risky(config) : true;
}

export function defaultConfig(type: FlowNodeType): Record<string, unknown> {
  const spec = FLOW_NODE_SPEC_BY_TYPE[type];
  const out: Record<string, unknown> = {};
  for (const f of spec?.fields ?? [])
    if (f.default !== undefined) out[f.key] = structuredClone(f.default);
  return out;
}
