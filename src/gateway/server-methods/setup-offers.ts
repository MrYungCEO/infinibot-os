/**
 * Setup offer RPCs — the inline "Let InfiniBot use X" cards in the chat
 * (records: src/setup-offers/registry.ts, tools: agents/tools/setup-offer-tools.ts).
 *
 *   setup_offer.list         {status?, sessionKey?, limit?}   pending by default
 *   setup_offer.get          {id}
 *   setup_offer.wait         {id, waitSec?}                   long-poll ≤ 300 s
 *   setup_offer.offer        {kind, id?, url?, site?, reason, title?, sessionKey?, label?, timeoutSec?}
 *   setup_offer.suggest      {task, limit?}
 *   setup_offer.cancel       {id, reason?}                    "Not now" / agent withdraws
 *   setup_offer.complete     {id, outcome?, detail?}          the person finished it (verified)
 *   setup_offer.secret       {id}                             open the request_secret modal for a key connection
 *   setup_offer.signin.open  {id}                             (re)open the sign-in page in their Chrome
 *   setup_offer.reopen       {id}                             a declined/expired card runs again (idempotent)
 *   setup_offer.open         {id, url}                        open a setup page (Developer Portal, invite link)
 *                                                             in their Chrome; allowlisted hosts only
 *
 * `complete`, `secret` and `signin.open` sit in the approvals-scope set (like
 * user_input.answer): an agent can OFFER a card but can't complete it itself.
 * `complete` re-checks the live state where InfiniBot can see it (Chrome
 * connected, plugin / skill on, Gmail account present, key stored); only a
 * sign-in is taken on the person's word.
 */

import { parseAgentSessionKey } from "../../routing/session-key.js";
import {
  checkChannelConnection,
  findConnection,
  isOfferSatisfied,
  resolveOfferTarget,
  suggestSetup,
  type CatalogSources,
} from "../../setup-offers/catalog.js";
import {
  cleanHttpsUrl,
  completeSetupOffer,
  createSetupOffer,
  declineSetupOffer,
  findSetupOfferBySecretRequest,
  getSetupOffer,
  listSetupOffers,
  onSetupOfferEvent,
  reopenSetupOffer,
  updateSetupOffer,
  waitForSetupOffer,
  type SetupOfferKind,
  type SetupOfferOutcome,
  type SetupOfferRecord,
  type SetupOfferStatus,
} from "../../setup-offers/registry.js";
import { createUserInputRequest, onUserInputEvent } from "../../user-input/registry.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestHandlers } from "./types.js";

export const SETUP_OFFER_READ_METHODS = [
  "setup_offer.list",
  "setup_offer.get",
  "setup_offer.wait",
  "setup_offer.suggest",
] as const;
export const SETUP_OFFER_WRITE_METHODS = ["setup_offer.offer", "setup_offer.cancel"] as const;
/** Requires operator.approvals (or admin): only the person at the UI completes a card. */
export const SETUP_OFFER_RESOLVE_METHODS = [
  "setup_offer.complete",
  "setup_offer.secret",
  "setup_offer.signin.open",
  "setup_offer.reopen",
  "setup_offer.open",
] as const;

/**
 * Setup pages a card may open in the person's Chrome (setup_offer.open). The
 * offer's own sign-in url is always allowed; everything else must be one of
 * these service consoles.
 */
export const SETUP_OPEN_HOSTS: readonly string[] = [
  "discord.com",
  "t.me",
  "api.slack.com",
  "slack.com",
  "developers.facebook.com",
  "business.facebook.com",
  "github.com",
  "www.notion.so",
  "notion.so",
  "accounts.google.com",
  "console.cloud.google.com",
];

export function isAllowedSetupUrl(raw: string, rec?: SetupOfferRecord | null): string | null {
  const url = cleanHttpsUrl(raw);
  if (!url) return null;
  if (rec?.target.url && url === rec.target.url) return url;
  const host = new URL(url).hostname.toLowerCase();
  return SETUP_OPEN_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)) ? url : null;
}

const STATUSES = new Set(["pending", "done", "declined", "expired", "all"]);
const KINDS = new Set(["connection", "plugin", "skill", "browser", "signin"]);
const WAIT_MAX_SEC = 300;

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

const bad = (message: string) => errorShape(ErrorCodes.INVALID_REQUEST, message);

function defaultOutcome(rec: SetupOfferRecord): SetupOfferOutcome {
  if (rec.kind === "signin") return "signed_in";
  if (rec.kind === "plugin" || rec.kind === "skill") {
    return rec.target.action === "install" ? "installed" : "enabled";
  }
  return "connected";
}

/** Channel connections: say exactly why the live check failed (401, intents…). */
async function notReadyDetail(rec: SetupOfferRecord): Promise<string> {
  if (rec.kind === "connection" && !sources) {
    const def = findConnection(rec.target.id);
    if (def?.check === "channel") {
      const c = await checkChannelConnection(def.id);
      if (!c.ok && c.error) return c.hint ? `${c.error} ${c.hint}` : c.error;
    }
  }
  return notReadyMessage(rec);
}

function notReadyMessage(rec: SetupOfferRecord): string {
  if (rec.kind === "browser") {
    return "Chrome isn't connected yet. Load the extension, then this card turns green by itself.";
  }
  if (rec.kind === "plugin") return `${rec.target.name} isn't on yet.`;
  if (rec.kind === "skill") return `${rec.target.name} isn't ready yet.`;
  return `${rec.target.name} isn't connected yet.`;
}

/** Opens a tab in the person's Chrome (extension relay) and leaves it open for them. */
const defaultSigninOpener = async (url: string): Promise<void> => {
  const { openRelayProfile } = await import("../../browser/agent/runtime.js");
  const handle = await withTimeout(openRelayProfile(), 15_000, "connecting to Chrome");
  const page = await withTimeout(handle.context.newPage(), 10_000, "opening a tab");
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
  await page.bringToFront().catch(() => {});
};

let signinOpener: (url: string) => Promise<void> = defaultSigninOpener;
/** Test seam: browser status + Chrome opener. */
let browserProbe: (() => Promise<{ connected: boolean; cloud: boolean }>) | null = null;

export function _setSigninOpenerForTest(
  fn: ((url: string) => Promise<void>) | null,
  probe?: (() => Promise<{ connected: boolean; cloud: boolean }>) | null,
): void {
  signinOpener = fn ?? defaultSigninOpener;
  browserProbe = probe ?? null;
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Timed out ${what}`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/**
 * Open the offer's sign-in page in the person's own Chrome (through the
 * InfiniBot extension). Not connected → the record says so and the card shows
 * "Open sign-in page" (opens it in the browser the chat is in) plus the
 * one-click Chrome setup.
 */
export async function openSigninForOffer(id: string): Promise<{ ok: boolean; error?: string }> {
  const rec = getSetupOffer(id);
  if (!rec || rec.kind !== "signin" || !rec.target.url)
    return { ok: false, error: "not a sign-in offer" };
  if (rec.status !== "pending") return { ok: false, error: `offer is already ${rec.status}` };
  const { liveCatalogSources } = await import("../../setup-offers/catalog.js");
  const b = await (browserProbe ?? (sources ?? liveCatalogSources).browser)();
  let result: { ok: boolean; error?: string };
  if (!b.connected) {
    result = { ok: false, error: b.cloud ? "cloud" : "chrome-not-connected" };
  } else {
    try {
      await signinOpener(rec.target.url);
      result = { ok: true };
    } catch (err) {
      result = { ok: false, error: String((err as Error)?.message ?? err).slice(0, 200) };
    }
  }
  updateSetupOffer(id, { opened: { ...result, at: Date.now() } });
  return result;
}

/** Test seam: catalogue sources for the handlers (live by default). */
let sources: CatalogSources | undefined;
export function _setSetupOfferSourcesForTest(next: CatalogSources | undefined): void {
  sources = next;
}

let linked = false;

/**
 * Key connections (GitHub, Notion…) store their token through the existing
 * request_secret modal; when that request is stored, the card completes.
 */
export function initSetupOfferLinks(): void {
  if (linked) return;
  linked = true;
  onSetupOfferEvent((e) => {
    if (e.type === "resolved") announceReopenedOffer(e.record);
  });
  onUserInputEvent((e) => {
    if (e.type !== "resolved" || e.record.kind !== "secret" || e.record.status !== "stored") return;
    const offer = findSetupOfferBySecretRequest(e.record.id);
    if (!offer || offer.status !== "pending") return;
    completeSetupOffer(offer.id, "connected", {
      via: "ui",
      ref: e.record.result?.ref,
      envVar: e.record.result?.envVar,
      detail: "key stored encrypted",
    });
  });
}

/**
 * A card the person picked up again after "Not now" / expiry: the agent's
 * original wait already returned, so tell its session it's ready now.
 */
export function announceReopenedOffer(rec: SetupOfferRecord): void {
  if (rec.status !== "done" || !rec.reopenedAt || !rec.requester.sessionKey) return;
  void import("../../infra/system-events.js")
    .then(({ enqueueSystemEvent }) =>
      enqueueSystemEvent(
        `[SETUP] ${rec.target.name} is set up now (${rec.result?.outcome ?? "done"}): the person finished the "${rec.title}" card you offered earlier. Continue with what they asked for.`,
        { sessionKey: rec.requester.sessionKey! },
      ),
    )
    .catch(() => {});
}

export function _resetSetupOfferLinksForTest(): void {
  linked = false;
}

export const setupOfferHandlers: GatewayRequestHandlers = {
  "setup_offer.list": ({ params, respond }) => {
    const status = str(params?.status);
    respond(true, {
      records: listSetupOffers({
        status: status && STATUSES.has(status) ? (status as SetupOfferStatus | "all") : "pending",
        sessionKey: str(params?.sessionKey),
        limit: typeof params?.limit === "number" ? params.limit : 100,
      }),
      pendingCount: listSetupOffers().length,
    });
  },

  "setup_offer.get": ({ params, respond }) => {
    const id = str(params?.id);
    const rec = id ? getSetupOffer(id) : null;
    if (!rec) return respond(false, undefined, bad(id ? "unknown offer id" : "id required"));
    respond(true, rec);
  },

  "setup_offer.wait": async ({ params, respond }) => {
    const id = str(params?.id);
    if (!id) return respond(false, undefined, bad("id required"));
    const waitSec = Math.min(
      WAIT_MAX_SEC,
      Math.max(0, typeof params?.waitSec === "number" ? params.waitSec : 60),
    );
    const rec = await waitForSetupOffer(id, waitSec * 1000);
    if (!rec) return respond(false, undefined, bad("unknown offer id"));
    respond(true, rec);
  },

  "setup_offer.suggest": async ({ params, respond }) => {
    const task = str(params?.task);
    if (!task) return respond(false, undefined, bad("task required"));
    respond(true, {
      suggestions: await suggestSetup(task, {
        limit: typeof params?.limit === "number" ? params.limit : undefined,
        sources,
      }),
    });
  },

  "setup_offer.offer": async ({ params, respond }) => {
    const kind = str(params?.kind);
    if (!kind || !KINDS.has(kind)) {
      return respond(
        false,
        undefined,
        bad("kind must be connection, plugin, skill, browser or signin"),
      );
    }
    const resolved = await resolveOfferTarget(
      {
        kind: kind as SetupOfferKind,
        id: str(params?.id),
        url: str(params?.url),
        site: str(params?.site),
      },
      sources,
    );
    if (!resolved.ok) return respond(false, undefined, bad(resolved.error));
    const sessionKey = str(params?.sessionKey) ?? null;
    try {
      const rec = createSetupOffer({
        kind: resolved.kind,
        target: resolved.target,
        reason: str(params?.reason) ?? "",
        title: str(params?.title),
        assistantName: str(params?.assistantName),
        timeoutMs: typeof params?.timeoutSec === "number" ? params.timeoutSec * 1000 : undefined,
        requester: {
          agentId: sessionKey ? (parseAgentSessionKey(sessionKey)?.agentId ?? null) : null,
          sessionKey,
          label: str(params?.label) ?? null,
          channel: str(params?.channel) ?? null,
        },
      });
      if (rec.kind === "signin" && params?.open !== false) void openSigninForOffer(rec.id);
      respond(true, rec);
    } catch (err) {
      respond(false, undefined, bad((err as Error).message));
    }
  },

  "setup_offer.cancel": ({ params, respond, client }) => {
    const id = str(params?.id);
    if (!id) return respond(false, undefined, bad("id required"));
    const fromUi =
      client?.connect?.client?.id === "infinibot-control-ui" ||
      client?.connect?.client?.mode === "webchat";
    const r = declineSetupOffer(id, str(params?.reason), fromUi ? "ui" : "agent");
    if (!r.ok) return respond(false, undefined, bad(r.error));
    respond(true, r.record);
  },

  "setup_offer.complete": async ({ params, respond }) => {
    const id = str(params?.id);
    const rec = id ? getSetupOffer(id) : null;
    if (!rec) return respond(false, undefined, bad(id ? "unknown offer id" : "id required"));
    if (rec.status !== "pending")
      return respond(false, undefined, bad(`offer is already ${rec.status}`));
    if (rec.kind !== "signin" && !(await isOfferSatisfied(rec.kind, rec.target, sources))) {
      return respond(true, { ok: false, error: await notReadyDetail(rec), record: rec });
    }
    const outcomeRaw = str(params?.outcome);
    const outcome = (
      outcomeRaw && ["connected", "enabled", "installed", "signed_in"].includes(outcomeRaw)
        ? outcomeRaw
        : defaultOutcome(rec)
    ) as SetupOfferOutcome;
    const r = completeSetupOffer(rec.id, outcome, { via: "ui", detail: str(params?.detail) });
    if (!r.ok) return respond(false, undefined, bad(r.error));
    respond(true, { ok: true, record: r.record });
  },

  "setup_offer.secret": ({ params, respond }) => {
    const id = str(params?.id);
    const rec = id ? getSetupOffer(id) : null;
    if (!rec) return respond(false, undefined, bad(id ? "unknown offer id" : "id required"));
    if (rec.status !== "pending")
      return respond(false, undefined, bad(`offer is already ${rec.status}`));
    const s = rec.target.secret;
    if (!s) return respond(false, undefined, bad("this card doesn't take a key"));
    try {
      const req = createUserInputRequest({
        kind: "secret",
        title: `Connect ${rec.target.name}`,
        prompt: `${rec.assistantName} uses this to work with ${rec.target.name} for you. It's stored encrypted on this computer; ${rec.assistantName} never sees it.`,
        secret: {
          target: "named",
          name: s.name,
          envVar: s.envVar,
          hint: s.hint,
          helpUrl: s.helpUrl,
        },
        requester: rec.requester,
      });
      updateSetupOffer(rec.id, { secretRequestId: req.id });
      respond(true, { requestId: req.id });
    } catch (err) {
      respond(false, undefined, bad((err as Error).message));
    }
  },

  "setup_offer.reopen": ({ params, respond }) => {
    const id = str(params?.id);
    if (!id) return respond(false, undefined, bad("id required"));
    const r = reopenSetupOffer(id);
    if (!r.ok) return respond(false, undefined, bad(r.error));
    respond(true, r.record);
  },

  "setup_offer.open": async ({ params, respond }) => {
    const id = str(params?.id);
    const rec = id ? getSetupOffer(id) : null;
    if (!rec) return respond(false, undefined, bad(id ? "unknown offer id" : "id required"));
    const url = isAllowedSetupUrl(str(params?.url) ?? "", rec);
    if (!url) return respond(false, undefined, bad("that page isn't one a setup card can open"));
    const { liveCatalogSources } = await import("../../setup-offers/catalog.js");
    const b = await (browserProbe ?? (sources ?? liveCatalogSources).browser)();
    if (!b.connected) {
      return respond(true, { ok: false, error: b.cloud ? "cloud" : "chrome-not-connected", url });
    }
    try {
      await signinOpener(url);
      respond(true, { ok: true, url });
    } catch (err) {
      respond(true, {
        ok: false,
        error: String((err as Error)?.message ?? err).slice(0, 200),
        url,
      });
    }
  },

  "setup_offer.signin.open": async ({ params, respond }) => {
    const id = str(params?.id);
    if (!id) return respond(false, undefined, bad("id required"));
    respond(true, await openSigninForOffer(id));
  },
};
