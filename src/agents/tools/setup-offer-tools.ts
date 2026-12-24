/**
 * Setup offers in chat: `suggest_setup`, `offer_setup`, `browser_connect`,
 * `wait_setup_offer` (records: src/setup-offers/registry.ts).
 *
 * Native agents get them from createInfiniBotTools; CLI brains (claude-cli,
 * codex-cli, grok-cli, opencode, gemini) and external MCP clients get the same
 * tools through the infinibot MCP server, so the experience is the same with
 * any brain: the tool draws an inline card in the person's InfiniBot chat
 * ("Let InfiniBot use Gmail — Connect"), the person does the setup with one
 * click (or the full setup modal behind it), and the outcome comes back here.
 *
 * Like ask_user they block for at most `waitSec` (default 240, max 300), then
 * return {status:"pending", offerId}: keep waiting with wait_setup_offer. From
 * a channel without the control UI (Telegram, Discord…) they return a link to
 * the card instead.
 */

import { Type } from "@sinclair/typebox";

import type { InfinibotConfig } from "../../config/config.js";
import { resolvePublicBaseUrl } from "../../notifications/links.js";
import { parseAgentSessionKey } from "../../routing/session-key.js";
import {
  isOfferSatisfied,
  liveCatalogSources,
  resolveOfferTarget,
  suggestSetup,
  type CatalogSources,
} from "../../setup-offers/catalog.js";
import {
  createSetupOffer,
  getSetupOffer,
  waitForSetupOffer,
  type SetupOfferKind,
  type SetupOfferRecord,
} from "../../setup-offers/registry.js";
import type { AnyAgentTool } from "./common.js";
import { jsonResult, readNumberParam, readStringParam } from "./common.js";
import { isNonUiChannel } from "./user-input-tools.js";

export const SETUP_OFFER_WAIT_MAX_SEC = 300;
const DEFAULT_WAIT_SEC = 240;
const DEFAULT_TIMEOUT_SEC = 30 * 60;

type ToolOpts = {
  agentSessionKey?: string;
  agentChannel?: string;
  config?: InfinibotConfig;
  /** Tests: catalogue sources + the sign-in tab opener. */
  sources?: CatalogSources;
  openSignin?: (record: SetupOfferRecord) => Promise<void>;
};

const KindSchema = Type.Union([
  Type.Literal("connection"),
  Type.Literal("plugin"),
  Type.Literal("skill"),
  Type.Literal("browser"),
  Type.Literal("signin"),
]);

const OfferSchema = Type.Object({
  kind: KindSchema,
  id: Type.Optional(
    Type.String({
      description:
        'connection id ("gmail", "github", "notion", "telegram", "discord", "slack", or a sign-in site "youtube", "x", "linkedin", "instagram"), plugin id or skill key (from suggest_setup). Not needed for "browser".',
    }),
  ),
  url: Type.Optional(
    Type.String({ description: 'kind "signin": the https sign-in page for any other site.' }),
  ),
  site: Type.Optional(
    Type.String({ description: 'kind "signin": the site name to show ("Amazon").' }),
  ),
  reason: Type.String({
    minLength: 1,
    description:
      "One short friendly line on what you'll do with it, shown on the card (\"Connect Gmail and I'll find something I can take care of right away\").",
  }),
  title: Type.Optional(
    Type.String({ description: 'Card headline. Default: "Let <your name> use <X>".' }),
  ),
  timeoutSec: Type.Optional(
    Type.Number({ description: `Card lifetime (default ${DEFAULT_TIMEOUT_SEC}).` }),
  ),
  waitSec: Type.Optional(
    Type.Number({
      description: `How long THIS call blocks (default ${DEFAULT_WAIT_SEC}, max ${SETUP_OFFER_WAIT_MAX_SEC}).`,
    }),
  ),
});

const SuggestSchema = Type.Object({
  task: Type.String({ minLength: 1, description: "What the person wants done, in their words." }),
  limit: Type.Optional(Type.Number({ description: "Max suggestions (default 5)." })),
});

const BrowserSchema = Type.Object({
  reason: Type.Optional(
    Type.String({ description: "What you'll do in their browser (shown on the card)." }),
  ),
  waitSec: Type.Optional(Type.Number()),
  timeoutSec: Type.Optional(Type.Number()),
});

const WaitSchema = Type.Object({
  offerId: Type.String({ minLength: 1 }),
  waitSec: Type.Optional(
    Type.Number({
      description: `Max seconds to block (default ${DEFAULT_WAIT_SEC}, max ${SETUP_OFFER_WAIT_MAX_SEC}).`,
    }),
  ),
});

function clampWait(raw: number | undefined): number {
  return Math.max(0, Math.min(SETUP_OFFER_WAIT_MAX_SEC, raw ?? DEFAULT_WAIT_SEC));
}

function requesterFor(opts: ToolOpts) {
  const sessionKey = opts.agentSessionKey;
  const parsed = sessionKey ? parseAgentSessionKey(sessionKey) : null;
  const rest = parsed?.rest ?? "";
  return {
    sessionKey: sessionKey ?? null,
    agentId: parsed?.agentId ?? null,
    label: /(^|:)mcp/.test(rest)
      ? "MCP client"
      : parsed?.agentId
        ? `agent ${parsed.agentId}`
        : null,
    channel: opts.agentChannel ?? null,
  };
}

/** The name the person gave the assistant (agents.list[].identity.name), else "InfiniBot". */
export function assistantNameFor(
  cfg: InfinibotConfig | undefined,
  sessionKey: string | undefined,
): string {
  const agentId = sessionKey ? parseAgentSessionKey(sessionKey)?.agentId : undefined;
  const list = cfg?.agents?.list ?? [];
  const entry =
    (agentId ? list.find((a) => a?.id === agentId) : undefined) ??
    list.find((a) => (a as { default?: boolean })?.default) ??
    list.find((a) => a?.id === "main");
  const name = entry?.identity?.name?.trim();
  return name && name.length <= 40 ? name : "InfiniBot";
}

export function setupOfferLink(id: string, cfg?: InfinibotConfig | null): string | null {
  const base = resolvePublicBaseUrl(cfg ?? null);
  return base ? `${base.replace(/\/+$/, "")}/chat?offer=${encodeURIComponent(id)}` : null;
}

/** What the agent sees. */
export function describeSetupOffer(rec: SetupOfferRecord) {
  const base = { offerId: rec.id, kind: rec.kind, target: rec.target.id, name: rec.target.name };
  if (rec.status === "pending") {
    return {
      ...base,
      status: "pending" as const,
      ...(rec.kind === "signin" && rec.opened
        ? { opened: rec.opened.ok, ...(rec.opened.error ? { openError: rec.opened.error } : {}) }
        : {}),
      expiresAt: new Date(rec.expiresAt).toISOString(),
      instruction:
        rec.kind === "signin"
          ? 'The sign-in page is waiting for the person. Tell them in one line to sign in and press "I\'m signed in" on the card, then call wait_setup_offer with this offerId. Never ask for their password.'
          : "The card is in their chat. Say one short line about it and call wait_setup_offer with this offerId — don't show another card meanwhile.",
    };
  }
  if (rec.status === "done") {
    const outcome = rec.result?.outcome;
    return {
      ...base,
      status: "done" as const,
      outcome,
      ...(rec.result?.detail ? { detail: rec.result.detail } : {}),
      ...(rec.result?.envVar ? { envVar: rec.result.envVar } : {}),
      instruction:
        outcome === "signed_in"
          ? `They're signed in to ${rec.target.name} in their Chrome. Continue the task in that tab with the browser tool (profile "chrome"); check with them before submitting, buying or sending.`
          : outcome === "enabled" && rec.kind === "plugin"
            ? `${rec.target.name} is on. InfiniBot restarts for a few seconds to load it; its tools are there on your next turn.`
            : outcome === "stored"
              ? `Stored encrypted${rec.result?.envVar ? ` and exported as $${rec.result.envVar} for your tools` : ""}. You never see the value — never print it.`
              : `${rec.target.name} is ready. Continue with what the person asked for.`,
    };
  }
  return {
    ...base,
    status: rec.status,
    ...(rec.result?.detail ? { reason: rec.result.detail } : {}),
    instruction:
      rec.status === "expired"
        ? "The card expired unanswered. Continue without it or offer it again later."
        : "They said not now. Don't offer it again this conversation unless they ask; continue without it.",
  };
}

async function defaultOpenSignin(rec: SetupOfferRecord): Promise<void> {
  const { openSigninForOffer } = await import("../../gateway/server-methods/setup-offers.js");
  await openSigninForOffer(rec.id);
}

async function offer(
  opts: ToolOpts,
  input: {
    kind: SetupOfferKind;
    id?: string;
    url?: string;
    site?: string;
    reason: string;
    title?: string;
    timeoutSec?: number;
    waitSec?: number;
  },
) {
  const sources = opts.sources ?? liveCatalogSources;
  const resolved = await resolveOfferTarget(
    { kind: input.kind, id: input.id, url: input.url, site: input.site },
    sources,
  );
  if (!resolved.ok) return jsonResult({ status: "error", error: resolved.error });
  if (await isOfferSatisfied(resolved.kind, resolved.target, sources)) {
    return jsonResult({
      status: "already",
      kind: resolved.kind,
      target: resolved.target.id,
      name: resolved.target.name,
      instruction: `${resolved.target.name} is already set up — no card needed. Go ahead with the task.`,
    });
  }
  let rec: SetupOfferRecord;
  try {
    rec = createSetupOffer({
      kind: resolved.kind,
      target: resolved.target,
      reason: input.reason,
      title: input.title,
      assistantName: assistantNameFor(opts.config, opts.agentSessionKey),
      timeoutMs: Math.max(10, Math.min(24 * 3600, input.timeoutSec ?? DEFAULT_TIMEOUT_SEC)) * 1000,
      requester: requesterFor(opts),
    });
  } catch (err) {
    return jsonResult({ status: "error", error: (err as Error).message });
  }
  if (rec.kind === "signin") {
    // Open the sign-in page in the person's own Chrome right away (when it is
    // connected); the card shows whether it worked and offers a retry.
    try {
      await (opts.openSignin ?? defaultOpenSignin)(rec);
    } catch {
      /* the card's "Open sign-in page" button retries */
    }
  }
  if (isNonUiChannel(opts.agentChannel)) {
    const link = setupOfferLink(rec.id, opts.config);
    return jsonResult({
      ...describeSetupOffer(getSetupOffer(rec.id) ?? rec),
      link,
      instruction: `This chat can't show setup cards. Send the person ${link ? `this link: ${link}` : "to InfiniBot's chat in the browser or app"} — the card is waiting there. Then call wait_setup_offer with offerId ${rec.id}.`,
    });
  }
  const out = (await waitForSetupOffer(rec.id, clampWait(input.waitSec) * 1000)) ?? rec;
  return jsonResult(describeSetupOffer(out));
}

export function createSuggestSetupTool(opts: ToolOpts = {}): AnyAgentTool {
  return {
    label: "Suggest setup",
    name: "suggest_setup",
    description:
      "Find which connection (Gmail, GitHub, Notion, Telegram…), sign-in site (YouTube, X, LinkedIn…), your-Chrome browser control, plugin or skill would help with a task, and whether it's already set up. " +
      'Returns ranked {kind, id, name, state} (state: "connected"/"on" = ready, "available" = offer it, "needs-setup", "locked" = paid). ' +
      "Then offer the best ONE with offer_setup — one card at a time, only when it really helps the task.",
    parameters: SuggestSchema,
    execute: async (_id, args) => {
      const params = args as Record<string, unknown>;
      const task = readStringParam(params, "task", { required: true });
      const suggestions = await suggestSetup(task, {
        limit: readNumberParam(params, "limit"),
        sources: opts.sources,
      });
      return jsonResult({
        suggestions,
        instruction: suggestions.length
          ? "Pick the single most useful one that isn't ready yet and call offer_setup with its kind + id. Skip anything already connected/on."
          : "Nothing in the catalogue matches. Do the task with what you have, or ask what they'd like to connect.",
      });
    },
  };
}

export function createOfferSetupTool(opts: ToolOpts = {}): AnyAgentTool {
  return {
    label: "Offer setup",
    name: "offer_setup",
    description:
      'Show an inline card in the person\'s InfiniBot chat that sets something up with one click: kind "connection" (Gmail, GitHub, Notion, Telegram, Discord, Slack), "plugin", "skill", "browser" (control of their own Chrome tabs), or "signin" (opens a site\'s sign-in page in their Chrome — they type the password / 2FA themselves and hand it back). ' +
      "Keys go through a secure modal (you never see them); bigger setups open the full setup modal from the card. " +
      'Returns {status:"done", outcome} once they finish, "already" when nothing is needed, "pending" (then wait_setup_offer), "declined" or "expired". ' +
      "One card at a time; use suggest_setup to find the right id. Never ask for a password in chat.",
    parameters: OfferSchema,
    execute: async (_id, args) => {
      const params = args as Record<string, unknown>;
      const kind = readStringParam(params, "kind", { required: true }) as SetupOfferKind;
      return offer(opts, {
        kind,
        id: readStringParam(params, "id"),
        url: readStringParam(params, "url"),
        site: readStringParam(params, "site"),
        reason: readStringParam(params, "reason", { required: true }),
        title: readStringParam(params, "title"),
        timeoutSec: readNumberParam(params, "timeoutSec"),
        waitSec: readNumberParam(params, "waitSec"),
      });
    },
  };
}

export function createBrowserConnectTool(opts: ToolOpts = {}): AnyAgentTool {
  return {
    label: "Connect your browser",
    name: "browser_connect",
    description:
      "Check whether InfiniBot controls the person's own Chrome (all tabs: open, read, click, fill, screenshot — signed in as them). " +
      'Connected → {status:"connected"}; use the browser tool with profile "chrome". Not yet → shows the one-click install card (the InfiniBot Chrome extension, pairs automatically) and waits like offer_setup. ' +
      'Use it when they ask "can you control my browser?" or a task needs their logged-in sites.',
    parameters: BrowserSchema,
    execute: async (_id, args) => {
      const params = args as Record<string, unknown>;
      const sources = opts.sources ?? liveCatalogSources;
      const b = await sources.browser();
      if (b.connected) {
        return jsonResult({
          status: "connected",
          ...(b.profile ? { profile: b.profile } : {}),
          instruction:
            'Their Chrome is connected. Use the browser tool with profile "chrome" (open, read, click, fill, screenshot). Check with them before submitting, buying or sending.',
        });
      }
      return offer(opts, {
        kind: "browser",
        reason:
          readStringParam(params, "reason") ??
          "So I can do web tasks for you in your own Chrome, signed in as you.",
        timeoutSec: readNumberParam(params, "timeoutSec"),
        waitSec: readNumberParam(params, "waitSec"),
      });
    },
  };
}

export function createWaitSetupOfferTool(): AnyAgentTool {
  return {
    label: "Wait for setup",
    name: "wait_setup_offer",
    description:
      "Keep waiting for the person to finish an offer_setup / browser_connect card (offerId). Blocks up to waitSec, then returns the same shape (pending → call again). Survives reloads and gateway restarts.",
    parameters: WaitSchema,
    execute: async (_id, args) => {
      const params = args as Record<string, unknown>;
      const id = readStringParam(params, "offerId", { required: true });
      if (!getSetupOffer(id))
        return jsonResult({ status: "error", error: `unknown offerId ${id}` });
      const rec = await waitForSetupOffer(id, clampWait(readNumberParam(params, "waitSec")) * 1000);
      if (!rec) return jsonResult({ status: "error", error: `unknown offerId ${id}` });
      return jsonResult(describeSetupOffer(rec));
    },
  };
}
