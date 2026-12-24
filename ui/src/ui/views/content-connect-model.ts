/**
 * Content account connection — pure model shared by the guided connect flow
 * (`<ig-connect-flow>`), Content › Pages and Content › Intelligence.
 *
 * Kept DOM-free so the step order, error → fix mapping, token-health logic
 * and the "which platforms really connect" table are unit-tested
 * (content-connect-model.test.ts).
 */

export const IG_REQUIRED_SCOPES = [
  "instagram_basic",
  "instagram_manage_insights",
  "pages_show_list",
  "pages_read_engagement",
] as const;

export const IG_LINKS = {
  professional: "https://help.instagram.com/502981923235522",
  linkPage: "https://help.instagram.com/570895513091465",
  businessSuite: "https://business.facebook.com/",
  createApp: "https://developers.facebook.com/apps/creation/",
  apps: "https://developers.facebook.com/apps/",
  explorer: "https://developers.facebook.com/tools/explorer/",
  debugger: "https://developers.facebook.com/tools/debug/accesstoken/",
  docs: "https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/",
  metaExport: "https://business.facebook.com/latest/insights/content",
} as const;

/** The five screens of the guided Instagram flow, in order. */
export type IgFlowStep = "requirements" | "guide" | "paste" | "confirm" | "connected";

export const IG_FLOW_STEPS: ReadonlyArray<{ id: IgFlowStep; label: string }> = [
  { id: "requirements", label: "Check" },
  { id: "guide", label: "Get token" },
  { id: "paste", label: "Verify" },
  { id: "confirm", label: "Confirm" },
  { id: "connected", label: "Connected" },
];

export function igStepIndex(step: IgFlowStep): number {
  return IG_FLOW_STEPS.findIndex((s) => s.id === step);
}

export interface IgRequirement {
  id: string;
  title: string;
  detail: string;
  link?: { href: string; label: string };
}

export const IG_REQUIREMENTS: IgRequirement[] = [
  {
    id: "professional",
    title: "Instagram is a Business or Creator account",
    detail: "Personal accounts can't be read by the Graph API. In Instagram: Settings → Account type and tools → Switch to professional account.",
    link: { href: IG_LINKS.professional, label: "How to switch" },
  },
  {
    id: "page",
    title: "It's linked to a Facebook Page",
    detail: "Meta reads Instagram through the Page it's connected to. Link them in Meta Business Suite → Settings → Instagram accounts.",
    link: { href: IG_LINKS.linkPage, label: "How to link a Page" },
  },
  {
    id: "app",
    title: "You have a Meta developer app",
    detail: "Free to create. Pick the “Business” type — it's only used to issue your own access token.",
    link: { href: IG_LINKS.createApp, label: "Create an app" },
  },
  {
    id: "scopes",
    title: "Your token has 4 permissions",
    detail: IG_REQUIRED_SCOPES.join(" · "),
  },
];

export interface IgGuideStep {
  title: string;
  detail: string;
  link?: { href: string; label: string };
  code?: string;
}

export const IG_TOKEN_STEPS: IgGuideStep[] = [
  {
    title: "Open Graph API Explorer",
    detail: "Sign in with the Facebook account that manages the Page linked to your Instagram.",
    link: { href: IG_LINKS.explorer, label: "Open Graph API Explorer" },
  },
  {
    title: "Pick your app and “Get User Access Token”",
    detail: "Top-right: choose your Meta app under “Meta App”, then under “User or Page” choose Get User Access Token.",
  },
  {
    title: "Tick the 4 permissions",
    detail: "Add each of these in the Permissions box, then press Generate Access Token and approve every Page + Instagram account in the pop-up.",
    code: IG_REQUIRED_SCOPES.join(", "),
  },
  {
    title: "Make it long-lived (60 days)",
    detail: "Click the ⓘ next to the token → Open in Access Token Tool → Extend Access Token. Copy the new token (starts with EAA).",
    link: { href: IG_LINKS.debugger, label: "Open Access Token Debugger" },
  },
];

// ── Errors → fixes ──────────────────────────────────────────────────────────

export type ConnectErrorKind =
  | "token_expired"
  | "token_invalid"
  | "missing_permission"
  | "not_business"
  | "rate_limited"
  | "network"
  | "not_connected"
  | "unknown";

export interface ConnectErrorView {
  kind: ConnectErrorKind;
  title: string;
  message: string;
  fix: string;
  /** Where "Fix it" sends the person. */
  fixStep: IgFlowStep;
  link?: { href: string; label: string };
}

/** Map a gateway error message (or Error) to a titled problem + concrete fix. */
export function classifyConnectError(err: unknown): ConnectErrorView {
  const message =
    (err instanceof Error ? err.message : typeof err === "string" ? err : String(err ?? "")).trim() ||
    "Something went wrong.";
  const t = message.toLowerCase();
  const v = (
    kind: ConnectErrorKind,
    title: string,
    fix: string,
    fixStep: IgFlowStep,
    link?: ConnectErrorView["link"],
  ): ConnectErrorView => ({ kind, title, message, fix, fixStep, link });

  if (/fetch failed|enotfound|econnrefused|etimedout|network|couldn't reach|could not reach|offline|socket/.test(t)) {
    return v("network", "Can't reach Instagram", "Check this computer's internet connection, then press Try again.", "paste");
  }
  if (/not connected/.test(t)) {
    return v("not_connected", "Instagram isn't connected", "Connect your account to continue.", "requirements");
  }
  if (/expired/.test(t)) {
    return v(
      "token_expired",
      "Token expired (error 190)",
      "Generate a new token in Graph API Explorer, extend it to 60 days, and paste it here.",
      "guide",
      { href: IG_LINKS.explorer, label: "Open Graph API Explorer" },
    );
  }
  if (/rate.?limit|too many|error 4\/17/.test(t)) {
    return v("rate_limited", "Instagram is rate-limiting", "Wait a few minutes, then press Try again. Nothing is wrong with your setup.", "paste");
  }
  if (/business or creator|no instagram business|professional account|not.*business|linked to a facebook page|connected to a facebook page/.test(t)) {
    return v(
      "not_business",
      "No Business/Creator account found",
      "Switch Instagram to a Professional account and link it to a Facebook Page — then generate a new token so it includes that Page.",
      "requirements",
      { href: IG_LINKS.professional, label: "How to switch" },
    );
  }
  if (/permission|scope|error 10|error 200|\(#10\)|\(#200\)/.test(t)) {
    return v(
      "missing_permission",
      "Missing a permission (error 10/200)",
      `Re-generate the token with all four permissions ticked: ${IG_REQUIRED_SCOPES.join(", ")}. Approve every Page and Instagram account in the pop-up.`,
      "guide",
      { href: IG_LINKS.explorer, label: "Open Graph API Explorer" },
    );
  }
  if (/invalid|malformed|190|cannot parse|oauth/.test(t)) {
    return v(
      "token_invalid",
      "That token isn't valid (error 190)",
      "Copy the whole token from Graph API Explorer — it starts with EAA and has no spaces. Instagram-app tokens (IGAA…) don't work here.",
      "paste",
    );
  }
  return v("unknown", "Couldn't connect", "Check the token and try again. If it keeps failing, generate a fresh token.", "paste");
}

// ── Token health ────────────────────────────────────────────────────────────

export interface IgStatusLike {
  connected: boolean;
  accountName?: string | null;
  tokenExpiresAt?: number | null;
  daysUntilExpiry?: number | null;
  expiringSoon?: boolean;
  expired?: boolean;
  lastSyncAt?: number | null;
}

export type IgHealth = "disconnected" | "ok" | "expiring" | "expired" | "unknown";

export function igHealth(status: IgStatusLike | null | undefined, now = Date.now()): IgHealth {
  if (!status?.connected) return "disconnected";
  if (status.expired) return "expired";
  if (status.tokenExpiresAt) {
    if (status.tokenExpiresAt <= now) return "expired";
    if (status.tokenExpiresAt - now <= 7 * 86_400_000) return "expiring";
    return "ok";
  }
  if (status.expiringSoon) return "expiring";
  return "unknown";
}

export function igDaysLeft(status: IgStatusLike | null | undefined, now = Date.now()): number | null {
  if (!status?.tokenExpiresAt) return status?.daysUntilExpiry ?? null;
  return Math.max(0, Math.floor((status.tokenExpiresAt - now) / 86_400_000));
}

export function formatDate(ms: number | null | undefined): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** One-line banner text for an expiring / expired token (null when healthy). */
export function igHealthBanner(status: IgStatusLike | null | undefined, now = Date.now()): string | null {
  const h = igHealth(status, now);
  const who = status?.accountName ? `@${status.accountName}` : "Instagram";
  if (h === "expired") return `${who}'s token expired on ${formatDate(status?.tokenExpiresAt)} — Instagram stats and publishing are paused. Reconnect to resume.`;
  if (h === "expiring") {
    const d = igDaysLeft(status, now);
    return `${who}'s token expires in ${d} day${d === 1 ? "" : "s"} (${formatDate(status?.tokenExpiresAt)}). Reconnect now to avoid a gap.`;
  }
  return null;
}

/** Light client-side sanity check before calling the gateway. */
export function tokenFormatProblem(token: string): string | null {
  const t = token.trim();
  if (!t) return "Paste your access token first.";
  if (/\s/.test(t)) return "The token has spaces or line breaks in it — copy it again in one piece.";
  if (/^IGAA/i.test(t)) return "That's an Instagram-app token (IGAA…). Use a Facebook Graph token from Graph API Explorer — it starts with EAA.";
  if (t.length < 40) return "That token looks too short — copy the whole thing from Graph API Explorer.";
  return null;
}

// ── Platforms ───────────────────────────────────────────────────────────────

export type PlatformSupport = "live" | "import" | "soon";

export interface ConnectPlatform {
  id: string;
  name: string;
  support: PlatformSupport;
  how: string;
  where: string;
}

/** Only what the gateway really supports today (see src/content/* + RPCs). */
export const CONNECT_PLATFORMS: ConnectPlatform[] = [
  {
    id: "instagram",
    name: "Instagram",
    support: "live",
    how: "Business/Creator account via the Meta Graph API — profile and follower stats; bring reels in with a CSV import.",
    where: "instagram.setup.*",
  },
  {
    id: "instagram-csv",
    name: "Instagram CSV",
    support: "import",
    how: "Export “Content” from Meta Business Suite → Insights and import the CSV. Works for any account, no token needed.",
    where: "content.intel.import",
  },
  {
    id: "youtube",
    name: "YouTube",
    support: "live",
    how: "Public channel stats + videos by @handle (needs a YOUTUBE_API_KEY on the gateway). No sign-in required.",
    where: "content.intel.youtube.fetch",
  },
  {
    id: "manychat",
    name: "ManyChat",
    support: "live",
    how: "DM automation + comment triggers with your ManyChat API key (Content › Pages › Integrations).",
    where: "manychat.connect",
  },
  {
    id: "tiktok",
    name: "TikTok",
    support: "soon",
    how: "Posting works through a Droid Swarm phone; analytics sync is coming soon.",
    where: "",
  },
  {
    id: "facebook",
    name: "Facebook / LinkedIn / X",
    support: "soon",
    how: "Analytics sync is coming soon.",
    where: "",
  },
];
