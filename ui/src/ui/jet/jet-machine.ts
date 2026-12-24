/**
 * Jet state machine — pure, DOM-free (unit tested in node).
 *
 *   hidden ──summon──▶ idle ──flyTo──▶ flying ──arrive──▶ landed ──explain──▶ explaining
 *     ▲                 ▲  ▲               │                 │                   │
 *     └────dismiss──────┘  └──── home / targetLost / done ───┴───────────────────┘
 *
 * `flying` always carries the destination; a new flyTo while flying simply
 * re-targets (curved path restarts from the current position). `explaining`
 * carries the step cursor for Next / Back.
 */

export type JetStatus = "hidden" | "idle" | "flying" | "landed" | "explaining";

export type JetTarget = {
  /** Stable key (ui target id or selector) so re-highlighting the same thing doesn't re-fly. */
  key: string;
  title: string;
};

export type JetStep = {
  title: string;
  text: string;
  /** ui target query / id this step points at (null = just talk). */
  target?: string | null;
  /** Page to open first (Learn step route). */
  route?: string | null;
  /** ui action id that "Do it for me" may run for this step. */
  action?: string | null;
};

export type JetState = {
  status: JetStatus;
  target: JetTarget | null;
  steps: JetStep[];
  index: number;
  /** Status to resume when a flight lands (landed vs explaining). */
  afterLanding: "landed" | "explaining";
  /** Last time something happened — drives idle reactions / mobile docking. */
  since: number;
};

export type JetEvent =
  | { type: "summon"; at?: number }
  | { type: "dismiss"; at?: number }
  | { type: "flyTo"; target: JetTarget; explain?: boolean; at?: number }
  | { type: "arrive"; at?: number }
  | { type: "explain"; steps: JetStep[]; index?: number; at?: number }
  | { type: "next"; at?: number }
  | { type: "back"; at?: number }
  | { type: "targetLost"; at?: number }
  | { type: "home"; at?: number };

export function initialJetState(open = false, at = 0): JetState {
  return { status: open ? "idle" : "hidden", target: null, steps: [], index: 0, afterLanding: "landed", since: at };
}

const now = (e: JetEvent) => e.at ?? Date.now();

export function jetReduce(s: JetState, e: JetEvent): JetState {
  const at = now(e);
  if (e.type === "dismiss") return { ...initialJetState(false, at) };
  if (s.status === "hidden") {
    // Anything that needs Jet summons it first; flyTo/explain while hidden auto-summon.
    if (e.type === "summon") return { ...s, status: "idle", since: at };
    if (e.type === "flyTo" || e.type === "explain") return jetReduce({ ...s, status: "idle" }, e);
    return s;
  }
  switch (e.type) {
    case "summon":
      return s;
    case "flyTo": {
      const after = e.explain || s.steps.length > 0 ? "explaining" : "landed";
      // Same place and already there: no re-flight.
      if (s.target?.key === e.target.key && (s.status === "landed" || s.status === "explaining")) {
        return { ...s, target: e.target, status: after === "explaining" && s.steps.length ? "explaining" : s.status, since: at };
      }
      return { ...s, status: "flying", target: e.target, afterLanding: after, since: at };
    }
    case "arrive":
      if (s.status !== "flying") return s;
      return { ...s, status: s.afterLanding === "explaining" && s.steps.length ? "explaining" : "landed", since: at };
    case "explain": {
      const steps = e.steps.filter((x) => x && (x.text || x.title));
      if (!steps.length) return s;
      const index = clampIndex(e.index ?? 0, steps.length);
      return { ...s, steps, index, afterLanding: "explaining", status: s.status === "flying" ? "flying" : "explaining", since: at };
    }
    case "next":
    case "back": {
      if (!s.steps.length) return s;
      const index = clampIndex(s.index + (e.type === "next" ? 1 : -1), s.steps.length);
      if (index === s.index) return s;
      return { ...s, index, since: at };
    }
    case "targetLost":
      if (s.status === "flying" || s.status === "landed") return { ...s, status: "idle", target: null, since: at };
      if (s.status === "explaining") return { ...s, target: null, since: at };
      return s;
    case "home":
      return { ...s, status: "idle", target: null, steps: [], index: 0, afterLanding: "landed", since: at };
  }
  return s;
}

function clampIndex(i: number, n: number): number {
  return Math.max(0, Math.min(n - 1, Math.trunc(i)));
}

export function currentStep(s: JetState): JetStep | null {
  return s.steps[s.index] ?? null;
}

export function isLastStep(s: JetState): boolean {
  return s.steps.length > 0 && s.index >= s.steps.length - 1;
}
