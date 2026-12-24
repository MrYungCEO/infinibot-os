/**
 * Settings › Backup & Transfer — move everything to another InfiniBot.
 *
 *   What's in this instance   completeness report (transfer.inventory)
 *   Export                    full / essentials / settings-only / custom, optional passphrase
 *   Import                    drag a .ibbundle (or old backup .zip) → dry-run report → import → undo
 *   Transfer                  Receive here (pairing code + QR) · Send to another instance
 *   Automatic backups         every N hours, keep K, folder, encrypted, optional remote inbox
 *
 * Backend: src/gateway/server-methods/transfer.ts + src/gateway/transfer-http.ts.
 */

import { html, nothing, type TemplateResult } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";

import type { GatewayBrowserClient } from "../gateway";
import { gatewayHttpUrl, gatewayOrigin } from "../gateway-endpoint";
import { gatewayAuthHeaders } from "../gateway-http-auth";
import { icons } from "../icons";
import { renderQrSvg } from "../qr-svg";

type Comp = { id: string; label: string; class: string; included: boolean; files: number; bytes: number; note?: string };
type Inventory = {
  source: { infinibotVersion: string | null; instanceKind: string; platform: string };
  components: Comp[];
  plugins: { id: string; version: string | null; origin: string; paid: boolean; enabled: boolean }[];
  channels: { id: string; enabled: boolean }[];
  infinitrade: { present: boolean; sources: number; routes: number; strategies: number; journalEntries: number; indicators: number; armedOnSource: number };
  secrets: { encrypted: boolean; files: number; configSecrets: number; skippedReason?: string };
  totals: { files: number; bytes: number };
  uncovered: string[];
  warnings: string[];
};
type Check = { id: string; label: string; status: string; detail: string };
type CompReport = { id: string; label: string; mode: string; expected: number; written: number; same: number; keptTarget: number; verified: number; status: string; note?: string; merged?: number };
type KeptPlugin = { pluginId: string; files: { rel: string; how: "kept" | "merged"; reason: string; notes?: string[]; appliedAt?: string }[] };
type Report = {
  importId: string;
  dryRun: boolean;
  ok: boolean;
  complete?: boolean;
  rolledBack: boolean;
  error?: string;
  checks: Check[];
  components: CompReport[];
  plugins: { id: string; version: string | null; check: { available: boolean; how: string; reason?: string }; installed?: boolean; error?: string }[];
  channels: { id: string; mode: string; note: string }[];
  infinitrade: { present: boolean; note: string; armedOnTarget: number };
  memory: { detail: string };
  source?: { infinibotVersion: string | null; instanceKind: string };
  restartRequired?: boolean;
  pendingFiles?: string[];
  keptPluginData?: KeptPlugin[];
};
type Addr = { url: string; kind: string; label: string };
type ProbeRow = { url: string; scope: "remote" | "local" | "relay"; outcome: string; detail: string; ms: number };
type Job = { id: string; kind: string; status: string; phase: string; done: number; total: number; bytes: number; totalBytes: number; result?: unknown; error?: string };
type Schedule = { enabled: boolean; everyHours: number; keep: number; dir: string; components: string[] | string; encrypted: boolean; remote: boolean; lastRunAt?: string | null; lastResult?: { ok: boolean; file?: string; bytes?: number; error?: string; remote?: string | null } | null };

const S = {
  client: null as GatewayBrowserClient | null,
  update: null as null | (() => void),
  loaded: false,
  inventory: null as Inventory | null,
  inventoryError: "",
  loadingInventory: false,
  presets: {} as Record<string, string[]>,
  /** Static component list (instant; the inventory count can take a while). */
  componentDefs: [] as { id: string; label: string; class: string }[],
  // export
  preset: "full",
  custom: new Set<string>(),
  exportPass: "",
  exportPass2: "",
  exportJob: null as Job | null,
  // import
  upload: null as null | { name: string; file: string; bytes: number },
  uploadPct: 0,
  uploading: false,
  importPass: "",
  importDefault: "auto",
  importModes: {} as Record<string, string>,
  importChannels: {} as Record<string, string>,
  importJob: null as Job | null,
  importReport: null as Report | null,
  dragOver: false,
  // transfer
  pairCode: "",
  pairId: "",
  pairExpires: "",
  pairStatus: "",
  pairReport: null as Report | null,
  sendCode: "",
  sendPass: "",
  sendPreset: "full",
  sendChannels: "copy",
  /** Per-part modes chosen on this side for Send / Receive (component id → auto|merge|replace|skip). */
  sendModes: {} as Record<string, string>,
  pairModes: {} as Record<string, string>,
  usingIncoming: "",
  sendJob: null as Job | null,
  pairAddresses: [] as Addr[],
  pairLocal: [] as Addr[],
  pairWarnings: [] as string[],
  pairFirewall: null as null | { platform: string; command: string | null; note: string },
  pairListener: null as null | { port: number | null; hosts: string[] },
  pairManual: [] as string[],
  pairManualInput: "",
  pairBusy: false,
  testing: false,
  testResult: null as null | { ok: boolean; results: ProbeRow[]; advice: string[]; picked: ProbeRow | null },
  // schedule
  schedule: null as Schedule | null,
  schedulePass: "",
  scheduleRemote: "",
  scheduleJob: null as Job | null,
  imports: [] as { importId: string; ok: boolean | null; rolledBack: boolean; error: string | null; keptPluginData?: KeptPlugin[] | null; kind?: string }[],
  toast: "",
  error: "",
};

function rerender() {
  S.update?.();
}

function fmtBytes(n: number): string {
  if (!n) return "0";
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} KB`;
  return `${n} B`;
}

async function call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  if (!S.client) throw new Error("not connected");
  return (await S.client.request<T>(method, params)) as T;
}

function toast(msg: string) {
  S.toast = msg;
  rerender();
  setTimeout(() => {
    if (S.toast === msg) {
      S.toast = "";
      rerender();
    }
  }, 4000);
}

async function pollJob(id: string, set: (j: Job) => void): Promise<Job> {
  for (;;) {
    const { job } = await call<{ job: Job }>("transfer.jobs.get", { id });
    set(job);
    rerender();
    if (job.status !== "running") return job;
    await new Promise((r) => setTimeout(r, 900));
  }
}

async function loadAll() {
  S.loadingInventory = true;
  S.inventoryError = "";
  rerender();
  try {
    const [comps, sched, imps] = await Promise.all([
      call<{ presets: Record<string, string[]>; components?: { id: string; label: string; class: string }[] }>("transfer.components"),
      call<{ schedule: Schedule }>("transfer.schedule.get"),
      call<{ imports: typeof S.imports }>("transfer.imports.list"),
    ]);
    S.presets = comps.presets;
    S.componentDefs = comps.components ?? [];
    S.schedule = sched.schedule;
    S.imports = imps.imports;
    if (!S.custom.size) for (const id of comps.presets.essentials ?? []) S.custom.add(id);
    rerender();
    S.inventory = await call<Inventory>("transfer.inventory", { passphrase: "x" });
  } catch (e) {
    S.inventoryError = e instanceof Error ? e.message : String(e);
  } finally {
    S.loadingInventory = false;
    rerender();
  }
}

function selection(preset: string): string[] | string {
  return preset === "custom" ? [...S.custom] : preset;
}

async function doExport() {
  S.error = "";
  if (S.exportPass && S.exportPass !== S.exportPass2) {
    S.error = "The two passphrases don't match.";
    return rerender();
  }
  if (S.exportPass && S.exportPass.length < 8) {
    S.error = "Use a passphrase of at least 8 characters.";
    return rerender();
  }
  try {
    const { jobId } = await call<{ jobId: string }>("transfer.export", {
      components: selection(S.preset),
      ...(S.exportPass ? { passphrase: S.exportPass } : {}),
    });
    const job = await pollJob(jobId, (j) => (S.exportJob = j));
    if (job.status === "failed") S.error = job.error ?? "Export failed";
  } catch (e) {
    S.error = e instanceof Error ? e.message : String(e);
  }
  rerender();
}

async function downloadExport(path: string, name: string) {
  const res = await fetch(gatewayHttpUrl(path), { credentials: "include", headers: await gatewayAuthHeaders() });
  if (!res.ok) {
    S.error = `Download failed (${res.status})`;
    return rerender();
  }
  const blob = await res.blob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

async function uploadFile(file: File) {
  S.error = "";
  S.importReport = null;
  S.uploading = true;
  S.uploadPct = 0;
  rerender();
  try {
    const headers = await gatewayAuthHeaders();
    const result = await new Promise<{ file: string; bytes: number }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", gatewayHttpUrl(`/backup/transfer/upload?name=${encodeURIComponent(file.name)}`));
      xhr.withCredentials = true;
      for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          S.uploadPct = Math.round((e.loaded / e.total) * 100);
          rerender();
        }
      };
      xhr.onload = () => {
        try {
          const j = JSON.parse(xhr.responseText) as { file?: string; bytes?: number; error?: string };
          if (xhr.status >= 200 && xhr.status < 300 && j.file) resolve({ file: j.file, bytes: j.bytes ?? file.size });
          else reject(new Error(j.error ?? `upload failed (${xhr.status})`));
        } catch {
          reject(new Error(`upload failed (${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error("upload failed — network error"));
      xhr.send(file);
    });
    S.upload = { name: file.name, file: result.file, bytes: result.bytes };
    await inspectUpload();
  } catch (e) {
    S.error = e instanceof Error ? e.message : String(e);
  } finally {
    S.uploading = false;
    rerender();
  }
}

function importParams() {
  return {
    file: S.upload?.file,
    ...(S.importPass ? { passphrase: S.importPass } : {}),
    defaultMode: S.importDefault,
    modes: S.importModes,
    channels: S.importChannels,
  };
}

async function inspectUpload() {
  if (!S.upload) return;
  const { jobId } = await call<{ jobId: string }>("transfer.import.inspect", importParams());
  const job = await pollJob(jobId, (j) => (S.importJob = j));
  if (job.status === "failed") S.error = job.error ?? "Check failed";
  else S.importReport = job.result as Report;
  for (const c of S.importReport?.channels ?? []) S.importChannels[c.id] ??= c.mode;
  rerender();
}

async function applyImport() {
  if (!S.upload) return;
  if (!confirm("Import now? Everything replaced is kept so you can undo it, and InfiniBot restarts when it finishes.")) return;
  const { jobId } = await call<{ jobId: string }>("transfer.import.apply", importParams());
  const job = await pollJob(jobId, (j) => (S.importJob = j));
  if (job.status === "failed") S.error = job.error ?? "Import failed";
  else {
    S.importReport = job.result as Report;
    if (S.importReport.ok) {
      toast("Imported. InfiniBot is restarting to load it…");
      S.upload = null;
    }
  }
  rerender();
}

function isLoopbackOrigin(o: string): boolean {
  try {
    const h = new URL(o).hostname.replace(/^\[|\]$/g, "");
    return h === "localhost" || h === "::1" || /^127\./.test(h);
  } catch {
    return true;
  }
}

/**
 * The gateway works out where ANOTHER computer can reach this one (Tailscale
 * address from the network, LAN) and opens a transfer-only port there. We only
 * add the browser's own address when it isn't localhost.
 */
async function createCode(opts: { keepManual?: boolean } = {}) {
  S.error = "";
  S.pairBusy = true;
  rerender();
  try {
    const browser = [gatewayOrigin(), window.location.origin].filter((o, i, a) => a.indexOf(o) === i);
    if (S.pairId) await call("transfer.pair.revoke", { id: S.pairId }).catch(() => undefined);
    if (!opts.keepManual) S.pairManual = [];
    const res = await call<{
      code: string;
      pairing: { id: string; expiresAt: string; status: string };
      addresses?: Addr[];
      localAddresses?: Addr[];
      warnings?: string[];
      firewall?: { platform: string; command: string | null; note: string } | null;
      listener?: { port: number | null; hosts: string[] } | null;
    }>("transfer.pair.create", { urls: browser.filter((o) => !isLoopbackOrigin(o)), manual: S.pairManual, modes: chosenModes(S.pairModes) });
    S.pairCode = res.code;
    S.pairId = res.pairing.id;
    S.pairExpires = res.pairing.expiresAt;
    S.pairStatus = res.pairing.status;
    S.pairAddresses = res.addresses ?? [];
    S.pairLocal = res.localAddresses ?? [];
    S.pairWarnings = res.warnings ?? [];
    S.pairFirewall = res.firewall ?? null;
    S.pairListener = res.listener ?? null;
    S.pairReport = null;
    void watchPairing(res.pairing.id);
  } catch (e) {
    S.error = e instanceof Error ? e.message : String(e);
  }
  S.pairBusy = false;
  rerender();
}

async function addManualAddress() {
  const v = S.pairManualInput.trim();
  if (!v) return;
  if (!S.pairManual.includes(v)) S.pairManual.push(v);
  S.pairManualInput = "";
  await createCode({ keepManual: true });
}

async function allowFirewall() {
  try {
    const r = await call<{ started: boolean; message: string }>("transfer.firewall.allow");
    toast(r.message);
  } catch (e) {
    S.error = e instanceof Error ? e.message : String(e);
    rerender();
  }
}

async function testConnection() {
  S.error = "";
  S.testResult = null;
  if (!S.sendCode.trim().startsWith("IBT1.")) {
    S.error = "Paste the code from the receiving instance (it starts with IBT1.)";
    return rerender();
  }
  S.testing = true;
  rerender();
  try {
    S.testResult = await call<NonNullable<typeof S.testResult>>("transfer.probe", { code: S.sendCode.trim() });
  } catch (e) {
    S.error = e instanceof Error ? e.message : String(e);
  }
  S.testing = false;
  rerender();
}

function renderProbe(t: NonNullable<typeof S.testResult>): TemplateResult {
  return html`<div class="bt-probe ${t.ok ? "ok" : "fail"}" role="status">
    <div class="bt-report-head">${statusIcon(t.ok ? "ok" : "fail")}<strong>${t.ok ? `Connected — the transfer will use ${t.picked?.url}` : "Can't reach the receiving InfiniBot"}</strong></div>
    <ul class="bt-checks">${t.results.map(
      (r) => html`<li>${statusIcon(r.outcome === "ok" ? "ok" : r.outcome === "self" ? "skipped" : "fail")}<span><b>${r.scope === "relay" ? "Encrypted InfiniBot relay" : r.url}</b>${r.scope === "local" ? " (same computer only)" : ""} — ${r.detail}</span></li>`,
    )}</ul>
    ${t.advice.length ? html`<ul class="bt-advice">${t.advice.map((a) => html`<li>${a}</li>`)}</ul>` : nothing}
  </div>`;
}

async function watchPairing(id: string) {
  while (S.pairId === id) {
    await new Promise((r) => setTimeout(r, 2500));
    try {
      const { pairing } = await call<{ pairing: { status: string; received: number; report: Report | null } }>("transfer.pair.get", { id });
      S.pairStatus = pairing.status;
      if (pairing.report) S.pairReport = pairing.report;
      rerender();
      if (["done", "failed", "expired"].includes(pairing.status)) return;
    } catch {
      return;
    }
  }
}

async function sendNow() {
  S.error = "";
  if (!S.sendCode.trim().startsWith("IBT1.")) {
    S.error = "Paste the code from the receiving instance (it starts with IBT1.)";
    return rerender();
  }
  try {
    const inv = S.inventory;
    const channels = Object.fromEntries((inv?.channels ?? []).map((c) => [c.id, S.sendChannels]));
    const { jobId } = await call<{ jobId: string }>("transfer.send", {
      code: S.sendCode.trim(),
      components: S.sendPreset,
      ...(S.sendPass ? { passphrase: S.sendPass } : {}),
      channels,
      modes: chosenModes(S.sendModes),
    });
    const job = await pollJob(jobId, (j) => (S.sendJob = j));
    if (job.status === "failed") S.error = job.error ?? "Transfer failed";
    S.testResult = null;
  } catch (e) {
    S.error = e instanceof Error ? e.message : String(e);
  }
  rerender();
}

async function saveSchedule(patch: Record<string, unknown>) {
  try {
    const { schedule } = await call<{ schedule: Schedule }>("transfer.schedule.set", patch);
    S.schedule = schedule;
    toast("Backup schedule saved");
  } catch (e) {
    S.error = e instanceof Error ? e.message : String(e);
  }
  rerender();
}

async function backupNow() {
  const { jobId } = await call<{ jobId: string }>("transfer.schedule.run");
  await pollJob(jobId, (j) => (S.scheduleJob = j));
  const { schedule } = await call<{ schedule: Schedule }>("transfer.schedule.get");
  S.schedule = schedule;
  rerender();
}

/** Only the parts the user changed from "auto". */
function chosenModes(m: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(m).filter(([, v]) => v && v !== "auto"));
}

const MODE_WORDS: Record<string, string> = {
  auto: "Auto",
  merge: "Merge",
  replace: "Replace",
  skip: "Skip",
};

/** Per-part mode table (mirrors the file import table) for Send / Receive. */
function modePicker(which: "send" | "pair"): TemplateResult | typeof nothing {
  const comps = (S.inventory?.components ?? S.componentDefs).filter((c) => c.class !== "machine" && c.id !== "plugins");
  if (!comps.length) return nothing;
  const modes = which === "send" ? S.sendModes : S.pairModes;
  const changed = Object.values(modes).filter((v) => v && v !== "auto").length;
  return html`<details class="bt-details bt-modes">
    <summary>How each part is brought in${changed ? ` · ${changed} changed` : ""}</summary>
    <p class="bt-note">${which === "pair"
      ? "Your choice here wins over what the sending side picks."
      : "The receiving side can override these when it makes its code."}
      Auto replaces a part the other side doesn't have yet and merges the rest. Merge keeps both, Replace uses only what's sent, Skip leaves that part as it is.</p>
    <div class="bt-table-wrap"><table class="bt-table">
      <thead><tr><th>Part</th><th>Mode</th></tr></thead>
      <tbody>${comps.map(
        (c) => html`<tr><td>${c.label}</td><td>
          <select class="bt-select" aria-label="Mode for ${c.label}" @change=${(e: Event) => {
            modes[c.id] = (e.target as HTMLSelectElement).value;
            if (which === "pair" && S.pairId)
              void call("transfer.pair.update", { id: S.pairId, modes: chosenModes(S.pairModes) }).catch((err: unknown) => {
                S.error = err instanceof Error ? err.message : String(err);
                rerender();
              });
            rerender();
          }}>${["auto", "merge", "replace", "skip"].map((m) => html`<option value=${m} ?selected=${(modes[c.id] ?? "auto") === m}>${MODE_WORDS[m]}</option>`)}</select>
        </td></tr>`,
      )}</tbody></table></div>
  </details>`;
}

async function useIncoming(importId: string, pluginId: string) {
  if (!confirm(`Use the incoming ${pluginId} data from this import? This instance's own copy is backed up first (you can undo it), LIVE trading stays off, and InfiniBot restarts.`)) return;
  S.usingIncoming = `${importId}:${pluginId}`;
  rerender();
  try {
    const res = await call<{ ok: boolean; importId: string; applied: { rel: string }[]; error?: string }>("transfer.import.useIncoming", { importId, pluginId });
    if (!res.ok) S.error = res.error ?? "Could not use the incoming version";
    else {
      toast(`${res.applied.length} ${pluginId} file(s) now use the incoming version. Restarting…`);
      const mark = (r: Report | null) => {
        for (const g of r?.keptPluginData ?? []) if (g.pluginId === pluginId) for (const f of g.files) f.appliedAt ??= new Date().toISOString();
      };
      mark(S.importReport);
      mark(S.pairReport);
      const imps = await call<{ imports: typeof S.imports }>("transfer.imports.list").catch(() => null);
      if (imps) S.imports = imps.imports;
    }
  } catch (e) {
    S.error = e instanceof Error ? e.message : String(e);
  }
  S.usingIncoming = "";
  rerender();
}

const PLUGIN_NAMES: Record<string, string> = { infinitrade: "Infinitrade" };

/** Plugin data this instance kept (or merged) — never silently dropped. */
function renderKept(importId: string, kept: KeptPlugin[] | null | undefined, opts: { local: boolean }): TemplateResult | typeof nothing {
  const groups = (kept ?? []).filter((g) => g.files.length);
  if (!groups.length) return nothing;
  return html`<div class="bt-kept" role="region" aria-label="Plugin data kept from this instance">
    <div class="bt-kept-head"><b>Plugin data: what happened to your own copy</b></div>
    ${groups.map((g) => {
      const open = g.files.filter((f) => !f.appliedAt);
      const merged = open.filter((f) => f.how === "merged").length;
      const keptN = open.filter((f) => f.how === "kept").length;
      const busy = S.usingIncoming === `${importId}:${g.pluginId}`;
      return html`<div class="bt-kept-row">
        <div class="bt-kept-text">
          <span class="bt-kept-name">${PLUGIN_NAMES[g.pluginId] ?? g.pluginId}</span>
          <span class="bt-note">${open.length
            ? `${merged ? `${merged} file(s) merged (both instances' records kept)` : ""}${merged && keptN ? " · " : ""}${keptN ? `${keptN} file(s) kept from this instance (the incoming copy is saved)` : ""}`
            : "Now using the incoming version"}</span>
          <details class="bt-details"><summary>Files</summary><ul class="bt-kept-files">${g.files.map(
            (f) => html`<li><code>${f.rel.replace(/^plugin-data\/[^/]+\//, "")}</code> <small>${f.appliedAt ? "incoming version in use" : f.how === "merged" ? "merged" : "kept"} · ${f.reason}${f.notes?.length ? ` · ${f.notes.join("; ")}` : ""}</small></li>`,
          )}</ul></details>
        </div>
        ${open.length
          ? opts.local
            ? html`<button class="bt-primary bt-sm" ?disabled=${busy} @click=${() => void useIncoming(importId, g.pluginId)}>${busy ? "Applying…" : "Use the incoming version"}</button>`
            : html`<small class="bt-note">To switch, open Backup &amp; Transfer on the receiving instance and click <b>Use the incoming version</b> there.</small>`
          : nothing}
      </div>`;
    })}
  </div>`;
}

async function undoImport(id: string) {
  if (!confirm(`Undo import ${id}? The files it replaced are put back and InfiniBot restarts.`)) return;
  try {
    await call("transfer.rollback", { importId: id });
    toast("Import undone. Restarting…");
    const imps = await call<{ imports: typeof S.imports }>("transfer.imports.list");
    S.imports = imps.imports;
  } catch (e) {
    S.error = e instanceof Error ? e.message : String(e);
  }
  rerender();
}


// ── "Move my InfiniBot to another PC" wizard ────────────────────────────────
// One flow on each PC: the NEW PC shows a code (QR), the OLD PC pastes it.
// Connectivity is automatic (Tailscale → secure Tailscale link → encrypted
// relay), accounts & keys travel sealed with a key inside the code (no
// passphrase), and the end shows a plain checklist built from the new PC's own
// verification.

type ChecklistItem = { id: string; label: string; status: "ok" | "warn" | "fail" | "na"; detail: string; fix?: { action: string; label: string } };
type ConnectStatus = {
  pairing: { status: string; received: number } | null;
  listener: { port: number; hosts: string[] } | null;
  firewall: { status: string; detail: string } | null;
  serve: { status: string; url: string | null; detail: string } | null;
  relay: { state: string; served: number; error: string | null } | null;
};

const W = {
  step: "choose" as "choose" | "role" | "receive" | "send" | "backup",
  intent: "move" as "move" | "copy",
  stopOld: true,
  code: "",
  connect: null as ConnectStatus | null,
  fixing: "",
  sendResult: null as null | { via?: string; viaLabel?: string; bytes: number; report: (Report & { checklist?: ChecklistItem[]; checklistOk?: boolean }) | null; handoff?: { ok: boolean; method: string; detail: string } | null },
};

function wizardReset() {
  W.step = "choose";
  W.code = "";
  W.connect = null;
  W.sendResult = null;
  S.sendJob = null;
  rerender();
}

async function wizardReceive() {
  W.step = "receive";
  rerender();
  if (!S.pairCode) await createCode();
  void watchConnect(S.pairId);
}

async function watchConnect(id: string) {
  while (id && S.pairId === id && W.step === "receive") {
    try {
      W.connect = await call<ConnectStatus>("transfer.connect.status", { id });
      rerender();
    } catch {
      // keep the last one
    }
    if (["done", "failed", "expired"].includes(S.pairStatus)) return;
    await new Promise((r) => setTimeout(r, 2500));
  }
}

async function wizardSend() {
  S.error = "";
  const code = W.code.trim().replace(/\s+/g, "");
  if (!code.startsWith("IBT1.")) {
    S.error = "Paste the code shown on the new PC (it starts with IBT1.).";
    return rerender();
  }
  W.sendResult = null;
  try {
    const channels = Object.fromEntries((S.inventory?.channels ?? []).map((c) => [c.id, W.intent === "move" ? "move" : "copy"]));
    const { jobId } = await call<{ jobId: string }>("transfer.send", {
      code,
      components: "full",
      channels,
      intent: W.intent,
      stopInfinitrade: W.intent === "move" && W.stopOld,
    });
    const job = await pollJob(jobId, (j) => (S.sendJob = j));
    if (job.status === "failed") S.error = humanSendError(job.error ?? "The move didn't finish");
    else W.sendResult = job.result as typeof W.sendResult;
  } catch (e) {
    S.error = e instanceof Error ? e.message : String(e);
  }
  rerender();
}

function humanSendError(e: string): string {
  if (/can't reach the receiving instance/.test(e))
    return `Couldn't reach the new PC by any route (direct, secure Tailscale link or the encrypted relay). Keep InfiniBot open on the new PC with the code showing, check both PCs are online, then try again.\n\n${e}`;
  return e;
}

async function runFix(item: ChecklistItem, importId: string) {
  if (!item.fix) return;
  W.fixing = item.id;
  rerender();
  try {
    if (item.fix.action === "vault-repair") {
      const r = await call<{ ok: boolean }>("transfer.vault.repair", { importId });
      toast(r.ok ? "Logins fixed — they open on this PC now" : "Couldn't fix the logins — log in again in Signal Copier");
    } else if (item.fix.action === "use-incoming") {
      await call("transfer.import.useIncoming", { importId, pluginId: "infinitrade" });
      toast("Using the moved copier settings (LIVE stays off)");
    }
  } catch (e) {
    S.error = e instanceof Error ? e.message : String(e);
  }
  W.fixing = "";
  rerender();
}

/** Sender job → one 0–100 bar: getting ready 0–25, sending 25–70, new PC checks 70–100. */
function wizardPct(job: Job | null): { pct: number; label: string } {
  if (!job) return { pct: 0, label: "" };
  if (job.status === "done") return { pct: 100, label: "Done" };
  const frac = job.total ? Math.min(1, job.done / job.total) : 0;
  const p = job.phase;
  if (p === "export") return { pct: Math.round(3 + frac * 22), label: "Packing everything up…" };
  if (p === "upload") return { pct: Math.round(25 + frac * 45), label: `Sending${(job as Job & { viaLabel?: string }).viaLabel ? ` via ${(job as Job & { viaLabel?: string }).viaLabel}` : ""}…` };
  if (p === "pausing Infinitrade here") return { pct: 71, label: "Pausing Infinitrade on this PC…" };
  if (p.startsWith("target:")) return { pct: Math.round(72 + frac * 27), label: "The new PC is putting everything in place and checking it…" };
  return { pct: 2, label: "Connecting to the new PC…" };
}

function renderChecklist(items: ChecklistItem[] | undefined, opts: { importId?: string; local: boolean }): TemplateResult | typeof nothing {
  if (!items?.length) return nothing;
  return html`<ul class="mw-check" aria-label="Move checklist">${items.map(
    (i) => html`<li class="mw-ci ${i.status}">
      <span class="mw-tick" aria-hidden="true">${i.status === "ok" ? "✓" : i.status === "fail" ? "✕" : i.status === "warn" ? "!" : "–"}</span>
      <span class="mw-ci-txt"><b>${i.label}</b><small>${i.detail}</small></span>
      ${i.fix && i.fix.action !== "restart"
        ? opts.local && opts.importId
          ? html`<button class="bt-primary mw-fix" ?disabled=${W.fixing === i.id} @click=${() => void runFix(i, opts.importId!)}>${W.fixing === i.id ? "Fixing…" : i.fix.label}</button>`
          : html`<small class="mw-fix-hint">On the new PC: <b>${i.fix.label}</b></small>`
        : nothing}
    </li>`,
  )}</ul>`;
}

function connRow(label: string, state: "ok" | "wait" | "off" | "fail", detail: string): TemplateResult {
  return html`<li class="mw-conn ${state}"><span class="mw-led" aria-hidden="true"></span><b>${label}</b><small>${detail}</small></li>`;
}

function renderConnect(): TemplateResult {
  const c = W.connect;
  const ts = S.pairAddresses.some((a) => a.kind.startsWith("tailscale-ip") || a.kind === "tailscale-dns");
  const fw = c?.firewall;
  const rows: TemplateResult[] = [];
  rows.push(
    connRow(
      "Direct over Tailscale",
      ts ? (fw && ["missing", "blocked", "declined", "failed"].includes(fw.status) ? "fail" : "ok") : "off",
      ts ? (fw && fw.status !== "not-needed" ? fw.detail : "ready") : "Tailscale isn't running on this PC",
    ),
  );
  if (fw && fw.status === "repairing") rows.push(connRow("Windows Firewall", "wait", fw.detail));
  rows.push(
    connRow(
      "Secure Tailscale link",
      c?.serve?.status === "on" ? "ok" : c?.serve?.status === "off" || !c?.serve ? "off" : "fail",
      c?.serve?.status === "on"
        ? "ready (Windows Firewall doesn't block it)"
        : !c?.serve || c.serve.status === "off" || /INFINIBOT_/.test(c.serve.detail)
          ? "not used on this PC"
          : c.serve.detail || "not available",
    ),
  );
  rows.push(
    connRow(
      "Encrypted InfiniBot relay",
      c?.relay?.state === "ready" ? "ok" : c?.relay?.state === "connecting" ? "wait" : c?.relay ? "fail" : "off",
      c?.relay?.state === "ready" ? "ready — works on any network; only scrambled data passes through it" : c?.relay?.error ?? (c?.relay ? "connecting…" : "not available"),
    ),
  );
  return html`<ul class="mw-conns" aria-label="Ways the old PC can reach this one">${rows}</ul>`;
}

function renderWizard(): TemplateResult {
  const job = S.sendJob;
  const running = job?.status === "running";
  const hasTrade = Boolean(S.inventory?.infinitrade?.present);
  const tile = (icon: TemplateResult, title: string, sub: string, on: () => void, primary = false) =>
    html`<button class="mw-tile ${primary ? "primary" : ""}" @click=${on}><span class="mw-tile-ico">${icon}</span><b>${title}</b><small>${sub}</small></button>`;
  let body: TemplateResult;
  if (W.step === "choose") {
    body = html`<div class="mw-tiles">
      ${tile(transferIcon, "Move to another PC", "Everything comes along: agents, chats, settings, plugins, logins. This PC stops trading so nothing runs twice.", () => ((W.intent = "move"), (W.step = "role"), rerender()), true)}
      ${tile(icons.copy ?? transferIcon, "Copy to another PC", "Same as Move, but this PC keeps running too.", () => ((W.intent = "copy"), (W.step = "role"), rerender()))}
      ${tile(icons.download, "Back up to a file", "Save everything to one file you can import later.", () => ((W.step = "backup"), rerender()))}
    </div>`;
  } else if (W.step === "role") {
    body = html`<p class="mw-q">Which PC is this?</p>
      <div class="mw-tiles two">
        ${tile(icons.download, "This is the NEW PC", "It will show a code. Open InfiniBot on your old PC next.", () => void wizardReceive(), true)}
        ${tile(icons.send, "This is the OLD PC", "Paste the code shown on the new PC.", () => ((W.step = "send"), rerender()))}
      </div>
      <button class="bt-ghost mw-back" @click=${() => ((W.step = "choose"), rerender())}>‹ Back</button>`;
  } else if (W.step === "receive") {
    const st = S.pairStatus;
    const rep = S.pairReport as (Report & { checklist?: ChecklistItem[]; checklistOk?: boolean }) | null;
    const busy = st === "receiving" || st === "importing";
    body = html`<div class="mw-steps"><span class="on">1 · Show this code</span><span class=${busy || rep ? "on" : ""}>2 · Old PC sends</span><span class=${rep ? "on" : ""}>3 · Check</span></div>
      ${S.pairCode
        ? html`<div class="mw-recv">
            <div class="mw-qr" aria-label="Transfer code as a QR">${unsafeHTML(renderQrSvg(S.pairCode, { cell: 3, pad: 2 }))}</div>
            <div class="mw-recv-side">
              <p><b>On your old PC:</b> open InfiniBot › Settings › Backup &amp; Transfer › <b>${W.intent === "move" ? "Move" : "Copy"} to another PC</b> › <b>This is the OLD PC</b>, and paste this code.</p>
              <button class="bt-primary" @click=${() => void navigator.clipboard.writeText(S.pairCode).then(() => toast("Code copied — paste it on the old PC"))}>Copy code</button>
              <small class="bt-note">Works for one move until ${new Date(S.pairExpires).toLocaleTimeString()}. Your accounts &amp; keys travel locked with a key that's inside this code — no passphrase needed.</small>
              ${renderConnect()}
            </div>
          </div>`
        : html`<div class="bt-skeleton" aria-busy="true">Making a code and opening the way in…</div>`}
      ${busy
        ? html`<div class="bt-progress mw-bar" role="progressbar" aria-label="Receiving"><div class="bt-progress-bar running" style="width:${st === "importing" ? 80 : 45}%"></div><span class="bt-progress-label">${st === "importing" ? "Putting everything in place and checking every file…" : `Receiving… ${fmtBytes(W.connect?.pairing?.received ?? 0)}`}</span></div>`
        : nothing}
      ${rep
        ? html`<div class="mw-result ${rep.ok ? "ok" : "fail"}"><h3>${rep.ok ? (rep.checklistOk ? "Your InfiniBot is here" : "Moved — one thing needs a click") : "The move didn't finish — this PC is unchanged"}</h3>
            ${rep.ok ? nothing : html`<p class="bt-note">${rep.error ?? ""}</p>`}
            ${renderChecklist(rep.checklist, { importId: rep.importId, local: true })}
            ${rep.ok ? html`<p class="bt-note">InfiniBot restarts by itself to load everything. Live trading stays off until you turn it on here.</p>` : nothing}</div>`
        : nothing}
      <div class="bt-row"><button class="bt-ghost mw-back" @click=${() => wizardReset()}>‹ Start over</button>
        ${S.pairCode && !rep ? html`<button class="bt-ghost" @click=${() => void createCode().then(() => watchConnect(S.pairId))} ?disabled=${S.pairBusy}>New code</button>` : nothing}</div>`;
  } else if (W.step === "send") {
    const bar = wizardPct(job);
    const r = W.sendResult;
    body = html`<div class="mw-steps"><span class="on">1 · Paste the code</span><span class=${running || r ? "on" : ""}>2 · Send</span><span class=${r ? "on" : ""}>3 · Check</span></div>
      <label class="bt-field"><span class="bt-lbl">Code from the new PC</span>
        <textarea class="bt-input bt-code-in" rows="2" placeholder="IBT1.…" .value=${W.code} ?disabled=${running} @input=${(e: Event) => ((W.code = (e.target as HTMLTextAreaElement).value), rerender())} aria-label="Code from the new PC"></textarea></label>
      ${hasTrade && W.intent === "move"
        ? html`<label class="mw-opt"><input type="checkbox" .checked=${W.stopOld} ?disabled=${running} @change=${(e: Event) => ((W.stopOld = (e.target as HTMLInputElement).checked), rerender())} />
            <span><b>Stop Infinitrade on this PC</b> (recommended)<small>Pauses copying here and disconnects Telegram here — without logging out — right before the new PC takes over, so one Telegram login never runs on two PCs.</small></span></label>`
        : nothing}
      ${hasTrade && W.intent === "copy"
        ? html`<p class="mw-warnbox" role="note"><b>Heads-up:</b> after a copy, both PCs have the same Telegram login. If both run the copier at once, Telegram can sign that login out. Pause Infinitrade on one of them — or use <b>Move</b> instead.</p>`
        : nothing}
      <p class="bt-note">Everything is included: agents, chats, memory, plugins and their data, settings, and your accounts &amp; keys (locked end-to-end with the code's key). Channels ${W.intent === "move" ? "switch off here once the new PC has them" : "arrive switched off on the new PC"}. LIVE trading arrives switched off.</p>
      <div class="bt-row"><button class="bt-primary mw-go" @click=${() => void wizardSend()} ?disabled=${running || !W.code.trim()}>${transferIcon} ${running ? (W.intent === "move" ? "Moving…" : "Copying…") : W.intent === "move" ? "Move now" : "Copy now"}</button></div>
      ${job && (running || job.status === "done")
        ? html`<div class="bt-progress mw-bar" role="progressbar" aria-valuenow=${bar.pct} aria-label="Move progress"><div class="bt-progress-bar ${job.status}" style="width:${bar.pct}%"></div><span class="bt-progress-label">${bar.label} · ${bar.pct}%</span></div>
            ${(job as Job & { viaLabel?: string }).viaLabel ? html`<p class="mw-via" role="status">Connected via <b>${(job as Job & { viaLabel?: string }).viaLabel}</b></p>` : running ? html`<p class="mw-via" role="status">Connecting… trying Tailscale, the secure Tailscale link and the encrypted relay at once</p>` : nothing}`
        : nothing}
      ${r?.report
        ? html`<div class="mw-result ${r.report.ok ? "ok" : "fail"}"><h3>${r.report.ok ? (r.report.checklistOk ? (W.intent === "move" ? "Moved — your InfiniBot is on the new PC" : "Copied to the new PC") : "Moved — one thing needs a click on the new PC") : "The new PC couldn't finish — nothing changed there"}</h3>
            ${renderChecklist(r.report.checklist, { local: false })}
            ${r.handoff ? html`<p class="bt-note">${r.handoff.ok ? "This PC:" : "This PC (needs you):"} ${r.handoff.detail}.</p>` : nothing}</div>`
        : nothing}
      <div class="bt-row"><button class="bt-ghost mw-back" ?disabled=${running} @click=${() => wizardReset()}>‹ Start over</button></div>`;
  } else {
    body = html`<p class="bt-note">Save everything to one file. Add a passphrase to include your accounts &amp; keys (they're never written unencrypted). On the other PC use <b>Import a file</b> below.</p>
      <label class="bt-field"><span class="bt-lbl">${lockIcon} Passphrase for accounts &amp; keys</span><small>Without one, logins (Telegram, brokers, API keys) are left out.</small>
        <input class="bt-input" type="password" autocomplete="new-password" placeholder="At least 8 characters" .value=${S.exportPass} @input=${(e: Event) => ((S.exportPass = (e.target as HTMLInputElement).value), rerender())} />
        ${S.exportPass ? html`<input class="bt-input" type="password" autocomplete="new-password" placeholder="Repeat passphrase" .value=${S.exportPass2} @input=${(e: Event) => (S.exportPass2 = (e.target as HTMLInputElement).value)} />` : nothing}</label>
      ${!S.exportPass ? html`<p class="mw-warnbox" role="note">No passphrase: your Telegram login, broker logins and API keys will <b>not</b> be in the file.</p>` : nothing}
      <div class="bt-row"><button class="bt-primary" @click=${() => ((S.preset = "full"), void doExport())} ?disabled=${S.exportJob?.status === "running"}>${icons.download} Back up now</button>
        <button class="bt-ghost mw-back" @click=${() => wizardReset()}>‹ Back</button></div>
      ${progress(S.exportJob, "Backup progress")}
      ${S.exportJob?.status === "done" ? (() => {
        const x = S.exportJob!.result as { file: string; bytes: number; download: string };
        return html`<button class="bt-ghost bt-dl" @click=${() => void downloadExport(x.download, x.file)}>${icons.download} Download ${x.file} (${fmtBytes(x.bytes)})</button>`;
      })() : nothing}`;
  }
  return html`<section class="bt-card mw" aria-label="Move my InfiniBot">
    <div class="bt-card-head"><span class="bt-ico">${transferIcon}</span><h2>${W.step === "choose" ? "Move my InfiniBot to another PC" : W.step === "backup" ? "Back up to a file" : W.intent === "move" ? "Move to another PC" : "Copy to another PC"}</h2></div>
    ${body}
  </section>`;
}

// ── render ──────────────────────────────────────────────────────────────────

const transferIcon = html`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3l4 4-4 4"/><path d="M3 7h18"/><path d="M7 21l-4-4 4-4"/><path d="M21 17H3"/></svg>`;
const lockIcon = html`<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
const clockIcon = html`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`;

function statusIcon(s: string): TemplateResult {
  const map: Record<string, [string, string]> = {
    ok: ["✓", "bt-ok"],
    warn: ["!", "bt-warn"],
    fail: ["✕", "bt-fail"],
    skipped: ["–", "bt-muted"],
  };
  const [g, c] = map[s] ?? ["•", "bt-muted"];
  return html`<span class="bt-dot ${c}" aria-label=${s}>${g}</span>`;
}

function progress(job: Job | null, label: string): TemplateResult | typeof nothing {
  if (!job) return nothing;
  const pct = job.total ? Math.min(100, Math.round((job.done / job.total) * 100)) : job.status === "done" ? 100 : 5;
  return html`<div class="bt-progress" role="progressbar" aria-valuenow=${pct} aria-label=${label}>
    <div class="bt-progress-bar ${job.status}" style="width:${pct}%"></div>
    <span class="bt-progress-label">${job.status === "running" ? `${job.phase} · ${job.done}/${job.total}` : job.status === "done" ? "Done" : `Failed: ${job.error ?? ""}`}</span>
  </div>`;
}

function renderReport(r: Report, opts: { local?: boolean } = { local: true }): TemplateResult {
  const head = r.dryRun ? "Check complete: nothing has been written yet" : r.ok ? "Import complete and verified" : r.rolledBack ? "Import failed and was rolled back. This instance is unchanged." : "Can't import yet";
  return html`<div class="bt-report ${r.ok ? "ok" : "fail"}">
    <div class="bt-report-head">${statusIcon(r.ok ? "ok" : "fail")}<strong>${head}</strong></div>
    ${r.restartRequired ? html`<p class="bt-warn" role="status">${r.pendingFiles?.length ?? 0} file(s) were in use by the running InfiniBot. They're already checked and waiting; InfiniBot restarts by itself to put them in place. If it doesn't, restart InfiniBot to finish the import.</p>` : nothing}
    ${r.error ? html`<p class="bt-err">${r.error}</p>` : nothing}
    <ul class="bt-checks">${r.checks.map((c) => html`<li>${statusIcon(c.status)}<span><b>${c.label}</b> ${c.detail}</span></li>`)}</ul>
    <div class="bt-table-wrap"><table class="bt-table">
      <thead><tr><th></th><th>Component</th><th>Mode</th><th>In bundle</th><th>${r.dryRun ? "Same" : "Written"}</th><th>Kept</th>${r.dryRun ? nothing : html`<th>Verified</th>`}</tr></thead>
      <tbody>${r.components.map(
        (c) => html`<tr>
          <td>${statusIcon(c.status)}</td><td>${c.label}${c.note ? html`<div class="bt-note">${c.note}</div>` : nothing}</td>
          <td>${r.dryRun && c.id !== "plugins"
            ? html`<select class="bt-select" aria-label="Mode for ${c.label}" @change=${(e: Event) => {
                S.importModes[c.id] = (e.target as HTMLSelectElement).value;
                void inspectUpload();
              }}>
                ${["auto", "merge", "replace", "skip"].map((m) => html`<option value=${m} ?selected=${(S.importModes[c.id] ?? "auto") === m}>${m === "auto" ? `auto (${c.mode})` : m}</option>`)}
              </select>`
            : c.mode}</td>
          <td>${c.expected}</td><td>${r.dryRun ? c.same : c.written}</td><td>${c.keptTarget || ""}${c.merged ? html`<div class="bt-note">${c.merged} merged</div>` : nothing}</td>${r.dryRun ? nothing : html`<td>${c.verified}</td>`}
        </tr>`,
      )}</tbody></table></div>
    ${r.plugins.length
      ? html`<div class="bt-chips">${r.plugins.map(
          (p) => html`<span class="bt-chip ${p.check.available ? "" : "bad"}" title=${p.error ?? p.check.reason ?? p.check.how}>${p.id}${p.version ? html`<small>${p.version}</small>` : nothing} · ${p.installed ? "downloaded" : p.check.how}</span>`,
        )}</div>`
      : nothing}
    ${r.channels.length
      ? html`<div class="bt-channels">${r.channels.map(
          (c) => html`<label class="bt-channel">
            <span class="bt-channel-name">${c.id}</span>
            ${r.dryRun
              ? html`<span class="bt-seg" role="radiogroup" aria-label="${c.id} move or copy">${["move", "copy", "skip"].map(
                  (m) => html`<button type="button" class=${(S.importChannels[c.id] ?? c.mode) === m ? "on" : ""} @click=${() => {
                    S.importChannels[c.id] = m;
                    void inspectUpload();
                  }}>${m}</button>`,
                )}</span>`
              : html`<span>${c.mode}</span>`}
            <span class="bt-note">${c.note}</span>
          </label>`,
        )}</div>`
      : nothing}
    ${r.infinitrade.present ? html`<p class="bt-trade">${lockIcon} Infinitrade: ${r.infinitrade.note}</p>` : nothing}
    ${!r.dryRun && r.ok ? renderKept(r.importId, r.keptPluginData, { local: opts.local !== false }) : nothing}
    <p class="bt-note">Memory: ${r.memory.detail}</p>
  </div>`;
}

function renderInventory(): TemplateResult {
  const inv = S.inventory;
  if (S.loadingInventory && !inv) return html`<div class="bt-skeleton" aria-busy="true">Counting everything in this instance…</div>`;
  if (S.inventoryError) return html`<p class="bt-err">${S.inventoryError}</p>`;
  if (!inv) return html``;
  const real = inv.components.filter((c) => c.id !== "machine");
  const machine = inv.components.find((c) => c.id === "machine");
  return html`
    <div class="bt-stats">
      <div class="bt-stat"><span>${inv.totals.files.toLocaleString()}</span><small>files</small></div>
      <div class="bt-stat"><span>${fmtBytes(inv.totals.bytes)}</span><small>to move</small></div>
      <div class="bt-stat"><span>${inv.plugins.length}</span><small>plugins</small></div>
      <div class="bt-stat"><span>${inv.channels.length}</span><small>channels</small></div>
    </div>
    <details class="bt-details">
      <summary>Show all ${real.length} components${machine ? html` and what stays on this machine` : nothing}</summary>
    <div class="bt-table-wrap"><table class="bt-table bt-inventory">
      <thead><tr><th></th><th>What</th><th>Kind</th><th>Files</th><th>Size</th></tr></thead>
      <tbody>${real.map(
        (c) => html`<tr><td>${statusIcon(c.files || c.id === "plugins" ? "ok" : "skipped")}</td><td>${c.label}</td><td><span class="bt-class ${c.class}">${c.class === "must" ? "always" : c.class}</span></td><td>${c.files.toLocaleString()}</td><td>${fmtBytes(c.bytes)}</td></tr>`,
      )}
      ${machine ? html`<tr class="bt-muted-row"><td>${statusIcon("skipped")}</td><td>${machine.label}</td><td><span class="bt-class machine">this machine</span></td><td>${machine.files.toLocaleString()}</td><td>${fmtBytes(machine.bytes)}</td></tr>` : nothing}
      </tbody></table></div>
    </details>
    ${inv.infinitrade.present
      ? html`<p class="bt-trade">${lockIcon} Infinitrade: ${inv.infinitrade.sources} source(s), ${inv.infinitrade.routes} route(s), ${inv.infinitrade.strategies} strategy file(s), ${inv.infinitrade.journalEntries} journal entries. LIVE trading arrives switched off on the other instance, and you re-arm it there with the typed phrase.</p>`
      : nothing}
    ${inv.uncovered.length ? html`<p class="bt-note">Also carried as-is: ${inv.uncovered.join(", ")}</p>` : nothing}
  `;
}

function presetPicker(value: string, onPick: (v: string) => void, withCustom: boolean): TemplateResult {
  const opts: [string, string][] = [
    ["full", "Everything"],
    ["essentials", "Essentials"],
    ["settings-only", "Settings only"],
    ...(withCustom ? ([["custom", "Choose…"]] as [string, string][]) : []),
  ];
  return html`<div class="bt-seg" role="radiogroup">${opts.map(
    ([v, l]) => html`<button type="button" role="radio" aria-checked=${value === v} class=${value === v ? "on" : ""} @click=${() => onPick(v)}>${l}</button>`,
  )}</div>`;
}

export function renderBackupTransfer(state: { requestUpdate?: () => void }, client: GatewayBrowserClient): TemplateResult {
  S.client = client;
  S.update = () => state.requestUpdate?.();
  if (!S.loaded) {
    S.loaded = true;
    void loadAll();
  }
  const inv = S.inventory;
  const exportResult = S.exportJob?.status === "done" ? (S.exportJob.result as { file: string; bytes: number; download: string } | undefined) : undefined;
  const sendResult = S.sendJob?.status === "done" ? (S.sendJob.result as { bytes: number; target: string; report: Report | null; channelsReleased: string[] } | undefined) : undefined;
  return html`
    ${styles}
    <div class="bt-page">
      <header class="bt-hero">
        <div class="bt-hero-icon">${transferIcon}</div>
        <div>
          <h1>Backup &amp; Transfer</h1>
          <p>Move everything in this InfiniBot (agents, chats, memory, plugins and their data, settings and connected accounts) to another one: your desktop, a cloud workspace or another computer. Every file is checked when it arrives, and you can undo any import.</p>
        </div>
      </header>
      ${S.error ? html`<div class="bt-banner bt-fail-bg" role="alert">${S.error}<button class="bt-x" @click=${() => ((S.error = ""), rerender())} aria-label="Dismiss">×</button></div>` : nothing}
      ${S.toast ? html`<div class="bt-banner bt-ok-bg" role="status">${S.toast}</div>` : nothing}

      ${renderWizard()}

      <details class="bt-adv"><summary>Send or receive by hand (advanced: per-part choices, passphrase, addresses)</summary>
      <div class="bt-grid">
        <section class="bt-card">
          <div class="bt-card-head"><span class="bt-ico">${icons.send}</span><h2>Send to another instance</h2></div>
          <p class="bt-sub">On the other InfiniBot, open this page and click <b>Make a code</b>. Then paste the code here.</p>
          <textarea class="bt-input bt-code-in" rows="2" placeholder="IBT1.…" .value=${S.sendCode} @input=${(e: Event) => (S.sendCode = (e.target as HTMLTextAreaElement).value)} aria-label="Transfer code"></textarea>
          ${presetPicker(S.sendPreset, (v) => ((S.sendPreset = v), rerender()), false)}
          <label class="bt-field"><span class="bt-lbl">${lockIcon} Passphrase for accounts &amp; keys</span><small>(optional, at least 8 characters)</small>
            <input class="bt-input" type="password" autocomplete="new-password" .value=${S.sendPass} @input=${(e: Event) => (S.sendPass = (e.target as HTMLInputElement).value)} /></label>
          <div class="bt-field">Channels (Telegram, Discord…)
            <div class="bt-seg">${[
              ["move", "Move (switch off here)"],
              ["copy", "Copy (arrives switched off)"],
            ].map(([v, l]) => html`<button type="button" class=${S.sendChannels === v ? "on" : ""} @click=${() => ((S.sendChannels = v as string), rerender())}>${l}</button>`)}</div>
            <small class="bt-note">A bot can only be connected to one instance at a time.</small></div>
          ${modePicker("send")}
          <div class="bt-row">
            <button class="bt-ghost" @click=${() => void testConnection()} ?disabled=${S.testing || S.sendJob?.status === "running"}>${S.testing ? "Testing…" : "Test connection"}</button>
            <button class="bt-primary" @click=${() => void sendNow()} ?disabled=${S.sendJob?.status === "running"}>${icons.send} Send now</button>
          </div>
          ${S.testResult ? renderProbe(S.testResult) : nothing}
          ${progress(S.sendJob, "Send progress")}
          ${sendResult ? html`<p class="bt-note">Sent ${fmtBytes(sendResult.bytes)} to ${sendResult.target}.${sendResult.channelsReleased.length ? ` Switched off here: ${sendResult.channelsReleased.join(", ")}.` : ""}</p>${sendResult.report ? renderReport(sendResult.report, { local: false }) : nothing}` : nothing}
        </section>

        <section class="bt-card">
          <div class="bt-card-head"><span class="bt-ico">${icons.download}</span><h2>Receive here</h2></div>
          <p class="bt-sub">Make a one-time code (it lasts an hour) and paste it on the instance you're moving from.</p>
          ${S.pairCode
            ? html`<div class="bt-pair">
                <div class="bt-qr" aria-label="QR code">${unsafeHTML(renderQrSvg(S.pairCode, { cell: 3, pad: 2 }))}</div>
                <div class="bt-pair-side">
                  <code class="bt-code">${S.pairCode.slice(0, 26)}…</code>
                  <button class="bt-ghost" @click=${() => void navigator.clipboard.writeText(S.pairCode).then(() => toast("Code copied"))}>Copy code</button>
                  <small class="bt-note">Expires ${new Date(S.pairExpires).toLocaleTimeString()} · ${S.pairStatus}</small>
                  <button class="bt-ghost" @click=${() => void call("transfer.pair.revoke", { id: S.pairId }).then(() => ((S.pairCode = ""), (S.pairId = ""), rerender()))}>Cancel code</button>
                </div>
              </div>
              <div class="bt-addrs">
                <span class="bt-lbl">The code tells the other computer to reach this one at:</span>
                ${S.pairAddresses.length
                  ? html`<ul>${S.pairAddresses.map((a) => html`<li><code>${a.url}</code> <small>${a.label}</small></li>`)}</ul>`
                  : html`<p class="bt-warn">No address another computer can reach. Start Tailscale on this computer and click <b>Refresh</b>, or add an address below.</p>`}
                ${S.pairLocal.length ? html`<small class="bt-note">Same computer only: ${S.pairLocal.map((a) => a.url).join(", ")}</small>` : nothing}
                ${S.pairWarnings.map((w) => html`<p class="bt-warn">${w}</p>`)}
                <div class="bt-row">
                  <input class="bt-input" placeholder="Add an address, e.g. 100.101.102.103:${S.pairListener?.port ?? 18799}" .value=${S.pairManualInput} @input=${(e: Event) => (S.pairManualInput = (e.target as HTMLInputElement).value)} @keydown=${(e: KeyboardEvent) => e.key === "Enter" && void addManualAddress()} aria-label="Add an address" />
                  <button class="bt-ghost" @click=${() => void addManualAddress()} ?disabled=${S.pairBusy}>Add</button>
                  <button class="bt-ghost" @click=${() => void createCode({ keepManual: true })} ?disabled=${S.pairBusy}>Refresh</button>
                </div>
                ${S.pairFirewall
                  ? html`<details class="bt-fw"><summary>Firewall</summary><p class="bt-note">${S.pairFirewall.note}</p>
                      ${S.pairFirewall.command ? html`<div class="bt-row"><button class="bt-ghost" @click=${() => void allowFirewall()}>Allow through firewall</button></div><code class="bt-code">${S.pairFirewall.command}</code>` : nothing}</details>`
                  : nothing}
              </div>
              ${modePicker("pair")}
              ${S.pairReport ? renderReport(S.pairReport) : nothing}`
            : html`${modePicker("pair")}<button class="bt-primary" @click=${() => void createCode()} ?disabled=${S.pairBusy}>${transferIcon} ${S.pairBusy ? "Making a code…" : "Make a code"}</button>`}
        </section>
      </div>
      </details>

      <div class="bt-grid">
        <section class="bt-card">
          <div class="bt-card-head"><span class="bt-ico">${icons.download}</span><h2>Export to a file</h2></div>
          ${presetPicker(S.preset, (v) => ((S.preset = v), rerender()), true)}
          ${S.preset === "custom" && inv
            ? html`<div class="bt-checks-grid">${inv.components.filter((c) => c.id !== "machine").map(
                (c) => html`<label class="bt-check"><input type="checkbox" .checked=${S.custom.has(c.id)} @change=${(e: Event) => {
                  if ((e.target as HTMLInputElement).checked) S.custom.add(c.id);
                  else S.custom.delete(c.id);
                  rerender();
                }} />${c.label}<small>${fmtBytes(c.bytes)}</small></label>`,
              )}</div>`
            : nothing}
          <label class="bt-field"><span class="bt-lbl">${lockIcon} Passphrase for accounts &amp; keys</span><small>Without one, keys and logins are left out. They're never saved unencrypted.</small>
            <input class="bt-input" type="password" autocomplete="new-password" placeholder="At least 8 characters" .value=${S.exportPass} @input=${(e: Event) => (S.exportPass = (e.target as HTMLInputElement).value)} />
            ${S.exportPass ? html`<input class="bt-input" type="password" autocomplete="new-password" placeholder="Repeat passphrase" .value=${S.exportPass2} @input=${(e: Event) => (S.exportPass2 = (e.target as HTMLInputElement).value)} />` : nothing}</label>
          <button class="bt-primary" @click=${() => void doExport()} ?disabled=${S.exportJob?.status === "running"}>${icons.download} Export</button>
          ${progress(S.exportJob, "Export progress")}
          ${exportResult ? html`<button class="bt-ghost bt-dl" @click=${() => void downloadExport(exportResult.download, exportResult.file)}>${icons.download} Download ${exportResult.file} (${fmtBytes(exportResult.bytes)})</button>` : nothing}
        </section>

        <section class="bt-card">
          <div class="bt-card-head"><span class="bt-ico">${icons.upload}</span><h2>Import a file</h2></div>
          <label class="bt-drop ${S.dragOver ? "over" : ""}"
            @dragover=${(e: DragEvent) => { e.preventDefault(); if (!S.dragOver) { S.dragOver = true; rerender(); } }}
            @dragleave=${() => ((S.dragOver = false), rerender())}
            @drop=${(e: DragEvent) => { e.preventDefault(); S.dragOver = false; const f = e.dataTransfer?.files?.[0]; if (f) void uploadFile(f); }}>
            <input type="file" accept=".ibbundle,.zip" hidden @change=${(e: Event) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void uploadFile(f); }} />
            ${icons.upload}<span>${S.uploading ? `Uploading… ${S.uploadPct}%` : S.upload ? `${S.upload.name} · ${fmtBytes(S.upload.bytes)}` : "Drop an .ibbundle (or an old backup .zip), or click to choose one"}</span>
          </label>
          ${S.upload
            ? html`<label class="bt-field"><span class="bt-lbl">${lockIcon} Passphrase</span><small>(if it was exported with one)</small>
                <input class="bt-input" type="password" .value=${S.importPass} @input=${(e: Event) => (S.importPass = (e.target as HTMLInputElement).value)} /></label>
                <div class="bt-row">
                  <button class="bt-ghost" @click=${() => void inspectUpload()} ?disabled=${S.importJob?.status === "running"}>Check again</button>
                  <button class="bt-primary" @click=${() => void applyImport()} ?disabled=${S.importJob?.status === "running" || !S.importReport?.ok}>${icons.upload} Import</button>
                </div>`
            : nothing}
          ${progress(S.importJob, "Import progress")}
          ${S.importReport ? renderReport(S.importReport) : nothing}
        </section>
      </div>

      <section class="bt-card">
        <div class="bt-card-head"><span class="bt-ico">${icons.database}</span><h2>What's in this instance</h2>
          <button class="bt-ghost" @click=${() => void loadAll()} ?disabled=${S.loadingInventory}>${icons.refresh} Recount</button></div>
        ${renderInventory()}
      </section>

      <section class="bt-card">
        <div class="bt-card-head"><span class="bt-ico">${clockIcon}</span><h2>Automatic backups</h2>
          ${S.schedule ? html`<label class="bt-switch"><input type="checkbox" .checked=${S.schedule.enabled} @change=${(e: Event) => void saveSchedule({ enabled: (e.target as HTMLInputElement).checked })} /><span></span>${S.schedule.enabled ? "On" : "Off"}</label>` : nothing}</div>
        ${S.schedule
          ? html`<div class="bt-sched">
              <label class="bt-field">Every <select class="bt-select" @change=${(e: Event) => void saveSchedule({ everyHours: Number((e.target as HTMLSelectElement).value) })}>
                ${[6, 12, 24, 72, 168].map((h) => html`<option value=${h} ?selected=${S.schedule!.everyHours === h}>${h < 24 ? `${h} hours` : h === 24 ? "day" : h === 72 ? "3 days" : "week"}</option>`)}</select></label>
              <label class="bt-field">Keep <select class="bt-select" @change=${(e: Event) => void saveSchedule({ keep: Number((e.target as HTMLSelectElement).value) })}>
                ${[3, 7, 14, 30].map((k) => html`<option value=${k} ?selected=${S.schedule!.keep === k}>${k} newest</option>`)}</select></label>
              <label class="bt-field bt-wide">Folder <input class="bt-input" .value=${S.schedule.dir} @change=${(e: Event) => void saveSchedule({ dir: (e.target as HTMLInputElement).value })} /></label>
              <label class="bt-field bt-wide"><span class="bt-lbl">${lockIcon} ${S.schedule.encrypted ? "Accounts & keys included (encrypted)" : "Passphrase to include accounts & keys"}</span>
                <span class="bt-row"><input class="bt-input" type="password" placeholder=${S.schedule.encrypted ? "•••••••• (set)" : "At least 8 characters"} .value=${S.schedulePass} @input=${(e: Event) => (S.schedulePass = (e.target as HTMLInputElement).value)} />
                <button class="bt-ghost" @click=${() => void saveSchedule({ passphrase: S.schedulePass }).then(() => (S.schedulePass = ""))} ?disabled=${S.schedulePass.length < 8}>Save</button>
                ${S.schedule.encrypted ? html`<button class="bt-ghost" @click=${() => void saveSchedule({ clearPassphrase: true })}>Remove</button>` : nothing}</span></label>
              <label class="bt-field bt-wide">Also send a copy to another instance (for example your cloud workspace) <small>On that instance run <code>infinibot transfer receive --backup-inbox</code> and paste its code here.</small>
                <span class="bt-row"><input class="bt-input" placeholder=${S.schedule.remote ? "Connected — paste a new code to change" : "IBT1.… (optional)"} .value=${S.scheduleRemote} @input=${(e: Event) => (S.scheduleRemote = (e.target as HTMLInputElement).value)} />
                <button class="bt-ghost" @click=${() => void saveSchedule({ remoteCode: S.scheduleRemote }).then(() => (S.scheduleRemote = ""))}>Save</button></span></label>
            </div>
            <div class="bt-row">
              <button class="bt-primary" @click=${() => void backupNow()} ?disabled=${S.scheduleJob?.status === "running"}>${clockIcon} Back up now</button>
              ${S.schedule.lastRunAt ? html`<span class="bt-note">${statusIcon(S.schedule.lastResult?.ok ? "ok" : "fail")} Last backup ${new Date(S.schedule.lastRunAt).toLocaleString()}${S.schedule.lastResult?.bytes ? ` · ${fmtBytes(S.schedule.lastResult.bytes)}` : ""}${S.schedule.lastResult?.error ? ` · ${S.schedule.lastResult.error}` : ""}${S.schedule.lastResult?.remote ? ` · copy: ${S.schedule.lastResult.remote}` : ""}</span>` : html`<span class="bt-note">No backups yet.</span>`}
            </div>
            ${progress(S.scheduleJob, "Backup progress")}`
          : html`<div class="bt-skeleton">Loading…</div>`}
      </section>

      ${S.imports.length
        ? html`<section class="bt-card">
            <div class="bt-card-head"><span class="bt-ico">${icons.shieldCheck}</span><h2>Recent imports</h2></div>
            <ul class="bt-imports">${S.imports.map(
              (i) => html`<li>${statusIcon(i.rolledBack ? "skipped" : i.ok ? "ok" : "fail")}<code>${i.importId}</code>
                <span class="bt-note">${i.rolledBack ? "undone" : i.ok ? "imported" : (i.error ?? "failed")}</span>
                ${i.ok && !i.rolledBack ? html`<button class="bt-ghost" @click=${() => void undoImport(i.importId)}>Undo</button>` : nothing}
                ${i.ok && !i.rolledBack ? renderKept(i.importId, i.keptPluginData, { local: true }) : nothing}</li>`,
            )}</ul>
          </section>`
        : nothing}
      <p class="bt-foot">You can also do this from the command line: <code>infinibot export</code> · <code>infinibot import --dry-run</code> · <code>infinibot transfer send &lt;code&gt;</code></p>
    </div>
  `;
}

const styles = html`<style>
  .mw { gap: 14px; border-color: color-mix(in srgb, var(--bt-gold) 40%, var(--border)); box-shadow: 0 16px 44px color-mix(in srgb, var(--bt-gold) 9%, transparent); }
  .mw-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 12px; }
  .mw-tiles.two { grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); }
  .mw-tile { all: unset; box-sizing: border-box; cursor: pointer; display: flex; flex-direction: column; gap: 6px; padding: 16px; border-radius: 14px; border: 1px solid var(--bt-line); background: color-mix(in srgb, var(--bg-elevated) 70%, transparent); transition: border-color .15s, transform .15s; min-height: 120px; }
  .mw-tile:hover, .mw-tile:focus-visible { border-color: color-mix(in srgb, var(--bt-gold) 65%, transparent); transform: translateY(-1px); outline: none; }
  .mw-tile.primary { background: radial-gradient(120% 140% at 0% 0%, color-mix(in srgb, var(--bt-gold) 16%, transparent), transparent 65%), color-mix(in srgb, var(--bg-elevated) 70%, transparent); border-color: color-mix(in srgb, var(--bt-gold) 45%, transparent); }
  .mw-tile b { font-size: 15px; } .mw-tile small { color: var(--muted); line-height: 1.45; font-size: 12.5px; }
  .mw-tile-ico { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; color: var(--bt-gold); background: color-mix(in srgb, var(--bt-gold) 12%, transparent); }
  .mw-q { margin: 0; font-weight: 600; }
  .mw-back { align-self: flex-start; }
  .mw-steps { display: flex; gap: 8px; flex-wrap: wrap; font-size: 12px; color: var(--muted); }
  .mw-steps span { padding: 4px 10px; border-radius: 99px; border: 1px solid var(--bt-line); }
  .mw-steps span.on { color: var(--text); border-color: color-mix(in srgb, var(--bt-gold) 55%, transparent); background: color-mix(in srgb, var(--bt-gold) 12%, transparent); }
  .mw-recv { display: flex; gap: 18px; flex-wrap: wrap; align-items: flex-start; }
  .mw-qr { flex: none; background: #fff; padding: 10px; border-radius: 12px; line-height: 0; }
  .mw-qr svg { width: 196px; height: 196px; }
  .mw-recv-side { flex: 1 1 280px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
  .mw-recv-side p { margin: 0; line-height: 1.5; }
  .mw-conns, .mw-check { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .mw-conn { display: grid; grid-template-columns: 12px auto 1fr; gap: 8px; align-items: baseline; font-size: 13px; }
  .mw-conn small { color: var(--muted); }
  .mw-led { width: 9px; height: 9px; border-radius: 99px; background: var(--muted); align-self: center; }
  .mw-conn.ok .mw-led { background: #4ade80; box-shadow: 0 0 8px #4ade80; } .mw-conn.wait .mw-led { background: #fbbf24; } .mw-conn.fail .mw-led { background: #ef4444; } .mw-conn.off .mw-led { opacity: .4; }
  .mw-opt { display: flex; gap: 10px; align-items: flex-start; padding: 12px; border-radius: 12px; border: 1px solid var(--bt-line); background: color-mix(in srgb, var(--bg-elevated) 60%, transparent); font-size: 13.5px; cursor: pointer; }
  .mw-opt input { margin-top: 3px; accent-color: var(--bt-gold); width: 16px; height: 16px; }
  .mw-opt small { display: block; color: var(--muted); margin-top: 3px; line-height: 1.45; }
  .mw-warnbox { margin: 0; padding: 10px 12px; border-radius: 12px; border: 1px solid color-mix(in srgb, #fbbf24 45%, transparent); background: color-mix(in srgb, #fbbf24 10%, transparent); font-size: 13px; line-height: 1.45; }
  .mw-go { min-width: 180px; justify-content: center; }
  .mw-bar { height: 30px; }
  .mw-via { margin: 0; font-size: 13px; color: var(--muted); }
  .mw-via b { color: var(--text); }
  .mw-result { display: flex; flex-direction: column; gap: 10px; padding: 14px; border-radius: 14px; border: 1px solid var(--bt-line); }
  .mw-result.ok { border-color: color-mix(in srgb, #4ade80 40%, transparent); background: color-mix(in srgb, #4ade80 6%, transparent); }
  .mw-result.fail { border-color: color-mix(in srgb, #ef4444 45%, transparent); background: color-mix(in srgb, #ef4444 6%, transparent); }
  .mw-result h3 { margin: 0; font-size: 15px; }
  .mw-ci { display: grid; grid-template-columns: 24px 1fr auto; gap: 10px; align-items: center; padding: 8px 10px; border-radius: 10px; background: color-mix(in srgb, var(--bg-elevated) 55%, transparent); }
  .mw-ci-txt { display: flex; flex-direction: column; min-width: 0; } .mw-ci-txt small { color: var(--muted); }
  .mw-tick { width: 22px; height: 22px; border-radius: 99px; display: grid; place-items: center; font-weight: 700; font-size: 12px; background: color-mix(in srgb, var(--border) 70%, transparent); color: var(--muted); }
  .mw-ci.ok .mw-tick { background: #4ade80; color: #10301a; } .mw-ci.fail .mw-tick { background: #ef4444; color: #fff; } .mw-ci.warn .mw-tick { background: #fbbf24; color: #2a1d00; }
  .mw-fix { min-height: 32px; padding: 5px 12px; }
  .mw-fix-hint { color: var(--muted); font-size: 12px; }
  .bt-adv > summary { cursor: pointer; color: var(--muted); font-size: 13px; padding: 6px 2px; }
  .bt-adv[open] > summary { margin-bottom: 12px; }
  .bt-page { --bt-gold: var(--glass-gold, var(--g-primary, #d4af37)); --bt-line: color-mix(in srgb, var(--bt-gold) 18%, var(--border)); width: 100%; box-sizing: border-box; max-width: 1180px; margin: 0 auto; padding: 20px 20px 48px; color: var(--text); display: flex; flex-direction: column; gap: 18px; }
  .bt-hero { display: flex; gap: 16px; align-items: flex-start; padding: 22px; border-radius: 18px; border: 1px solid var(--bt-line); background: radial-gradient(120% 140% at 0% 0%, color-mix(in srgb, var(--bt-gold) 14%, transparent), transparent 60%), color-mix(in srgb, var(--panel) 82%, transparent); box-shadow: 0 18px 48px color-mix(in srgb, var(--bg) 45%, transparent); }
  .bt-hero h1 { margin: 0 0 6px; font-size: 22px; letter-spacing: -0.01em; }
  .bt-hero p { margin: 0; color: var(--muted); line-height: 1.5; max-width: 78ch; }
  .bt-hero-icon { flex: none; width: 46px; height: 46px; border-radius: 14px; display: grid; place-items: center; color: var(--bt-gold); background: color-mix(in srgb, var(--bt-gold) 14%, transparent); border: 1px solid color-mix(in srgb, var(--bt-gold) 40%, transparent); box-shadow: 0 0 24px color-mix(in srgb, var(--bt-gold) 22%, transparent); }
  .bt-grid { display: grid; align-items: start; grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr)); gap: 18px; }
  .bt-card { padding: 18px; border-radius: 16px; border: 1px solid var(--bt-line); background: color-mix(in srgb, var(--panel) 80%, transparent); backdrop-filter: blur(18px) saturate(140%); display: flex; flex-direction: column; gap: 12px; min-width: 0; }
  .bt-card-head { display: flex; align-items: center; gap: 10px; }
  .bt-card-head h2 { margin: 0; font-size: 16px; flex: 1; }
  .bt-ico { width: 32px; height: 32px; border-radius: 10px; display: grid; place-items: center; color: var(--bt-gold); background: color-mix(in srgb, var(--bt-gold) 12%, transparent); border: 1px solid color-mix(in srgb, var(--bt-gold) 30%, transparent); }
  .bt-sub, .bt-note { color: var(--muted); font-size: 12.5px; margin: 0; line-height: 1.45; }
  .bt-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
  .bt-stat { padding: 12px; border-radius: 12px; border: 1px solid var(--bt-line); background: color-mix(in srgb, var(--bg-elevated) 70%, transparent); display: flex; flex-direction: column; }
  .bt-stat span { font-size: 20px; font-weight: 650; font-variant-numeric: tabular-nums; }
  .bt-stat small { color: var(--muted); }
  .bt-table-wrap { overflow-x: auto; border-radius: 12px; border: 1px solid var(--bt-line); }
  .bt-table { width: 100%; border-collapse: collapse; font-size: 13px; }
  .bt-table th, .bt-table td { padding: 8px 10px; text-align: left; border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent); vertical-align: top; }
  .bt-table th { font-weight: 600; color: var(--muted); font-size: 12px; background: color-mix(in srgb, var(--bg-elevated) 60%, transparent); }
  .bt-table td:nth-child(n+4) { font-variant-numeric: tabular-nums; white-space: nowrap; }
  .bt-muted-row td { color: var(--muted); }
  .bt-class { font-size: 11px; padding: 2px 8px; border-radius: 99px; border: 1px solid var(--bt-line); white-space: nowrap; }
  .bt-class.secret { color: var(--bt-gold); border-color: color-mix(in srgb, var(--bt-gold) 45%, transparent); }
  .bt-class.optional { color: var(--muted); }
  .bt-class.machine { opacity: .7; }
  .bt-dot { display: inline-grid; place-items: center; width: 18px; height: 18px; border-radius: 99px; font-size: 11px; font-weight: 700; flex: none; }
  .bt-ok { color: #1a1a1a; background: #4ade80; } .bt-warn { color: #1a1a1a; background: #fbbf24; } .bt-fail { color: #fff; background: #ef4444; } .bt-muted { color: var(--muted); background: color-mix(in srgb, var(--border) 70%, transparent); }
  .bt-seg { display: flex; flex-wrap: wrap; max-width: 100%; gap: 4px; padding: 4px; border-radius: 12px; border: 1px solid var(--bt-line); background: color-mix(in srgb, var(--bg-elevated) 60%, transparent); }
  .bt-seg button { flex: 1 1 auto; white-space: nowrap; border: 0; background: transparent; color: var(--muted); padding: 7px 12px; border-radius: 9px; cursor: pointer; font: inherit; font-size: 13px; min-height: 36px; }
  .bt-seg button.on { color: var(--text); background: color-mix(in srgb, var(--bt-gold) 18%, var(--panel)); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--bt-gold) 45%, transparent); }
  .bt-field { display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
  .bt-lbl { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; }
  .bt-lbl svg, .bt-trade svg { flex: none; color: var(--bt-gold); }
  .bt-field small { color: var(--muted); font-weight: 400; }
  .bt-input, .bt-select { font: inherit; font-size: 14px; color: var(--text); background: color-mix(in srgb, var(--bg) 60%, transparent); border: 1px solid var(--bt-line); border-radius: 10px; padding: 9px 11px; min-height: 40px; width: 100%; box-sizing: border-box; }
  .bt-select { width: auto; min-height: 34px; padding: 5px 8px; }
  .bt-code-in { font-family: var(--font-mono, ui-monospace, monospace); font-size: 12px; resize: vertical; }
  .bt-input:focus, .bt-select:focus { outline: 2px solid color-mix(in srgb, var(--bt-gold) 55%, transparent); outline-offset: 1px; }
  .bt-primary, .bt-ghost { display: inline-flex; align-items: center; gap: 8px; justify-content: center; font: inherit; font-size: 14px; border-radius: 11px; padding: 9px 16px; min-height: 42px; cursor: pointer; }
  .bt-primary { color: #17130a; font-weight: 650; border: 1px solid color-mix(in srgb, var(--bt-gold) 70%, #000); background: linear-gradient(180deg, color-mix(in srgb, var(--bt-gold) 92%, #fff), var(--bt-gold)); box-shadow: 0 8px 22px color-mix(in srgb, var(--bt-gold) 28%, transparent); align-self: flex-start; }
  .bt-primary:disabled, .bt-ghost:disabled { opacity: .5; cursor: not-allowed; }
  .bt-ghost { color: var(--text); background: color-mix(in srgb, var(--bg-elevated) 70%, transparent); border: 1px solid var(--bt-line); min-height: 36px; padding: 6px 12px; font-size: 13px; }
  .bt-addrs { display: grid; gap: 8px; margin-top: 4px; }
  .bt-addrs ul, .bt-advice { margin: 0; padding-left: 18px; display: grid; gap: 4px; font-size: 13px; }
  .bt-addrs code { font-family: var(--font-mono, ui-monospace, monospace); font-size: 12.5px; }
  .bt-addrs small { color: var(--muted); }
  .bt-warn { margin: 0; font-size: 12.5px; color: var(--warn, #e0a33a); line-height: 1.45; }
  .bt-probe { border: 1px solid var(--bt-line); border-radius: 12px; padding: 10px 12px; display: grid; gap: 8px; }
  .bt-probe.ok { border-color: color-mix(in srgb, var(--ok, #3fb950) 50%, transparent); }
  .bt-probe.fail { border-color: color-mix(in srgb, var(--danger, #f85149) 50%, transparent); }
  .bt-advice { color: var(--muted); }
  .bt-fw summary { cursor: pointer; font-size: 13px; color: var(--muted); }
  .bt-fw { display: grid; gap: 6px; }
  .bt-kept { display: grid; gap: 8px; margin-top: 10px; padding: 12px; border-radius: 12px; border: 1px solid color-mix(in srgb, var(--bt-gold) 35%, var(--border)); background: color-mix(in srgb, var(--bt-gold) 7%, transparent); }
  .bt-imports .bt-kept { flex-basis: 100%; }
  .bt-kept-head { font-size: 13.5px; }
  .bt-kept-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-start; justify-content: space-between; }
  .bt-kept-text { display: grid; gap: 2px; min-width: 0; flex: 1 1 240px; }
  .bt-kept-name { font-weight: 600; }
  .bt-kept-files { margin: 0; padding-left: 18px; display: grid; gap: 3px; font-size: 12.5px; }
  .bt-kept-files code { word-break: break-all; }
  .bt-primary.bt-sm { min-height: 36px; padding: 7px 12px; font-size: 13px; }
  .bt-modes .bt-table td:first-child { width: 100%; }
  .bt-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .bt-row .bt-input { flex: 1; min-width: 160px; }
  .bt-drop { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; text-align: center; padding: 26px 16px; border-radius: 14px; border: 1.5px dashed color-mix(in srgb, var(--bt-gold) 40%, var(--border)); color: var(--muted); cursor: pointer; transition: background .15s, border-color .15s; }
  .bt-drop.over, .bt-drop:hover { background: color-mix(in srgb, var(--bt-gold) 8%, transparent); border-color: var(--bt-gold); color: var(--text); }
  .bt-drop svg { width: 26px; height: 26px; color: var(--bt-gold); }
  .bt-progress { position: relative; height: 26px; border-radius: 9px; overflow: hidden; background: color-mix(in srgb, var(--bg-elevated) 80%, transparent); border: 1px solid var(--bt-line); }
  .bt-progress-bar { position: absolute; inset: 0 auto 0 0; background: linear-gradient(90deg, color-mix(in srgb, var(--bt-gold) 55%, transparent), var(--bt-gold)); transition: width .4s; }
  .bt-progress-bar.failed { background: #ef4444; }
  .bt-progress-label { position: relative; font-size: 12px; padding: 0 10px; line-height: 26px; mix-blend-mode: normal; }
  .bt-report { border-radius: 14px; padding: 14px; border: 1px solid var(--bt-line); background: color-mix(in srgb, var(--bg-elevated) 60%, transparent); display: flex; flex-direction: column; gap: 10px; }
  .bt-report.ok { border-color: color-mix(in srgb, #4ade80 40%, var(--border)); }
  .bt-report.fail { border-color: color-mix(in srgb, #ef4444 40%, var(--border)); }
  .bt-report-head { display: flex; gap: 8px; align-items: center; }
  .bt-checks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
  .bt-checks li { display: flex; gap: 8px; align-items: flex-start; }
  .bt-checks b { font-weight: 600; margin-right: 4px; }
  .bt-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .bt-chip { font-size: 12px; padding: 4px 10px; border-radius: 99px; border: 1px solid var(--bt-line); }
  .bt-chip small { margin-left: 4px; color: var(--muted); }
  .bt-chip.bad { border-color: #ef4444; }
  .bt-channels { display: flex; flex-direction: column; gap: 8px; }
  .bt-channel { display: grid; grid-template-columns: 90px auto 1fr; gap: 10px; align-items: center; }
  .bt-channel-name { font-weight: 600; text-transform: capitalize; }
  .bt-trade { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; margin: 0; padding: 10px 12px; border-radius: 10px; background: color-mix(in srgb, var(--bt-gold) 9%, transparent); border: 1px solid color-mix(in srgb, var(--bt-gold) 30%, transparent); }
  .bt-pair { display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
  .bt-qr { background: #fff; padding: 8px; border-radius: 12px; line-height: 0; }
  .bt-qr svg { width: 168px; height: 168px; }
  .bt-pair-side { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  .bt-code { font-family: var(--font-mono, ui-monospace, monospace); font-size: 12px; padding: 6px 8px; border-radius: 8px; background: color-mix(in srgb, var(--bg) 60%, transparent); border: 1px solid var(--bt-line); word-break: break-all; }
  .bt-checks-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 6px; }
  .bt-check { display: flex; gap: 8px; align-items: center; font-size: 13px; padding: 6px 8px; border-radius: 9px; border: 1px solid var(--bt-line); min-height: 36px; }
  .bt-check small { margin-left: auto; color: var(--muted); }
  .bt-sched { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; }
  .bt-sched .bt-wide { grid-column: 1 / -1; }
  .bt-switch { display: inline-flex; gap: 8px; align-items: center; font-size: 13px; cursor: pointer; }
  .bt-switch input { position: absolute; opacity: 0; width: 1px; height: 1px; }
  .bt-switch span { width: 40px; height: 22px; border-radius: 99px; background: color-mix(in srgb, var(--border) 90%, transparent); position: relative; transition: background .2s; }
  .bt-switch span::after { content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 99px; background: #fff; transition: transform .2s; }
  .bt-switch input:checked + span { background: var(--bt-gold); }
  .bt-switch input:checked + span::after { transform: translateX(18px); }
  .bt-switch input:focus-visible + span { outline: 2px solid var(--bt-gold); outline-offset: 2px; }
  .bt-imports { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .bt-imports li { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; font-size: 13px; }
  .bt-banner { white-space: pre-line; padding: 10px 14px; border-radius: 12px; display: flex; align-items: center; gap: 10px; font-size: 13.5px; }
  .bt-fail-bg { background: color-mix(in srgb, #ef4444 16%, var(--panel)); border: 1px solid color-mix(in srgb, #ef4444 45%, transparent); }
  .bt-ok-bg { background: color-mix(in srgb, #4ade80 14%, var(--panel)); border: 1px solid color-mix(in srgb, #4ade80 40%, transparent); }
  .bt-x { margin-left: auto; background: none; border: 0; color: inherit; font-size: 20px; cursor: pointer; min-width: 32px; min-height: 32px; }
  .bt-err { color: #f87171; margin: 0; font-size: 13px; }
  .bt-skeleton { padding: 18px; border-radius: 12px; color: var(--muted); background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--bt-gold) 7%, transparent), transparent); background-size: 200% 100%; animation: bt-shimmer 1.6s linear infinite; }
  @keyframes bt-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
  .bt-details summary { cursor: pointer; color: var(--bt-gold); font-size: 13px; padding: 6px 0; min-height: 32px; list-style: none; }
  .bt-details summary::before { content: "▸ "; }
  .bt-details[open] summary::before { content: "▾ "; }
  .bt-details[open] summary { margin-bottom: 8px; }
  .bt-foot { color: var(--muted); font-size: 12.5px; text-align: center; margin: 4px 0 0; }
  .bt-foot code, .bt-note code { font-size: 12px; }
  .bt-dl { align-self: flex-start; }
  @media (max-width: 640px) {
    .bt-page { padding: 12px 12px 96px; gap: 14px; }
    .bt-hero { padding: 16px; }
    .bt-hero h1 { font-size: 19px; }
    .bt-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .bt-card { padding: 14px; }
    .bt-primary { align-self: stretch; }
    .bt-channel { grid-template-columns: 1fr; }
    .bt-inventory th:nth-child(3), .bt-inventory td:nth-child(3) { display: none; }
  }
  @media (prefers-reduced-motion: reduce) { .bt-skeleton { animation: none; } .bt-progress-bar { transition: none; } }
</style>`;
