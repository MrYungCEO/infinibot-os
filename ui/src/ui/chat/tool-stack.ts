/**
 * Tool stack — back-to-back tool calls in a reply as ONE collapsed line:
 * icon, count, running (or last) tool, state and time, chevron. Shared by the
 * Chat page, the side/workspace threads, the live block and the chat dock.
 *
 * The line has one fixed height, so a run that updates it never moves the
 * text. A failed call shows on the line. Results that carry a picture, a
 * panel or an approval are drawn by the callers outside the stack.
 *
 * Pure helpers first (node-testable), the Lit template last.
 */
import { html, nothing, type TemplateResult } from "lit";

import { icons } from "../icons";

export type StackTool = {
  id: string;
  name: string;
  pending?: boolean;
  isError?: boolean;
  startedAt?: number;
  endedAt?: number;
};

export type Stacked<B, T> = { kind: "stack"; id: string; tools: T[] } | { kind: "block"; block: B };

/** Fold every run of consecutive tools (`toolsOf` → non-null) into a stack; the rest keeps its place. */
export function stackBlocks<B, T extends { id: string }>(
  blocks: readonly B[],
  toolsOf: (b: B) => T[] | null,
): Stacked<B, T>[] {
  const out: Stacked<B, T>[] = [];
  for (const block of blocks) {
    const tools = toolsOf(block);
    const last = out[out.length - 1];
    if (!tools) out.push({ kind: "block", block });
    else if (!tools.length) continue;
    else if (last?.kind === "stack") last.tools.push(...tools);
    // The first call names the stack: it stays the same one while it grows.
    else out.push({ kind: "stack", id: tools[0]!.id, tools: [...tools] });
  }
  return out;
}

export function stackElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

export type StackSummary = {
  count: string;
  name: string;
  state: string;
  failed: number;
  running: boolean;
  label: string;
};

/** What the collapsed line says. */
export function stackSummary(tools: readonly StackTool[], now = Date.now()): StackSummary {
  const running = tools.filter((t) => t.pending);
  const failed = tools.filter((t) => t.isError).length;
  const shown = running[running.length - 1] ?? tools[tools.length - 1];
  const starts = tools.flatMap((t) => (t.startedAt ? [t.startedAt] : []));
  const ends = tools.flatMap((t) => (t.endedAt ? [t.endedAt] : []));
  const to = running.length ? now : ends.length ? Math.max(...ends) : 0;
  const elapsed = starts.length && to ? stackElapsed(to - Math.min(...starts)) : "";
  const state = [
    failed ? `${failed} failed` : "",
    running.length ? "running" : failed ? "" : "done",
    elapsed,
  ]
    .filter(Boolean)
    .join(" · ");
  const count = `${tools.length} tool${tools.length === 1 ? "" : "s"}`;
  const name = String(shown?.name ?? "tool").replace(/^mcp__.+?__/, "");
  return {
    count,
    name,
    state,
    failed,
    running: running.length > 0,
    label: `${count}, ${running.length ? "running" : "last"} ${name}, ${state}`,
  };
}

export type ToolStackOpts = {
  tools: readonly StackTool[];
  open: boolean;
  onToggle: (open: boolean) => void;
  /** The list of calls; built only while open. */
  body: () => unknown;
  /** What the shown call acts on ("src/car.js"). */
  target?: string;
  now?: number;
  /** Hosts that don't redraw on toggle need the list there already. */
  eager?: boolean;
  /** CLI turns keep their marker for tests and tooling. */
  cli?: boolean;
};

export function renderToolStack(o: ToolStackOpts): TemplateResult {
  const s = stackSummary(o.tools, o.now);
  // aria-live off: the ticking time must not be read out every second.
  return html`<details class="tstk ${s.running ? "tstk--live" : ""} ${s.failed ? "tstk--fail" : ""}" data-testid="tool-stack" aria-live="off"
    ?data-cli-tools=${o.cli ?? false} ?open=${o.open}
    @toggle=${(e: Event) => {
      if (e.target !== e.currentTarget) return;
      const open = (e.currentTarget as HTMLDetailsElement).open;
      if (open !== o.open) o.onToggle(open);
    }}>
    <summary aria-label=${s.label}>
      <span class="tstk-ico" aria-hidden="true">${s.running ? icons.loader : s.failed ? icons.alertCircle : icons.wrench}</span>
      <span class="tstk-count">${s.count}</span>
      <span class="tstk-name">${s.name}${o.target ? html` <span class="tstk-target">${o.target}</span>` : nothing}</span>
      <span class="tstk-state">${s.state}</span>
      <span class="tstk-chev" aria-hidden="true">${icons.chevronRight}</span>
    </summary>
    ${o.open || o.eager ? html`<div class="tstk-list">${o.body()}</div>` : nothing}
  </details>`;
}

export const TOOL_STACK_CSS = `
.tstk { box-sizing:border-box; width:100%; min-width:0; margin:0 0 .8em; border-radius:12px; overflow:hidden; font-size:calc(12.5px * var(--chat-tz,1));
  color:var(--glass-fg,var(--text,#eee)); border:1px solid var(--glass-stroke,rgba(255,255,255,.1)); background:var(--glass-sheen,none),var(--glass-2,rgba(255,255,255,.03)); }
.tstk:hover, .tstk[open] { border-color:var(--glass-stroke-gold,rgba(212,175,55,.35)); }
.tstk--fail, .tstk--fail:hover, .tstk--fail[open] { border-color:rgba(241,120,108,.5); }
.tstk > summary { box-sizing:border-box; height:38px; display:flex; align-items:center; gap:9px; padding:0 12px; cursor:pointer; list-style:none; white-space:nowrap; min-width:0; }
.tstk > summary::-webkit-details-marker { display:none; }
.tstk > summary:focus-visible { outline:2px solid var(--glass-gold,var(--g-primary,#d4af37)); outline-offset:-2px; border-radius:12px; }
.tstk-ico, .tstk-chev { display:inline-flex; flex:none; color:var(--glass-gold,var(--g-primary,#d4af37)); }
.tstk-ico svg { width:14px; height:14px; }
.tstk-chev { color:var(--glass-fg-3,var(--muted,#999)); transition:transform .15s; }
.tstk-chev svg { width:14px; height:14px; }
.tstk[open] > summary .tstk-chev { transform:rotate(90deg); }
.tstk--live > summary .tstk-ico svg { animation:tstk-spin 1.1s linear infinite; }
.tstk--fail > summary .tstk-ico, .tstk--fail > summary .tstk-state { color:#f1897e; }
@keyframes tstk-spin { to { transform:rotate(360deg); } }
.tstk-count { flex:none; font-weight:600; }
.tstk-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; font-family:var(--glass-font-mono,var(--mono,ui-monospace,monospace)); font-size:.96em; }
.tstk-target { opacity:.65; }
.tstk-state { flex:none; font-size:.9em; font-variant-numeric:tabular-nums; color:var(--glass-fg-2,var(--muted,#aaa)); }
.tstk-list { border-top:1px solid var(--glass-stroke,rgba(255,255,255,.1)); }
/* Inside the stack a call is a plain line, not a card in a card. */
.tstk-list > * { margin:0 !important; border-radius:0 !important; border-width:1px 0 0 !important; background:none !important; box-shadow:none !important; max-width:none !important; transform:none !important; }
.tstk-list > :first-child { border-top-width:0 !important; }
.tstk-row { display:flex; align-items:center; gap:10px; min-height:34px; padding:0 12px; border-top:1px solid var(--glass-stroke,rgba(255,255,255,.1)); min-width:0; white-space:nowrap; }
.tstk-row--fail .tstk-state { color:#f1897e; }
.tstk-list > .chat-tool-card { display:flex; align-items:center; gap:10px; min-height:36px; max-height:none; padding:6px 12px; flex-wrap:wrap; }
.tstk-list > .chat-tool-card .chat-tool-card__header { flex:none; order:1; }
.tstk-list > .chat-tool-card .chat-tool-card__detail { flex:1; min-width:0; margin:0; order:2; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.tstk-list > .chat-tool-card--clickable :is(.chat-tool-card__preview,.chat-tool-card__inline,.chat-tool-card__status-text) { display:none; }
.tstk-list > .chat-tool-card :is(.chat-tool-card__preview,.chat-tool-card__inline) { order:3; flex:1 0 100%; }
@media (pointer:coarse) { .tstk > summary, .tstk-list > .chat-tool-card, .tstk-list > details > summary { min-height:44px; box-sizing:border-box; } }
@media (prefers-reduced-motion:reduce) { .tstk--live > summary .tstk-ico svg { animation:none; } .tstk-chev { transition:none; } }
`;

/** Light-DOM surfaces (the /chat view) have no component sheet: add the rules once. */
export function ensureToolStackCss(): void {
  if (typeof document === "undefined" || document.getElementById("ib-tool-stack-css")) return;
  const el = document.createElement("style");
  el.id = "ib-tool-stack-css";
  el.textContent = TOOL_STACK_CSS;
  document.head.append(el);
}
