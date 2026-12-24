/**
 * One-click "Reconnect Notion" for pages that hit a dead or missing key.
 *
 * Reuses the existing connect flow (no new key path): the Notion setup offer
 * (`setup_offer.offer` kind=connection id=notion) → `setup_offer.secret`,
 * which opens the global secure key modal (<ib-user-input-modal>). The key is
 * stored in the encrypted vault and never touches this page. When the modal
 * closes we ask `setup_offer.complete`, which runs the gateway's live Notion
 * check, so "connected" here means Notion accepted the new key.
 */

import { USER_INPUT_EVENT, type UserInputState } from "../user-input/store";

type RequestClient = { request: <T = unknown>(method: string, params?: unknown) => Promise<T> };

/** Gateway codes for "no usable Notion key" (src/databases/notion-key-check.ts). */
export const NOTION_KEY_INVALID_CODE = "NOTION_AUTH_FAILED";
export const NOTION_NOT_CONNECTED_CODE = "NOT_CONFIGURED";

export type NotionKeyProblem = "invalid" | "missing" | null;

/** Classify an RPC error / job error as a Notion key problem (or null). */
export function notionKeyProblem(err: unknown, code?: string | null): NotionKeyProblem {
  const e = err as { code?: unknown; message?: unknown } | null | undefined;
  const c = String(code ?? e?.code ?? "");
  const msg = String(e?.message ?? (typeof err === "string" ? err : "") ?? "");
  if (c === NOTION_KEY_INVALID_CODE || /\b401\b|invalid or revoked|API token is invalid|unauthorized/i.test(msg))
    return "invalid";
  if (c === NOTION_NOT_CONNECTED_CODE || /isn't connected yet|not connected|not configured|NOTION_API_KEY not set/i.test(msg))
    return "missing";
  return null;
}

export const NOTION_RECONNECT_COPY: Record<"invalid" | "missing", { title: string; body: string; cta: string }> = {
  invalid: {
    title: "Notion key is invalid or revoked",
    body: "Notion turned the saved key down. Paste a new integration secret to reconnect. Your imported data is safe.",
    cta: "Reconnect Notion",
  },
  missing: {
    title: "Notion isn't connected",
    body: "Connect a Notion integration to list and import your databases.",
    cta: "Connect Notion",
  },
};

export type ReconnectResult = { ok: true } | { ok: false; error: string };

function waitForSecretModal(requestId: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let seen = false;
    const done = () => {
      window.removeEventListener(USER_INPUT_EVENT, onState as EventListener);
      clearTimeout(timer);
      resolve();
    };
    const onState = (ev: CustomEvent<UserInputState>) => {
      const pending = ev.detail?.pending ?? [];
      const here = pending.some((r) => r.id === requestId);
      if (here) seen = true;
      else if (seen) done();
    };
    const timer = setTimeout(done, timeoutMs);
    window.addEventListener(USER_INPUT_EVENT, onState as EventListener);
  });
}

/** Run the reconnect flow; resolves once the modal is closed and checked. */
export async function reconnectNotion(
  client: RequestClient,
  opts: { reason?: string; timeoutMs?: number } = {},
): Promise<ReconnectResult> {
  try {
    const rec = await client.request<{ id?: string; status?: string }>("setup_offer.offer", {
      kind: "connection",
      id: "notion",
      title: "Reconnect Notion",
      reason: opts.reason ?? "Your Notion key stopped working. Paste a new one to keep using Notion.",
    });
    if (!rec?.id) return { ok: false, error: "Couldn't start the Notion connect flow." };
    const res = await client.request<{ requestId?: string }>("setup_offer.secret", { id: rec.id });
    if (!res?.requestId) return { ok: false, error: "Couldn't open the secure key form." };
    await waitForSecretModal(res.requestId, opts.timeoutMs ?? 15 * 60_000);
    const done = await client.request<{ ok?: boolean; error?: string }>("setup_offer.complete", {
      id: rec.id,
      outcome: "connected",
    });
    if (done?.ok) return { ok: true };
    // Leave nothing pending behind when the key didn't take.
    void client.request("setup_offer.cancel", { id: rec.id, reason: "not connected" }).catch(() => {});
    return { ok: false, error: done?.error || "Notion still doesn't accept the key. Check it and try again." };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
