/**
 * Opens the CLI character editor (<mesh-character-editor>, mounted by the
 * Agent Mesh page) from anywhere: the 2D hover card, the 3D agent dock, the
 * Characters tab. A window event keeps the 2D/3D renderers free of a
 * dependency on the (lazy-loaded) editor.
 */
export const CHARACTER_EDIT_EVENT = "mesh-character-edit";

export interface CharacterEditTarget {
  sessionKey: string;
  agentId?: string;
  label?: string;
  runId?: string;
  coderBackend?: string | null;
  isBuild?: boolean;
  /** A pinned contact's own avatar. */
  pinned?: boolean;
  /** Pre-select a scope in the editor. */
  scope?: "run" | "backend" | "label" | "pinned";
  /** Backend-only target from the Characters tab (no live agent). */
  backend?: string;
  labelPattern?: string;
}

export function openCharacterEditor(
  agent: { sessionKey: string; agentId?: string; label?: string; runId?: string; coderBackend?: string | null; isBuild?: boolean },
  opts: { pinned?: boolean; scope?: CharacterEditTarget["scope"]; backend?: string; labelPattern?: string } = {},
): void {
  const detail: CharacterEditTarget = {
    sessionKey: agent.sessionKey,
    agentId: agent.agentId,
    label: agent.label,
    runId: agent.runId,
    coderBackend: agent.coderBackend ?? null,
    isBuild: agent.isBuild,
    ...opts,
  };
  window.dispatchEvent(new CustomEvent<CharacterEditTarget>(CHARACTER_EDIT_EVENT, { detail }));
}
