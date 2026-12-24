/**
 * Setup offer cards, client side (server: src/setup-offers/registry.ts).
 *
 * Same pattern as the schedule chat cards (../schedules/store.ts): records are
 * (re)loaded with `setup_offer.list` on every gateway hello and kept in sync by
 * `setup_offer.requested` / `.updated` / `.resolved`, so a reload, reconnect or
 * gateway restart never loses a card. Changes are re-broadcast as the window
 * event `infinibot:setup-offers` (detail = SetupOfferState) for the inline
 * cards (<ib-setup-offer-cards>) and the full setup modal
 * (<ib-setup-offer-modal>).
 *
 * `runOffer` is the card's one click. It only uses RPCs that already exist:
 *   plugin "enable"   plugins.setEnabled → setup_offer.complete (verified)
 *   skill  "enable"   skills.update {enabled:true} → setup_offer.complete
 *   "secret"          setup_offer.secret → the request_secret modal opens
 *   "browser"         opens the modal with the extension setup (auto-pairs)
 *   "signin"          setup_offer.signin.open (their Chrome) / window.open
 *   "connect"/"install"/"buy"  opens the modal / the page that owns it
 *
 * Local cards (no server record: the first-chat welcome before any session
 * exists) use ids starting with "local:" and the same renderer.
 */

export type SetupOfferKind = "connection" | "plugin" | "skill" | "browser" | "signin";
export type SetupOfferAction = "connect" | "secret" | "enable" | "install" | "buy" | "browser" | "signin";

export interface SetupOfferTarget {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  action: SetupOfferAction;
  route?: string;
  url?: string;
  secret?: { name: string; envVar?: string; hint?: string; helpUrl?: string };
  badge?: string;
  note?: string;
}

export interface SetupOfferRecord {
  id: string;
  kind: SetupOfferKind;
  title: string;
  reason: string;
  assistantName: string;
  target: SetupOfferTarget;
  requester: { agentId: string | null; sessionKey: string | null; label: string | null; channel: string | null };
  status: "pending" | "done" | "declined" | "expired";
  createdAt: number;
  expiresAt: number;
  opened?: { ok: boolean; at: number; error?: string };
  secretRequestId?: string;
  resolvedAt?: number;
  result?: { outcome: string; detail?: string; envVar?: string };
  reopenedAt?: number;
}

export type SetupOfferState = {
  records: SetupOfferRecord[];
  /** Card whose full setup modal is open. */
  focusId: string | null;
  /** Card id → in-flight step label ("Turning it on…"). */
  busy: Record<string, string>;
  /** Card id → last error / hint. */
  errors: Record<string, string>;
  supported: boolean | null;
};

export const SETUP_OFFER_EVENT = "infinibot:setup-offers";
const EVENTS = new Set(["setup_offer.requested", "setup_offer.updated", "setup_offer.resolved"]);
const KEEP = 200;

type RequestClient = {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  supports?: (method: string) => boolean;
};

export function initialSetupOfferState(): SetupOfferState {
  return { records: [], focusId: null, busy: {}, errors: {}, supported: null };
}

function isRecord(v: unknown): v is SetupOfferRecord {
  if (!v || typeof v !== "object") return false;
  const r = v as Partial<SetupOfferRecord>;
  return typeof r.id === "string" && typeof r.title === "string" && !!r.target && typeof r.kind === "string";
}

export function parseOffer(payload: unknown): SetupOfferRecord | null {
  const rec = payload && typeof payload === "object" ? ((payload as { record?: unknown }).record ?? payload) : null;
  return isRecord(rec) ? rec : null;
}

/** Insert / replace a record. Pure. */
export function applyOffer(state: SetupOfferState, rec: SetupOfferRecord): SetupOfferState {
  const records = [...state.records.filter((r) => r.id !== rec.id), rec].sort((a, b) => a.createdAt - b.createdAt).slice(-KEEP);
  const gone = rec.status !== "pending";
  const errors = { ...state.errors };
  const busy = { ...state.busy };
  if (gone) {
    delete errors[rec.id];
    delete busy[rec.id];
  }
  // A finished browser / connection setup closes its modal by itself — except
  // a channel flow (Discord, Telegram…), which stays open on its live
  // "Connected ✓" step so the person sees it worked (Close / Manage from there).
  const keepOpen = rec.status === "done" && channelOfOffer(rec) !== null;
  return { ...state, records, errors, busy, focusId: gone && state.focusId === rec.id && !keepOpen ? null : state.focusId };
}

function splitKey(key: string): { agentId: string | null; rest: string } {
  const k = key.trim().toLowerCase();
  const m = /^agent:([^:]+):(.+)$/.exec(k);
  return m ? { agentId: m[1]!, rest: m[2]! } : { agentId: null, rest: k };
}

/** Alias-aware session match ("main" ≡ "agent:main:main"). Pure. */
export function sameOfferSession(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const x = splitKey(a);
  const y = splitKey(b);
  if (x.rest !== y.rest) return false;
  return !x.agentId || !y.agentId || x.agentId === y.agentId;
}

/** Cards for this chat: every pending one + the most recent finished ones. Pure. */
export function offersForSession(state: SetupOfferState, sessionKey: string | null | undefined, limit = 4): SetupOfferRecord[] {
  if (!sessionKey) return [];
  const mine = state.records.filter((r) => sameOfferSession(r.requester.sessionKey, sessionKey));
  const pending = mine.filter((r) => r.status === "pending");
  const rest = mine.filter((r) => r.status !== "pending").slice(-Math.max(0, limit - pending.length));
  return [...rest, ...pending].sort((a, b) => a.createdAt - b.createdAt);
}

/** The primary button's label. Pure. */
export function primaryLabel(rec: SetupOfferRecord): string {
  switch (rec.target.action) {
    case "enable":
      return "Add";
    case "install":
      return "Install";
    case "buy":
      return "See plans";
    case "browser":
      return "Set up Chrome control";
    case "signin":
      return rec.opened?.ok ? "Open it again" : "Open sign-in page";
    default:
      return "Connect";
  }
}

/**
 * The card's state machine (pure). Every state keeps a way forward:
 *   pending          primary = primaryLabel ("Connect"…), "Not now" link
 *   pending + error  primary = "Try again", the error under it
 *   declined         primary = primaryLabel, muted tag "Skipped"
 *   expired          primary = primaryLabel, muted tag "Expired, tap to set up"
 *   done             green "Connected ✓" tag + "Manage" link
 * The tag is never a button and never sits where the primary button goes.
 */
export type OfferCardView = {
  /** Primary button label; null = no primary (done). */
  primary: string | null;
  /** What the primary does: run the setup, or reopen a finished card first. */
  primaryAction: "run" | "reopen" | null;
  /** Muted status tag (not a button). */
  tag: { text: string; tone: "ok" | "muted" | "warn" } | null;
  /** Secondary text link. */
  link: { text: string; action: "decline" | "manage" } | null;
};

export function offerCardView(rec: SetupOfferRecord, error?: string | null): OfferCardView {
  switch (rec.status) {
    case "pending":
      return {
        primary: error ? "Try again" : primaryLabel(rec),
        primaryAction: "run",
        tag: null,
        link: { text: rec.kind === "signin" ? "Cancel" : "Not now", action: "decline" },
      };
    case "declined":
      return { primary: primaryLabel(rec), primaryAction: "reopen", tag: { text: "Skipped", tone: "muted" }, link: null };
    case "expired":
      return {
        primary: primaryLabel(rec),
        primaryAction: "reopen",
        tag: { text: "Expired, tap to set up", tone: "warn" },
        link: null,
      };
    default:
      return { primary: null, primaryAction: null, tag: { text: doneLabel(rec), tone: "ok" }, link: { text: "Manage", action: "manage" } };
  }
}

/** "Connected", "Added"… for a finished card. Pure. */
export function doneLabel(rec: SetupOfferRecord): string {
  if (rec.status === "declined") return "Skipped";
  if (rec.status === "expired") return "Expired, tap to set up";
  switch (rec.result?.outcome) {
    case "enabled":
      return rec.kind === "skill" ? "Skill on" : "Added";
    case "installed":
      return "Installed";
    case "signed_in":
      return "Signed in";
    case "stored":
      return "Key saved";
    default:
      return "Connected";
  }
}

/** Small print under the card (reference: "always asks before making changes"). Pure. */
export function smallPrint(rec: SetupOfferRecord): string {
  const n = rec.assistantName || "InfiniBot";
  if (rec.target.note) return rec.target.note;
  if (rec.kind === "browser") return `${n} checks with you before submitting, buying or sending. Pause or remove it any time.`;
  if (rec.kind === "signin") return "You type your password yourself — it never goes through the chat. You stay signed in.";
  if (rec.target.action === "secret") return `Stored encrypted on this computer. ${n} never sees it. Remove it any time.`;
  return `${n} always asks before making changes. Disconnect any time.`;
}

// ── Module state ───────────────────────────────────────────────────────────

let current: SetupOfferState = initialSetupOfferState();
let client: RequestClient | null = null;

function set(next: SetupOfferState): SetupOfferState {
  current = next;
  try {
    window.dispatchEvent(new CustomEvent(SETUP_OFFER_EVENT, { detail: current }));
  } catch {
    /* non-browser test env */
  }
  return current;
}

export function getSetupOfferState(): SetupOfferState {
  return current;
}

function offerFromUrl(): string | null {
  try {
    const id = new URL(window.location.href).searchParams.get("offer");
    return id && /^so_[a-z0-9_]+$/i.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Called on every gateway hello. */
export function attachSetupOfferClient(next: RequestClient | null): void {
  client = next;
  if (!next) return;
  if (typeof next.supports === "function" && !next.supports("setup_offer.list")) {
    set({ ...current, supported: false });
    return;
  }
  void loadSetupOffers();
}

export async function loadSetupOffers(): Promise<SetupOfferState> {
  if (!client) return current;
  try {
    const res = await client.request<{ records?: unknown[] }>("setup_offer.list", { status: "all", limit: KEEP });
    const server = (res?.records ?? []).filter(isRecord);
    const local = current.records.filter((r) => r.id.startsWith("local:"));
    const urlFocus = offerFromUrl();
    // Reload / reconnect / session switch: reopen the setup modal where it was
    // (the flow inside resumes at its saved step).
    const saved = rememberedFocus();
    const resume = saved && server.some((r) => r.id === saved && r.status === "pending") ? saved : null;
    return set({
      ...current,
      supported: true,
      records: [...server, ...local].sort((a, b) => a.createdAt - b.createdAt),
      focusId: urlFocus && server.some((r) => r.id === urlFocus) ? urlFocus : (current.focusId ?? resume),
    });
  } catch {
    return set({ ...current, supported: false });
  }
}

/** WS events → store. Returns true when the event was ours. */
export function handleSetupOfferGatewayEvent(event: string, payload: unknown): boolean {
  if (!EVENTS.has(event)) return false;
  const rec = parseOffer(payload);
  if (rec) set(applyOffer(current, rec));
  return true;
}

const FOCUS_KEY = "ib:setup-offer:focus";

function rememberFocus(id: string | null): void {
  try {
    if (id && !id.startsWith("local:")) localStorage.setItem(FOCUS_KEY, JSON.stringify({ id, at: Date.now() }));
    else localStorage.removeItem(FOCUS_KEY);
  } catch {
    /* storage blocked */
  }
}

/** The setup modal that was open before a reload / session switch (≤ 6 h old). */
export function rememberedFocus(): string | null {
  try {
    const raw = localStorage.getItem(FOCUS_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { id?: string; at?: number };
    return v.id && typeof v.at === "number" && Date.now() - v.at < 6 * 3600_000 ? v.id : null;
  } catch {
    return null;
  }
}

export function focusOffer(id: string | null): void {
  rememberFocus(id);
  set({ ...current, focusId: id });
}

function setBusy(id: string, label: string | null): void {
  const busy = { ...current.busy };
  if (label) busy[id] = label;
  else delete busy[id];
  set({ ...current, busy });
}

function setError(id: string, msg: string | null): void {
  const errors = { ...current.errors };
  if (msg) errors[id] = msg;
  else delete errors[id];
  set({ ...current, errors });
}

function friendly(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return msg.replace(/^Error:\s*/, "").slice(0, 240) || "Something went wrong.";
}

function find(id: string): SetupOfferRecord | undefined {
  return current.records.find((r) => r.id === id);
}

/** Resolve a local (first-chat) card without the server. */
function finishLocal(id: string, status: SetupOfferRecord["status"], outcome?: string): void {
  const rec = find(id);
  if (!rec) return;
  set(applyOffer(current, { ...rec, status, resolvedAt: Date.now(), ...(outcome ? { result: { outcome } } : {}) }));
}

/** Add a local card (first-chat welcome: no session yet). */
export function addLocalOffer(rec: Omit<SetupOfferRecord, "status" | "createdAt" | "expiresAt" | "requester"> & { sessionKey?: string }): void {
  if (find(rec.id)) return;
  const now = Date.now();
  set(
    applyOffer(current, {
      ...rec,
      requester: { agentId: null, sessionKey: rec.sessionKey ?? "local:first-chat", label: "You", channel: "webchat" },
      status: "pending",
      createdAt: now,
      expiresAt: now + 24 * 3600_000,
    }),
  );
}

/** Check-and-complete: the server re-checks the live state; "not yet" comes back as a hint. */
export async function completeOffer(id: string, outcome?: string): Promise<boolean> {
  const rec = find(id);
  if (!rec) return false;
  if (id.startsWith("local:")) {
    finishLocal(id, "done", outcome ?? (rec.kind === "signin" ? "signed_in" : "connected"));
    return true;
  }
  if (!client) {
    setError(id, "Not connected to InfiniBot.");
    return false;
  }
  setBusy(id, "Checking…");
  try {
    const res = await client.request<{ ok?: boolean; error?: string; record?: unknown }>("setup_offer.complete", {
      id,
      ...(outcome ? { outcome } : {}),
    });
    const r = parseOffer(res?.record);
    if (r) set(applyOffer(current, r));
    setBusy(id, null);
    if (res?.ok === false) {
      setError(id, res.error ?? "Not finished yet.");
      return false;
    }
    setError(id, null);
    return true;
  } catch (err) {
    setBusy(id, null);
    setError(id, friendly(err));
    return false;
  }
}

export async function declineOffer(id: string): Promise<void> {
  if (id.startsWith("local:")) {
    finishLocal(id, "declined");
    return;
  }
  if (!client) return;
  try {
    const r = parseOffer(await client.request("setup_offer.cancel", { id, reason: "not now" }));
    if (r) set(applyOffer(current, r));
  } catch (err) {
    setError(id, friendly(err));
  }
}

export function navigateApp(route: string): void {
  try {
    window.history.pushState({}, "", route);
    window.dispatchEvent(new PopStateEvent("popstate"));
  } catch {
    /* no window */
  }
}

/** Arm one-click Chrome pairing (the next extension that loads pairs itself). */
export async function armBrowserAutoPair(): Promise<{ code?: string; armed: boolean }> {
  if (!client) return { armed: false };
  try {
    const r = await client.request<{ code?: string; auto?: { armed?: boolean } }>("browser.extension.pairing.create", {
      name: "My Chrome",
      auto: true,
    });
    return { code: r?.code, armed: r?.auto?.armed === true };
  } catch {
    return { armed: false };
  }
}

/** Does the connected gateway know this method? (Unknown when the client can't say.) */
export function gatewaySupports(method: string): boolean {
  if (!client) return false;
  return typeof client.supports === "function" ? client.supports(method) : true;
}

export function getSetupOfferClient(): RequestClient | null {
  return client;
}

/**
 * A declined / expired card comes back to "pending" (server-side, so the
 * agent hears when it completes). Idempotent: pending cards pass through.
 */
export async function reopenOffer(id: string): Promise<SetupOfferRecord | null> {
  const rec = find(id);
  if (!rec) return null;
  if (rec.status === "pending") return rec;
  if (rec.status === "done") return null;
  if (id.startsWith("local:")) {
    const next = { ...rec, status: "pending" as const, reopenedAt: Date.now(), expiresAt: Date.now() + 24 * 3600_000 };
    delete (next as Partial<SetupOfferRecord>).result;
    delete (next as Partial<SetupOfferRecord>).resolvedAt;
    set(applyOffer(current, next));
    return next;
  }
  if (!client) {
    setError(id, "Not connected to InfiniBot.");
    return null;
  }
  if (!gatewaySupports("setup_offer.reopen")) {
    // Older gateway (cloud tenant mid-rollout, desktop not updated yet): the
    // setup still runs from the modal; the card just can't turn green itself.
    focusOffer(id);
    return null;
  }
  try {
    const r = parseOffer(await client.request("setup_offer.reopen", { id }));
    if (r) set(applyOffer(current, r));
    return r;
  } catch (err) {
    setError(id, friendly(err));
    return null;
  }
}

/** Is this offer one of the messaging channels with a full in-modal flow? Pure. */
export function channelOfOffer(rec: Pick<SetupOfferRecord, "kind" | "target">): string | null {
  if (rec.kind !== "connection") return null;
  const m = /^\/channels\?add=([a-z0-9-]+)/i.exec(rec.target.route ?? "");
  return m ? m[1]!.toLowerCase() : null;
}

/** "Manage" on a finished card: the same modal, in manage mode. */
export function manageOffer(id: string): void {
  focusOffer(id);
}

const running = new Set<string>();

/** The card's one click. Safe to press twice: a run already in flight is ignored. */
export async function runOffer(id: string): Promise<void> {
  if (running.has(id)) return;
  running.add(id);
  try {
    await runOfferOnce(id);
  } finally {
    running.delete(id);
  }
}

async function runOfferOnce(id: string): Promise<void> {
  let rec = find(id);
  if (!rec) return;
  if (rec.status === "done") {
    manageOffer(id);
    return;
  }
  if (rec.status !== "pending") {
    const reopened = await reopenOffer(id);
    if (!reopened || reopened.status !== "pending") return;
    rec = reopened;
  }
  setError(id, null);
  const t = rec.target;
  switch (t.action) {
    case "browser":
    case "connect":
      focusOffer(id);
      return;
    case "install":
    case "buy":
      if (t.route) navigateApp(t.route);
      setError(id, `Finish it on the ${rec.kind === "skill" ? "Skills" : "Plugins"} page, then press Check again.`);
      return;
    case "signin": {
      if (!t.url) return;
      if (id.startsWith("local:") || !client) {
        window.open(t.url, "_blank", "noopener");
        return;
      }
      setBusy(id, "Opening in your Chrome…");
      try {
        const r = await client.request<{ ok?: boolean; error?: string }>("setup_offer.signin.open", { id });
        if (!r?.ok) window.open(t.url, "_blank", "noopener");
      } catch {
        window.open(t.url, "_blank", "noopener");
      } finally {
        setBusy(id, null);
      }
      return;
    }
    case "secret": {
      if (!client) return;
      setBusy(id, "Opening the secure form…");
      try {
        await client.request("setup_offer.secret", { id });
      } catch (err) {
        setError(id, friendly(err));
      } finally {
        setBusy(id, null);
      }
      return;
    }
    case "enable": {
      if (!client) return;
      setBusy(id, rec.kind === "plugin" ? "Turning it on…" : "Adding…");
      try {
        if (rec.kind === "plugin") await client.request("plugins.setEnabled", { id: t.id, enabled: true });
        else await client.request("skills.update", { skillKey: t.id, enabled: true });
      } catch (err) {
        setBusy(id, null);
        setError(id, friendly(err));
        return;
      }
      setBusy(id, null);
      await completeOffer(id, "enabled");
      return;
    }
  }
}

/** Test hook. */
export function _resetSetupOfferStore(next?: Partial<SetupOfferState>, c?: RequestClient | null): void {
  current = { ...initialSetupOfferState(), ...(next ?? {}) };
  client = c ?? null;
  running.clear();
}
