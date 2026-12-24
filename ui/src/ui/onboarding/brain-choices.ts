/**
 * "Which of these do you already have?" — the keyless brain choices, shared by
 * the onboarding brain step (views/onboarding-flow.ts) and the chat model
 * picker (components/webchat-model-picker.ts), so both show the same cards,
 * wording, logos and states.
 *
 * Pure: no DOM, no RPC. The cards render through components/brain-choice-card.ts.
 *
 *   - subscription cards: ChatGPT / Grok / Google account / Claude (owner's
 *     order, BEGINNER_CARDS) from cliRouting.status, each with a plain state:
 *     in use · ready · sign in needed · not set up · needs an update · blocked
 *   - "Run a model on this computer" (Ollama / vLLM)
 *   - "My API key" (the agent's own model on a provider key)
 */
import type { CliRoutingBackendView, CliRoutingStatus } from "../controllers/cli-routing";
import { normalizeBackend, type ChatRoute, type CliBackendId } from "../chat/chat-route";
import { BEGINNER_CARDS, cardSubtitle } from "./cli-setup";
import { isLocalRef } from "../model-filter";

export type BrainChoiceKind = "subscription" | "local" | "apikey";

/** in-use = checked; ready = one click away; signin / setup = needs a fix first. */
export type BrainChoiceState = "in-use" | "ready" | "signin" | "setup" | "update" | "blocked";

export interface BrainChoiceCard {
  /** cliRouting backend id ("codex-cli"), or "local" / "apikey". */
  id: string;
  kind: BrainChoiceKind;
  /** ib-provider-logo provider id ("" = no logo, a glyph instead). */
  logo: string;
  title: string;
  desc: string;
  free: boolean;
  recommended: boolean;
  state: BrainChoiceState;
  /** Short plain label for the state pill. */
  stateLabel: string;
  /** Can't be picked here (update needed / Secure Mode / group chat). */
  disabled: boolean;
  /** Chat: the CLI this card routes the thread to. */
  chatBackend: CliBackendId | null;
}

export const STATE_LABELS: Record<BrainChoiceState, string> = {
  "in-use": "In use",
  ready: "Ready",
  signin: "Sign in needed",
  setup: "Not set up",
  update: "Needs an update",
  blocked: "Not available here",
};

/** A setup step (sign in / install) has to run before the card can be used. */
export function needsFix(state: BrainChoiceState): boolean {
  return state === "signin" || state === "setup";
}

/** Installed + signed in (or a key / no sign-in needed). */
export function backendReady(b: Pick<CliRoutingBackendView, "installed" | "auth">): boolean {
  return b.installed && (b.auth === "signed-in" || b.auth === "n/a" || b.auth === "api-key" || b.auth === "env");
}

function baseState(b: CliRoutingBackendView): BrainChoiceState {
  if (!b.installed) return "setup";
  return backendReady(b) || b.auth === "unknown" ? "ready" : "signin";
}

/** The onboarding brain step: "in use" = the account the assistant thinks with. */
export function onboardingSubscriptionCards(st: CliRoutingStatus): BrainChoiceCard[] {
  return pickBeginner(st.backends).map((b) => {
    const inUse = st.enabled && st.active === b.id;
    const state = inUse ? "in-use" : baseState(b);
    return {
      ...subscriptionBase(b),
      desc: inUse ? "Connected. Click to check it again." : cardSubtitle(b),
      state,
      stateLabel: STATE_LABELS[state],
      disabled: false,
    };
  });
}

export interface ChatChoiceContext {
  /** The thread's route (CLI = talks straight to that CLI). */
  route: ChatRoute;
  /** The gateway can run every CLI from chat (has chat.cli.send). Without it only Claude Code works. */
  chatCliServer: boolean;
  /** Why CLIs can't be used in this chat (Secure Mode / group chat), or null. */
  blockedReason: string | null;
  /** Advanced mode also lists OpenCode (no beginner account of its own). */
  includeExtra?: boolean;
  /**
   * The agent's effective model ref for this thread. When it is a subscription
   * CLI ref ("codex-cli/default": the onboarding brain choice routes the agent
   * through that CLI), that card is "in use" even in Agent mode.
   */
  agentValue?: string | null;
}

/** "codex-cli/default" → "codex-cli"; null for any other ref. */
export function cliProviderOfRef(ref: string | null | undefined): string | null {
  const m = /^([a-z0-9]+-cli)\//i.exec(ref?.trim() ?? "");
  return m ? m[1]!.toLowerCase() : null;
}

/** The chat picker: "in use" = this thread talks to that CLI. */
export function chatSubscriptionCards(st: CliRoutingStatus | null, ctx: ChatChoiceContext): BrainChoiceCard[] {
  if (!st || st.available === false) return [];
  const rows = pickBeginner(st.backends, ctx.includeExtra);
  return rows.flatMap((b) => {
    const chatBackend = normalizeBackend(b.id);
    if (!chatBackend) return [];
    const inUse =
      ctx.route.mode === "cli"
        ? ctx.route.backend === chatBackend
        : cliProviderOfRef(ctx.agentValue) === b.id.toLowerCase();
    let state: BrainChoiceState = baseState(b);
    if (ctx.blockedReason) state = "blocked";
    else if (!ctx.chatCliServer && chatBackend !== "claude-code" && state === "ready") state = "update";
    else if (inUse && state === "ready") state = "in-use";
    const disabled = state === "blocked" || state === "update";
    const desc =
      state === "blocked"
        ? ctx.blockedReason!
        : state === "update"
          ? "Needs an InfiniBot update to chat from here."
          : state === "in-use"
            ? ctx.route.mode === "cli"
              ? "This chat talks to it. Pick another to switch."
              : "Your assistant thinks with it. Pick another to switch."
            : cardSubtitle(b);
    return [{ ...subscriptionBase(b), desc, state, stateLabel: STATE_LABELS[state], disabled, chatBackend }];
  });
}

export interface ChatOtherContext {
  route: ChatRoute;
  /** The thread's effective model ref. */
  value: string | null;
  /** Local models ready to run (ollama / vllm / llama.cpp refs). */
  localModels: string[];
  /** Catalog-aware local check (models.list `free: "local"`); defaults to isLocalRef. */
  isLocal?: (ref: string | null | undefined) => boolean;
  /** Display name for a local ref ("Qwen3.8 27B (llama.cpp …)"); defaults to the id's last part. */
  nameFor?: (ref: string) => string | undefined;
  /** A provider key is connected (a non-free provider has models). */
  keyConnected: boolean;
  /** Name of the model "My API key" means here (agent default). */
  keyModelName: string | null;
}

export { isLocalRef };

/** "Run a model on this computer" + "My API key" for the chat picker. */
export function chatOtherCards(ctx: ChatOtherContext): BrainChoiceCard[] {
  // Agent mode routed through a subscription CLI: neither of these is in use.
  const agent = ctx.route.mode !== "cli" && !cliProviderOfRef(ctx.value);
  const isLocal = ctx.isLocal ?? isLocalRef;
  const onLocal = agent && isLocal(ctx.value);
  const localState: BrainChoiceState = onLocal ? "in-use" : ctx.localModels.length ? "ready" : "setup";
  const keyState: BrainChoiceState = agent && !onLocal && ctx.keyConnected ? "in-use" : ctx.keyConnected ? "ready" : "setup";
  // Short name: "ollama/huihui_ai/Qwen3.8:latest" → "Qwen3.8".
  const short = (ref: string | undefined) =>
    ref ? (ctx.nameFor?.(ref) ?? ref.split("/").pop()?.replace(/:latest$/, "")) : undefined;
  const localName = short(onLocal ? ctx.value! : ctx.localModels[0]);
  const more = ctx.localModels.length > 1 ? ` · ${ctx.localModels.length} models` : "";
  return [
    {
      id: "local",
      kind: "local",
      logo: "ollama",
      title: "Run a model on this computer",
      desc: localName
        ? `Free and private. ${onLocal ? "Using " : ""}${localName}${more}`
        : "Free and private. Set up Ollama, vLLM or llama.cpp first.",
      free: true,
      recommended: false,
      state: localState,
      stateLabel: STATE_LABELS[localState],
      disabled: false,
      chatBackend: null,
    },
    {
      id: "apikey",
      kind: "apikey",
      logo: "",
      title: "My API key",
      desc: ctx.keyConnected
        ? `Your agent's model${ctx.keyModelName ? `: ${ctx.keyModelName}` : ""}`
        : "Connect a provider with your own key.",
      free: false,
      recommended: false,
      state: keyState,
      stateLabel: STATE_LABELS[keyState],
      disabled: false,
      chatBackend: null,
    },
  ];
}

function subscriptionBase(b: CliRoutingBackendView): Omit<BrainChoiceCard, "desc" | "state" | "stateLabel" | "disabled"> {
  return {
    id: b.id,
    kind: "subscription",
    logo: b.id,
    title: b.account || b.label,
    free: b.free,
    recommended: b.recommended,
    chatBackend: normalizeBackend(b.id),
  };
}

/** Beginner cards in the owner's order; `extra` appends the other CLIs (OpenCode). */
function pickBeginner(backends: CliRoutingBackendView[], extra = false): CliRoutingBackendView[] {
  const out: CliRoutingBackendView[] = [];
  for (const { id } of BEGINNER_CARDS) {
    const b = backends.find((x) => x.id === id);
    if (b) out.push(b);
  }
  if (extra) for (const b of backends) if (!out.includes(b) && normalizeBackend(b.id)) out.push(b);
  return out;
}
