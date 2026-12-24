/**
 * CoderBackend Registry — factory that returns the configured backend.
 *
 * Config key: `coder.backend` in infinibot.json
 * Default:    "claude-code" (zero behaviour change for existing users)
 *
 * Usage:
 *   import { getCoderBackend } from "./registry.js"
 *   const result = await getCoderBackend().spawn(config, task, workdir)
 *
 * Per-spawn override:
 *   import { createCoderBackend } from "./registry.js"
 *   const backend = createCoderBackend("opencode")
 *
 * COORDINATION: opencode-swap — new file; no existing code modified here.
 */

import { loadConfig } from "../../config/config.js";
import { resolveDefaultCoderBackendId } from "../brain-choice.js";
import { ClaudeCodeBackend } from "./claude-code.js";
import { OpenCodeBackend } from "./opencode.js";
import { CodexCliBackend } from "./codex.js";
import { GeminiCliBackend } from "./gemini.js";
import { GrokCliBackend } from "./grok.js";
import type { CoderBackend, CoderBackendId } from "./types.js";

// Module-level singletons — one per backend type.
// Backends are stateless (no run-level state), so sharing is safe.
const _instances = new Map<CoderBackendId, CoderBackend>();

function getOrCreate(id: CoderBackendId): CoderBackend {
  let inst = _instances.get(id);
  if (!inst) {
    inst =
      id === "opencode"
        ? new OpenCodeBackend()
        : id === "codex"
          ? new CodexCliBackend()
          : id === "gemini"
            ? new GeminiCliBackend()
            : id === "grok"
              ? new GrokCliBackend()
              : new ClaudeCodeBackend();
    _instances.set(id, inst);
  }
  return inst;
}

/**
 * Return the default backend: `coder.backend`, else the onboarding brain
 * choice, else "claude-code" (see ../brain-choice.ts).
 */
export function getCoderBackend(): CoderBackend {
  return getOrCreate(resolveDefaultCoderBackendId(loadConfig()));
}

/**
 * Create a backend by explicit id (for per-spawn overrides).
 * Does not read config — caller supplies the backend id directly.
 */
export function createCoderBackend(id: CoderBackendId): CoderBackend {
  return getOrCreate(id);
}

/**
 * Return the configured backend id without constructing the backend object.
 */
export function getCoderBackendId(): CoderBackendId {
  return resolveDefaultCoderBackendId(loadConfig());
}

/** Clear cached singletons (for testing). */
export function _clearBackendCache(): void {
  _instances.clear();
}
