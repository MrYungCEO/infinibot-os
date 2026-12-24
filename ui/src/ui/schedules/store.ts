/**
 * Schedule chat cards + proposals, client side (server: src/schedules/chat-registry.ts).
 *
 * Same pattern as agent → user input (../user-input/store.ts): records are
 * (re)loaded with `schedule_chat.list` on every gateway hello and kept in sync
 * by `schedule_chat.requested` / `schedule_chat.resolved`, so a reload,
 * reconnect or gateway restart never loses a card or a pending proposal.
 * Changes are re-broadcast as the window event `infinibot:schedule-chat`
 * (detail = ScheduleChatState) for <ib-schedule-modal> and the chat cards.
 *
 * The modal edits a ScheduleForm (pure helpers below) and sends the resulting
 * ScheduleDraft with `schedule_chat.confirm`.
 */

import { relTime, type CadenceBucket, type ScheduleEntry } from "../controllers/schedules";

export type DraftCadence =
  | { kind: "cron"; expr: string; tz?: string }
  | { kind: "every"; everyMs: number }
  | { kind: "at"; atMs: number };

export type DraftTarget =
  | { kind: "prompt"; message: string; agentId?: string; model?: string; channel?: string; to?: string }
  | { kind: "workflow"; workflowId: string; workflowName?: string; agentId?: string; inputs?: string }
  | { kind: "reminder"; text: string };

export interface ScheduleDraft {
  name: string;
  cadence: DraftCadence;
  target: DraftTarget;
  enabled: boolean;
}

export interface ScheduleChatRecord {
  id: string;
  kind: "proposal" | "card";
  title: string;
  note: string;
  action?: "create" | "update" | "delete";
  draft?: ScheduleDraft;
  jobId?: string;
  entries?: ScheduleEntry[];
  ownerTz: string;
  requester: { agentId: string | null; sessionKey: string | null; label: string | null; channel: string | null };
  status: "pending" | "confirmed" | "cancelled" | "expired" | "failed" | "shown";
  createdAt: number;
  expiresAt: number;
  resolvedAt?: number;
  result?: { jobId?: string; edited?: boolean; reason?: string; error?: string };
}

export interface SchedulePreview {
  ok: boolean;
  error?: string;
  label: string;
  bucket: CadenceBucket;
  upcoming: number[];
  ownerTz: string;
}

export type ScheduleChatState = {
  /** Cards + proposals (pending and recently resolved), oldest first. */
  records: ScheduleChatRecord[];
  /** Proposal (or card) the modal shows; null = oldest pending, not dismissed. */
  focusId: string | null;
  dismissed: string[];
  busy: boolean;
  error: string | null;
  supported: boolean | null;
};

export const SCHEDULE_CHAT_EVENT = "infinibot:schedule-chat";
const REQUESTED = "schedule_chat.requested";
const RESOLVED = "schedule_chat.resolved";
const KEEP = 200;

type RequestClient = {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  supports?: (method: string) => boolean;
};

export function initialScheduleChatState(): ScheduleChatState {
  return { records: [], focusId: null, dismissed: [], busy: false, error: null, supported: null };
}

function isRecord(v: unknown): v is ScheduleChatRecord {
  if (!v || typeof v !== "object") return false;
  const r = v as Partial<ScheduleChatRecord>;
  return typeof r.id === "string" && (r.kind === "proposal" || r.kind === "card") && typeof r.title === "string";
}

export function parseRecord(payload: unknown): ScheduleChatRecord | null {
  const rec = payload && typeof payload === "object" ? ((payload as { record?: unknown }).record ?? payload) : null;
  return isRecord(rec) ? rec : null;
}

/** Insert / replace a record. Pure. */
export function applyRecord(state: ScheduleChatState, rec: ScheduleChatRecord): ScheduleChatState {
  const records = [...state.records.filter((r) => r.id !== rec.id), rec].sort((a, b) => a.createdAt - b.createdAt).slice(-KEEP);
  const gone = rec.status !== "pending";
  return {
    ...state,
    records,
    // A resolved proposal closes its modal; a card never opens one by itself.
    focusId: gone && state.focusId === rec.id && rec.kind === "proposal" ? null : state.focusId,
    dismissed: gone ? state.dismissed.filter((id) => id !== rec.id) : state.dismissed,
    error: gone && state.focusId === rec.id ? null : state.error,
  };
}

export function pendingProposals(state: ScheduleChatState, now = Date.now()): ScheduleChatRecord[] {
  return state.records.filter((r) => r.kind === "proposal" && r.status === "pending" && r.expiresAt > now);
}

/** What the modal should show (focused record, else the oldest undismissed pending proposal). Pure. */
export function activeRecord(state: ScheduleChatState, now = Date.now()): ScheduleChatRecord | null {
  if (state.focusId) {
    const hit = state.records.find((r) => r.id === state.focusId);
    if (hit) return hit;
  }
  return pendingProposals(state, now).find((r) => !state.dismissed.includes(r.id)) ?? null;
}

function splitKey(key: string): { agentId: string | null; rest: string } {
  const k = key.trim().toLowerCase();
  const m = /^agent:([^:]+):(.+)$/.exec(k);
  return m ? { agentId: m[1]!, rest: m[2]! } : { agentId: null, rest: k };
}

/** Alias-aware session match ("main" ≡ "agent:main:main"). Pure. */
export function sameChatSession(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const x = splitKey(a);
  const y = splitKey(b);
  if (x.rest !== y.rest) return false;
  return !x.agentId || !y.agentId || x.agentId === y.agentId;
}

/** Cards + proposals from this chat, newest last (inline cards). Pure. */
export function recordsForSession(state: ScheduleChatState, sessionKey: string | null | undefined, limit = 4): ScheduleChatRecord[] {
  if (!sessionKey) return [];
  const mine = state.records.filter((r) => sameChatSession(r.requester.sessionKey, sessionKey));
  // Pending proposals always stay visible; then the most recent others.
  const pending = mine.filter((r) => r.status === "pending");
  const rest = mine.filter((r) => r.status !== "pending").slice(-Math.max(0, limit - pending.length));
  return [...rest, ...pending].sort((a, b) => a.createdAt - b.createdAt);
}

// ── Cadence form (the modal's editor) ─────────────────────────────────────

export type FormMode = "daily" | "weekdays" | "weekly" | "monthly" | "interval" | "once" | "cron";

export interface ScheduleForm {
  mode: FormMode;
  /** "HH:MM" for daily / weekdays / weekly / monthly. */
  time: string;
  /** 0-6 (Sun-Sat) for weekly. */
  days: number[];
  /** Day of month 1-31 (monthly). */
  dom: number;
  /** Raw cron (mode "cron"). */
  expr: string;
  tz: string;
  everyMinutes: number;
  /** datetime-local value for "once". */
  atLocal: string;
}

export const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export const FORM_PRESETS: Array<{ id: string; label: string; form: Partial<ScheduleForm> }> = [
  { id: "daily-9", label: "Every day 9:00", form: { mode: "daily", time: "09:00" } },
  { id: "weekdays-9", label: "Weekdays 9:00", form: { mode: "weekdays", time: "09:00" } },
  { id: "mon-9", label: "Every Mon 9:00", form: { mode: "weekly", days: [1], time: "09:00" } },
  { id: "fri-17", label: "Every Fri 17:00", form: { mode: "weekly", days: [5], time: "17:00" } },
  { id: "monthly-1", label: "1st of month 9:00", form: { mode: "monthly", dom: 1, time: "09:00" } },
  { id: "hourly", label: "Every hour", form: { mode: "interval", everyMinutes: 60 } },
];

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function hm(time: string): { h: number; m: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 23 && min <= 59 ? { h, m: min } : null;
}

/** Draft cadence → editor form (picks the friendliest mode that fits). Pure. */
export function formFromCadence(c: DraftCadence | undefined, ownerTz: string, now = Date.now()): ScheduleForm {
  const base: ScheduleForm = {
    mode: "daily",
    time: "09:00",
    days: [1],
    dom: 1,
    expr: "0 9 * * *",
    tz: ownerTz,
    everyMinutes: 60,
    atLocal: toLocalInput(now + 3_600_000),
  };
  if (!c) return base;
  if (c.kind === "every") return { ...base, mode: "interval", everyMinutes: Math.max(1, Math.round(c.everyMs / 60_000)) };
  if (c.kind === "at") return { ...base, mode: "once", atLocal: toLocalInput(c.atMs) };
  const tz = c.tz || ownerTz;
  const parts = c.expr.trim().split(/\s+/);
  const out = { ...base, tz, expr: c.expr.trim(), mode: "cron" as FormMode };
  if (parts.length !== 5) return out;
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string];
  if (!/^\d+$/.test(min) || !/^\d+$/.test(hour) || mon !== "*") return out;
  const time = `${pad(Number(hour))}:${pad(Number(min))}`;
  if (dom === "*" && dow === "*") return { ...out, mode: "daily", time };
  if (dom === "*" && dow === "1-5") return { ...out, mode: "weekdays", time };
  if (dom === "*" && /^[0-6](,[0-6])*$/.test(dow)) return { ...out, mode: "weekly", time, days: dow.split(",").map(Number) };
  if (dow === "*" && /^\d+$/.test(dom)) return { ...out, mode: "monthly", time, dom: Number(dom) };
  return out;
}

/** Editor form → draft cadence, or an error message. Pure. */
export function cadenceFromForm(f: ScheduleForm): { cadence?: DraftCadence; error?: string } {
  const tz = f.tz.trim() || undefined;
  if (f.mode === "interval") {
    if (!Number.isFinite(f.everyMinutes) || f.everyMinutes < 1) return { error: "Interval must be at least 1 minute" };
    return { cadence: { kind: "every", everyMs: Math.round(f.everyMinutes) * 60_000 } };
  }
  if (f.mode === "once") {
    const at = Date.parse(f.atLocal);
    if (!Number.isFinite(at)) return { error: "Pick a date and time" };
    return { cadence: { kind: "at", atMs: at } };
  }
  if (f.mode === "cron") {
    const expr = f.expr.trim();
    if (expr.split(/\s+/).length !== 5) return { error: "Cron needs 5 fields: minute hour day month weekday" };
    return { cadence: { kind: "cron", expr, ...(tz ? { tz } : {}) } };
  }
  const t = hm(f.time);
  if (!t) return { error: "Pick a time (HH:MM)" };
  let expr: string;
  if (f.mode === "daily") expr = `${t.m} ${t.h} * * *`;
  else if (f.mode === "weekdays") expr = `${t.m} ${t.h} * * 1-5`;
  else if (f.mode === "weekly") {
    const days = [...new Set(f.days)].filter((d) => d >= 0 && d <= 6).sort((a, b) => a - b);
    if (!days.length) return { error: "Pick at least one day" };
    expr = `${t.m} ${t.h} * * ${days.join(",")}`;
  } else {
    const dom = Math.round(f.dom);
    if (!(dom >= 1 && dom <= 31)) return { error: "Day of month must be 1-31" };
    expr = `${t.m} ${t.h} ${dom} * *`;
  }
  return { cadence: { kind: "cron", expr, ...(tz ? { tz } : {}) } };
}

/** Is the draft (with the form's cadence) ready to confirm? Pure. */
export function draftIssue(d: ScheduleDraft | null): string | null {
  if (!d) return "Nothing to confirm";
  if (!d.name.trim()) return "Give it a name";
  const t = d.target;
  if (t.kind === "prompt" && !t.message.trim()) return "Say what the agent should do";
  if (t.kind === "workflow" && !t.workflowId.trim()) return "Pick a workflow";
  if (t.kind === "reminder" && !t.text.trim()) return "Write the reminder";
  return null;
}

// ── Module state ───────────────────────────────────────────────────────────

let current: ScheduleChatState = initialScheduleChatState();
let client: RequestClient | null = null;

function set(next: ScheduleChatState): ScheduleChatState {
  current = next;
  try {
    window.dispatchEvent(new CustomEvent(SCHEDULE_CHAT_EVENT, { detail: current }));
  } catch {
    /* non-browser test env */
  }
  return current;
}

export function getScheduleChatState(): ScheduleChatState {
  return current;
}

export function getScheduleChatClient(): RequestClient | null {
  return client;
}

/** ?schedule=<id> deep link (from a Telegram / Discord "review it" link). */
function focusFromUrl(): string | null {
  try {
    const id = new URL(window.location.href).searchParams.get("schedule");
    return id && /^sch_[a-z0-9_]+$/i.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Called on every gateway hello: remember the client and reload records. */
export function attachScheduleChatClient(next: RequestClient | null): void {
  client = next;
  if (!next) return;
  if (typeof next.supports === "function" && !next.supports("schedule_chat.list")) {
    set({ ...current, supported: false });
    return;
  }
  void loadScheduleChat();
}

export async function loadScheduleChat(): Promise<ScheduleChatState> {
  if (!client) return current;
  try {
    const res = await client.request<{ records?: unknown[] }>("schedule_chat.list", { status: "all", limit: KEEP });
    const records = (res?.records ?? []).filter(isRecord).sort((a, b) => a.createdAt - b.createdAt);
    const urlFocus = focusFromUrl();
    return set({
      ...current,
      supported: true,
      records,
      focusId: urlFocus && records.some((r) => r.id === urlFocus) ? urlFocus : current.focusId,
    });
  } catch {
    return set({ ...current, supported: false });
  }
}

/** WS events → store. Returns true when the event was ours. */
export function handleScheduleChatGatewayEvent(event: string, payload: unknown): boolean {
  if (event !== REQUESTED && event !== RESOLVED) return false;
  const rec = parseRecord(payload);
  if (rec) set(applyRecord(current, rec));
  return true;
}

export function focusScheduleRecord(id: string | null): void {
  set({ ...current, focusId: id, error: null, dismissed: id ? current.dismissed.filter((d) => d !== id) : current.dismissed });
}

/** "Later" / close: hide the modal; the inline card keeps it reachable. */
export function dismissScheduleRecord(id: string): void {
  set({ ...current, focusId: current.focusId === id ? null : current.focusId, dismissed: [...new Set([...current.dismissed, id])], error: null });
}

function friendly(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return msg.replace(/^Error:\s*/, "") || "Something went wrong.";
}

export async function confirmProposal(id: string, draft?: ScheduleDraft): Promise<boolean> {
  if (!client) {
    set({ ...current, error: "Not connected to InfiniBot." });
    return false;
  }
  set({ ...current, busy: true, error: null });
  try {
    const res = await client.request<{ ok?: boolean; error?: string; record?: unknown }>("schedule_chat.confirm", {
      id,
      ...(draft ? { draft } : {}),
    });
    if (res?.ok === false) {
      set({ ...current, busy: false, error: res.error || "Couldn't save the schedule." });
      return false;
    }
    const rec = parseRecord(res?.record);
    set({ ...(rec ? applyRecord(current, rec) : current), busy: false });
    return true;
  } catch (err) {
    set({ ...current, busy: false, error: friendly(err) });
    return false;
  }
}

export async function cancelProposal(id: string): Promise<boolean> {
  if (!client) return false;
  set({ ...current, busy: true, error: null });
  try {
    const rec = parseRecord(await client.request("schedule_chat.cancel", { id, reason: "declined by the user" }));
    set({ ...(rec ? applyRecord(current, rec) : current), busy: false });
    return Boolean(rec);
  } catch (err) {
    set({ ...current, busy: false, error: friendly(err) });
    return false;
  }
}

/** Live label + next runs for the modal (`schedules.preview`). */
export async function previewCadence(cadence: DraftCadence): Promise<SchedulePreview | null> {
  if (!client) return null;
  try {
    return await client.request<SchedulePreview>("schedules.preview", { cadence });
  } catch {
    return null;
  }
}

/** Saved workflows for the modal's target picker. */
export async function listWorkflowsForPicker(): Promise<Array<{ id: string; name: string }>> {
  if (!client) return [];
  try {
    const res = await client.request<{ workflows?: Array<{ id: string; name: string }> }>("workflows.list", {});
    return (res?.workflows ?? []).filter((w) => w && typeof w.id === "string").map((w) => ({ id: w.id, name: w.name || w.id }));
  } catch {
    return [];
  }
}

/** Open the modal on an existing cron schedule (Schedule page "Edit") as a local, UI-started proposal. */
export async function proposeEditFromPage(entryId: string, sessionKey?: string | null): Promise<string | null> {
  if (!client) return null;
  const ref = /^cron:(.+)$/.exec(entryId);
  if (!ref) return null;
  try {
    const rec = parseRecord(
      await client.request("schedule_chat.propose", {
        action: "update",
        jobId: ref[1],
        title: "Edit schedule",
        label: "You",
        ...(sessionKey ? { sessionKey } : {}),
      }),
    );
    if (!rec) return null;
    set({ ...applyRecord(current, rec), focusId: rec.id });
    return rec.id;
  } catch (err) {
    set({ ...current, error: friendly(err) });
    return null;
  }
}

/** "New schedule" from the page: an empty create proposal the person fills in. */
export async function proposeNewFromPage(seed?: Partial<ScheduleDraft>): Promise<string | null> {
  if (!client) return null;
  try {
    const rec = parseRecord(
      await client.request("schedule_chat.propose", {
        action: "create",
        title: "New schedule",
        label: "You",
        draft: {
          name: seed?.name ?? "New schedule",
          cadence: seed?.cadence ?? { kind: "cron", expr: "0 9 * * *" },
          target: seed?.target ?? { kind: "prompt", message: "Summarize what changed today" },
          enabled: true,
        },
      }),
    );
    if (!rec) return null;
    set({ ...applyRecord(current, rec), focusId: rec.id });
    return rec.id;
  } catch (err) {
    set({ ...current, error: friendly(err) });
    return null;
  }
}

// ── Live schedule state for the chat cards ────────────────────────────────
//
// A card's `entries` are a snapshot from when the card was posted (e.g. the
// moment a proposal was saved), so their nextRunAtMs goes stale ("Next 1d
// ago"). The cards render the live entry from `schedules.list` instead and
// fall back to the snapshot only until that has loaded.

export type LiveSchedules = { byId: Record<string, ScheduleEntry>; loadedAt: number; ok: boolean };
export const SCHEDULE_LIVE_EVENT = "infinibot:schedule-live";
let live: LiveSchedules = { byId: {}, loadedAt: 0, ok: false };
let liveInflight: Promise<LiveSchedules> | null = null;

export function getLiveSchedules(): LiveSchedules {
  return live;
}

/** Reload `schedules.list` unless the copy is younger than maxAgeMs (deduped across surfaces). */
export async function refreshLiveSchedules(maxAgeMs = 30_000): Promise<LiveSchedules> {
  if (!client) return live;
  if (live.ok && Date.now() - live.loadedAt < maxAgeMs) return live;
  if (liveInflight) return liveInflight;
  if (typeof client.supports === "function" && !client.supports("schedules.list")) return live;
  const c = client;
  liveInflight = (async () => {
    try {
      const res = await c.request<{ entries?: ScheduleEntry[] }>("schedules.list", {});
      const byId: Record<string, ScheduleEntry> = {};
      for (const e of Array.isArray(res?.entries) ? res.entries : []) if (e && typeof e.id === "string") byId[e.id] = e;
      live = { byId, loadedAt: Date.now(), ok: true };
    } catch {
      live = { ...live, ok: live.ok };
    } finally {
      liveInflight = null;
    }
    try {
      window.dispatchEvent(new CustomEvent(SCHEDULE_LIVE_EVENT, { detail: live }));
    } catch {
      /* non-browser test env */
    }
    return live;
  })();
  return liveInflight;
}

export type NextRunState = {
  /** The entry to show (live when known, else the card's snapshot). */
  entry: ScheduleEntry;
  /** "Next in 22h" / "Missed · due 5m ago" / "Paused" / "No longer scheduled" … */
  text: string;
  tone: "normal" | "warn" | "danger" | "dim";
  /** Live data confirmed the schedule is gone. */
  gone: boolean;
  /** The label comes from live data (false = card snapshot). */
  isLive: boolean;
};

const GRACE_MS = 2 * 60_000;

/**
 * What the card should say about the next run. Pure.
 * `postedAt` = when the card was posted / resolved: a schedule only counts as
 * gone when a list loaded AFTER that doesn't contain it.
 */
export function nextRunState(snapshot: ScheduleEntry, l: LiveSchedules, now = Date.now(), postedAt = 0): NextRunState {
  const hit = l.ok ? l.byId[snapshot.id] : undefined;
  const e = hit ?? snapshot;
  const isLive = Boolean(hit);
  if (l.ok && !hit && l.loadedAt > postedAt) return { entry: snapshot, text: "No longer scheduled", tone: "dim", gone: true, isLive: true };
  if (!e.enabled) return { entry: e, text: "Paused", tone: "dim", gone: false, isLive };
  if (e.lastStatus === "running") return { entry: e, text: "Running now", tone: "normal", gone: false, isLive };
  const next = e.nextRunAtMs;
  if (next && next >= now) return { entry: e, text: `Next ${relTime(next, now)}`, tone: "normal", gone: false, isLive };
  if (next && now - next <= GRACE_MS) return { entry: e, text: "Due now", tone: "normal", gone: false, isLive };
  if (next && isLive) {
    // The scheduler itself still has a past next-run: it did not fire.
    return { entry: e, text: `Missed · due ${relTime(next, now)}`, tone: "danger", gone: false, isLive };
  }
  // Snapshot only (live not loaded yet): use the snapshot's next future fire.
  const future = (e.upcoming ?? []).find((t) => t >= now);
  if (future) return { entry: e, text: `Next ${relTime(future, now)}`, tone: "normal", gone: false, isLive };
  return { entry: e, text: "Next —", tone: "dim", gone: false, isLive };
}

/** Test hook. */
export function _setLiveSchedules(next: LiveSchedules): void {
  live = next;
}

/** Test hook. */
export function _resetScheduleChatStore(next?: Partial<ScheduleChatState>, c?: RequestClient | null): void {
  current = { ...initialScheduleChatState(), ...(next ?? {}) };
  client = c ?? null;
}
