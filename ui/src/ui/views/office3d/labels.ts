/**
 * Name labels over agents: a photo with a status ring, the name and what they
 * are doing. `arrangeLabels` keeps a full office readable — people who need you
 * and whoever you point at always get a full label, busy agents shrink to their
 * photo when space runs out, idle ones step back entirely.
 */
import { html, nothing, render } from "lit";
import { icons } from "../../icons";
import { ATTENTION_PHASES } from "./agent-markers";
import type { OfficeAgentData } from "./agent-binding";
import { ACTIVE_PHASES, PHASE_CSS, PHASE_LABEL, formatElapsed, type OfficePhase, type ToolFamily } from "./run-phase";

export type LabelMode = "full" | "mini" | "hidden";
/** 0 idle · 1 busy · 2 needs you · 3 hovered / selected */
export type LabelRank = 0 | 1 | 2 | 3;

export interface LabelBox {
  id: string;
  /** Anchor (bottom centre), CSS px. */
  x: number;
  y: number;
  w: number;
  h: number;
  rank: LabelRank;
}

export interface LabelPlace {
  mode: LabelMode;
  dx: number;
  dy: number;
}

export interface LabelArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

type Rect = [number, number, number, number];
export const MINI = 30;
const GAP = 3;

const overlaps = (list: readonly Rect[], r: Rect) => list.some((o) => r[0] < o[2] && r[2] > o[0] && r[1] < o[3] && r[3] > o[1]);

/** Place labels, most important first. Pure; returns the taken rectangles too. */
export function arrangeLabels(items: readonly LabelBox[], area: LabelArea, maxFull = 40, opts: { compact?: boolean; blocked?: readonly Rect[] } = {}): { places: Map<string, LabelPlace>; taken: Rect[] } {
  const places = new Map<string, LabelPlace>();
  const taken: Rect[] = [...(opts.blocked ?? [])];
  let full = 0;
  const order = [...items].sort((a, b) => b.rank - a.rank);
  for (const it of order) {
    // Off-screen people have no label; the team list still shows them.
    if (it.x < area.left || it.x > area.right || it.y < area.top || it.y - 8 > area.bottom) {
      places.set(it.id, { mode: "hidden", dx: 0, dy: 0 });
      continue;
    }
    const at = (w: number, h: number, lift: number): { r: Rect; dx: number; dy: number } => {
      const x = Math.min(Math.max(it.x, area.left + w / 2), Math.max(area.left + w / 2, area.right - w / 2));
      const y = Math.min(Math.max(it.y - lift, area.top + h), area.bottom);
      return { r: [x - w / 2 - GAP, y - h - GAP, x + w / 2 + GAP, y + GAP], dx: x - it.x, dy: y - it.y };
    };
    const tries: Array<["full" | "mini", number]> = [];
    // Small screens: only people who need you (or the one you picked) get words.
    if (opts.compact ? it.rank >= 2 : it.rank >= 1 || full < maxFull) for (let k = 0; k < (it.rank >= 2 ? 5 : it.rank === 1 ? 2 : 1); k++) tries.push(["full", k]);
    for (let k = 0; k < (it.rank ? 3 : 1); k++) tries.push(["mini", k]);
    let done = false;
    for (const [mode, k] of tries) {
      const w = mode === "full" ? it.w : MINI;
      const h = mode === "full" ? it.h : MINI;
      const p = at(w, h, k * (h + GAP * 2));
      if (overlaps(taken, p.r)) continue;
      taken.push(p.r);
      places.set(it.id, { mode, dx: p.dx, dy: p.dy });
      if (mode === "full") full++;
      done = true;
      break;
    }
    if (done) continue;
    if (it.rank === 0) places.set(it.id, { mode: "hidden", dx: 0, dy: 0 });
    else {
      const mode = it.rank >= 2 ? "full" : "mini";
      const p = at(mode === "full" ? it.w : MINI, mode === "full" ? it.h : MINI, 0);
      taken.push(p.r);
      places.set(it.id, { mode, dx: p.dx, dy: p.dy });
    }
  }
  return { places, taken };
}

const TOOL_GLYPH: Record<ToolFamily, keyof typeof icons> = { edit: "penLine", shell: "terminal", web: "globe", image: "image", kanban: "kanban", read: "book", agent: "mail", other: "wrench" };

/** Icon for a status (shared by labels, team list and inspector). */
export function phaseIcon(phase: OfficePhase, tool?: ToolFamily) {
  switch (phase) {
    case "tool":
    case "working":
      return tool ? icons[TOOL_GLYPH[tool]] : icons.activity;
    case "thinking":
      return icons.loader;
    case "approval":
      return icons.alert;
    case "blocked":
      return icons.alertCircle;
    case "failed":
      return icons.xCircle;
    case "audit":
      return icons.shieldCheck;
    case "done":
      return icons.checkCircle;
    default:
      return icons.clock;
  }
}

/** Short, plain status line. The tool's raw command stays out of the label. */
export function statusText(a: Pick<OfficeAgentData, "phase">): string {
  const p = a.phase;
  if (!p) return PHASE_LABEL.idle;
  if (p.phase === "tool") return "Working";
  return p.label.length > 26 ? `${p.label.slice(0, 25)}…` : p.label;
}

export function rankOf(a: Pick<OfficeAgentData, "phase">, focus: boolean): LabelRank {
  if (focus) return 3;
  const p = a.phase?.phase ?? "idle";
  return ATTENTION_PHASES.has(p) ? 2 : ACTIVE_PHASES.has(p) ? 1 : 0;
}

export interface Tag {
  el: HTMLDivElement;
  name: HTMLDivElement;
  key: string;
  w: number;
  h: number;
  place: LabelPlace;
}

/** Dark or light letters, whichever reads on this avatar colour. */
export function inkOn(hex: string): string {
  const n = Number.parseInt(hex.replace("#", ""), 16) || 0;
  return 0.3 * (n >> 16) + 0.59 * ((n >> 8) & 255) + 0.11 * (n & 255) > 150 ? "#17120a" : "#fff";
}

export function initialsOf(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
}

/** Repaint a label when its content changed. Returns true when it was measured again. */
export function paintTag(tag: Tag, a: OfficeAgentData, open: boolean, activity: string | undefined): boolean {
  const phase = a.phase?.phase ?? "idle";
  const mini = tag.place.mode === "mini";
  const pct = a.phase?.progress === undefined ? "" : `${Math.round(a.phase.progress * 100)}`;
  const detail = open ? (a.task && a.task !== a.phase?.label ? a.task : (activity ?? "")) : "";
  const time = open ? formatElapsed(a.phase?.elapsedMs) : "";
  const key = [a.name, a.avatarUrl, phase, statusText(a), a.phase?.toolFamily, mini, open, detail, time, open ? pct : ""].join("|");
  if (key === tag.key) return false;
  tag.key = key;
  tag.el.className = `o3d-tag ph-${phase} ${mini ? "is-mini" : ""} ${open ? "is-open" : ""} ${phase === "idle" ? "is-idle" : ""} ${ATTENTION_PHASES.has(phase) ? "is-needs" : ""}`;
  tag.el.style.setProperty("--ph", PHASE_CSS[phase]);
  render(
    html`<span class="o3d-av" style="background:${a.skin.bodyColor};color:${inkOn(a.skin.bodyColor)}"
        >${a.avatarUrl ? html`<img src=${a.avatarUrl} alt="" draggable="false" @error=${(e: Event) => ((e.target as HTMLElement).style.display = "none")} />` : nothing}<span>${initialsOf(a.name)}</span></span
      ><span class="o3d-tx"
        ><b>${a.name}</b>${phase === "idle" && !open ? nothing : html`<i>${phaseIcon(phase, a.phase?.toolFamily)}${statusText(a)}${time ? html`<em>${time}</em>` : nothing}</i>`}${detail
          ? html`<small>${detail}</small>`
          : nothing}${open && pct ? html`<span class="o3d-pg"><span style="width:${pct}%"></span></span>` : nothing}</span
      >`,
    tag.name,
  );
  if (!mini) {
    tag.w = tag.name.offsetWidth || 110;
    tag.h = tag.name.offsetHeight || 34;
  }
  return true;
}

export const OVERLAY_CSS = `
.o3d-overlay{position:absolute;inset:0;pointer-events:none;overflow:hidden;font-family:Inter,system-ui,-apple-system,sans-serif}
.o3d-overlay.no-labels .o3d-tag,.o3d-overlay.no-labels .o3d-room{display:none}
.o3d-overlay.furnishing *{pointer-events:none!important}
.o3d-overlay.furnishing .o3d-tag{display:none}
.o3d-tag{position:absolute;left:0;top:0;will-change:transform;transition:opacity .2s}
.o3d-name{display:flex;align-items:center;gap:8px;padding:4px 11px 4px 4px;border-radius:19px;background:rgba(14,13,12,.86);border:1px solid rgba(255,255,255,.12);color:#f5f1e8;white-space:nowrap;box-shadow:0 6px 18px rgba(0,0,0,.38);pointer-events:auto;cursor:pointer;transform:translate(-50%,-100%);width:max-content}
.o3d-name svg{width:11px;height:11px;stroke-width:2.2}
.o3d-av{position:relative;flex:none;width:26px;height:26px;border-radius:50%;overflow:hidden;display:grid;place-items:center;font-size:10px;font-weight:700;color:#fff;box-shadow:0 0 0 2px var(--ph)}
.o3d-av img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.o3d-tx{display:flex;flex-direction:column;gap:1px;min-width:0;line-height:1.2}
.o3d-tx b{font-size:12px;font-weight:600;letter-spacing:-.005em}
.o3d-tx i{display:flex;align-items:center;gap:4px;font-style:normal;font-size:11px;font-weight:600;color:var(--ph)}
.o3d-tx em{font-style:normal;color:rgba(245,241,232,.62);font-variant-numeric:tabular-nums;font-weight:500;margin-left:3px}
.o3d-tx small{font-size:11.5px;line-height:1.35;color:rgba(245,241,232,.82);white-space:normal;max-width:230px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-top:2px}
.o3d-pg{display:block;height:3px;border-radius:2px;background:rgba(255,255,255,.14);margin-top:5px;overflow:hidden}
.o3d-pg span{display:block;height:100%;border-radius:2px;background:#e0b04a}
.o3d-tag.is-idle .o3d-av{box-shadow:0 0 0 1.5px rgba(255,255,255,.3)}
.o3d-tag.is-idle:not(.is-open) .o3d-name{background:rgba(14,13,12,.62);border-color:rgba(255,255,255,.08);box-shadow:none}
.o3d-tag.is-idle:not(.is-open) b{font-weight:500;color:rgba(245,241,232,.86)}
.o3d-tag.is-mini .o3d-name{padding:0;border:0;background:none;box-shadow:none}
.o3d-tag.is-mini .o3d-tx{display:none}
.o3d-tag.is-needs .o3d-name{border-color:var(--ph);background:color-mix(in srgb,var(--ph) 16%,rgba(14,13,12,.92))}
.o3d-tag.is-open .o3d-name{border-radius:14px;align-items:flex-start;padding:8px 13px 9px 9px;border-color:rgba(224,176,74,.75);background:rgba(14,13,12,.95)}
.o3d-room{position:absolute;left:0;top:0;transition:opacity .25s;pointer-events:none}
.o3d-room button,.o3d-room .rt{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:7px;transform:translate(-50%,-50%);width:max-content;padding:4px 6px;color:#ecdcb0;font-size:11.5px;font-weight:600;letter-spacing:.01em;white-space:nowrap;cursor:pointer;text-shadow:0 0 6px rgba(0,0,0,.95),0 1px 3px rgba(0,0,0,.95),0 0 14px rgba(0,0,0,.8)}
.o3d-room button::after{content:"";position:absolute;inset:-9px -4px}
.o3d-room button:hover{color:#fff}
.o3d-room button:focus-visible{outline:2px solid #e0b04a;outline-offset:2px;border-radius:6px}
.o3d-room span{display:inline-flex;align-items:center;gap:4px;font-variant-numeric:tabular-nums;color:#f5f1e8}
.o3d-room span::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--c);box-shadow:0 0 5px rgba(0,0,0,.8)}
.o3d-msg{position:absolute;left:0;top:0;max-width:220px;padding:7px 11px;border-radius:11px;background:rgba(14,13,12,.94);border:1px solid color-mix(in srgb,var(--ac,#f472b6) 60%,transparent);color:#f5f1e8;font-size:11.5px;line-height:1.35;box-shadow:0 6px 18px rgba(0,0,0,.4);pointer-events:auto;cursor:pointer;will-change:transform;transition:opacity .3s}
.o3d-msg small{display:block;font-size:11px;color:var(--ac,#f472b6);font-weight:600;margin-bottom:2px}
.o3d-audit{position:absolute;left:0;top:0;display:flex;align-items:center;gap:6px;padding:5px 10px;border-radius:9px;background:rgba(18,15,26,.9);border:1px solid rgba(180,139,255,.55);color:#e6dcff;font:600 11.5px/1 Inter,system-ui,sans-serif;pointer-events:auto;cursor:pointer;white-space:nowrap}
.o3d-audit svg{width:13px;height:13px}
@media (prefers-reduced-motion:reduce){.o3d-tag,.o3d-room,.o3d-msg{transition:none}}
`;
