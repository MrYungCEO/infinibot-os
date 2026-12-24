/**
 * Coder readiness pre-flight: can this workspace actually run a backend?
 *
 * usable = binary resolvable AND (CLI login on disk OR stored coder key OR a
 * mapped workspace model-provider key OR, on operator machines only, a key in
 * the gateway env). "Can't tell" (macOS keychain, backends we don't probe)
 * counts as usable, so a machine where the coder works today never changes.
 *
 * chooseCoderLaunch() turns per-backend readiness into a decision: keep the
 * primary, switch to the fallback / another installed backend, or run the task
 * on the embedded (non-CLI) agent and show a "Connect Claude Code / Codex" card.
 */

import { resolveBin } from "../coder-backend/bin-detect.js";
import type { CoderBackendId } from "../coder-backend/types.js";
import { coderForBackend } from "./catalog.js";
import { coderKeyNames } from "./keys.js";
import {
  cliLoginState,
  gatewayEnvKeyNames,
  workspaceCredentialEnv,
} from "./workspace-credentials.js";

export type CoderReadinessAuth =
  | "cli-login"
  | "coder-key"
  | "workspace-key"
  | "env"
  | "unknown"
  | "none";

export interface CoderReadiness {
  backend: CoderBackendId;
  usable: boolean;
  installed: boolean;
  auth: CoderReadinessAuth;
  /** Plain reason when not usable. */
  reason?: string;
}

/** Backends a spawn may switch to when the requested one can't run. */
export const SWITCHABLE_BACKENDS: readonly CoderBackendId[] = ["claude-code", "codex", "opencode"];

export type ReadinessProbe = (backend: CoderBackendId) => CoderReadiness;

export function coderReadiness(backend: CoderBackendId): CoderReadiness {
  const entry = coderForBackend(backend);
  const name = entry?.name ?? backend;
  const installed = Boolean(resolveBin(entry?.bin ?? backend));
  if (!installed) {
    return { backend, usable: false, installed, auth: "none", reason: `${name} isn't installed` };
  }
  const login = cliLoginState(backend);
  let auth: CoderReadinessAuth;
  if (login === "signed-in") auth = "cli-login";
  else if (entry && coderKeyNames(entry.id).length) auth = "coder-key";
  else if (Object.keys(workspaceCredentialEnv(backend)).length) auth = "workspace-key";
  else if (gatewayEnvKeyNames(backend).length) auth = "env";
  else if (login === "unknown") auth = "unknown";
  else auth = "none";
  return auth === "none"
    ? { backend, usable: false, installed, auth, reason: `${name} isn't signed in` }
    : { backend, usable: true, installed, auth };
}

export type CoderLaunchChoice =
  | {
      kind: "cli";
      primary: CoderBackendId;
      fallback?: CoderBackendId;
      /** Set when the requested backend couldn't run and another one was picked. */
      switchedFrom?: CoderBackendId;
      checked: CoderReadiness[];
    }
  | { kind: "embedded"; reason: string; checked: CoderReadiness[] };

/**
 * Pick what to launch. Primary usable → unchanged (fallback kept as is, and
 * nothing else is probed). Otherwise the fallback, then the other switchable
 * backends, in order. None usable → embedded.
 */
export function chooseCoderLaunch(opts: {
  primary: CoderBackendId;
  fallback?: CoderBackendId;
  probe?: ReadinessProbe;
  candidates?: readonly CoderBackendId[];
}): CoderLaunchChoice {
  const probe = opts.probe ?? coderReadiness;
  const first = probe(opts.primary);
  if (first.usable) {
    return { kind: "cli", primary: opts.primary, fallback: opts.fallback, checked: [first] };
  }
  const checked = [first];
  const order = [opts.fallback, ...(opts.candidates ?? SWITCHABLE_BACKENDS)].filter(
    (b, i, all): b is CoderBackendId => Boolean(b) && b !== opts.primary && all.indexOf(b) === i,
  );
  for (const b of order) {
    const r = probe(b);
    checked.push(r);
    if (r.usable) return { kind: "cli", primary: b, switchedFrom: opts.primary, checked };
  }
  return { kind: "embedded", reason: NO_CODER_REASON, checked };
}

// ── User-facing text (plain, short) ─────────────────────────────────────────

export const NO_CODER_REASON = "no Claude Code / Codex login on this workspace";
export const CODER_SETUP_ROUTE = "/setup?view=coders";
export const CODER_SETUP_HINT =
  "Connect Claude Code or Codex in Setup › Coders to run coding jobs here. Until then I'll do it myself.";
export const CODER_OFFER_TITLE = "Connect Claude Code / Codex";
export const CODER_OFFER_REASON =
  "Sign in once and coding jobs run on Claude Code or Codex. I'm doing this one myself for now.";

export const CODER_LOGIN_EXPIRED_REASON =
  "the Claude Code / Codex sign-in on this workspace has expired";

/** CLI output that means "this CLI's sign-in / key doesn't work here". */
export function isCoderAuthFailure(output: string | undefined): boolean {
  if (!output) return false;
  const tail = output.slice(-4000);
  return /OAuth (session|token) (has )?expired|could not be refreshed|Invalid API key|authentication_error|Not logged in|Please run \/login|401 Unauthorized|invalid x-api-key|refresh_token_reused|Your access token could not be refreshed/i.test(
    tail,
  );
}
