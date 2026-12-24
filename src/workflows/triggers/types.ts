/**
 * Workflow trigger types (n8n-style).
 *
 * A user workflow (src/workflows/types.ts → WorkflowMeta) may carry any number
 * of triggers in its frontmatter under `triggers:`. Each trigger has a type,
 * a per-type config, an optional filter (condition builder + safe expression),
 * optional throttle/debounce/dedupe, and an enabled flag.
 *
 * Secrets (webhook token, HMAC key, poll credentials) are NEVER stored in the
 * workflow file: the config only keeps a `secretRef` that points into the
 * encrypted Secure Mode vault (see ./secrets.ts) or an `env:NAME` reference.
 */

export type TriggerType = "webhook" | "schedule" | "poll" | "app_event" | "manual";

export const TRIGGER_TYPES: readonly TriggerType[] = [
  "webhook",
  "schedule",
  "poll",
  "app_event",
  "manual",
] as const;

// ── Conditions ───────────────────────────────────────────────────────

export type ConditionOperator =
  | "equals"
  | "not_equals"
  | "contains"
  | "not_contains"
  | "regex"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "exists"
  | "not_exists"
  | "is_empty"
  | "is_not_empty";

export const CONDITION_OPERATORS: readonly ConditionOperator[] = [
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "regex",
  "gt",
  "gte",
  "lt",
  "lte",
  "exists",
  "not_exists",
  "is_empty",
  "is_not_empty",
] as const;

export interface ConditionRule {
  /** Dotted path into the trigger payload, e.g. `body.email` or `items[0].id`. */
  field: string;
  op: ConditionOperator;
  /** Comparison value (ignored by exists / is_empty style operators). */
  value?: string | number | boolean | null;
  /** Case-insensitive compare for equals/contains/regex. */
  ignoreCase?: boolean;
}

export interface ConditionGroup {
  combinator: "and" | "or";
  rules: Array<ConditionRule | ConditionGroup>;
  /** Invert the group's result. */
  not?: boolean;
}

export interface TriggerFilter {
  /** Condition builder tree. Empty / missing = always passes. */
  conditions?: ConditionGroup;
  /**
   * Optional advanced expression evaluated by a sandbox-free safe parser
   * (no eval / new Function). Example: `body.amount > 100 && body.currency == "USD"`.
   */
  expression?: string;
}

// ── Rate shaping ─────────────────────────────────────────────────────

export interface TriggerRateLimit {
  /** Fire at most once per N seconds (extra events are dropped and logged). */
  throttleSeconds?: number;
  /** Wait for N seconds of quiet, then fire once with the LAST payload. */
  debounceSeconds?: number;
  /**
   * Template for a dedupe key, e.g. `{{body.id}}`. When the rendered key was
   * seen within `dedupeWindowSeconds` (default 24h) the event is dropped.
   */
  dedupeKey?: string;
  dedupeWindowSeconds?: number;
}

// ── Per-type config ──────────────────────────────────────────────────

export type WebhookAuthMode = "none" | "token" | "hmac";
export type WebhookResponseMode = "immediate" | "wait";

export interface WebhookTriggerConfig {
  /** Allowed methods (default both). */
  methods?: Array<"GET" | "POST">;
  auth: WebhookAuthMode;
  /** Header carrying the token (token mode, default `x-webhook-token`; `Authorization: Bearer` also accepted). */
  tokenHeader?: string;
  /** Header carrying the signature (hmac mode, default `x-signature-256`). */
  signatureHeader?: string;
  /** Vault reference for the token / HMAC key. Generated on save. */
  secretRef?: string;
  responseMode?: WebhookResponseMode;
  /** Wait-mode timeout (default 30, max 120 seconds). */
  responseTimeoutSeconds?: number;
  /** Request body cap in bytes (default 256 KiB, max 1 MiB). */
  maxBodyBytes?: number;
  /** Requests per minute per trigger (default 60). */
  rateLimitPerMinute?: number;
  /**
   * "v1" = replay-safe signing (X-KV-Timestamp / X-KV-Nonce / X-KV-Signature over
   * `v1:ts:nonce:body`, ±300 s window, nonce never reused). See src/flows/hook-auth.ts.
   */
  signatureVersion?: "v1";
  /** v1: also require `X-KV-Token` (value in the vault under `tokenRef`). */
  requireToken?: boolean;
  /** Vault reference for the optional static token. Server-managed. */
  tokenRef?: string;
  /** Optional source IP allow-list (exact IPs). Empty = any. */
  allowIps?: string[];
}

export interface ScheduleTriggerConfig {
  mode: "cron" | "interval";
  /** 5/6-field cron expression (mode = cron). */
  cron?: string;
  /** Interval in seconds (mode = interval, min 60). */
  intervalSeconds?: number;
  /** IANA timezone for cron (default host tz). */
  timezone?: string;
}

export type PollAuthMode = "none" | "bearer" | "api_key_header" | "api_key_query" | "basic";

export interface PollTriggerConfig {
  method: "GET" | "POST";
  url: string;
  /** Non-secret headers. */
  headers?: Record<string, string>;
  /** Request body (POST), sent as-is (JSON string or text). */
  body?: string;
  auth: PollAuthMode;
  /** Header / query parameter name for api_key modes. */
  authName?: string;
  /** Basic auth username (password lives in the vault). */
  username?: string;
  /** Vault reference for the bearer token / API key / basic password. */
  secretRef?: string;
  /** Poll interval in seconds (min 60, default 300). */
  intervalSeconds?: number;
  /** Dotted path to the items array in the JSON response (empty = response root). */
  itemsPath?: string;
  /** Dedupe strategy: field on each item, or a hash of the whole item. */
  dedupe: "id" | "hash";
  /** Item field used when dedupe = "id" (default `id`). */
  idField?: string;
  /** Fire one run per new item (default) or one run with all new items. */
  fireMode?: "per_item" | "batch";
  /** On the very first poll, record existing items without firing (default true). */
  skipExistingOnFirstPoll?: boolean;
}

export interface AppEventTriggerConfig {
  /** One of APP_EVENT_TYPES (see ./app-events.ts). */
  event: string;
}

export interface ManualTriggerConfig {
  /** Default test payload used by "Run now" (JSON object). */
  testPayload?: Record<string, unknown>;
}

export type TriggerConfigByType = {
  webhook: WebhookTriggerConfig;
  schedule: ScheduleTriggerConfig;
  poll: PollTriggerConfig;
  app_event: AppEventTriggerConfig;
  manual: ManualTriggerConfig;
};

export interface WorkflowTriggerDef<T extends TriggerType = TriggerType> {
  /** Stable id, also the webhook URL segment (`/hooks/wf/<id>`). */
  id: string;
  type: T;
  name?: string;
  enabled: boolean;
  config: TriggerConfigByType[T];
  filter?: TriggerFilter;
  rate?: TriggerRateLimit;
}

export type AnyTriggerDef = {
  [K in TriggerType]: WorkflowTriggerDef<K>;
}[TriggerType];

// ── Runtime state / executions ───────────────────────────────────────

export type TriggerExecutionStatus =
  | "fired"
  | "filtered"
  | "throttled"
  | "debounced"
  | "deduped"
  | "rejected"
  | "error";

export interface TriggerExecution {
  at: string;
  status: TriggerExecutionStatus;
  /** Workflow run created (status = fired). */
  runId?: string;
  detail?: string;
  /** Short redacted preview of the payload. */
  payloadPreview?: string;
}

/** Context passed into the workflow run as `trigger`. */
export interface TriggerRunContext {
  triggerId: string;
  type: TriggerType;
  name?: string;
  firedAt: string;
  /** The event payload (webhook request, poll item(s), app event data, manual payload). */
  payload: Record<string, unknown>;
}
