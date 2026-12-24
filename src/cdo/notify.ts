/**
 * CDO alerts: Telegram (with an optional screenshot) + an in-app
 * notification. Best-effort — a failed send is reported back to the caller
 * (and recorded on the incident), never thrown.
 */

import { loadConfig } from "../config/config.js";
import { getSettings } from "./store.js";

export type CdoSend = (
  chatId: string,
  text: string,
  opts?: { mediaUrl?: string },
) => Promise<{ ok: boolean; error?: string; messageId?: string }>;

let sendOverride: CdoSend | null = null;

/** Tests: capture sends instead of calling Telegram (null resets). */
export function setCdoSendForTests(fn: CdoSend | null): void {
  sendOverride = fn;
}

export function resolveAlertChatId(explicit?: string): string | null {
  const direct = explicit?.trim();
  if (direct) return direct;
  const fromSettings = getSettings().alertChatId?.trim();
  if (fromSettings) return fromSettings;
  try {
    const cfg = loadConfig() as { channels?: { telegram?: { defaultChatId?: string } } };
    const id = cfg.channels?.telegram?.defaultChatId?.trim();
    return id || null;
  } catch {
    return null;
  }
}

const defaultSend: CdoSend = async (chatId, text, opts) => {
  try {
    const { sendMessageTelegram } = await import("../telegram/send.js");
    const res = (await sendMessageTelegram(chatId, text, {
      ...(opts?.mediaUrl ? { mediaUrl: opts.mediaUrl } : {}),
    })) as { messageId?: string | number };
    return { ok: true, ...(res?.messageId ? { messageId: String(res.messageId) } : {}) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
};

export async function sendCdoAlert(params: {
  text: string;
  chatId?: string;
  mediaUrl?: string;
  title?: string;
  severity?: "info" | "warn" | "critical";
  inApp?: boolean;
}): Promise<{ ok: boolean; chatId?: string; error?: string }> {
  const chatId = resolveAlertChatId(params.chatId);
  if (params.inApp !== false) {
    void import("../notifications/emit.js")
      .then(({ emitNotification }) =>
        emitNotification({
          category: "manual",
          severity:
            params.severity === "critical"
              ? "critical"
              : params.severity === "warn"
                ? "warn"
                : "info",
          title: params.title ?? "Chief Development Officer",
          body: params.text.slice(0, 600),
          source: "system",
          deepLink: null,
          webUrl: null,
        } as Parameters<typeof emitNotification>[0]),
      )
      .catch(() => {});
  }
  if (!chatId) return { ok: false, error: "no Telegram chat configured for CDO alerts" };
  const res = await (sendOverride ?? defaultSend)(chatId, params.text, {
    ...(params.mediaUrl ? { mediaUrl: params.mediaUrl } : {}),
  });
  return { ok: res.ok, chatId, ...(res.error ? { error: res.error } : {}) };
}
