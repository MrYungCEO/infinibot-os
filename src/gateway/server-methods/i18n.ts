/**
 * Full-app translation RPCs.
 *
 *   i18n.translate      (write — calls a model) { locale, texts[], kind?: "ui"|"content" }
 *                       → { locale, translations: { [source]: translated }, cached, translated }
 *   i18n.preference.get (read)  {} → { preference | null }
 *   i18n.preference.set (write) { setting: "auto"|locale, locale } → { preference }
 *
 * `i18n.translate` is the runtime fallback of the control UI's DOM translator
 * (strings the static catalog does not know yet: dynamic text, plugin data)
 * and the "Translate" action on messages / notes. Inference uses the user's
 * OWN brain (the main agent's fast model — same provider + key as voice), so
 * nothing new is billed or configured. UI strings are cached on disk per
 * locale (<stateDir>/i18n/runtime-<locale>.json — per user and per cloud
 * tenant); content translations are cached in memory only (never persisted).
 */
import fs from "node:fs";
import path from "node:path";
import { resolveStateDir } from "../../config/paths.js";
import {
  languageName,
  normalizeLocale,
  readUiLanguagePreference,
  writeUiLanguagePreference,
} from "../../i18n/ui-language.js";
import type { GatewayRequestHandlers } from "./types.js";

export type TranslateComplete = (
  system: string,
  user: string,
  signal?: AbortSignal,
) => Promise<string>;

const KEEP =
  "InfiniBot, KinglyVault, FlyPic, InfiniTrade, Robovoice, VectorGames, Claude, Codex, Grok, Gemini, OpenAI, ChatGPT, GitHub, Telegram, Discord, Slack, WhatsApp, Notion, Gmail, Whop, Stripe, Ollama, OpenRouter, Tailscale, YouTube";

export function translateSystemPrompt(locale: string, kind: "ui" | "content"): string {
  const lang = languageName(locale);
  if (kind === "content")
    return [
      `Translate the user's text into ${lang}. Preserve meaning, tone, Markdown formatting, line breaks, links, code blocks and inline code exactly (do not translate code).`,
      `Keep names of people, products and companies (${KEEP}) unchanged.`,
      'Input: a JSON object {"1": "text", ...}. Output ONLY a JSON object with the same keys and the translations as values.',
    ].join("\n");
  return [
    `You are a professional software localizer. Translate user-interface strings of the InfiniBot app from English into ${lang}.`,
    "Natural, concise UI wording. Keep placeholders ({0}, {name}, %s), emoji, symbols and surrounding punctuation exactly.",
    `Never translate product/provider/model names (${KEEP}), model ids, file paths, code, commands, URLs. If a string is only a name or identifier, return it unchanged.`,
    'Input: a JSON object {"1": "text", ...}. Output ONLY a JSON object with the same keys and the translations as values.',
  ].join("\n");
}

function placeholders(s: string): string {
  return (s.match(/\{\d+\}|\{[a-zA-Z_]+\}|%s|%d/g) ?? []).sort().join("|");
}

export function validTranslation(src: string, tr: unknown, kind: "ui" | "content"): tr is string {
  if (typeof tr !== "string" || !tr.trim()) return false;
  if (placeholders(src) !== placeholders(tr)) return false;
  if (kind === "ui" && tr.length > Math.max(40, src.length * 4)) return false;
  return true;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const s = String(text ?? "")
    .replace(/^```(?:json)?/m, "")
    .replace(/```\s*$/m, "");
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const v = JSON.parse(s.slice(a, b + 1));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ── caches ──────────────────────────────────────────────────────────────
const uiCache = new Map<string, Map<string, string>>(); // locale → entries
const contentCache = new Map<string, string>(); // `${locale}\u0000${text}` → translation (LRU-ish)
const CONTENT_CACHE_MAX = 500;

function cacheFile(locale: string, stateDir = resolveStateDir()): string {
  return path.join(stateDir, "i18n", `runtime-${locale.replace(/[^A-Za-z-]/g, "")}.json`);
}

function loadUiCache(locale: string): Map<string, string> {
  const have = uiCache.get(locale);
  if (have) return have;
  const m = new Map<string, string>();
  try {
    const j = JSON.parse(fs.readFileSync(cacheFile(locale), "utf8")) as {
      entries?: Record<string, string>;
    };
    for (const [k, v] of Object.entries(j.entries ?? {})) if (typeof v === "string") m.set(k, v);
  } catch {
    /* none yet */
  }
  uiCache.set(locale, m);
  return m;
}

let saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
function scheduleSave(locale: string): void {
  if (saveTimers.has(locale)) return;
  saveTimers.set(
    locale,
    setTimeout(() => {
      saveTimers.delete(locale);
      try {
        const file = cacheFile(locale);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const entries = Object.fromEntries(loadUiCache(locale));
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ locale, updatedAt: Date.now(), entries }) + "\n");
        fs.renameSync(tmp, file);
      } catch {
        /* best effort */
      }
    }, 1500),
  );
  saveTimers.get(locale)?.unref?.();
}

/** The user's own model (main agent's fast model). Null when none resolves. */
export async function defaultTranslateComplete(
  agentId = "main",
): Promise<TranslateComplete | null> {
  try {
    const [{ resolveFastVoiceModel }, { completeSimpleLocalAware }] = await Promise.all([
      import("../voice/voice-fast-turn.js"),
      import("../../local-runtimes/local-complete.js"),
    ]);
    const handle = await resolveFastVoiceModel({ agentId } as Parameters<
      typeof resolveFastVoiceModel
    >[0]);
    return async (system, user, signal) => {
      const res = await completeSimpleLocalAware(
        handle.model,
        {
          systemPrompt: system,
          messages: [{ role: "user", content: user, timestamp: Date.now() }],
        },
        {
          apiKey: handle.apiKey,
          maxTokens: 4000,
          temperature: 0.1,
          signal,
          ...(handle.model.reasoning ? { reasoning: "minimal" as const } : {}),
        },
      );
      return res.content
        .map((c) => (c.type === "text" ? c.text : ""))
        .join("")
        .trim();
    };
  } catch {
    return null;
  }
}

export const i18nRpcDeps = {
  complete: (): Promise<TranslateComplete | null> => defaultTranslateComplete(),
};

const inflight = new Map<string, Promise<Record<string, string>>>();

/** Translate a list (deduped, cached, chunked). Exported for tests. */
export async function translateTexts(
  locale: string,
  texts: string[],
  kind: "ui" | "content",
  complete: TranslateComplete | null,
): Promise<{ translations: Record<string, string>; cached: number; translated: number }> {
  const out: Record<string, string> = {};
  let cached = 0;
  const todo: string[] = [];
  const ui = kind === "ui" ? loadUiCache(locale) : null;
  for (const t of new Set(texts)) {
    const hit = ui ? ui.get(t) : contentCache.get(`${locale}\u0000${t}`);
    if (hit) {
      out[t] = hit;
      cached++;
    } else todo.push(t);
  }
  let translated = 0;
  if (todo.length && complete) {
    const system = translateSystemPrompt(locale, kind);
    const chunkSize = kind === "ui" ? 40 : 1;
    for (let i = 0; i < todo.length; i += chunkSize) {
      const chunk = todo.slice(i, i + chunkSize);
      const key = `${locale}|${kind}|${chunk.join("\u0001")}`;
      let p = inflight.get(key);
      if (!p) {
        p = (async () => {
          const input: Record<string, string> = {};
          chunk.forEach((s, k) => (input[String(k + 1)] = s));
          const ctl = new AbortController();
          const timer = setTimeout(() => ctl.abort(), kind === "ui" ? 45_000 : 90_000);
          try {
            const raw = await complete(system, JSON.stringify(input), ctl.signal);
            const obj = parseJsonObject(raw) ?? (chunk.length === 1 ? { "1": raw } : null);
            const res: Record<string, string> = {};
            if (obj)
              chunk.forEach((s, k) => {
                const v = obj[String(k + 1)];
                if (validTranslation(s, v, kind)) res[s] = v.trim();
              });
            return res;
          } finally {
            clearTimeout(timer);
          }
        })();
        inflight.set(key, p);
        p.finally(() => inflight.delete(key)).catch(() => {});
      }
      let res: Record<string, string> = {};
      try {
        res = await p;
      } catch {
        res = {};
      }
      for (const [s, v] of Object.entries(res)) {
        out[s] = v;
        translated++;
        if (ui) ui.set(s, v);
        else {
          contentCache.set(`${locale}\u0000${s}`, v);
          if (contentCache.size > CONTENT_CACHE_MAX)
            contentCache.delete(contentCache.keys().next().value!);
        }
      }
    }
    if (ui && translated) scheduleSave(locale);
  }
  return { translations: out, cached, translated };
}

export const I18N_READ_METHODS = ["i18n.preference.get"];
export const I18N_WRITE_METHODS = ["i18n.translate", "i18n.preference.set"];

export const i18nHandlers: GatewayRequestHandlers = {
  "i18n.translate": async ({ params, respond }) => {
    try {
      const p = (params ?? {}) as Record<string, unknown>;
      const locale = normalizeLocale(p.locale);
      if (!locale || locale === "auto")
        return respond(false, undefined, {
          code: "INVALID_REQUEST",
          message: "locale is required",
        });
      const kind = p.kind === "content" ? "content" : "ui";
      const raw = Array.isArray(p.texts) ? p.texts : [];
      const limit = kind === "ui" ? 200 : 4;
      const maxLen = kind === "ui" ? 600 : 12_000;
      const texts = raw
        .filter(
          (t): t is string => typeof t === "string" && t.trim().length > 0 && t.length <= maxLen,
        )
        .slice(0, limit);
      if (!texts.length)
        return respond(true, { locale, translations: {}, cached: 0, translated: 0 });
      if (locale === "en" && kind === "ui")
        return respond(true, { locale, translations: {}, cached: 0, translated: 0 });
      const complete = await i18nRpcDeps.complete().catch(() => null);
      const r = await translateTexts(locale, texts, kind, complete);
      respond(true, { locale, ...r, model: complete ? "user" : null });
    } catch (err) {
      respond(false, undefined, {
        code: "UNAVAILABLE",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  },
  "i18n.preference.get": async ({ respond }) => {
    respond(true, { preference: readUiLanguagePreference() });
  },
  "i18n.preference.set": async ({ params, respond }) => {
    try {
      const p = (params ?? {}) as Record<string, unknown>;
      const preference = writeUiLanguagePreference({
        setting: String(p.setting ?? "auto"),
        locale: String(p.locale ?? ""),
      });
      respond(true, { preference });
    } catch (err) {
      respond(false, undefined, {
        code: "INVALID_REQUEST",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  },
};

export const __test = {
  reset(): void {
    uiCache.clear();
    contentCache.clear();
    inflight.clear();
    for (const t of saveTimers.values()) clearTimeout(t);
    saveTimers = new Map();
  },
};
