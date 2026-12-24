/**
 * One shared lookup for "which Telegram chat does this alert go to".
 *
 * Optional map in `~/.infinibot/telegram/alert-channels.json`:
 *
 *   { "agents": { "title": "Agents: Activity", "chatId": "-100…" }, … }
 *
 * When the file or the key is missing, callers fall back to the owner's DM, so
 * nothing goes silent. Never throws. Re-reads the file when its mtime changes.
 */

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const ALERT_CHANNEL_KEYS = ["agents", "reliability"] as const;

export type AlertChannelKey = (typeof ALERT_CHANNEL_KEYS)[number];

export type AlertChannelEntry = { title?: string; chatId: string };

export function alertChannelsPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.INFINIBOT_ALERT_CHANNELS_PATH?.trim();
  if (explicit) return explicit;
  const state = env.INFINIBOT_STATE_DIR?.trim() || join(homedir(), ".infinibot");
  return join(state, "telegram", "alert-channels.json");
}

let cache: { path: string; mtimeMs: number; map: Record<string, AlertChannelEntry> } | null = null;

export function loadAlertChannels(path = alertChannelsPath()): Record<string, AlertChannelEntry> {
  try {
    const st = statSync(path);
    if (cache && cache.path === path && cache.mtimeMs === st.mtimeMs) return cache.map;
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const map: Record<string, AlertChannelEntry> = {};
    for (const [k, v] of Object.entries(raw ?? {})) {
      const chatId =
        v && typeof v === "object" ? String((v as { chatId?: unknown }).chatId ?? "").trim() : "";
      if (chatId) map[k] = { chatId, title: (v as { title?: string }).title };
    }
    cache = { path, mtimeMs: st.mtimeMs, map };
    return map;
  } catch {
    return {};
  }
}

type TelegramLike = { defaultChatId?: string | number; allowFrom?: unknown[] } | undefined;

/** The owner's DM chat (the pre-channel behaviour). */
export function ownerDmChatId(telegram: TelegramLike): string | null {
  const id = String(telegram?.defaultChatId ?? telegram?.allowFrom?.[0] ?? "").trim();
  return id || null;
}

/**
 * Chat id for an alert of `key`: the mapped channel, else `fallback`
 * (callers pass the owner DM they used before), else null.
 */
export function resolveAlertChatId(
  key: AlertChannelKey,
  fallback?: string | null,
  opts: { path?: string } = {},
): string | null {
  const hit = loadAlertChannels(opts.path ?? alertChannelsPath())[key]?.chatId;
  if (hit) return hit;
  const fb = fallback == null ? "" : String(fallback).trim();
  return fb || null;
}

/** Tests only. */
export function resetAlertChannelsCacheForTests(): void {
  cache = null;
}
