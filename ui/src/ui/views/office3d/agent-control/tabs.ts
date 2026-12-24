/**
 * Agent control modal — tab model + deep links. Pure, unit-tested.
 *
 *   /mesh?view=office&agent=<id>&tab=chat|call|docs|run|control|settings
 *
 * `activity` (the 3D dock's name) and `logs`/`progress` are accepted as
 * aliases of `run`; an unknown tab falls back to chat.
 */
export type AgentControlTab = "chat" | "call" | "docs" | "run" | "control" | "settings";

export const CONTROL_TABS: readonly AgentControlTab[] = ["chat", "call", "docs", "run", "control", "settings"];

export const TAB_LABEL: Record<AgentControlTab, string> = {
  chat: "Chat",
  call: "Call",
  docs: "Docs",
  run: "Activity",
  control: "Control",
  settings: "Settings",
};

const ALIASES: Record<string, AgentControlTab> = {
  activity: "run",
  logs: "run",
  progress: "run",
  task: "run",
  controls: "control",
  actions: "control",
  appearance: "settings",
  character: "settings",
  voice: "call",
  documents: "docs",
  message: "chat",
};

export function normalizeTab(v: unknown): AgentControlTab {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  if ((CONTROL_TABS as readonly string[]).includes(s)) return s as AgentControlTab;
  return ALIASES[s] ?? "chat";
}

/** The dock (mesh-agent-dock) tab a modal tab maps to, when it reuses one. */
export function dockTabFor(tab: AgentControlTab): "chat" | "call" | "docs" | null {
  return tab === "chat" || tab === "call" || tab === "docs" ? tab : null;
}

export interface DeepLink {
  agent: string;
  tab: AgentControlTab;
}

/** Parse `?view=office&agent=<id>&tab=<tab>` (view must be office or absent). */
export function parseDeepLink(search: string): DeepLink | null {
  let q: URLSearchParams;
  try {
    q = new URLSearchParams(search);
  } catch {
    return null;
  }
  const agent = (q.get("agent") ?? "").trim();
  if (!agent) return null;
  const view = q.get("view");
  if (view && view !== "office") return null;
  return { agent, tab: normalizeTab(q.get("tab")) };
}

/** Rewrite a search string to carry (or drop) the open agent + tab. */
export function withDeepLink(search: string, link: DeepLink | null): string {
  const q = new URLSearchParams(search);
  if (link) {
    q.set("view", "office");
    q.set("agent", link.agent);
    q.set("tab", link.tab);
  } else {
    q.delete("agent");
    q.delete("tab");
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** Keyboard: is this key event coming from something the user types into? */
export function isTypingEvent(e: Pick<Event, "composedPath">): boolean {
  for (const n of e.composedPath()) {
    const el = n as HTMLElement;
    if (!el || typeof el !== "object" || !("tagName" in el)) continue;
    const tag = String(el.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (el.isContentEditable || el.getAttribute?.("contenteditable") === "true") return true;
    if (el.getAttribute?.("role") === "textbox") return true;
  }
  return false;
}
