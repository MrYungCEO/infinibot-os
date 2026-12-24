/**
 * Sidebar agent contacts — the agents a user pinned as "contacts" in the chat
 * sidebar, persisted server-side so the list follows the user across reloads,
 * gateway restarts, browsers and devices.
 *
 * Each contact opens ONE stable chat session, `agent:<agentId>:contact`
 * (src/shared/agent-contacts/keys.ts). This store only holds the pinned list
 * (ordered), optional display labels and per-contact read marks; the chat
 * history lives in the normal session store. Unpinning removes the contact
 * but never touches its session, so re-pinning brings the history back.
 *
 * Stored next to the ui-mode / nav-sidebar state
 * (state/ui/[users/<scope>/]agent-contacts.json), NOT in infinibot.json: a
 * config write restarts the gateway.
 *
 * RPCs:
 *   agentContacts.list     → { contacts (enriched), catalog, updatedAt }
 *   agentContacts.pin      { agentIds }          append (in order), idempotent
 *   agentContacts.unpin    { agentIds }          remove; history kept
 *   agentContacts.reorder  { agentIds }          new order (unknown ids ignored)
 *   agentContacts.update   { agentId, label }    display label ("" clears)
 *   agentContacts.read     { agentId, at? }      mark the chat read (unread → 0)
 * Mutations broadcast `agentContacts.changed` so other open UIs refetch.
 */

import fs from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path, { resolve } from "node:path";

import { STANDARD_AGENT_ROSTER } from "../../agents/standard-roster.js";
import { loadConfig } from "../../config/config.js";
import { resolveBundledPluginsDir } from "../../plugins/bundled-dir.js";
import {
  agentContactSessionKey,
  normalizeContactAgentId,
} from "../../shared/agent-contacts/keys.js";
import { stripEnvelope } from "../chat-sanitize.js";
import { listAgentsForGateway, loadSessionEntryReadonly } from "../session-utils.js";
import { resolveSessionTranscriptCandidates } from "../session-utils.fs.js";
import { userScope } from "./nav-sidebar.js";
import type { GatewayClient, GatewayRequestHandlers } from "./types.js";
import { resolveStateDir } from "../../config/paths.js";

// ── record + pure operations ─────────────────────────────────────────────────

export interface AgentContact {
  agentId: string;
  /** Optional display label overriding the agent's name in the sidebar. */
  label?: string;
  pinnedAt: number;
}

export interface AgentContactsRecord {
  version: 1;
  contacts: AgentContact[];
  /** agentId → last time the user read that contact's chat (kept across unpin). */
  readAt: Record<string, number>;
  updatedAt: number;
}

export const MAX_CONTACTS = 200;
const MAX_LABEL = 60;

export function emptyContactsRecord(): AgentContactsRecord {
  return { version: 1, contacts: [], readAt: {}, updatedAt: 0 };
}

function cleanIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const out: string[] = [];
  for (const raw of ids) {
    const id = typeof raw === "string" ? normalizeContactAgentId(raw) : null;
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** Append `ids` (in order) that aren't pinned yet. Already-pinned ids keep their place. */
export function applyPin(
  rec: AgentContactsRecord,
  ids: unknown,
  now = Date.now(),
): AgentContactsRecord {
  const have = new Set(rec.contacts.map((c) => c.agentId));
  const add = cleanIds(ids)
    .filter((id) => !have.has(id))
    .map((agentId) => ({ agentId, pinnedAt: now }));
  if (!add.length) return rec;
  return { ...rec, contacts: [...rec.contacts, ...add].slice(0, MAX_CONTACTS), updatedAt: now };
}

/** Remove `ids`. Read marks stay, so a re-pin doesn't flood the badge. */
export function applyUnpin(
  rec: AgentContactsRecord,
  ids: unknown,
  now = Date.now(),
): AgentContactsRecord {
  const drop = new Set(cleanIds(ids));
  const contacts = rec.contacts.filter((c) => !drop.has(c.agentId));
  if (contacts.length === rec.contacts.length) return rec;
  return { ...rec, contacts, updatedAt: now };
}

/**
 * Reorder to `ids`. Pinned ids missing from `ids` keep their relative order
 * after the listed ones (a stale client can't drop contacts); unknown ids are
 * ignored (a reorder never pins).
 */
export function applyReorder(
  rec: AgentContactsRecord,
  ids: unknown,
  now = Date.now(),
): AgentContactsRecord {
  const byId = new Map(rec.contacts.map((c) => [c.agentId, c]));
  const ordered = cleanIds(ids)
    .map((id) => byId.get(id))
    .filter((c): c is AgentContact => Boolean(c));
  const listed = new Set(ordered.map((c) => c.agentId));
  const contacts = [...ordered, ...rec.contacts.filter((c) => !listed.has(c.agentId))];
  if (contacts.every((c, i) => c === rec.contacts[i])) return rec;
  return { ...rec, contacts, updatedAt: now };
}

export function applyLabel(
  rec: AgentContactsRecord,
  agentId: unknown,
  label: unknown,
  now = Date.now(),
): AgentContactsRecord {
  const id = typeof agentId === "string" ? normalizeContactAgentId(agentId) : null;
  if (!id || !rec.contacts.some((c) => c.agentId === id)) return rec;
  const clean =
    typeof label === "string" ? label.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL) : "";
  const contacts = rec.contacts.map((c) => {
    if (c.agentId !== id) return c;
    const next: AgentContact = { agentId: c.agentId, pinnedAt: c.pinnedAt };
    if (clean) next.label = clean;
    return next;
  });
  return { ...rec, contacts, updatedAt: now };
}

export function applyRead(
  rec: AgentContactsRecord,
  agentId: unknown,
  at: unknown,
  now = Date.now(),
): AgentContactsRecord {
  const id = typeof agentId === "string" ? normalizeContactAgentId(agentId) : null;
  if (!id) return rec;
  const ts = typeof at === "number" && Number.isFinite(at) && at > 0 ? Math.min(at, now) : now;
  if ((rec.readAt[id] ?? 0) >= ts) return rec;
  return { ...rec, readAt: { ...rec.readAt, [id]: ts }, updatedAt: now };
}

/** Lenient parse: bad entries are dropped, never the whole list. */
export function parseContactsRecord(raw: unknown): AgentContactsRecord {
  const rec = emptyContactsRecord();
  if (!raw || typeof raw !== "object") return rec;
  const r = raw as Partial<AgentContactsRecord>;
  const seen = new Set<string>();
  for (const c of Array.isArray(r.contacts) ? r.contacts : []) {
    const id = normalizeContactAgentId((c as AgentContact)?.agentId);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const entry: AgentContact = {
      agentId: id,
      pinnedAt: typeof c.pinnedAt === "number" ? c.pinnedAt : 0,
    };
    if (typeof c.label === "string" && c.label.trim())
      entry.label = c.label.trim().slice(0, MAX_LABEL);
    rec.contacts.push(entry);
  }
  if (r.readAt && typeof r.readAt === "object") {
    for (const [k, v] of Object.entries(r.readAt)) {
      const id = normalizeContactAgentId(k);
      if (id && typeof v === "number" && Number.isFinite(v)) rec.readAt[id] = v;
    }
  }
  rec.updatedAt = typeof r.updatedAt === "number" ? r.updatedAt : 0;
  return rec;
}

// ── file store ───────────────────────────────────────────────────────────────

function stateDir(): string {
  return resolveStateDir();
}

export function agentContactsPath(client: GatewayClient | null): string {
  const scope = userScope(client);
  return scope
    ? resolve(stateDir(), "ui", "users", scope, "agent-contacts.json")
    : resolve(stateDir(), "ui", "agent-contacts.json");
}

export async function readContacts(file: string): Promise<AgentContactsRecord> {
  try {
    return parseContactsRecord(JSON.parse(await readFile(file, "utf-8")));
  } catch {
    return emptyContactsRecord();
  }
}

/** One write chain per process: read-modify-write mutations never interleave. */
let chain: Promise<unknown> = Promise.resolve();

export async function mutateContacts(
  file: string,
  fn: (rec: AgentContactsRecord) => AgentContactsRecord,
): Promise<{ record: AgentContactsRecord; changed: boolean }> {
  const run = chain.then(async () => {
    const before = await readContacts(file);
    const after = fn(before);
    if (after === before) return { record: before, changed: false };
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, JSON.stringify(after, null, 2), "utf-8");
    await rename(tmp, file);
    return { record: after, changed: true };
  });
  chain = run.catch(() => undefined);
  return run;
}

// ── catalog (every agent you can pin) ────────────────────────────────────────

export type ContactCategory =
  | "main"
  | "executive"
  | "engineering"
  | "content"
  | "client-relations"
  | "creative"
  | "operations"
  | "research"
  | "custom";

export interface AgentCatalogEntry {
  id: string;
  name: string;
  description?: string;
  category: ContactCategory;
  /** Where the agent comes from: the default agent, the core roster, a plugin, or the user. */
  source: "main" | "roster" | "plugin" | "custom";
  plugin?: string;
  emoji?: string;
  avatarUrl?: string;
  sessionKey: string;
}

type RosterMeta = { name?: string; description?: string; department?: string; plugin?: string };

let pluginRosterCache: Map<string, RosterMeta> | null = null;

export function resetPluginRosterCacheForTest(): void {
  pluginRosterCache = null;
}

/** `extensions/<plugin>/agents/roster.json` metadata (CMO, business agency, …). Read once. */
function pluginRosterMeta(): Map<string, RosterMeta> {
  if (pluginRosterCache) return pluginRosterCache;
  const out = new Map<string, RosterMeta>();
  try {
    const dir = resolveBundledPluginsDir();
    for (const plugin of dir ? fs.readdirSync(dir) : []) {
      const file = path.join(dir!, plugin, "agents", "roster.json");
      if (!fs.existsSync(file)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as { agents?: RosterMeta[] };
        for (const a of parsed.agents ?? []) {
          const id = normalizeContactAgentId((a as { id?: string }).id);
          if (id && !out.has(id)) {
            out.set(id, {
              name: a.name,
              description: a.description,
              department: a.department,
              plugin,
            });
          }
        }
      } catch {
        /* one bad roster must not hide the others */
      }
    }
  } catch {
    /* no bundled plugins dir */
  }
  pluginRosterCache = out;
  return out;
}

const CATEGORIES = new Set<ContactCategory>([
  "executive",
  "engineering",
  "content",
  "client-relations",
  "creative",
  "operations",
  "research",
]);

export function buildAgentCatalog(cfg: ReturnType<typeof loadConfig>): AgentCatalogEntry[] {
  const { defaultId, agents } = listAgentsForGateway(cfg);
  const roster = new Map(STANDARD_AGENT_ROSTER.map((a) => [a.id, a]));
  const plugins = pluginRosterMeta();
  const out: AgentCatalogEntry[] = [];
  for (const a of agents) {
    const id = normalizeContactAgentId(a.id);
    if (!id) continue;
    const std = roster.get(id);
    const plug = plugins.get(id);
    const dept = std?.department ?? plug?.department;
    const isMain = id === defaultId;
    const category: ContactCategory = isMain
      ? "main"
      : dept && CATEGORIES.has(dept as ContactCategory)
        ? (dept as ContactCategory)
        : "custom";
    const name = a.identity?.name || a.name || std?.name || plug?.name || id;
    const entry: AgentCatalogEntry = {
      id,
      name,
      category,
      source: isMain ? "main" : std ? "roster" : plug ? "plugin" : "custom",
      sessionKey: agentContactSessionKey(id),
    };
    const description = std?.description ?? plug?.description;
    if (description) entry.description = description;
    if (plug?.plugin && !std) entry.plugin = plug.plugin;
    if (a.identity?.emoji) entry.emoji = a.identity.emoji;
    if (a.identity?.avatarUrl) entry.avatarUrl = a.identity.avatarUrl;
    out.push(entry);
  }
  return out;
}

// ── per-contact chat summary (preview, unread, working) ─────────────────────

const TAIL_BYTES = 256 * 1024;
const MAX_UNREAD = 99;

export interface ContactChatSummary {
  updatedAt: number | null;
  lastMessagePreview?: string;
  lastMessageRole?: "user" | "assistant";
  unread: number;
}

function messageText(message: { content?: unknown }): string {
  const c = message.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c
    .map((p) =>
      p && typeof p === "object" && (p as { type?: string }).type === "text"
        ? String((p as { text?: unknown }).text ?? "")
        : "",
    )
    .filter(Boolean)
    .join(" ");
}

/**
 * Summarize a transcript tail: the last user/assistant text (preview) and how
 * many assistant replies landed after `readAt`. Reads at most TAIL_BYTES.
 */
export function summarizeTranscriptTail(
  file: string,
  readAt: number,
): Omit<ContactChatSummary, "updatedAt"> {
  let text = "";
  try {
    const fd = fs.openSync(file, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, size - TAIL_BYTES);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString("utf-8");
      // A cut first line is partial JSON: drop it.
      if (start > 0) text = text.slice(text.indexOf("\n") + 1);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { unread: 0 };
  }
  let unread = 0;
  let last: { role: "user" | "assistant"; text: string } | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let msg: { role?: string; content?: unknown; timestamp?: number } | undefined;
    try {
      msg = (JSON.parse(line) as { message?: typeof msg }).message;
    } catch {
      continue;
    }
    if (!msg || (msg.role !== "user" && msg.role !== "assistant")) continue;
    const t = stripEnvelope(messageText(msg))
      .replace(/\s*\[message_id:[^\]]*\]?\s*$/i, "")
      .trim();
    if (!t) continue;
    last = { role: msg.role, text: t };
    if (msg.role === "assistant" && typeof msg.timestamp === "number" && msg.timestamp > readAt)
      unread += 1;
  }
  const out: Omit<ContactChatSummary, "updatedAt"> = { unread: Math.min(unread, MAX_UNREAD) };
  if (last) {
    const flat = last.text.replace(/\s+/g, " ");
    out.lastMessagePreview = flat.length > 140 ? `${flat.slice(0, 139)}…` : flat;
    out.lastMessageRole = last.role;
  }
  return out;
}

function contactChatSummary(agentId: string, readAt: number): ContactChatSummary {
  try {
    const { storePath, entry } = loadSessionEntryReadonly(agentContactSessionKey(agentId));
    if (!entry?.sessionId) return { updatedAt: null, unread: 0 };
    const file = resolveSessionTranscriptCandidates(
      entry.sessionId,
      storePath,
      entry.sessionFile,
      agentId,
    ).find((p) => fs.existsSync(p));
    const tail = file ? summarizeTranscriptTail(file, readAt) : { unread: 0 };
    return { updatedAt: entry.updatedAt ?? null, ...tail };
  } catch {
    return { updatedAt: null, unread: 0 };
  }
}

// ── handlers ─────────────────────────────────────────────────────────────────

export const AGENT_CONTACTS_CHANGED_EVENT = "agentContacts.changed";

type Ctx = Parameters<GatewayRequestHandlers[string]>[0]["context"];

function workingKeys(context: Ctx | undefined): Set<string> {
  const keys = new Set<string>();
  const map = (
    context as { chatAbortControllers?: Map<string, { sessionKey?: string }> } | undefined
  )?.chatAbortControllers;
  for (const run of map?.values() ?? []) if (run?.sessionKey) keys.add(run.sessionKey);
  return keys;
}

export async function listContactsResponse(client: GatewayClient | null, context?: Ctx) {
  const record = await readContacts(agentContactsPath(client));
  let catalog: AgentCatalogEntry[] = [];
  try {
    catalog = buildAgentCatalog(loadConfig());
  } catch (e) {
    console.warn("[agent-contacts] catalog failed:", e);
  }
  const byId = new Map(catalog.map((a) => [a.id, a]));
  const working = workingKeys(context);
  const contacts = record.contacts.map((c) => {
    const sessionKey = agentContactSessionKey(c.agentId);
    const agent = byId.get(c.agentId);
    const readAt = record.readAt[c.agentId] ?? c.pinnedAt;
    return {
      ...c,
      sessionKey,
      name: agent?.name ?? c.agentId,
      /** False when the agent was removed from the config (row still shows, chat kept). */
      available: Boolean(agent),
      readAt,
      working: working.has(sessionKey),
      ...contactChatSummary(c.agentId, readAt),
    };
  });
  return { contacts, catalog, updatedAt: record.updatedAt };
}

function mutation(
  apply: (
    rec: AgentContactsRecord,
    params: Record<string, unknown>,
    catalogIds: Set<string> | null,
  ) => AgentContactsRecord,
  opts: { validateIds?: boolean } = {},
): GatewayRequestHandlers[string] {
  return async ({ params, respond, client, context }) => {
    const p = (params ?? {}) as Record<string, unknown>;
    try {
      let ids: Set<string> | null = null;
      if (opts.validateIds) {
        try {
          ids = new Set(buildAgentCatalog(loadConfig()).map((a) => a.id));
        } catch {
          ids = null; // config unreadable: accept well-formed ids
        }
      }
      const { record, changed } = await mutateContacts(agentContactsPath(client), (rec) =>
        apply(rec, p, ids),
      );
      if (changed) {
        context?.broadcast?.(
          AGENT_CONTACTS_CHANGED_EVENT,
          { updatedAt: record.updatedAt },
          { dropIfSlow: true },
        );
      }
      respond(true, { ok: true, changed, contacts: record.contacts, updatedAt: record.updatedAt });
    } catch (e) {
      respond(false, undefined, { code: "-1", message: String(e) });
    }
  };
}

export const agentContactsHandlers: GatewayRequestHandlers = {
  "agentContacts.list": async ({ respond, client, context }) => {
    try {
      respond(true, await listContactsResponse(client, context));
    } catch (e) {
      respond(false, undefined, { code: "-1", message: String(e) });
    }
  },
  "agentContacts.pin": mutation(
    (rec, p, known) => {
      const ids = Array.isArray(p.agentIds) ? p.agentIds : [p.agentId];
      return applyPin(rec, known ? cleanIds(ids).filter((id) => known.has(id)) : ids);
    },
    { validateIds: true },
  ),
  "agentContacts.unpin": mutation((rec, p) =>
    applyUnpin(rec, Array.isArray(p.agentIds) ? p.agentIds : [p.agentId]),
  ),
  "agentContacts.reorder": mutation((rec, p) => applyReorder(rec, p.agentIds)),
  "agentContacts.update": mutation((rec, p) => applyLabel(rec, p.agentId, p.label)),
  "agentContacts.read": mutation((rec, p) => applyRead(rec, p.agentId, p.at)),
};

export const AGENT_CONTACTS_READ_METHODS = ["agentContacts.list"] as const;
export const AGENT_CONTACTS_WRITE_METHODS = [
  "agentContacts.pin",
  "agentContacts.unpin",
  "agentContacts.reorder",
  "agentContacts.update",
  "agentContacts.read",
] as const;
