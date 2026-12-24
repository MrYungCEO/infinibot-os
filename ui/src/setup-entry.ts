/**
 * What the setup page (setup.html, the local `infinibot quickstart` console)
 * should do on load. Pure, so it is unit-tested (setup-entry.test.ts).
 *
 * - A one-time #token from the CLI → run the local wizard (unchanged).
 * - No token in a hosted context (the cloud /app bundle, a cloud host, or any
 *   /app/ path) → this page is the wrong one: a cloud member never has a
 *   terminal token. Send them into the app, where the Clerk-signed-in cloud
 *   onboarding (AI brain step, key-less subscription/CLI brains) or Setup
 *   opens. Netlify used to serve this file for /app/setup (pretty URLs), so
 *   every "Setup › AI brain" link dead-ended on "Setup link incomplete".
 * - No token on a local quickstart server → explain the next step.
 */

export type SetupEntryInput = {
  /** The token from the URL hash or sessionStorage ("" when none). */
  token: string;
  pathname: string;
  search: string;
  hostname: string;
  /** import.meta.env.VITE_INFINIBOT_CLOUD === "1" */
  cloudBuild: boolean;
  /** Epoch ms of this page's last cloud redirect (loop guard), or null. */
  lastRedirectAt?: number | null;
  now?: number;
};

export type SetupEntry =
  | { kind: "local-wizard"; token: string }
  | { kind: "cloud-redirect"; href: string }
  | { kind: "missing-token" };

const CLOUD_HOSTS = [/(^|\.)infinibotos\.com$/i, /\.fly\.dev$/i, /\.netlify\.app$/i];

/** A hosted (cloud) context: never a local quickstart server. */
export function isCloudSetupContext(input: Pick<SetupEntryInput, "pathname" | "hostname" | "cloudBuild">): boolean {
  if (input.cloudBuild) return true;
  if (/^\/app(\/|$)/.test(input.pathname)) return true;
  return CLOUD_HOSTS.some((re) => re.test(input.hostname));
}

/** Where a cloud member lands instead: the app's own Setup route (the SPA), or the app root. */
export function cloudSetupHref(pathname: string, search: string, sameRouteRecently: boolean): string {
  const appBase = /^\/app(\/|$)/.test(pathname) ? "/app" : "";
  // /app/setup.html → /app/setup (the SPA route; Netlify now forces it to index.html).
  // Already on /app/setup and still on this page (a stale CDN rule), or a redirect
  // just happened: go to the app root, where the onboarding gate opens the AI brain step.
  const onSetupRoute = /\/setup\/?$/.test(pathname);
  if (onSetupRoute || sameRouteRecently) return `${appBase}/${search}`;
  return `${appBase}/setup${search}`;
}

export function resolveSetupEntry(input: SetupEntryInput): SetupEntry {
  if (input.token) return { kind: "local-wizard", token: input.token };
  if (isCloudSetupContext(input)) {
    const now = input.now ?? Date.now();
    const recent = typeof input.lastRedirectAt === "number" && now - input.lastRedirectAt < 15_000;
    return { kind: "cloud-redirect", href: cloudSetupHref(input.pathname, input.search, recent) };
  }
  return { kind: "missing-token" };
}

export const MISSING_TOKEN_DETAIL =
  "This page is the local setup console and needs the one-time link from your terminal. " +
  "Run `infinibot quickstart` and open the full link it prints (it ends with #token=…); each run prints a fresh one. " +
  "Using InfiniBot Cloud? Open cloud.infinibotos.com/app and sign in. Setup there needs no terminal link.";
