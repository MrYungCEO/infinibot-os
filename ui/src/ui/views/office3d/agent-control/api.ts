/**
 * Public open-modal API for the Office 3D agent control modal.
 *
 *   import { openAgentControl } from "./agent-control/api";
 *   openAgentControl("main");            // open on the Chat tab
 *   openAgentControl("main", "control"); // open a specific tab
 *   openAgentControl();                  // walk mode: the agent under the crosshair
 *
 * Kept free of Lit / three.js so the walk-input module (camera-rig) can
 * import it without pulling the modal chunk. The mounted <office-3d-view>
 * registers itself as the host; with no office mounted the call deep-links
 * to /mesh?view=office&agent=<id>&tab=<tab> so the page opens it on load.
 */
import { inferBasePathFromPathname, pathForTab } from "../../../navigation";
import { normalizeTab, withDeepLink, type AgentControlTab } from "./tabs";

export type { AgentControlTab } from "./tabs";

export interface AgentControlHost {
  /** Open (or switch) the modal. Returns false when the agent isn't in the office. */
  openAgentControl(agentId: string, tab?: AgentControlTab): boolean;
  closeAgentControl(): void;
  /** Walk mode: agent currently under the crosshair (null when none). */
  crosshairAgent(): string | null;
  /** Id of the agent whose modal is open. */
  openAgentId(): string | null;
}

/** Fired on window whenever the modal opens / closes / changes tab. */
export const AGENT_CONTROL_EVENT = "infinibot:office-agent-control";

let host: AgentControlHost | null = null;

export function registerAgentControlHost(h: AgentControlHost): () => void {
  host = h;
  return () => {
    if (host === h) host = null;
  };
}

export function agentControlHost(): AgentControlHost | null {
  return host;
}

/**
 * Open the full agent control modal. `agentId` omitted → the walk-mode
 * crosshair target (no-op when nothing is targeted). Returns true when a
 * modal was opened (or a deep link navigation started).
 */
export function openAgentControl(agentId?: string | null, tab?: AgentControlTab | string): boolean {
  const t = normalizeTab(tab ?? "chat");
  if (host) {
    const id = agentId || host.crosshairAgent();
    if (!id) return false;
    return host.openAgentControl(id, t);
  }
  if (!agentId || typeof window === "undefined") return false;
  try {
    const path = pathForTab("mesh", inferBasePathFromPathname(window.location.pathname));
    window.history.pushState({}, "", `${path}${withDeepLink("", { agent: agentId, tab: t })}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
    return true;
  } catch {
    return false;
  }
}

export function closeAgentControl(): void {
  host?.closeAgentControl();
}

/** True while an agent control modal is open (camera input should yield). */
export function isAgentControlOpen(): boolean {
  return !!host?.openAgentId();
}
