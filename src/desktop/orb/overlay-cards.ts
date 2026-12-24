/**
 * Data overlay cards (desktop orb phase 3) — gateway side.
 *
 *   - showCards(): push glass cards to the orb shell's cards surface
 *     (agents call it through the overlay_cards tool).
 *   - Activity feed: while Setup › Desktop orb › "Data overlays" is on, every
 *     agent tool call that touches InfiniBot data (board, clients, notes, apps)
 *     shows a live card of that data — the user sees what the agent is working on.
 *
 * Off by default. Cards carry only what the agent touched; nothing is stored.
 */

import { onAgentEvent, type AgentEventPayload } from "../../infra/agent-events.js";
import { shellRequestRaw } from "./controller.js";
import { loadOrbSettings } from "./settings.js";

export type CardKind = "projects" | "tasks" | "clients" | "apps" | "notes" | "activity" | "custom";

export interface CardPayload {
  id?: string;
  kind: CardKind;
  title?: string;
  agent?: string;
  action?: string;
  items?: Array<{ id?: string; title: string; subtitle?: string; meta?: string; status?: string }>;
  query?: string;
  projectId?: string;
  ttlMs?: number;
}

/** tool name (+ args) → which data card it should surface; null = no card. */
export function cardForTool(
  name: string,
  args: Record<string, unknown> = {},
): Omit<CardPayload, "agent"> | null {
  const n = name.toLowerCase();
  const action = String(args.action ?? args.op ?? args.operation ?? "").toLowerCase();
  const query =
    typeof args.query === "string"
      ? args.query
      : typeof args.search === "string"
        ? args.search
        : undefined;
  const projectId = typeof args.projectId === "string" ? args.projectId : undefined;
  if (n === "kanban" || n.startsWith("kanban_") || n === "project_repos") {
    const kind: CardKind = /project/.test(action) || n === "project_repos" ? "projects" : "tasks";
    return {
      kind,
      title: kind === "projects" ? "Projects" : "Tasks",
      action: verb(action, kind),
      query,
      projectId,
    };
  }
  if (
    ["client_contacts", "people_network", "business_objects", "crm", "clients"].includes(n) ||
    n.startsWith("crm_")
  ) {
    return { kind: "clients", title: "Clients", action: verb(action, "clients"), query };
  }
  if (n === "mcp" || n === "apps" || n === "suggest_setup" || n === "offer_setup") {
    return { kind: "apps", title: "Connected apps", action: verb(action, "apps"), query };
  }
  if (n === "notes" || n === "ideas") {
    return {
      kind: "notes",
      title: n === "ideas" ? "Ideas" : "Notes",
      action: verb(action, "notes"),
      query,
    };
  }
  return null;
}

function verb(action: string, kind: string): string {
  if (/create|add|new/.test(action)) return `adding to ${kind}`;
  if (/update|edit|move|set|assign/.test(action)) return `updating ${kind}`;
  if (/delete|remove|archive/.test(action)) return `removing from ${kind}`;
  return `looking at ${kind}`;
}

type BroadcastFn = (event: string, payload: unknown, opts?: { dropIfSlow?: boolean }) => void;
let broadcaster: BroadcastFn | null = null;
export const ORB_CARDS_EVENT = "desktopOrb.cards";

/** server.impl wires the gateway broadcast in: the Electron cards window (Windows/macOS) listens for it. */
export function setOrbCardsBroadcaster(fn: BroadcastFn | null): void {
  broadcaster = fn;
}

/**
 * Push cards to every desktop surface: the Hyprland shell's cards layer and
 * (via a gateway event) the desktop app's cards window. True when one took them.
 */
export async function showCards(cards: CardPayload[]): Promise<boolean> {
  let delivered = false;
  if (broadcaster) {
    try {
      broadcaster(ORB_CARDS_EVENT, { cards }, { dropIfSlow: true });
      delivered = true;
    } catch {
      /* best effort */
    }
  }
  if (process.platform === "linux") {
    const r = await shellRequestRaw({ op: "cards", payload: { cards } });
    delivered = delivered || r.ok === true;
  }
  return delivered;
}

let unsubscribe: (() => void) | null = null;
const lastByRun = new Map<string, number>();
const THROTTLE_MS = 1500;
let agentOfRun: (runId: string, sessionKey?: string) => string | undefined = (_runId, sk) =>
  /^agent:([^:]+):/.exec(sk ?? "")?.[1];

/** Pure: should this tool event produce a card (throttled per run+kind)? */
export function activityCard(
  evt: Pick<AgentEventPayload, "runId" | "stream" | "data" | "sessionKey">,
  now = Date.now(),
): CardPayload | null {
  if (evt.stream !== "tool" || evt.data?.phase !== "start") return null;
  const name = String(evt.data.name ?? "");
  if (name === "overlay_cards") return null;
  const base = cardForTool(name, (evt.data.args as Record<string, unknown>) ?? {});
  if (!base) return null;
  const key = `${evt.runId}:${base.kind}`;
  const last = lastByRun.get(key);
  if (last !== undefined && now - last < THROTTLE_MS) return null;
  lastByRun.set(key, now);
  if (lastByRun.size > 500) lastByRun.clear();
  return {
    ...base,
    id: `act-${evt.runId}-${base.kind}`,
    agent: agentOfRun(evt.runId, evt.sessionKey),
    ttlMs: 9000,
  };
}

/** Start/stop the activity feed per the saved settings (idempotent). */
export function syncActivityCards(): void {
  const on = loadOrbSettings().overlays.enabled;
  if (on && !unsubscribe) {
    unsubscribe = onAgentEvent((evt) => {
      const card = activityCard(evt);
      if (card) void showCards([card]).catch(() => undefined);
    });
  } else if (!on && unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
}

export function __resetOverlayCardsForTest(): void {
  unsubscribe?.();
  unsubscribe = null;
  lastByRun.clear();
}
export function __setAgentResolverForTest(fn: typeof agentOfRun): void {
  agentOfRun = fn;
}
