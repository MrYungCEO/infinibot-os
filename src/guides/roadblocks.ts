/**
 * Roadblocks: what typically stops a setup step, the exact fix, and the
 * action that clears it (request_secret, enable the plugin, open plans,
 * retry…). `diagnoseRoadblock` classifies an error / status text against the
 * step's roadblocks first, then the guide's, then this shared library.
 */

import type { GuideDef, GuideStep, Roadblock, RoadblockAction, RoadblockCode } from "./types.js";

export const PLANS_ROUTE = "/apikeys?view=usage";

export function secretAction(
  provider: string,
  label = `Add your ${provider} key securely`,
): RoadblockAction {
  return {
    id: `secret:${provider}`,
    kind: "request_secret",
    label,
    provider,
    tool: {
      name: "request_secret",
      args: { provider, reason: `The ${provider} key is missing or was rejected.` },
    },
  };
}

export function namedSecretAction(name: string, label: string, envVar?: string): RoadblockAction {
  return {
    id: `secret:${name}`,
    kind: "request_secret",
    label,
    secretName: name,
    ...(envVar ? { envVar } : {}),
    tool: {
      name: "request_secret",
      args: { name, ...(envVar ? { envVar } : {}), reason: label },
    },
  };
}

export function enablePluginAction(plugin: string, name = plugin): RoadblockAction {
  return {
    id: `enable:${plugin}`,
    kind: "enable_plugin",
    label: `Turn on ${name}`,
    target: `plugin:${plugin}/enable`,
    tool: {
      name: "ui_control",
      args: {
        action: "highlight",
        target: `plugin:${plugin}/enable`,
        text: `Turn ${name} on here.`,
        force: true,
      },
    },
  };
}

export function openTargetAction(target: string, label: string, text?: string): RoadblockAction {
  return {
    id: `open:${target}`,
    kind: "open_target",
    label,
    target,
    tool: { name: "ui_control", args: { action: "highlight", target, text: text ?? label } },
  };
}

export const RETRY_ACTION: RoadblockAction = {
  id: "retry",
  kind: "retry",
  label: "Try again",
  tool: { name: "guide_advance", args: { action: "retry" } },
};

export const PLANS_ACTION: RoadblockAction = {
  id: "plans",
  kind: "open_plans",
  label: "See plans",
  target: "page:apikeys/usage",
  tool: { name: "ui_control", args: { action: "navigate", route: PLANS_ROUTE } },
};

export function urlAction(url: string, label: string): RoadblockAction {
  return { id: `url:${url}`, kind: "open_url", label, url };
}

/** Shared library — matched last. */
export const COMMON_ROADBLOCKS: Roadblock[] = [
  {
    code: "missing-key",
    match: [
      "no api key",
      "api key (is )?(missing|required|not set|not configured)",
      "missing (api )?key",
      "no credentials",
      "auth profile.*not found",
    ],
    title: "A key is missing",
    fix: "Add the key through the secure key form — never paste keys into chat. It is stored encrypted and works right away.",
    actions: [RETRY_ACTION],
  },
  {
    code: "invalid-key",
    match: [
      "invalid (api )?key",
      "incorrect api key",
      "\\b401\\b",
      "unauthori[sz]ed",
      "authentication (failed|error)",
      "invalid_api_key",
      "key (was )?rejected",
    ],
    title: "The key was rejected",
    fix: "The provider refused the key. Copy it again from the provider's console (no spaces, the whole key), replace it, then retry.",
    actions: [RETRY_ACTION],
  },
  {
    code: "oauth-error",
    match: [
      "oauth",
      "redirect_uri",
      "invalid_grant",
      "access_denied",
      "consent",
      "token (has )?expired",
      "refresh token",
    ],
    title: "The sign-in with the provider didn't finish",
    fix: "Start the Connect button again and finish the provider's consent screen in the same browser. If it says redirect_uri mismatch, the app's redirect URL must match this gateway's URL exactly.",
    actions: [RETRY_ACTION],
  },
  {
    code: "broker-login",
    match: [
      "tradelocker",
      "broker (login|auth)",
      "invalid (email|password|credentials)",
      "server code",
      "login failed",
      "wrong password",
    ],
    title: "The broker login failed",
    fix: "Check the email, password and SERVER code exactly as the broker shows them, pick Demo vs Live to match the account, then connect again. Nothing is traded while you fix this.",
    actions: [RETRY_ACTION],
  },
  {
    code: "permission",
    match: ["permission", "forbidden", "\\b403\\b", "not allowed", "gated:", "grant", "scope"],
    title: "A permission is off",
    fix: "This action needs a permission the owner hasn't granted. Open the plugin's Permissions, switch on only what you need, and confirm.",
    actions: [RETRY_ACTION],
  },
  {
    code: "plan-gate",
    match: [
      "upgrade",
      "plan (required|limit)",
      "requires (a |the )?(pro|paid|plan)",
      "quota",
      "payment required",
      "\\b402\\b",
      "entitlement",
      "not included in your plan",
      "paid plugin",
      "buy it on kinglyvault",
      "restore a purchase",
    ],
    title: "Your plan doesn't include this yet",
    fix: "This feature needs a plan that includes it. Open Usage & plans to see what unlocks it — nothing changes until you choose.",
    actions: [PLANS_ACTION],
  },
  {
    code: "plugin-disabled",
    match: [
      "plugin (is )?(disabled|off|not enabled|not loaded)",
      "unknown method",
      "method not found",
    ],
    title: "The plugin is off",
    fix: "Turn the plugin on in Plugins (its On/off switch). It loads in a few seconds — no restart needed for most plugins.",
    actions: [RETRY_ACTION],
  },
  {
    code: "not-connected",
    match: ["not connected", "disconnected", "no session", "not logged in", "offline"],
    title: "It isn't connected yet",
    fix: "Finish the connect step first (log in / paste the token / scan the QR), then come back to this step.",
    actions: [RETRY_ACTION],
  },
  {
    code: "network",
    match: [
      "econnrefused",
      "enotfound",
      "etimedout",
      "timed? ?out",
      "network error",
      "fetch failed",
      "unreachable",
    ],
    title: "The service can't be reached",
    fix: "The address can't be reached from this gateway. Check the URL (http vs https, port), that the service is running, and any firewall/VPN, then retry.",
    actions: [RETRY_ACTION],
  },
  {
    code: "rate-limit",
    match: ["rate limit", "\\b429\\b", "too many requests"],
    title: "Rate limited",
    fix: "The provider is throttling requests. Wait a minute and retry.",
    actions: [RETRY_ACTION],
  },
  {
    code: "page-access",
    match: ["isn't allowed to open", "page access"],
    title: "This account can't open that page",
    fix: "An admin limited which pages this account can open. Ask the owner to allow the page in Users, or have them do this step.",
    actions: [],
  },
  {
    code: "element-missing",
    match: ["couldn.t find", "not on screen", "no ui client", "no browser", "no infinibot window"],
    title: "I can't see that on screen",
    fix: "Open InfiniBot in your browser (or bring the tab to the front) so I can point at it — then I'll retry.",
    actions: [RETRY_ACTION],
  },
];

function compile(list: string[] | undefined): RegExp[] {
  return (list ?? []).flatMap((s) => {
    try {
      return [new RegExp(s, "i")];
    } catch {
      return [];
    }
  });
}

/** First roadblock (step → guide → shared) whose patterns match `text`. */
export function matchRoadblock(
  text: string,
  lists: Array<Roadblock[] | undefined>,
): Roadblock | null {
  const t = text.trim();
  if (!t) return null;
  for (const list of lists) {
    for (const rb of list ?? []) {
      if (compile(rb.match).some((re) => re.test(t))) return rb;
    }
  }
  return null;
}

export type Diagnosis = {
  code: RoadblockCode;
  title: string;
  fix: string;
  actions: RoadblockAction[];
  /** The raw error, trimmed. */
  detail?: string;
};

/**
 * Classify an error for a step. `hint` lets the caller force a code
 * ("missing-key") when it already knows. Specific roadblocks (step, guide)
 * keep their own fix + actions; the shared library fills in the generic
 * fix, and step-specific actions (the provider for request_secret, the
 * plugin to enable) are added from the guide context.
 */
export function diagnoseRoadblock(input: {
  error?: string;
  code?: RoadblockCode;
  guide?: Pick<GuideDef, "roadblocks" | "pluginId" | "title">;
  step?: Pick<GuideStep, "roadblocks">;
}): Diagnosis {
  const text = (input.error ?? "").slice(0, 600);
  const lists = [input.step?.roadblocks, input.guide?.roadblocks, COMMON_ROADBLOCKS];
  let rb: Roadblock | null = null;
  if (input.code) {
    for (const list of lists) {
      rb = (list ?? []).find((r) => r.code === input.code) ?? null;
      if (rb) break;
    }
  }
  rb ??= matchRoadblock(text, lists);
  if (!rb) {
    return {
      code: "unknown",
      title: "Something went wrong on this step",
      fix: "Read the exact message on screen, fix what it names, then retry. If it keeps failing, tell me the message and I'll look it up with infinibot_help.",
      actions: [RETRY_ACTION],
      ...(text ? { detail: text } : {}),
    };
  }
  // A step/guide roadblock with the same code carries the context-specific
  // fix and actions (which provider's key, which plugin) — it wins.
  const specific = [input.step?.roadblocks, input.guide?.roadblocks]
    .flatMap((l) => l ?? [])
    .find((r) => r.code === rb!.code);
  if (specific) rb = specific;
  const actions = [...(rb.actions ?? [])];
  for (const a of COMMON_ROADBLOCKS.find((r) => r.code === rb!.code)?.actions ?? [])
    if (!actions.some((x) => x.id === a.id)) actions.push(a);
  if (
    rb.code === "plugin-disabled" &&
    input.guide?.pluginId &&
    !actions.some((a) => a.kind === "enable_plugin")
  ) {
    actions.unshift(enablePluginAction(input.guide.pluginId));
  }
  // "No API key found for provider anthropic" → that provider's secure form first.
  if (rb.code === "missing-key" || rb.code === "invalid-key") {
    const m = /provider[\s:"'`]+([a-z0-9][a-z0-9._-]{1,40})/i.exec(text);
    const named = m?.[1]?.toLowerCase();
    if (named && !actions.some((a) => a.kind === "request_secret" && a.provider === named))
      actions.unshift(secretAction(named));
  }
  return {
    code: rb.code,
    title: rb.title,
    fix: rb.fix,
    actions,
    ...(text ? { detail: text } : {}),
  };
}
