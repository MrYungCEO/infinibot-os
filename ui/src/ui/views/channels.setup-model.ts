/**
 * Pure helpers for the channel setup sheet: draft editing, merge-patch diff,
 * secret masking and field visibility. No DOM, no gateway: unit-tested in
 * channels.setup-model.test.ts.
 */
import type { SetupField } from "./channels.setup-guides";

export const REDACTED_SENTINEL = "__INFINIBOT_REDACTED__";

type Json = Record<string, unknown>;

export type ChannelSetupEntry = {
  id: string;
  label: string;
  blurb: string;
  docsPath: string | null;
  pluginId: string | null;
  pluginEnabled: boolean;
  loaded: boolean;
  loadError: string | null;
  channelEnabled: boolean;
  hasConfig: boolean;
  canTest: boolean;
  loginFlow: boolean;
  accountIds: string[];
  secretsSet: string[];
  status: {
    configured: boolean | null;
    running: boolean | null;
    connected: boolean | null;
    lastError: string | null;
  };
};

export type ChannelSetupDescribe = ChannelSetupEntry & {
  schema: Json | null;
  uiHints: Record<string, unknown>;
  value: Json;
  env: Array<{ name: string; set: boolean }>;
};

export type ChannelTestResult = {
  ok: boolean;
  unsupported?: boolean;
  configured: boolean;
  accountId: string;
  error: string | null;
  hint: string | null;
  status: number | null;
  elapsedMs: number;
  identity: { id?: string | null; name?: string | null } | null;
  details: Json | null;
};

export type ChannelSaveResult = {
  ok: boolean;
  changed: boolean;
  apply: "channel-restart" | "gateway-restart" | "saved-only" | "none";
  changedPaths: string[];
  restartChannels?: string[];
  entry?: ChannelSetupEntry;
};

export function splitPath(path: string): string[] {
  return path.split(".").filter(Boolean);
}

export function getPath(obj: unknown, path: string | string[]): unknown {
  let cur: unknown = obj;
  for (const key of Array.isArray(path) ? path : splitPath(path)) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Json)[key];
  }
  return cur;
}

/** Immutable set; `undefined` deletes the key (and empty parents). */
export function setPath(obj: Json, path: string | string[], value: unknown): Json {
  const keys = Array.isArray(path) ? path : splitPath(path);
  if (keys.length === 0) return obj;
  const [head, ...rest] = keys;
  const next: Json = { ...obj };
  if (rest.length === 0) {
    if (value === undefined) delete next[head!];
    else next[head!] = value;
    return next;
  }
  const child = next[head!];
  const updated = setPath(child && typeof child === "object" && !Array.isArray(child) ? (child as Json) : {}, rest, value);
  if (Object.keys(updated).length === 0) delete next[head!];
  else next[head!] = updated;
  return next;
}

function isObj(v: unknown): v is Json {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/**
 * RFC 7396 merge patch turning `before` into `after` (null = delete).
 * Secrets the user did not touch stay the redaction sentinel and are only
 * sent when they changed (they never do: the sentinel equals itself).
 */
export function diffMergePatch(before: unknown, after: unknown): Json | null {
  const a = isObj(before) ? before : {};
  const b = isObj(after) ? after : {};
  const out: Json = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const av = a[key];
    const bv = b[key];
    if (!(key in b) || bv === undefined) {
      if (key in a && av !== undefined) out[key] = null;
      continue;
    }
    if (isObj(av) && isObj(bv)) {
      const sub = diffMergePatch(av, bv);
      if (sub && Object.keys(sub).length) out[key] = sub;
      continue;
    }
    if (JSON.stringify(av) !== JSON.stringify(bv)) out[key] = bv;
  }
  return Object.keys(out).length ? out : null;
}

export function parseList(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function formatList(value: unknown): string {
  return Array.isArray(value) ? value.map(String).join("\n") : typeof value === "string" ? value : "";
}

/**
 * `when.equals` is a "|" separated list: "" = empty/unset, "*" = any
 * non-empty value, anything else = that exact value.
 */
export function fieldVisible(field: SetupField, draft: Json): boolean {
  if (!field.when) return true;
  const raw = getPath(draft, field.when.path);
  const value = raw == null ? "" : String(raw);
  return field.when.equals.split("|").some((opt) => (opt === "*" ? value !== "" : opt === value));
}

export function isSecretSaved(draft: Json, path: string): boolean {
  return getPath(draft, path) === REDACTED_SENTINEL;
}

/** Keep the schema's rule: an Open DM policy needs "*" in its allowlist. */
export function normalizeDraft(draft: Json, fields: SetupField[]): Json {
  let next = draft;
  for (const field of fields) {
    if (!/(^|\.)(dmPolicy|policy)$/.test(field.path)) continue;
    if (getPath(next, field.path) !== "open") continue;
    const allowPath = field.path.replace(/(dmPolicy|policy)$/, "allowFrom");
    const list = getPath(next, allowPath);
    const arr = Array.isArray(list) ? list.map(String) : [];
    if (!arr.includes("*")) next = setPath(next, allowPath, [...arr, "*"]);
  }
  return next;
}

/** Required fields that are still empty (secrets count when saved). */
export function missingRequired(fields: SetupField[], draft: Json): SetupField[] {
  return fields.filter((f) => {
    if (!f.required || !fieldVisible(f, draft)) return false;
    const v = getPath(draft, f.path);
    return v == null || (typeof v === "string" && v.trim() === "");
  });
}

export function shapeWarning(field: SetupField, value: unknown): string | null {
  if (!field.pattern || typeof value !== "string" || !value || value === REDACTED_SENTINEL) return null;
  return field.pattern.test(value.trim()) ? null : (field.patternHint ?? "This doesn't look right.");
}

export type ConnectionTone = "connected" | "disconnected" | "error" | "pending" | "unconfigured" | "off";

export function connectionTone(entry: ChannelSetupEntry | null | undefined): ConnectionTone {
  if (!entry) return "pending";
  if (!entry.pluginEnabled || !entry.channelEnabled) return "off";
  if (entry.status.lastError) return "error";
  if (entry.status.connected === true || (entry.status.running === true && entry.status.connected == null)) {
    return "connected";
  }
  if (entry.status.configured === false) return "unconfigured";
  if (entry.status.running === true) return "pending";
  return "disconnected";
}

export const TONE_LABEL: Record<ConnectionTone, string> = {
  connected: "Connected",
  disconnected: "Not running",
  error: "Error",
  pending: "Connecting",
  unconfigured: "Not set up",
  off: "Off",
};

/** The prompt the Ask AI button hands to the assistant (never any secret). */
export function buildAskAiPrompt(params: {
  label: string;
  id: string;
  entry: ChannelSetupEntry | null;
  test: ChannelTestResult | null;
  guideId?: string;
}): string {
  const { label, entry, test } = params;
  const lines = [
    `Help me connect ${label} to InfiniBot. I have the ${label} setup sheet open on the Channels page.`,
  ];
  if (entry) {
    const tone = TONE_LABEL[connectionTone(entry)];
    lines.push(
      `Current status: ${tone}${entry.pluginEnabled ? "" : " (plugin turned off)"}; configured: ${
        entry.status.configured === true ? "yes" : entry.status.configured === false ? "no" : "unknown"
      }; saved secrets: ${entry.secretsSet.length ? entry.secretsSet.join(", ") : "none"}.`,
    );
    if (entry.status.lastError) lines.push(`Last channel error: ${entry.status.lastError}`);
  }
  if (test && !test.ok && test.error) lines.push(`My last Test connection said: ${test.error}`);
  lines.push(
    `Walk me through it step by step${params.guideId ? ` (you can use guide_start with "${params.guideId}")` : ""}. Never ask me to paste a token into the chat: I'll paste it into the sheet myself.`,
  );
  return lines.join("\n");
}

/**
 * Point a guide's essential fields at one named account
 * (`token` → `accounts.<id>.token`). Used by surfaces that own an account,
 * e.g. the Community Manager's Discord bot. Empty id = top level, unchanged.
 */
export function scopeFieldsToAccount(fields: SetupField[], accountId: string | null | undefined): SetupField[] {
  const id = accountId?.trim();
  if (!id) return fields;
  const prefix = `accounts.${id}.`;
  return fields.map((f) => ({
    ...f,
    path: prefix + f.path,
    ...(f.when ? { when: { ...f.when, path: prefix + f.when.path } } : {}),
  }));
}
