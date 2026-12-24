/**
 * SaaS new-member onboarding gate.
 *
 * After Clerk sign-in + gateway connect, ask the gateway (once per connection)
 * whether this member's workspace still needs onboarding. While we don't know
 * yet, show the terminal boot screen so the empty app never flashes; when it's
 * required, render the quickstart instead of the app shell.
 *
 * The screen is never left empty or waiting forever: the status read is capped
 * (STATUS_TIMEOUT_MS) and a failed read shows an error with Retry. Only a
 * gateway that has no onboarding at all (unknown method) fails OPEN to the app.
 * Once setup is known to be unfinished the steps stay up through a dropped
 * socket (gateActionFor in saas-setup-state.ts): they are never swapped for the
 * unconfigured app shell while the gateway sleeps, restarts or reconnects.
 *
 * Chat-first: the gate no longer replaces the app shell. Its phase (loading,
 * required, error) is handed to the chat view (onboarding/chat-setup.ts), where
 * the quickstart runs as a conversation and the composer is usable at once.
 *
 * No-op outside SaaS mode.
 */
import { markSetupScreen } from "./cloud/upsell-guard";
import { html, type TemplateResult } from "lit";
import type { AppViewState } from "./app-view-state";
import type { GatewayBrowserClient } from "./gateway";
import { loadAssistantIdentity } from "./controllers/assistant-identity";
import { getSaasIdentity, isSaasMode, onSaasSessionEnd } from "./saas-clerk";
import {
  describeSetupError,
  gateActionFor,
  gatePhaseFor,
  STATUS_TIMEOUT_MS,
  withTimeout,
  type GatePhase,
} from "./saas-setup-state";
import {
  getSaasChatSetup,
  notifyChatSetupChanged,
  requestChatSetupBrain,
  setSaasChatSetup,
  type SaasChatSetupSlot,
} from "./onboarding/chat-setup";
import { stepFromParam } from "./onboarding/setup-areas";
import type { OnboardingStatus } from "./views/saas-onboarding";

type OnboardingModule = typeof import("./views/saas-onboarding");

type Gate = {
  client: GatewayBrowserClient;
  phase: GatePhase;
  status?: OnboardingStatus;
  /** Why the status couldn't be read (phase "error"). */
  error?: string;
  /** The read failed while the socket was down: read again once it is back. */
  failedOffline?: boolean;
  /** The member finished setup (not just skipped past a failed read). */
  completed?: boolean;
  email?: string | null;
  /** Quickstart chunk, fetched during boot so the console follows the boot screen directly. */
  mod?: OnboardingModule;
};

let gate: Gate | null = null;
let sessionEndHooked = false;

/**
 * Host-provided replacement for this gate. The hosted cloud build owns
 * onboarding in its serverless account surface, so it swaps in a gate that
 * only makes sure the gateway side of the workspace is provisioned.
 */
type GateOverride = (state: AppViewState) => TemplateResult | null;
let override: GateOverride | null = null;
export function setSaasOnboardingGateOverride(fn: GateOverride | null): void {
  override = fn;
}


/** Read the workspace's onboarding status into `current` (also the Retry action). */
async function loadGate(current: Gate, state: AppViewState): Promise<void> {
  const { client } = current;
  current.phase = "loading";
  current.error = undefined;
  current.failedOffline = false;
  try {
    const [status, me] = await withTimeout(
      Promise.all([
        client.request<OnboardingStatus>("saas.onboarding.status", {}),
        client.request<{ email?: string | null }>("saas.me", {}).catch(() => null),
      ]),
      STATUS_TIMEOUT_MS,
      "Your workspace",
    );
    current.status = status;
    // Resume progress is keyed by member: a failed saas.me must not lose it.
    current.email = me?.email ?? getSaasIdentity()?.email ?? null;
    current.completed = Boolean(status) && !status.required;
    if (status?.required) {
      // A failed chunk fetch falls back to the lazy loader below.
      // No artificial boot hold: the chat is already on screen.
      current.mod = await import("./views/saas-onboarding").catch(() => undefined);
    }
    current.phase = gatePhaseFor({ status });
  } catch (err) {
    current.phase = gatePhaseFor({ error: err });
    if (current.phase === "error") {
      current.error = describeSetupError(err);
      current.failedOffline = !state.connected;
      console.warn("[saas] onboarding status failed; offering a retry", err);
    } else {
      console.warn("[saas] this gateway has no onboarding; showing the app", err);
    }
  }
  if (gate === current) state.requestUpdate?.();
}

export function renderSaasOnboardingGate(state: AppViewState): TemplateResult | null {
  if (!isSaasMode()) return null;
  if (override) return override(state);
  if (!sessionEndHooked) {
    // The gate outlives a dropped socket, so it must not outlive the session.
    sessionEndHooked = true;
    onSaasSessionEnd(() => {
      gate = null;
    });
  }
  const client = state.client;
  const action = gateActionFor({
    connected: Boolean(state.connected),
    hasClient: Boolean(client),
    phase: gate?.phase ?? null,
    sameClient: Boolean(gate && client && gate.client === client),
    failedOffline: gate?.failedOffline,
    completed: gate?.completed,
  });
  // No upgrade popup by itself (and none for a paying member) while setup is on screen.
  markSetupScreen("saas-onboarding", !(action === "app" || !client));
  if (action === "app" || !client) return null;
  if (action === "load") {
    const current: Gate = { client, phase: "loading" };
    gate = current;
    void loadGate(current, state);
  } else if (action === "rebind" && gate) {
    // Same member, new socket: the steps (and what was typed) stay on screen.
    gate.client = client;
  }
  if (!gate) return null;

  if (gate.phase === "done") {
    if (getSaasChatSetup()) setSaasChatSetup(null);
    return null;
  }
  // Chat-first: setup never takes over the screen. The member lands in the
  // chat (composer ready) and the quickstart runs there as a conversation
  // (onboarding/chat-setup.ts → <webchat-view>).
  publishChatSetup(gate, state);
  return null;
}

/** Hand the gate's current phase to the chat view (idempotent per gate + phase). */
function publishChatSetup(current: Gate, state: AppViewState): void {
  const requestUpdate = () => {
    state.requestUpdate?.();
    notifyChatSetupChanged();
  };
  const key = `${current.phase}:${current.mod ? "mod" : "nomod"}`;
  const prev = getSaasChatSetup() as (SaasChatSetupSlot & { _gate?: Gate; _key?: string }) | null;
  if (prev && prev._gate === current && prev._key === key) return;
  if (current.phase === "loading" || !current.status) {
    setSaasChatSetup({ phase: "loading", _gate: current, _key: key } as SaasChatSetupSlot);
    return;
  }
  if (current.phase === "error") {
    setSaasChatSetup({
      phase: "error",
      error: current.error ?? "Your workspace didn't answer.",
      retry: () => {
        void loadGate(current, state);
        requestUpdate();
      },
      _gate: current,
      _key: key,
    } as SaasChatSetupSlot);
    return;
  }
  // Required: steer to the chat once, where the setup conversation lives.
  let brainLink = false;
  if (!routedToChat.has(current)) {
    routedToChat.add(current);
    // /app/setup?step=model (a brain card, an error card, a typed link): the
    // setup view never renders mid-setup, so open the conversation ON its AI
    // brain step here instead of back at Step 1.
    brainLink = stepFromParam(urlStep()) === "model";
    if (state.tab !== "webchat") queueMicrotask(() => state.setTab?.("webchat" as never));
  }
  const props = (m: OnboardingModule, onFinished?: () => void) => ({
    client: current.client,
    status: current.status!,
    email: current.email,
    requestUpdate,
    onDone: () => {
      current.phase = "done";
      current.completed = true;
      m.resetSaasOnboarding();
      setSaasChatSetup(null);
      onFinished?.();
      // Pick up the new assistant name/avatar right away.
      void loadAssistantIdentity(state).then(requestUpdate);
      requestUpdate();
    },
  });
  const withMod = <T>(fn: (m: OnboardingModule) => T, fallback: T): T => {
    if (current.mod) return fn(current.mod);
    void import("./views/saas-onboarding").then((m) => {
      current.mod = m;
      publishChatSetup(current, state);
      requestUpdate();
    });
    return fallback;
  };
  let finishedHook: (() => void) | undefined;
  setSaasChatSetup({
    phase: "required",
    render: ({ onLater, held, onFinished }) => {
      finishedHook = onFinished;
      return withMod((m) => m.renderSaasOnboardingChat(props(m, onFinished), { onLater, held }), html`<p class="ocs-text" data-testid="saas-setup-loading">One moment…</p>`);
    },
    hasChatProvider: () => withMod((m) => m.saasChatProviderReady(props(m)), false),
    finishNow: () => withMod((m) => m.finishSaasNow(props(m, finishedHook)), Promise.resolve(false)),
    focusBrain: () => withMod((m) => (m.focusSaasBrainStep(props(m)), true), false),
    _gate: current,
    _key: key,
  } as SaasChatSetupSlot);
  if (brainLink) requestChatSetupBrain();
}

function urlStep(): string | null {
  try {
    return new URLSearchParams(window.location.search).get("step");
  } catch {
    return null;
  }
}

const routedToChat = new WeakSet<Gate>();

