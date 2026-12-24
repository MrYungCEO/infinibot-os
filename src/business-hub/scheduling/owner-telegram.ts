/** Booking alerts to the owner: the bot token and chat come from this gateway's own Telegram channel. */
import { loadConfig } from "../../config/config.js";

export async function sendTelegram(text: string, f: typeof fetch = fetch): Promise<boolean> {
  const tg = loadConfig().channels?.telegram as
    | { botToken?: string; allowFrom?: Array<string | number> }
    | undefined;
  const chatId = tg?.allowFrom?.map(String).find((v) => /^-?\d+$/.test(v));
  if (!tg?.botToken || !chatId) return false;
  const r = await f(`https://api.telegram.org/bot${tg.botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  return Boolean(r?.ok);
}
