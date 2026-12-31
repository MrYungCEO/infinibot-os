import fs from "node:fs";

import type { InfinibotConfig } from "../config/config.js";
import { DEFAULT_ACCOUNT_ID, normalizeAccountId } from "../routing/session-key.js";
import { isFleetTenantMachine } from "../open-core/hosted-compat/fleet-plugins.js";

export type TelegramTokenSource = "env" | "tokenFile" | "config" | "none";

export type TelegramTokenResolution = {
  token: string;
  source: TelegramTokenSource;
};

type ResolveTelegramTokenOpts = {
  envToken?: string | null;
  accountId?: string | null;
  logMissingFile?: (message: string) => void;
};

export function resolveTelegramToken(
  cfg?: InfinibotConfig,
  opts: ResolveTelegramTokenOpts = {},
): TelegramTokenResolution {
  const accountId = normalizeAccountId(opts.accountId);
  const telegramCfg = cfg?.channels?.telegram;
  const accountCfg =
    accountId !== DEFAULT_ACCOUNT_ID
      ? telegramCfg?.accounts?.[accountId]
      : telegramCfg?.accounts?.[DEFAULT_ACCOUNT_ID];
  const accountTokenFileRaw = accountCfg?.tokenFile?.trim();
  // "<file>.json#<key>" reads {<key>: {token}} (or {<key>: "<token>"}) from a JSON secrets map,
  // e.g. ~/.infinibot/secrets/telegram-agent-bots.json#acme-ceo — one 600 file for every agent bot.
  const jsonRef = accountTokenFileRaw?.match(/^(.+\.json)#(.+)$/);
  if (jsonRef) {
    try {
      const map = JSON.parse(fs.readFileSync(jsonRef[1], "utf-8")) as Record<string, unknown>;
      const entry = map?.[jsonRef[2]];
      const token = (
        typeof entry === "string" ? entry : (entry as { token?: string })?.token
      )?.trim();
      if (token) return { token, source: "tokenFile" };
    } catch (err) {
      opts.logMissingFile?.(
        `channels.telegram.accounts.${accountId}.tokenFile read failed: ${String(err)}`,
      );
    }
    return { token: "", source: "none" };
  }
  const accountTokenFile = accountTokenFileRaw;
  if (accountTokenFile) {
    if (!fs.existsSync(accountTokenFile)) {
      opts.logMissingFile?.(
        `channels.telegram.accounts.${accountId}.tokenFile not found: ${accountTokenFile}`,
      );
      return { token: "", source: "none" };
    }
    try {
      const token = fs.readFileSync(accountTokenFile, "utf-8").trim();
      if (token) {
        return { token, source: "tokenFile" };
      }
    } catch (err) {
      opts.logMissingFile?.(
        `channels.telegram.accounts.${accountId}.tokenFile read failed: ${String(err)}`,
      );
      return { token: "", source: "none" };
    }
    return { token: "", source: "none" };
  }

  const accountToken = accountCfg?.botToken?.trim();
  if (accountToken) {
    return { token: accountToken, source: "config" };
  }

  const allowEnv = accountId === DEFAULT_ACCOUNT_ID;
  const tokenFile = telegramCfg?.tokenFile?.trim();
  if (tokenFile && allowEnv) {
    if (!fs.existsSync(tokenFile)) {
      opts.logMissingFile?.(`channels.telegram.tokenFile not found: ${tokenFile}`);
      return { token: "", source: "none" };
    }
    try {
      const token = fs.readFileSync(tokenFile, "utf-8").trim();
      if (token) {
        return { token, source: "tokenFile" };
      }
    } catch (err) {
      opts.logMissingFile?.(`channels.telegram.tokenFile read failed: ${String(err)}`);
      return { token: "", source: "none" };
    }
  }

  const configToken = telegramCfg?.botToken?.trim();
  if (configToken && allowEnv) {
    return { token: configToken, source: "config" };
  }

  // A hosted fleet tenant Machine only ever uses the tenant's own bot from its
  // config: never a process-level TELEGRAM_BOT_TOKEN (which could only be an
  // operator's), so approvals and alerts can't go out through the operator bot.
  const envToken =
    allowEnv && !isFleetTenantMachine()
      ? (opts.envToken ?? process.env.TELEGRAM_BOT_TOKEN)?.trim()
      : "";
  if (envToken) {
    return { token: envToken, source: "env" };
  }

  return { token: "", source: "none" };
}
