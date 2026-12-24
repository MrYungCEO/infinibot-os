/**
 * Wall-screen data sources: which gateway RPCs feed each screen, and pure
 * adapters (real RPC shape → PanelModel). Never invents numbers: a source that
 * doesn't answer becomes a "not connected" row / panel with a connect action.
 *
 * Every RPC here is read-only and one the app's own pages already call:
 *   ceo-kpis          hub.funnel.today · approvals.list · daily_review.get
 *   creative-pipeline content-studio.board.get
 *   eng-runs          subagents.list · daily_review.get
 *   eng-kanban        kanban.tasks.list · git.log
 *   audit-verdicts    verification.list
 *   sales-pipeline    comms.threads.list · leads.stats
 *   finance           hub.funnel.today · business.income.stats · credits.summary
 *   research-reports  reports.list · ideas.list
 *   product-health    projects.summaries · issues.list
 *   lobby-health      health · localRuntimes.status · federation.status · sessions.list
 *   trading-summary   infinitrade.accounts
 */
import type { IconName } from "../../../icons";
import type { PanelKpi, PanelModel, PanelRow, PanelSegment, Tone, WallScreenSourceId } from "./types";

export type Rpc = (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

export interface SourceDef {
  id: WallScreenSourceId;
  title: string;
  /** Short label for pickers. */
  label: string;
  icon: IconName;
  /** Full page embedded in the control modal (app route, base-path relative). */
  page: { path: string; label: string };
  /** Where "Connect" goes when the source isn't available. */
  connect: { path: string; label: string };
  /** Poll interval (ms) while the screen is visible. */
  intervalMs: number;
  /** RPC calls (method, params, timeout). */
  calls: Array<{ key: string; method: string; params?: Record<string, unknown>; timeoutMs?: number }>;
  adapt: (r: Results, now: number) => PanelModel;
}

/** RPC outcomes keyed by call key. */
export type Results = Record<string, { ok: true; data: unknown } | { ok: false; error: string }>;

// ── helpers ────────────────────────────────────────────────────────────────

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
const arr = <T = Rec>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);

export function fmtInt(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (Math.abs(n) >= 10_000) return `${(n / 1e3).toFixed(1)}k`;
  return Math.round(n).toLocaleString("en-US");
}

export function fmtMoney(n: number | null | undefined, cents = false): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const v = cents ? n / 100 : n;
  if (Math.abs(v) >= 100_000) return `$${(v / 1000).toFixed(1)}k`;
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

export function fmtPct(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${(n * 100).toFixed(digits)}%`;
}

export function ago(ts: number | null | undefined, now = Date.now()): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

function get(r: Results, key: string): unknown {
  const x = r[key];
  return x && x.ok ? x.data : undefined;
}

function sourceList(r: Results, def: SourceDef): PanelModel["sources"] {
  return def.calls.map((c) => {
    const x = r[c.key];
    return x?.ok ? { name: c.method, ok: true } : { name: c.method, ok: false, note: x && !x.ok ? x.error : "no answer" };
  });
}

/** Unknown-method / unreachable → "not connected" wording. */
export function isNotConnected(error: string): boolean {
  return /unknown method|not (?:found|enabled|installed|configured|connected)|disabled|no businessId|could not load|cannot find module|plugin/i.test(error);
}

function base(def: SourceDef, r: Results, now: number): PanelModel {
  return { source: def.id, title: def.title, state: "live", kpis: [], rows: [], sources: sourceList(r, def), updatedAt: now };
}

/** All calls failed → not-connected (or error) panel with the reason. */
function failed(def: SourceDef, r: Results, now: number, keys = def.calls.map((c) => c.key)): PanelModel | null {
  const outs = keys.map((k) => r[k]);
  if (outs.some((o) => o?.ok)) return null;
  const errs = outs.map((o) => (o && !o.ok ? o.error : "no answer"));
  const nc = errs.every((e) => isNotConnected(e) || e === "no answer");
  return { ...base(def, r, now), state: nc ? "not-connected" : "error", message: nc ? `${def.label} is not connected` : errs[0] || "Couldn't load" };
}

function missing(label: string): PanelRow {
  return { label, value: "not connected", tone: "muted" };
}

// ── adapters ──────────────────────────────────────────────────────────────

export function adaptCeo(def: SourceDef, r: Results, now: number): PanelModel {
  const f = failed(def, r, now);
  if (f) return f;
  const m = base(def, r, now);
  const funnel = rec(get(r, "funnel"));
  const view = rec(funnel.view);
  const kpis = rec(view.kpis);
  const head = rec(view.headline);
  const approvals = rec(get(r, "approvals"));
  const daily = rec(get(r, "daily"));
  const totals = rec(daily.totals);
  m.subtitle = str(funnel.day) ? `Today · ${str(funnel.day)}` : "Today";
  if (get(r, "funnel") !== undefined) {
    m.kpis.push(
      { label: "Revenue today", value: fmtMoney(num(kpis.revenueCents), true), tone: "gold" },
      { label: "Paid", value: fmtInt(num(head.paid) ?? num(kpis.newPaid)), sub: `${fmtInt(num(head.checkout))} checkouts`, tone: "good" },
      { label: "Visits", value: fmtInt(num(head.visits)), sub: `${fmtPct(num(head.visitToCheckout))} to checkout`, tone: "info" },
    );
    const stages = arr(view.stages);
    if (stages.length) {
      m.segmentsTitle = "Funnel today";
      m.segments = stages.filter((s) => num(s.value) != null).map((s) => ({ label: str(s.label), value: num(s.value) ?? 0, tone: s.id === "paid" ? "good" : s.id === "checkout" ? "gold" : "info" }));
    }
    const series = rec(funnel.series);
    const rev = arr<number | null>(series.revenueCents).map((v) => (typeof v === "number" ? v / 100 : 0));
    if (rev.length > 1) m.series = { label: "Revenue · 30 days", values: rev, kind: "bars", tone: "gold", labels: arr<string>(series.days) };
  } else {
    m.kpis.push({ label: "Revenue today", value: "not connected", tone: "muted" });
  }
  const pending = num(approvals.pendingCount) ?? arr(approvals.approvals).length;
  m.kpis.push({ label: "Approvals waiting", value: get(r, "approvals") !== undefined ? fmtInt(pending) : "—", tone: pending ? "warn" : "muted" });
  // Today's priorities = what needs the owner (daily review), then approvals.
  m.rowsTitle = "Needs you today";
  for (const a of arr(approvals.approvals).slice(0, 3)) {
    m.rows.push({ label: str(a.title ?? a.summary ?? a.kind, "Approval"), meta: "approval", value: "approve", tone: "warn" });
  }
  for (const n of arr(daily.needsYou).slice(0, 6 - m.rows.length)) {
    m.rows.push({ label: str(n.title, "Run"), meta: str(n.project), value: str(n.reason).slice(0, 18) || "review", tone: "warn" });
  }
  if (get(r, "daily") !== undefined && num(totals.needsYou) != null) {
    m.kpis.push({ label: "Needs you", value: fmtInt(num(totals.needsYou)), sub: `${fmtInt(num(totals.verified))} verified today`, tone: "warn" });
  }
  if (!m.rows.length) m.rows.push(get(r, "daily") === undefined ? missing("Daily review") : { label: "Nothing waiting on you", tone: "good" });
  return m;
}

export function adaptCreative(def: SourceDef, r: Results, now: number): PanelModel {
  const f = failed(def, r, now);
  if (f) return f;
  const m = base(def, r, now);
  const board = rec(get(r, "board"));
  const stages = arr(board.stages).sort((a, b) => (num(a.position) ?? 0) - (num(b.position) ?? 0));
  const items = arr(board.items);
  const per = new Map<string, number>();
  for (const it of items) per.set(str(it.stageId), (per.get(str(it.stageId)) ?? 0) + 1);
  m.subtitle = "Content Studio pipeline";
  m.segmentsTitle = "Pipeline";
  m.segments = stages.map((s, i) => ({ label: str(s.name), value: per.get(str(s.id)) ?? 0, tone: s.isDone ? "good" : i === stages.length - 2 ? "gold" : "info" }));
  const doneIds = new Set(stages.filter((s) => s.isDone).map((s) => str(s.id)));
  const schedId = stages.find((s) => /schedul/i.test(str(s.name)))?.id;
  const published = items.filter((i) => doneIds.has(str(i.stageId)));
  const day = 86_400_000;
  m.kpis.push(
    { label: "In pipeline", value: fmtInt(items.length - published.length), tone: "info" },
    { label: "Scheduled", value: fmtInt(schedId ? (per.get(str(schedId)) ?? 0) : 0), tone: "gold" },
    { label: "Published 7d", value: fmtInt(published.filter((i) => (num(i.stageEnteredAt) ?? 0) > now - 7 * day).length), tone: "good" },
  );
  // Posting calendar: next due items.
  const due = items.filter((i) => num(i.dueAt) && !doneIds.has(str(i.stageId))).sort((a, b) => (num(a.dueAt) ?? 0) - (num(b.dueAt) ?? 0));
  m.rowsTitle = due.length ? "Posting calendar" : "Latest";
  const list = due.length ? due : [...items].sort((a, b) => (num(b.updatedAt) ?? 0) - (num(a.updatedAt) ?? 0));
  const stageName = new Map(stages.map((s) => [str(s.id), str(s.name)]));
  for (const it of list.slice(0, 6)) {
    const d = num(it.dueAt);
    m.rows.push({
      label: str(it.title, "Untitled"),
      meta: [stageName.get(str(it.stageId)), str(it.platform)].filter(Boolean).join(" · "),
      value: d ? new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : ago(num(it.updatedAt), now),
      tone: d && d < now ? "bad" : "muted",
    });
  }
  // Weekly throughput (items entering a done stage per day, 14 days).
  const days = 14;
  const vals = new Array(days).fill(0);
  for (const p of published) {
    const t = num(p.stageEnteredAt);
    if (!t) continue;
    const idx = days - 1 - Math.floor((now - t) / day);
    if (idx >= 0 && idx < days) vals[idx]++;
  }
  m.series = { label: "Published · 14 days", values: vals, kind: "bars", tone: "good" };
  if (!items.length) m.rows.push({ label: "No content items yet", meta: "add ideas in Content Studio", tone: "muted" });
  return m;
}

const RUN_TONE: Record<string, Tone> = { running: "good", starting: "info", finishing: "gold", stalled: "warn", blocked: "warn", needs_input: "warn", failed: "bad", error: "bad" };

export function adaptEngRuns(def: SourceDef, r: Results, now: number): PanelModel {
  const f = failed(def, r, now, ["runs"]);
  if (f) return f;
  const m = base(def, r, now);
  const runs = arr(rec(get(r, "runs")).subagents);
  const daily = rec(get(r, "daily"));
  const totals = rec(daily.totals);
  const by = new Map<string, number>();
  for (const x of runs) by.set(str(x.status, "unknown"), (by.get(str(x.status, "unknown")) ?? 0) + 1);
  m.subtitle = "Coder runs · live";
  m.kpis.push(
    { label: "Live runs", value: fmtInt(runs.length), tone: "good" },
    { label: "Running", value: fmtInt(by.get("running") ?? 0), sub: `${fmtInt((by.get("starting") ?? 0) + (by.get("finishing") ?? 0))} starting/finishing`, tone: "info" },
  );
  if (get(r, "daily") !== undefined) {
    m.kpis.push(
      { label: "Commits today", value: fmtInt(num(totals.commits)), sub: `${fmtInt(num(totals.deploys))} deploys`, tone: "gold" },
      { label: "Verified today", value: fmtInt(num(totals.verified)), sub: `${fmtInt(num(totals.failed))} failed`, tone: "good" },
    );
    const hours = arr(daily.hours);
    if (hours.length) m.series = { label: "Agent minutes by hour", values: hours.map((h) => num(h.agentMinutes) ?? 0), kind: "bars", tone: "info" };
  }
  m.segmentsTitle = "Statuses";
  m.segments = [...by].map(([label, value]) => ({ label, value, tone: RUN_TONE[label] ?? "muted" }));
  m.rowsTitle = "Live runs";
  for (const x of [...runs].sort((a, b) => (num(b.lastUpdateAt) ?? 0) - (num(a.lastUpdateAt) ?? 0)).slice(0, 7)) {
    const p = num(x.progress);
    m.rows.push({
      label: str(x.label ?? x.task, str(x.runId)),
      meta: [str(x.coderBackend), str(rec(x.lastActivity).label)].filter(Boolean).join(" · ").slice(0, 60),
      value: str(x.status),
      tone: RUN_TONE[str(x.status)] ?? "muted",
      progress: p != null ? Math.max(0, Math.min(1, p > 1 ? p / 100 : p)) : undefined,
    });
  }
  if (!runs.length) m.rows.push({ label: "No coder runs right now", tone: "muted" });
  return m;
}

const KANBAN_ORDER = ["backlog", "todo", "in_progress", "review", "done"];
const KANBAN_LABEL: Record<string, string> = { backlog: "Backlog", todo: "To do", in_progress: "In progress", review: "Review", done: "Done" };

export function adaptKanban(def: SourceDef, r: Results, now: number): PanelModel {
  const f = failed(def, r, now, ["tasks"]);
  if (f) return f;
  const m = base(def, r, now);
  const raw = get(r, "tasks");
  const tasks = arr(Array.isArray(raw) ? raw : rec(raw).tasks);
  const by = new Map<string, number>();
  for (const t of tasks) by.set(str(t.status, "todo"), (by.get(str(t.status, "todo")) ?? 0) + 1);
  const keys = [...new Set([...KANBAN_ORDER.filter((k) => by.has(k)), ...by.keys()])];
  m.subtitle = "Kanban · all projects";
  m.segmentsTitle = "Board columns";
  m.segments = keys.map((k) => ({ label: KANBAN_LABEL[k] ?? k, value: by.get(k) ?? 0, tone: k === "done" ? "good" : k === "review" ? "gold" : k === "in_progress" ? "info" : "muted" }));
  const day = 86_400_000;
  m.kpis.push(
    { label: "In progress", value: fmtInt(by.get("in_progress") ?? 0), tone: "info" },
    { label: "In review", value: fmtInt(by.get("review") ?? 0), tone: "gold" },
    { label: "Done 7d", value: fmtInt(tasks.filter((t) => str(t.status) === "done" && (num(t.updatedAt) ?? 0) > now - 7 * day).length), tone: "good" },
  );
  const commits = arr(rec(get(r, "git")).commits);
  if (commits.length) {
    m.rowsTitle = "Recent commits";
    for (const c of commits.slice(0, 6)) {
      const ts = num(c.timestamp) ?? (str(c.date) ? Date.parse(str(c.date)) : null);
      m.rows.push({ label: str(c.subject ?? c.message, "commit").split("\n")[0]!, meta: str(c.short ?? c.hash).slice(0, 9), value: ago(ts, now), tone: "muted" });
    }
  } else {
    m.rowsTitle = "Moving now";
    for (const t of tasks.filter((t) => str(t.status) === "in_progress" || str(t.status) === "review").sort((a, b) => (num(b.updatedAt) ?? 0) - (num(a.updatedAt) ?? 0)).slice(0, 6)) {
      m.rows.push({ label: str(t.title, "Task"), meta: KANBAN_LABEL[str(t.status)] ?? str(t.status), value: ago(num(t.updatedAt), now), tone: "info" });
    }
    if (get(r, "git") === undefined) m.rows.push(missing("Git log"));
  }
  return m;
}

const VERDICT_TONE: Record<string, Tone> = { verified: "good", unverified: "warn", failed: "bad", blocked: "warn", needs_input: "warn", stalled: "warn", running: "info", continuing: "info" };

export function adaptAudit(def: SourceDef, r: Results, now: number): PanelModel {
  const f = failed(def, r, now);
  if (f) return f;
  const m = base(def, r, now);
  const records = arr(rec(get(r, "records")).records);
  const by = new Map<string, number>();
  for (const x of records) by.set(str(x.state, "unknown"), (by.get(str(x.state, "unknown")) ?? 0) + 1);
  const evidence = (x: Rec): number => {
    const res = rec(x.result);
    return arr(res.claims).length + arr(res.checks_run ?? res.checksRun).length + arr(res.screenshots).length;
  };
  const underReview = records.filter((x) => ["running", "continuing", "needs_input", "blocked", "stalled"].includes(str(x.state)));
  m.subtitle = `Last ${records.length} runs`;
  m.kpis.push(
    { label: "VERIFIED", value: fmtInt(by.get("verified") ?? 0), tone: "good" },
    { label: "UNVERIFIED", value: fmtInt(by.get("unverified") ?? 0), tone: "warn" },
    { label: "FAILED", value: fmtInt(by.get("failed") ?? 0), tone: "bad" },
    { label: "Under review", value: fmtInt(underReview.length), tone: "info" },
  );
  m.segmentsTitle = "Verdicts";
  m.segments = [...by].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label: label.toUpperCase().replace("_", " "), value, tone: VERDICT_TONE[label] ?? "muted" }));
  m.rowsTitle = "Latest verdicts";
  for (const x of [...records].sort((a, b) => (num(b.updatedAt) ?? 0) - (num(a.updatedAt) ?? 0)).slice(0, 7)) {
    const ev = evidence(x);
    m.rows.push({ label: str(x.label, str(x.runId)), meta: `${ev} evidence · ${ago(num(x.updatedAt), now)}`, value: str(x.state).toUpperCase().replace("_", " "), tone: VERDICT_TONE[str(x.state)] ?? "muted" });
  }
  if (!records.length) m.rows.push({ label: "No runs under review", tone: "muted" });
  return m;
}

export function adaptSales(def: SourceDef, r: Results, now: number): PanelModel {
  const f = failed(def, r, now);
  if (f) return f;
  const m = base(def, r, now);
  const comms = rec(get(r, "threads"));
  const threads = arr(comms.threads);
  const leads = rec(get(r, "leads"));
  // Waiting on us = last message inbound (or unread) in the last 14 days.
  const needReply = threads.filter((t) => (str(t.lastDirection) === "inbound" || (num(t.unreadCount) ?? 0) > 0) && (num(t.lastMessageAt) ?? 0) > now - 14 * 86_400_000);
  m.subtitle = "DMs · leads · clients";
  if (get(r, "threads") !== undefined) {
    m.kpis.push(
      { label: "Need reply", value: fmtInt(needReply.length), tone: needReply.length ? "warn" : "good" },
      { label: "Conversations", value: fmtInt(threads.length), tone: "info" },
      { label: "Drafts to approve", value: fmtInt(arr(comms.pendingApprovals).length), tone: "gold" },
    );
  } else m.kpis.push({ label: "Inbox", value: "not connected", tone: "muted" });
  if (get(r, "leads") !== undefined) {
    m.kpis.push({ label: "Leads", value: fmtInt(num(leads.total)), sub: `${fmtInt(num(rec(leads.activity).last24h))} new 24h`, tone: "gold" });
    const fun = rec(leads.funnel);
    const temp = rec(leads.temperature);
    m.segmentsTitle = "Lead pipeline";
    m.segments = [
      { label: "Cold", value: num(temp.cold) ?? 0, tone: "info" },
      { label: "Warm", value: num(temp.warm) ?? 0, tone: "gold" },
      { label: "Hot", value: num(temp.hot) ?? 0, tone: "bad" },
      { label: "Qualified", value: num(fun.qualified) ?? 0, tone: "info" },
      { label: "Contacted", value: num(fun.contacted) ?? 0, tone: "info" },
      { label: "Replied", value: num(fun.replied) ?? 0, tone: "gold" },
      { label: "Won", value: num(fun.won) ?? 0, tone: "good" },
    ] as PanelSegment[];
  }
  m.rowsTitle = needReply.length ? "Conversations needing reply" : "Latest conversations";
  for (const t of (needReply.length ? needReply : threads).sort((a, b) => (num(b.lastMessageAt) ?? 0) - (num(a.lastMessageAt) ?? 0)).slice(0, 6)) {
    m.rows.push({ label: str(t.clientName ?? t.peerDisplayName ?? t.peerHandle, "Contact"), meta: `${str(t.channel)} · ${str(t.lastMessagePreview).slice(0, 48)}`, value: ago(num(t.lastMessageAt), now), tone: str(t.lastDirection) === "inbound" ? "warn" : "muted" });
  }
  if (!m.rows.length) m.rows.push(get(r, "threads") === undefined ? missing("Comms inbox") : { label: "Inbox zero", tone: "good" });
  return m;
}

export function adaptFinance(def: SourceDef, r: Results, now: number): PanelModel {
  const f = failed(def, r, now);
  if (f) return f;
  const m = base(def, r, now);
  const funnel = rec(get(r, "funnel"));
  const series = rec(funnel.series);
  const revCents = arr<number | null>(series.revenueCents).map((v) => (typeof v === "number" ? v : 0));
  const income = rec(get(r, "income"));
  const credits = rec(get(r, "credits"));
  m.subtitle = "Sales · income · spend";
  if (revCents.length) {
    const sum = (n: number) => revCents.slice(-n).reduce((a, b) => a + b, 0);
    m.kpis.push(
      { label: "Sales 7d", value: fmtMoney(sum(7), true), tone: "gold" },
      { label: "Sales 30d", value: fmtMoney(sum(30), true), sub: "All sources, deduped", tone: "good" },
      { label: "Run-rate /mo", value: fmtMoney((sum(7) / 7) * 30, true), sub: "7-day pace", tone: "info" },
    );
    m.series = { label: "Daily sales · 30 days", values: revCents.map((c) => c / 100), kind: "bars", tone: "gold", labels: arr<string>(series.days) };
    const byProduct = arr(rec(rec(funnel.view).breakdown).revenueByProduct);
    m.rowsTitle = "Revenue by product (today)";
    for (const p of byProduct.slice(0, 4)) m.rows.push({ label: str(p.label), value: fmtMoney(num(p.value), true), tone: "gold" });
  } else m.kpis.push({ label: "Sales", value: "not connected", tone: "muted" });
  if (get(r, "income") !== undefined) {
    m.rows.push({ label: "Logged income · month", meta: `${arr(income.incomeStreams).length} streams`, value: fmtMoney(num(income.month)), tone: "muted" });
  }
  if (get(r, "credits") !== undefined) {
    const providers = arr(credits.byProvider);
    m.kpis.push({ label: "AI requests /mo", value: fmtInt(num(credits.totalRequests)), sub: `${fmtMoney(num(credits.totalCostUsd))} metered`, tone: "info" });
    for (const p of providers.slice(0, 3)) {
      m.rows.push({ label: `Spend · ${str(p.provider)}`, meta: `${fmtInt(num(p.requests))} req · ${fmtInt((num(p.tokensIn) ?? 0) + (num(p.tokensOut) ?? 0))} tok`, value: fmtMoney(num(p.costUsd)), tone: "muted" });
    }
  } else m.rows.push(missing("Token spend (credits)"));
  return m;
}

export function adaptResearch(def: SourceDef, r: Results, now: number): PanelModel {
  const f = failed(def, r, now, ["reports"]);
  if (f) return f;
  const m = base(def, r, now);
  const rep = rec(get(r, "reports"));
  const reports = arr(rep.reports);
  const ideas = rec(get(r, "ideas"));
  const day = 86_400_000;
  m.subtitle = "Reports · research · ideas";
  m.kpis.push(
    { label: "Reports", value: fmtInt(num(rep.total) ?? reports.length), tone: "gold" },
    { label: "Last 24h", value: fmtInt(reports.filter((x) => (num(x.createdAt) ?? 0) > now - day).length), tone: "good" },
  );
  if (get(r, "ideas") !== undefined) {
    const c = rec(ideas.counts);
    m.kpis.push({ label: "Ideas", value: fmtInt(arr(ideas.ideas).length), sub: `${fmtInt(num(c.exploring))} exploring`, tone: "info" });
  }
  const cats = new Map<string, number>();
  for (const x of reports) cats.set(str(x.category, "other"), (cats.get(str(x.category, "other")) ?? 0) + 1);
  m.segmentsTitle = "By category";
  m.segments = [...cats].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([label, value]) => ({ label, value, tone: "info" }));
  m.rowsTitle = "Latest reports";
  for (const x of [...reports].sort((a, b) => (num(b.createdAt) ?? 0) - (num(a.createdAt) ?? 0)).slice(0, 7)) {
    m.rows.push({ label: str(x.title, "Report"), meta: str(x.category), value: ago(num(x.createdAt), now), tone: "muted" });
  }
  if (!reports.length) m.rows.push({ label: "No reports yet", tone: "muted" });
  return m;
}

export function adaptProduct(def: SourceDef, r: Results, now: number): PanelModel {
  const f = failed(def, r, now);
  if (f) return f;
  const m = base(def, r, now);
  const projects = arr(rec(get(r, "projects")).summaries);
  const issues = arr(rec(get(r, "issues")).issues);
  const day = 86_400_000;
  const active = projects.filter((p) => (num(p.lastActivityAt) ?? 0) > now - 7 * day);
  const stale = projects.filter((p) => str(p.status) !== "done" && str(p.status) !== "completed" && (num(p.lastActivityAt) ?? 0) < now - 14 * day);
  const openIssues = issues.filter((i) => !["verified", "closed", "fixed", "resolved"].includes(str(i.status)));
  m.subtitle = "Projects · health · issues";
  m.kpis.push(
    { label: "Projects", value: fmtInt(projects.length), tone: "gold" },
    { label: "Active 7d", value: fmtInt(active.length), tone: "good" },
    { label: "Stale 14d+", value: fmtInt(stale.length), tone: stale.length ? "warn" : "muted" },
  );
  if (get(r, "issues") !== undefined) {
    const crit = openIssues.filter((i) => ["critical", "high"].includes(str(i.severity))).length;
    m.kpis.push({ label: "Open issues", value: fmtInt(openIssues.length), sub: `${crit} high/critical`, tone: crit ? "bad" : "info" });
  }
  const st = new Map<string, number>();
  for (const p of projects) st.set(str(p.status, "unknown"), (st.get(str(p.status, "unknown")) ?? 0) + 1);
  m.segmentsTitle = "Project status";
  m.segments = [...st].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([label, value]) => ({ label: label.replace("_", " "), value, tone: /done|complete/.test(label) ? "good" : /block|fail/.test(label) ? "bad" : /progress|active|running/.test(label) ? "info" : "muted" }));
  m.rowsTitle = "Open issues · active projects";
  for (const i of openIssues.sort((a, b) => sevRank(b) - sevRank(a)).slice(0, 3)) {
    m.rows.push({ label: str(i.title, "Issue"), meta: `${str(i.severity)} · ${str(i.status).replace("_", " ")}`, value: "issue", tone: str(i.severity) === "critical" ? "bad" : "warn" });
  }
  for (const p of [...active].sort((a, b) => (num(b.lastActivityAt) ?? 0) - (num(a.lastActivityAt) ?? 0)).slice(0, 7 - m.rows.length)) {
    const pct = num(p.percent);
    m.rows.push({ label: str(p.name, "Project"), meta: str(p.status), value: ago(num(p.lastActivityAt), now), tone: "muted", progress: pct != null ? Math.max(0, Math.min(1, pct / 100)) : undefined });
  }
  return m;
}

function sevRank(i: Rec): number {
  return { critical: 3, high: 2, medium: 1, low: 0 }[str(i.severity)] ?? 0;
}

export function adaptLobby(def: SourceDef, r: Results, now: number): PanelModel {
  const health = rec(get(r, "health"));
  const m = base(def, r, now);
  const gw = r.health;
  m.subtitle = "System health";
  m.kpis.push({ label: "Gateway", value: gw?.ok ? (health.ok === false ? "DEGRADED" : "ONLINE") : "OFFLINE", sub: gw?.ok && num(health.durationMs) != null ? `health check ${fmtInt(num(health.durationMs))} ms` : undefined, tone: gw?.ok ? (health.ok === false ? "warn" : "good") : "bad" });
  const sess = rec(get(r, "sessions"));
  if (get(r, "sessions") !== undefined) m.kpis.push({ label: "Sessions", value: fmtInt(num(sess.total) ?? num(sess.count)), sub: `${fmtInt(arr(sess.sessions).filter((s) => (num(s.updatedAt) ?? 0) > now - 3_600_000).length)} active 1h`, tone: "info" });
  const lr = rec(get(r, "runtimes"));
  const gpu = rec(lr.gpu);
  if (num(gpu.totalMb)) m.kpis.push({ label: "GPU free", value: `${((num(gpu.freeMb) ?? 0) / 1024).toFixed(1)} GB`, sub: str(gpu.name).replace("NVIDIA GeForce ", ""), tone: "gold" });
  const fed = rec(get(r, "federation"));
  if (get(r, "federation") !== undefined) m.kpis.push({ label: "Nodes", value: fmtInt(num(fed.nodeCount) ?? 0), sub: `${str(fed.role, "master")} · ${fed.connected ? "connected" : "offline"}`, tone: fed.connected ? "good" : "warn" });
  m.rowsTitle = "Services";
  const voice = rec(health.voice);
  if (gw?.ok) {
    m.rows.push({ label: "Voice", meta: [str(voice.stt) && `STT ${str(voice.stt)}`, str(voice.tts) && `TTS ${str(voice.tts)}`].filter(Boolean).join(" · "), value: voice.ready ? "ready" : voice.configured ? "not ready" : "off", tone: voice.ready ? "good" : voice.configured ? "warn" : "muted" });
    for (const [id, c] of Object.entries(rec(health.channels))) {
      const ch = rec(c);
      if (!ch.configured) continue;
      const label = str(rec(health.channelLabels)[id], id);
      const ok = ch.running || rec(ch.probe).ok;
      m.rows.push({ label, meta: ch.running ? "running" : rec(ch.probe).ok ? "probe ok" : "configured", value: ok ? "ok" : "down", tone: ok ? "good" : "bad" });
    }
  } else m.rows.push({ label: "Gateway health", value: "no answer", tone: "bad" });
  for (const rt of arr(lr.runtimes)) {
    const state = str(rt.state, rt.healthy ? "ready" : "stopped");
    m.rows.push({ label: str(rt.label, str(rt.id)), meta: `local LLM · ${arr(rt.loadedModels).length} loaded`, value: state, tone: rt.healthy ? "good" : state === "failed" ? "bad" : "muted" });
  }
  if (get(r, "runtimes") === undefined) m.rows.push(missing("Local LLMs"));
  m.rows.push({ label: "Disk free", value: "not connected", meta: "no disk-free RPC on this gateway", tone: "muted" });
  if (!gw?.ok && !Object.values(r).some((x) => x?.ok)) return { ...m, state: "error", message: "Gateway is not answering" };
  return m;
}

export function adaptTrading(def: SourceDef, r: Results, now: number): PanelModel {
  const f = failed(def, r, now);
  if (f) return f;
  const m = base(def, r, now);
  const data = rec(get(r, "accounts"));
  const accounts = arr(data.accounts);
  if (!accounts.length || data.connected === false) {
    return { ...m, state: "not-connected", message: "Infinitrade has no connected broker accounts" };
  }
  const bal = accounts.reduce((a, x) => a + (num(x.balance) ?? 0), 0);
  const eq = accounts.reduce((a, x) => a + (num(x.equity) ?? 0), 0);
  m.subtitle = `Infinitrade · ${data.live ? "live feed" : "cached"}`;
  m.kpis.push(
    { label: "Equity", value: fmtMoney(eq), tone: "gold" },
    { label: "Balance", value: fmtMoney(bal), tone: "info" },
    { label: "Open P&L", value: `${eq - bal >= 0 ? "+" : "-"}${fmtMoney(Math.abs(eq - bal))}`, tone: eq - bal > 0 ? "good" : eq - bal < 0 ? "bad" : "muted" },
    { label: "Accounts", value: fmtInt(accounts.length), tone: "muted" },
  );
  m.rowsTitle = "Accounts";
  for (const a of accounts.slice(0, 7)) {
    const pnl = (num(a.equity) ?? 0) - (num(a.balance) ?? 0);
    m.rows.push({ label: `#${str(a.accNum, str(a.id))} · ${str(a.environment)}`, meta: `${str(a.currency)} · bal ${fmtMoney(num(a.balance))}`, value: fmtMoney(num(a.equity)), tone: pnl > 0 ? "good" : pnl < 0 ? "bad" : "muted" });
  }
  return m;
}

// ── catalogue ─────────────────────────────────────────────────────────────

const S = 1000;

function def(d: Omit<SourceDef, "adapt">, adapt: (def: SourceDef, r: Results, now: number) => PanelModel): SourceDef {
  const full = { ...d } as SourceDef;
  full.adapt = (r, now) => adapt(full, r, now);
  return full;
}

export const SOURCES: Record<WallScreenSourceId, SourceDef> = {
  "ceo-kpis": def(
    { id: "ceo-kpis", title: "CEO · Business KPIs", label: "Business KPIs", icon: "crown", page: { path: "/hub", label: "Business hub" }, connect: { path: "/hub?view=funnel", label: "Connect funnel sources" }, intervalMs: 60 * S,
      calls: [
        { key: "approvals", method: "approvals.list" },
        { key: "daily", method: "daily_review.get", timeoutMs: 30 * S },
      ] },
    adaptCeo,
  ),
  "creative-pipeline": def(
    { id: "creative-pipeline", title: "Creative · Content pipeline", label: "Content pipeline", icon: "clapperboard", page: { path: "/content-pages", label: "Content Studio" }, connect: { path: "/plugins", label: "Enable Content Studio" }, intervalMs: 90 * S,
      calls: [{ key: "board", method: "content-studio.board.get", timeoutMs: 45 * S }] },
    adaptCreative,
  ),
  "eng-runs": def(
    { id: "eng-runs", title: "Engineering · Live runs", label: "Coder runs", icon: "terminal", page: { path: "/subagents", label: "Sub-agents" }, connect: { path: "/coders", label: "Set up coders" }, intervalMs: 10 * S,
      calls: [
        { key: "runs", method: "subagents.list" },
        { key: "daily", method: "daily_review.get", timeoutMs: 30 * S },
      ] },
    adaptEngRuns,
  ),
  "eng-kanban": def(
    { id: "eng-kanban", title: "Engineering · Kanban", label: "Kanban + commits", icon: "kanban", page: { path: "/projects", label: "Projects board" }, connect: { path: "/projects", label: "Open projects" }, intervalMs: 45 * S,
      calls: [
        { key: "tasks", method: "kanban.tasks.list", timeoutMs: 30 * S },
        { key: "git", method: "git.log", params: { limit: 8 } },
      ] },
    adaptKanban,
  ),
  "audit-verdicts": def(
    { id: "audit-verdicts", title: "Auditor · Verdicts", label: "Auditor verdicts", icon: "shieldCheck", page: { path: "/reviews", label: "Reviews" }, connect: { path: "/reviews", label: "Open reviews" }, intervalMs: 20 * S,
      calls: [{ key: "records", method: "verification.list", params: { limit: 40 }, timeoutMs: 30 * S }] },
    adaptAudit,
  ),
  "sales-pipeline": def(
    { id: "sales-pipeline", title: "Sales · Clients & DMs", label: "Sales pipeline", icon: "inbox", page: { path: "/comms", label: "Inbox" }, connect: { path: "/channels", label: "Connect channels" }, intervalMs: 30 * S,
      calls: [
        { key: "threads", method: "comms.threads.list" },
        { key: "leads", method: "leads.stats" },
      ] },
    adaptSales,
  ),
  finance: def(
    { id: "finance", title: "Finance · Sales & spend", label: "Finance", icon: "dollarSign", page: { path: "/hub?view=revenue", label: "Revenue" }, connect: { path: "/hub?view=revenue", label: "Connect Whop / Stripe" }, intervalMs: 120 * S,
      calls: [
        { key: "income", method: "business.income.stats" },
        { key: "credits", method: "credits.summary", timeoutMs: 30 * S },
      ] },
    adaptFinance,
  ),
  "research-reports": def(
    { id: "research-reports", title: "Research · Library", label: "Reports + ideas", icon: "book", page: { path: "/reports", label: "Reports" }, connect: { path: "/reports", label: "Open reports" }, intervalMs: 120 * S,
      calls: [
        { key: "reports", method: "reports.list", params: { limit: 60 } },
        { key: "ideas", method: "ideas.list" },
      ] },
    adaptResearch,
  ),
  "product-health": def(
    { id: "product-health", title: "Product · Strategy", label: "Projects + issues", icon: "target", page: { path: "/projects", label: "Projects" }, connect: { path: "/projects", label: "Open projects" }, intervalMs: 120 * S,
      calls: [
        { key: "projects", method: "projects.summaries", timeoutMs: 30 * S },
        { key: "issues", method: "issues.list" },
      ] },
    adaptProduct,
  ),
  "lobby-health": def(
    { id: "lobby-health", title: "Command desk · System", label: "System health", icon: "activity", page: { path: "/overview", label: "Overview" }, connect: { path: "/setup", label: "Run setup" }, intervalMs: 30 * S,
      calls: [
        { key: "health", method: "health", timeoutMs: 30 * S },
        { key: "runtimes", method: "localRuntimes.status" },
        { key: "federation", method: "federation.status" },
        { key: "sessions", method: "sessions.list", params: { limit: 60 }, timeoutMs: 20 * S },
      ] },
    adaptLobby,
  ),
  "trading-summary": def(
    { id: "trading-summary", title: "Trading floor · Infinitrade", label: "Infinitrade", icon: "chart", page: { path: "/infinitrade", label: "Infinitrade" }, connect: { path: "/infinitrade", label: "Connect a broker" }, intervalMs: 20 * S,
      calls: [{ key: "accounts", method: "infinitrade.accounts" }] },
    adaptTrading,
  ),
};

export function loadingModel(id: WallScreenSourceId, now = Date.now()): PanelModel {
  const d = SOURCES[id];
  return { source: id, title: d.title, state: "loading", kpis: [], rows: [], sources: [], updatedAt: now };
}

/** Run a source's calls (sequential-light: all in parallel, each with its own timeout). */
export async function fetchSource(id: WallScreenSourceId, rpc: Rpc, now = () => Date.now()): Promise<PanelModel> {
  const d = SOURCES[id];
  const results: Results = {};
  await Promise.all(
    d.calls.map(async (c) => {
      try {
        results[c.key] = { ok: true, data: await rpc(c.method, c.params ?? {}, c.timeoutMs) };
      } catch (err) {
        results[c.key] = { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
  try {
    return d.adapt(results, now());
  } catch (err) {
    return { ...loadingModel(id), state: "error", message: `Couldn't read ${d.label}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Key numbers for the hover card (first KPIs). */
export function headline(m: PanelModel): PanelKpi[] {
  return m.kpis.slice(0, 4);
}
