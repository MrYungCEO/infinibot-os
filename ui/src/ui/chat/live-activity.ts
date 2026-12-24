/**
 * Live agent activity for embedded chats (Workspace): the in-flight turn from
 * chat/live-turns.ts drawn as tool cards (name, target, running/done/error,
 * duration, expandable input/output, inline diff for edits), the streamed
 * text, and one compact status line ("Editing src/car.js · 12 tool calls · 1m 40s").
 *
 * Pure helpers first (node-testable), the Lit template last.
 */
import { html, nothing, type TemplateResult } from "lit";

import { icons } from "../icons";
import { renderToolStack } from "./tool-stack";
import { persistedToolCallIds, type LiveTool, type LiveTurn } from "./live-turns";
import { renderWcMarkdownBlock } from "./wc-turns";

export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${String(s % 60).padStart(2, "0")}s`;
}

function asRecord(v: unknown): Record<string, unknown> {
  if (v && typeof v === "object") return v as Record<string, unknown>;
  if (typeof v === "string") {
    try {
      const p = JSON.parse(v);
      if (p && typeof p === "object") return p as Record<string, unknown>;
    } catch {
      /* not json */
    }
  }
  return {};
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** Short "what is this call acting on": a file path, a command, a selector. */
export function toolTarget(name: string, args: unknown): string {
  const a = asRecord(args);
  const path = str(a.path) || str(a.file_path) || str(a.file) || str(a.filePath) || str(a.filename);
  if (path) return path.replace(/^.*\/(?=[^/]+\/[^/]+$)/, "");
  const cmd = str(a.command) || str(a.cmd);
  if (cmd) return cmd.replace(/\s+/g, " ").slice(0, 80);
  const sel = str(a.selector) || str(a.url) || str(a.query);
  if (sel) return sel.slice(0, 80);
  void name;
  return "";
}

const VERBS: Record<string, [string, string]> = {
  read: ["Reading", "Read"],
  write: ["Writing", "Wrote"],
  edit: ["Editing", "Edited"],
  exec: ["Running", "Ran"],
  bash: ["Running", "Ran"],
  process: ["Checking process", "Checked process"],
  preview_reload: ["Reloading preview", "Reloaded preview"],
  preview_navigate: ["Opening in preview", "Opened in preview"],
  preview_highlight: ["Highlighting", "Highlighted"],
  preview_click: ["Clicking", "Clicked"],
  preview_type: ["Typing in", "Typed in"],
  preview_scroll: ["Scrolling preview", "Scrolled preview"],
  preview_screenshot: ["Capturing preview", "Captured preview"],
  preview_console: ["Reading preview console", "Read preview console"],
  preview_dom: ["Inspecting", "Inspected"],
};

export function toolVerb(name: string, done: boolean): string {
  const v = VERBS[name];
  if (v) return done ? v[1] : v[0];
  const pretty = name.replace(/[_-]+/g, " ");
  return done ? `Ran ${pretty}` : `Running ${pretty}`;
}

export type DiffLine = { kind: "add" | "del" | "ctx"; text: string };

const MAX_DIFF_LINES = 60;

function lines(s: string): string[] {
  return s.length ? s.split("\n") : [];
}

/** Inline diff for an edit/write call, or null when the args carry no change. */
export function editDiff(name: string, args: unknown): DiffLine[] | null {
  const a = asRecord(args);
  const pairs: Array<[string, string]> = [];
  const oldS = a.oldText ?? a.old_string ?? a.oldString ?? a.old_str;
  const newS = a.newText ?? a.new_string ?? a.newString ?? a.new_str;
  if (typeof oldS === "string" && typeof newS === "string") pairs.push([oldS, newS]);
  if (Array.isArray(a.edits)) {
    for (const e of a.edits) {
      const r = asRecord(e);
      const o = r.oldText ?? r.old_string ?? r.oldString;
      const n = r.newText ?? r.new_string ?? r.newString;
      if (typeof o === "string" && typeof n === "string") pairs.push([o, n]);
    }
  }
  if (!pairs.length && name === "write" && typeof a.content === "string") pairs.push(["", a.content]);
  if (!pairs.length) return null;
  const out: DiffLine[] = [];
  for (const [o, n] of pairs) {
    // Trim the shared prefix/suffix lines so a one-line change in a big
    // block reads as one removed + one added line.
    const ol = lines(o);
    const nl = lines(n);
    let p = 0;
    while (p < ol.length && p < nl.length && ol[p] === nl[p]) p++;
    let s = 0;
    while (s < ol.length - p && s < nl.length - p && ol[ol.length - 1 - s] === nl[nl.length - 1 - s]) s++;
    if (p > 0) out.push({ kind: "ctx", text: ol[p - 1]! });
    for (const t of ol.slice(p, ol.length - s)) out.push({ kind: "del", text: t });
    for (const t of nl.slice(p, nl.length - s)) out.push({ kind: "add", text: t });
    if (s > 0) out.push({ kind: "ctx", text: ol[ol.length - s]! });
  }
  if (out.length > MAX_DIFF_LINES) {
    const extra = out.length - MAX_DIFF_LINES;
    return [...out.slice(0, MAX_DIFF_LINES), { kind: "ctx", text: `… ${extra} more lines` }];
  }
  return out;
}

/** Tool calls of the turn on screen: those already persisted after the last user message + live ones. */
export function turnToolCount(messages: unknown[], live: LiveTool[]): number {
  const list = messages ?? [];
  let from = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i] as { role?: string } | undefined;
    if (m && String(m.role ?? "").toLowerCase() === "user") {
      from = i + 1;
      break;
    }
  }
  const ids = persistedToolCallIds(list.slice(from));
  for (const t of live) ids.add(t.toolCallId);
  return ids.size;
}

export function liveStatusLine(
  turn: LiveTurn | undefined,
  toolCount: number,
  now = Date.now(),
  extra: { startedAt?: number; notice?: string | null } = {},
): string {
  const started = turn?.startedAt ?? extra.startedAt ?? now;
  const running = [...(turn?.tools ?? [])].reverse().find((t) => !t.endedAt);
  const head = running
    ? `${toolVerb(running.name, false)}${toolTarget(running.name, running.args) ? ` ${toolTarget(running.name, running.args)}` : ""}`
    : turn?.text
      ? "Writing the reply"
      : extra.notice?.trim() || "Thinking";
  const parts = [head];
  if (toolCount > 0) parts.push(`${toolCount} tool call${toolCount === 1 ? "" : "s"}`);
  parts.push(formatElapsed(now - started));
  return parts.join(" · ");
}

export type LiveActivityOpts = {
  turn: LiveTurn | undefined;
  /** Raw chat.history of the session (to hide tools already persisted). */
  messages: unknown[];
  /** Run is known to be in flight even though no live events arrived yet. */
  working: boolean;
  openIds: ReadonlySet<string>;
  onToggle: (id: string, open: boolean) => void;
  onStop?: () => void;
  /** When the owner sent the message (fallback until the first live event). */
  startedAt?: number;
  /** Runtime notice ("Waiting for 1 active run…", model loading) while nothing runs yet. */
  notice?: string | null;
  now?: number;
  /** Tools of this reply that are saved already and come right before the live ones: same stack. */
  carried?: readonly SavedTool[];
};

/** A tool call read back from history (see ThreadTool in chat-thread.ts). */
export type SavedTool = { id: string; name: string; args?: unknown; result?: string; isError?: boolean };

function pretty(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

/** The saved tools of the turn plus the live ones, once each; the live copy knows the times. */
export function currentTools(turn: LiveTurn | undefined, carried: readonly SavedTool[], persisted: ReadonlySet<string>): LiveTool[] {
  const live = turn?.tools ?? [];
  const saved = carried.map(
    (c): LiveTool =>
      live.find((t) => t.toolCallId === c.id) ??
      { toolCallId: c.id, name: c.name, args: c.args, output: c.result, isError: c.isError, startedAt: 0, endedAt: 1 },
  );
  return [...saved, ...live.filter((t) => !persisted.has(t.toolCallId))];
}

function renderLiveTool(t: LiveTool, o: LiveActivityOpts, now: number): TemplateResult {
  const done = Boolean(t.endedAt);
  const open = o.openIds.has(t.toolCallId);
  const target = toolTarget(t.name, t.args);
  const dur = t.startedAt ? formatElapsed((t.endedAt ?? now) - t.startedAt) : "";
  const d = open ? editDiff(t.name, t.args) : null;
  const state = !done ? "running" : t.isError ? "error" : "done";
  return html`<details class="la-tool la-tool--${state}" data-testid="live-tool" data-tool=${t.name} data-state=${state} ?open=${open}
    @toggle=${(e: Event) => o.onToggle(t.toolCallId, (e.target as HTMLDetailsElement).open)}>
    <summary>
      <span class="la-ico">${!done ? icons.loader : t.isError ? icons.x : icons.check}</span>
      <span class="la-verb">${toolVerb(t.name, done)}</span>
      ${target ? html`<code class="la-target">${target}</code>` : nothing}
      <span class="la-dur">${dur}</span>
    </summary>
    ${open
      ? html`${d ? html`<div class="la-diff" data-testid="live-diff">${d.map((l) => html`<div class="la-dl la-dl--${l.kind}"><span>${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}</span>${l.text}</div>`)}</div>` : nothing}
        ${t.args !== undefined ? html`<div class="la-sec"><div class="la-lbl">Input</div><pre>${pretty(t.args).slice(0, 4000)}</pre></div>` : nothing}
        ${t.output ? html`<div class="la-sec"><div class="la-lbl">Output</div><pre>${t.output.length > 6000 ? `${t.output.slice(0, 6000)}\n… (truncated)` : t.output}</pre></div>` : nothing}`
      : nothing}
  </details>`;
}

/** The live block under the transcript: status line + stop, tool cards, streamed text. */
export function renderLiveActivity(o: LiveActivityOpts): TemplateResult | typeof nothing {
  const now = o.now ?? Date.now();
  const turn = o.turn;
  if (!turn && !o.working) return nothing;
  const persisted = persistedToolCallIds(o.messages.slice(-160));
  const tools = currentTools(turn, o.carried ?? [], persisted);
  const shown = [...tools].reverse().find((t) => !t.endedAt) ?? tools[tools.length - 1];
  const stackId = `stack:${tools[0]?.toolCallId}`;
  const count = turnToolCount(o.messages, turn?.tools ?? []);
  return html`<div class="la" data-testid="live-activity">
    <div class="la-status" data-testid="live-status">
      <span class="la-pulse"></span>
      <span class="la-status-text">${liveStatusLine(turn, count, now, { startedAt: o.startedAt, notice: o.notice })}</span>
      ${o.onStop ? html`<button class="la-stop" type="button" title="Stop the run" aria-label="Stop the run" data-testid="live-stop" @click=${() => o.onStop?.()}>${icons.stop}<span>Stop</span></button>` : nothing}
    </div>
    ${tools.length
      ? renderToolStack({
          tools: tools.map((t) => ({ id: t.toolCallId, name: t.name, pending: !t.endedAt, isError: t.isError, startedAt: t.startedAt || undefined, endedAt: t.startedAt ? t.endedAt : undefined })),
          open: o.openIds.has(stackId),
          onToggle: (open) => o.onToggle(stackId, open),
          target: shown ? toolTarget(shown.name, shown.args) : "",
          now,
          body: () => tools.map((t) => renderLiveTool(t, o, now)),
        })
      : nothing}
    ${turn?.text ? html`<div class="la-text" data-testid="live-text">${renderWcMarkdownBlock(turn.text, { streaming: true, interactive: false })}</div>` : nothing}
  </div>`;
}

export const LIVE_ACTIVITY_CSS = `
.la { display:flex; flex-direction:column; gap:8px; margin:6px 0 10px; }
.la-status { display:flex; align-items:center; gap:8px; padding:7px 10px; border-radius:10px; font-size:12.5px;
  background:color-mix(in srgb,var(--g-primary,#d4af37) 7%,#0b0b0c); border:1px solid color-mix(in srgb,var(--g-primary,#d4af37) 28%,transparent); color:#e9e2cc; }
.la-status-text { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-variant-numeric:tabular-nums; }
.la-pulse { width:7px; height:7px; border-radius:50%; background:var(--g-primary,#d4af37); box-shadow:0 0 0 0 rgba(212,175,55,.6); animation:la-pulse 1.4s infinite; flex:none; }
@keyframes la-pulse { 70% { box-shadow:0 0 0 7px rgba(212,175,55,0); } 100% { box-shadow:0 0 0 0 rgba(212,175,55,0); } }
.la-stop { display:inline-flex; align-items:center; gap:5px; padding:3px 9px; border-radius:999px; cursor:pointer; font:inherit; font-size:12px;
  color:#f3d98a; background:transparent; border:1px solid color-mix(in srgb,var(--g-primary,#d4af37) 45%,transparent); }
.la-stop:hover { background:color-mix(in srgb,var(--g-primary,#d4af37) 14%,transparent); }
.la-stop svg { width:12px; height:12px; }
.la .tstk { margin:0; }
.la-tool { border-radius:9px; border:1px solid rgba(255,255,255,.08); background:rgba(255,255,255,.025); font-size:12.5px; }
.la-tool--running { border-color:color-mix(in srgb,var(--g-primary,#d4af37) 40%,transparent); }
.la-tool--error { border-color:rgba(241,120,108,.5); }
.la-tool > summary { display:flex; align-items:center; gap:8px; padding:6px 9px; cursor:pointer; list-style:none; min-width:0; }
.la-tool > summary::-webkit-details-marker { display:none; }
.la-ico { display:inline-flex; color:var(--g-primary,#d4af37); flex:none; }
.la-ico svg { width:14px; height:14px; }
.la-tool--running .la-ico svg { animation:la-spin 1.2s linear infinite; }
.la-tool--error .la-ico { color:#f1786c; }
@keyframes la-spin { to { transform:rotate(360deg); } }
.la-verb { font-weight:600; color:#efe8d2; flex:none; }
.la-target { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; opacity:.72; font-size:11.5px; background:none; padding:0; }
.la-dur { opacity:.5; font-size:11px; font-variant-numeric:tabular-nums; flex:none; }
.la-sec, .la-diff { padding:0 9px 8px; }
.la-lbl { font-size:10.5px; letter-spacing:.06em; text-transform:uppercase; opacity:.5; margin-bottom:3px; }
.la-tool pre { margin:0; max-height:220px; overflow:auto; padding:7px 8px; border-radius:7px; background:#050505; font-size:11.5px; white-space:pre-wrap; word-break:break-word; }
.la-diff { margin:0 9px 8px; padding:0; border-radius:7px; overflow:auto; max-height:260px; background:#050505; font:11.5px/1.5 ui-monospace,monospace; }
.la-dl { white-space:pre-wrap; word-break:break-word; padding:0 8px; }
.la-dl span { display:inline-block; width:14px; opacity:.6; }
.la-dl--add { background:rgba(80,200,120,.12); color:#a8e8bb; }
.la-dl--del { background:rgba(241,120,108,.12); color:#f3b0a8; }
.la-dl--ctx { opacity:.5; }
`;
