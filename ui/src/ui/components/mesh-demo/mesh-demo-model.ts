/**
 * Client-side model for mesh demo puppets (the `mesh.demo` gateway event).
 *
 * Pure and DOM-free so it unit-tests: a reducer that folds gateway payloads
 * into a puppet state, the layout (ring + "assemble" formation) and the link
 * curve math the overlay draws packets along. Puppets are display-only: this
 * module never talks to a model, a tool, kanban or the sub-agent registry.
 */

export type DemoBrain = "claude" | "chatgpt" | "codex" | "local" | "gemini" | "grok" | "infinibot";
export type DemoState = "idle" | "thinking" | "working" | "handoff" | "verifying" | "done";

export type DemoAgentView = {
  id: string;
  sessionKey: string;
  demo: true;
  name: string;
  role: string;
  brain: DemoBrain;
  state: DemoState;
  progress: number;
  say?: string;
  log: string[];
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
};

export type DemoLinkView = { id: string; from: string; to: string; label?: string };

export type DemoFxView = {
  fx:
    | "spawnBurst"
    | "brainPlug"
    | "packets"
    | "thinking"
    | "progress"
    | "verified"
    | "focus"
    | "assemble"
    | "resetCamera";
  target?: string;
  from?: string;
  to?: string;
  ids?: string[];
  opts?: Record<string, unknown>;
  at: number;
};

export type MeshDemoPayload = {
  demo?: boolean;
  seq?: number;
  op?: string;
  agents?: DemoAgentView[];
  links?: DemoLinkView[];
  removed?: string[];
  removedLinks?: string[];
  fx?: DemoFxView;
  stage?: { hideReal?: boolean };
};

export type MeshDemoState = {
  agents: Map<string, DemoAgentView>;
  links: Map<string, DemoLinkView>;
  hideReal: boolean;
  /** assemble formation: ordered team ids, or null for the ring layout. */
  formation: string[] | null;
  seq: number;
};

export function emptyDemoState(): MeshDemoState {
  return { agents: new Map(), links: new Map(), hideReal: false, formation: null, seq: 0 };
}

export type DemoChange = {
  spawned: string[];
  brainChanged: string[];
  stateChanged: string[];
  removed: string[];
  fx?: DemoFxView;
  cleared: boolean;
};

/** Fold one gateway payload (or a mesh.demo.state snapshot) into the state. */
export function applyDemoPayload(state: MeshDemoState, p: MeshDemoPayload): DemoChange {
  const ch: DemoChange = { spawned: [], brainChanged: [], stateChanged: [], removed: [], cleared: false };
  if (!p || typeof p !== "object") return ch;
  if (typeof p.seq === "number") state.seq = Math.max(state.seq, p.seq);
  const op = p.op ?? "snapshot";
  if (op === "snapshot") {
    const next = new Map<string, DemoAgentView>();
    for (const a of p.agents ?? []) {
      if (!state.agents.has(a.id)) ch.spawned.push(a.id);
      next.set(a.id, a);
    }
    for (const id of state.agents.keys()) if (!next.has(id)) ch.removed.push(id);
    state.agents = next;
    state.links = new Map((p.links ?? []).map((l) => [l.id, l]));
    state.hideReal = !!p.stage?.hideReal;
    if (state.formation) state.formation = state.formation.filter((id) => next.has(id));
    return ch;
  }
  if (op === "spawn" || op === "update") {
    for (const a of p.agents ?? []) {
      const prev = state.agents.get(a.id);
      if (!prev || op === "spawn") {
        if (!prev) ch.spawned.push(a.id);
        else if (prev.brain !== a.brain) ch.brainChanged.push(a.id);
      } else {
        if (prev.brain !== a.brain) ch.brainChanged.push(a.id);
        if (prev.state !== a.state) ch.stateChanged.push(a.id);
      }
      state.agents.set(a.id, a);
    }
  } else if (op === "link") {
    for (const l of p.links ?? []) state.links.set(l.id, l);
  } else if (op === "unlink") {
    for (const id of p.removedLinks ?? []) state.links.delete(id);
  } else if (op === "remove") {
    for (const id of p.removed ?? []) if (state.agents.delete(id)) ch.removed.push(id);
    for (const id of p.removedLinks ?? []) state.links.delete(id);
    if (state.formation) state.formation = state.formation.filter((id) => state.agents.has(id));
  } else if (op === "clear") {
    ch.removed = [...state.agents.keys()];
    state.agents.clear();
    state.links.clear();
    state.formation = null;
    state.hideReal = !!p.stage?.hideReal;
    ch.cleared = true;
  } else if (op === "stage") {
    state.hideReal = !!p.stage?.hideReal;
  } else if (op === "fx" && p.fx) {
    ch.fx = p.fx;
    if (p.fx.fx === "assemble") state.formation = (p.fx.ids ?? []).filter((id) => state.agents.has(id));
    if (p.fx.fx === "resetCamera") state.formation = null;
  }
  return ch;
}

export type Pt = { x: number; y: number };

/**
 * Where each puppet stands, in stage px (origin top-left).
 * Ring: evenly spaced on an ellipse, first-spawned at 12 o'clock.
 * Formation: the lead at the top, the rest in a shallow chevron below it,
 * everyone pulled toward the centre.
 */
/**
 * `depth` > 1 spreads rows apart along y for the tilted 3D floor, where
 * perspective compresses depth and standing cards would otherwise overlap.
 */
export function layoutDemo(state: MeshDemoState, w: number, h: number, cardScale = 1, depth = 1): Map<string, Pt> {
  const out = new Map<string, Pt>();
  const ids = [...state.agents.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map((a) => a.id);
  const cx = w / 2;
  const cy = h / 2 + Math.min(24, h * 0.03);
  const team = state.formation && state.formation.length >= 2 ? state.formation : null;
  const narrow = w < 640;
  const rx = Math.max(90, Math.min(w * (narrow ? 0.3 : 0.34), 440 * cardScale));
  const ry = Math.max(80, Math.min(h * (narrow ? 0.3 : 0.28) * depth, 260 * cardScale * depth, h * 0.46));
  const others = team ? ids.filter((id) => !team.includes(id)) : ids;
  const ringR = team ? 1.18 : 1;
  others.forEach((id, i) => {
    if (others.length === 1 && !team) {
      out.set(id, { x: cx, y: cy });
      return;
    }
    const a = -Math.PI / 2 + (i / others.length) * Math.PI * 2;
    out.set(id, { x: cx + Math.cos(a) * rx * ringR, y: cy + Math.sin(a) * ry * ringR });
  });
  if (team) {
    // Lead on top; the rest in centred rows (as many per row as fit), outer
    // members slightly lower so the rows read as a chevron.
    const nodeW = (narrow ? 118 : 196) * cardScale;
    const perRow = Math.max(1, Math.min(team.length - 1, Math.floor((w * 0.94) / nodeW)));
    const rowH0 = (narrow ? 150 : 168) * cardScale * depth;
    const lead = team[0]!;
    const rest = team.slice(1);
    const rows = Math.ceil(rest.length / perRow);
    // never taller than the stage (small previews, deep 3D spacing)
    const rowH = Math.min(rowH0, (h * 0.78) / (rows + 0.75));
    const top = cy - ((rows) * rowH) / 2;
    out.set(lead, { x: cx, y: top - (narrow ? 10 : 20) });
    rest.forEach((id, i) => {
      const r = Math.floor(i / perRow);
      const inRow = Math.min(perRow, rest.length - r * perRow);
      const k = i % perRow;
      const off = k - (inRow - 1) / 2;
      out.set(id, { x: cx + off * nodeW, y: top + (r + 1) * rowH + Math.abs(off) * (narrow ? 10 : 18) });
    });
  }
  return out;
}

/** Control point for the curved link between two points (bows away from the centre). */
export function linkControl(a: Pt, b: Pt, center: Pt, bow = 0.22): Pt {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  let nx = -dy / len;
  let ny = dx / len;
  // bow outward (away from the stage centre) so links don't cross through it
  if ((mx - center.x) * nx + (my - center.y) * ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  return { x: mx + nx * len * bow, y: my + ny * len * bow };
}

export function quadAt(a: Pt, c: Pt, b: Pt, t: number): Pt {
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
}

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/** brain → provider-logo id used by lib/provider-logos (null = InfiniBot mark image). */
export function brainLogoId(brain: DemoBrain): string | null {
  switch (brain) {
    case "claude":
      return "claude";
    case "chatgpt":
      return "openai";
    case "codex":
      return "codex";
    case "local":
      return "ollama";
    case "gemini":
      return "gemini";
    case "grok":
      return "grok";
    default:
      return null;
  }
}

export const BRAIN_LABEL: Record<DemoBrain, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  codex: "Codex",
  local: "Local",
  gemini: "Gemini",
  grok: "Grok",
  infinibot: "InfiniBot",
};

export const STATE_LABEL: Record<DemoState, string> = {
  idle: "Idle",
  thinking: "Thinking",
  working: "Working",
  handoff: "Handing off",
  verifying: "Verifying",
  done: "Verified",
};

/** Camera transform that centres `p` at zoom `z` on a w×h stage. */
export function focusTransform(p: Pt, w: number, h: number, z: number): { tx: number; ty: number; s: number } {
  const s = Math.min(3, Math.max(1, z));
  return { tx: (w / 2 - p.x) * s, ty: (h / 2 - p.y) * s, s };
}
