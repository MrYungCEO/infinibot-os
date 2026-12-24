#!/usr/bin/env node
/**
 * Pre-translate the extracted UI catalog (ui/i18n/source-strings.json) into
 * static per-locale bundles (ui/public/i18n/<locale>.json), shipped with the
 * control UI and loaded at runtime with zero inference cost.
 *
 * Inference runs on THIS device (owner rule: inference only from the user's
 * own device / their existing Cloud instance): any OpenAI-compatible endpoint,
 * by default a local llama.cpp server (Qwen3.6-35B-A3B on :8095).
 *
 * Incremental + resumable: existing translations are kept; only missing
 * strings are sent. Every answer is validated (placeholders {0}…, brand names,
 * no leftover English for long strings is NOT enforced here — the coverage
 * audit measures that); invalid items are retried once one-by-one and are
 * otherwise left out (the runtime falls back to English / runtime translate).
 *
 * Usage:
 *   node scripts/i18n/translate-catalog.mjs --locales es,ar,ja [--endpoint URL]
 *        [--model id] [--concurrency 8] [--batch 40] [--priority file.json]
 *        [--limit N]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isUnsafeCatalogString, sanitizeEntries } from "./privacy.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");

const LANG_NAMES = {
  es: "Spanish (neutral Latin-American/Spain, tú form)",
  fr: "French",
  de: "German (du form)",
  "pt-BR": "Brazilian Portuguese (você form)",
  it: "Italian",
  ar: "Modern Standard Arabic",
  zh: "Simplified Chinese (zh-CN)",
  ja: "Japanese (polite, concise UI style)",
  ko: "Korean (polite UI style)",
  hi: "Hindi (Devanagari)",
  ru: "Russian",
  tr: "Turkish",
  th: "Thai",
};

export const KEEP_VERBATIM = [
  "InfiniBot", "KinglyVault", "FlyPic", "InfiniTrade", "Robovoice", "VectorGames", "Solatrix", "OmniClinic",
  "Claude", "Codex", "Grok", "Gemini", "OpenAI", "Anthropic", "ChatGPT", "GitHub", "Telegram", "Discord", "Slack",
  "WhatsApp", "Notion", "Gmail", "Whop", "Stripe", "Netlify", "Supabase", "Ollama", "OpenRouter", "Tailscale",
  "YouTube", "Instagram", "TikTok", "Canva", "TradeLocker", "Kokoro", "LiveKit",
];

function args() {
  const a = process.argv.slice(2);
  const o = { locales: [], endpoint: "http://127.0.0.1:8095/v1/chat/completions", model: "qwen3.6-35b-a3b", concurrency: 8, batch: 40, priority: null, limit: 0, source: path.join(repo, "ui/i18n/source-strings.json"), outDir: path.join(repo, "ui/public/i18n") };
  for (let i = 0; i < a.length; i++) {
    const k = a[i];
    const v = a[i + 1];
    if (k === "--locales") (o.locales = v.split(",").map((s) => s.trim()).filter(Boolean)), i++;
    else if (k === "--endpoint") (o.endpoint = v), i++;
    else if (k === "--model") (o.model = v), i++;
    else if (k === "--concurrency") (o.concurrency = Number(v)), i++;
    else if (k === "--batch") (o.batch = Number(v)), i++;
    else if (k === "--priority") (o.priority = v), i++;
    else if (k === "--limit") (o.limit = Number(v)), i++;
    else if (k === "--source") (o.source = path.resolve(v)), i++;
    else if (k === "--out-dir") (o.outDir = path.resolve(v)), i++;
  }
  return o;
}

export function systemPrompt(locale) {
  return [
    `You are a professional software localizer. Translate user-interface strings of the InfiniBot app from English into ${LANG_NAMES[locale] ?? locale}.`,
    "Rules:",
    "- Natural, concise UI wording a native speaker expects in a modern app (buttons short, sentences fluent).",
    "- Keep placeholders exactly as written: {0}, {1}, {name}, %s, ${...}. Keep emoji, symbols (→ · … • ✓ ×), leading/trailing punctuation and markdown/HTML tags.",
    `- Never translate product, company, provider or model names (${KEEP_VERBATIM.join(", ")}, model ids, file paths, code, commands, URLs, env vars, keyboard keys).`,
    "- Common tech terms (API, CLI, GPU, token, MCP, webhook, prompt) may stay in English only when that is the normal usage in the target language.",
    "- If a string is only a name/code/identifier, return it unchanged.",
    'Input: a JSON object {"1": "text", "2": "text", ...}. Output ONLY a JSON object with the same keys and the translations as values. No commentary.',
  ].join("\n");
}

function placeholders(s) {
  return (s.match(/\{\d+\}|\{[a-zA-Z_]+\}|%s|%d/g) ?? []).sort().join("|");
}

export function validTranslation(src, tr) {
  if (typeof tr !== "string") return false;
  const t = tr.trim();
  if (!t) return false;
  if (placeholders(src) !== placeholders(t)) return false;
  for (const b of KEEP_VERBATIM) if (src.includes(b) && !t.includes(b)) return false;
  if (t.length > Math.max(40, src.length * 4)) return false; // runaway
  if (/^\s*[{[]\s*"/.test(t) && !/^\s*[{[]\s*"/.test(src)) return false; // leaked JSON (not a leading {0})
  return true;
}

function parseJsonObject(text) {
  const s = String(text ?? "").replace(/^```(?:json)?/m, "").replace(/```\s*$/m, "");
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function complete(o, locale, items) {
  const input = {};
  items.forEach((s, i) => (input[String(i + 1)] = s));
  const body = {
    model: o.model,
    temperature: 0.1,
    max_tokens: Math.min(8192, 200 + items.reduce((n, s) => n + s.length * 3, 0)),
    messages: [
      { role: "system", content: systemPrompt(locale) },
      { role: "user", content: JSON.stringify(input) },
    ],
    response_format: { type: "json_object" },
  };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 240_000);
  try {
    const res = await fetch(o.endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const j = await res.json();
    const content = j.choices?.[0]?.message?.content ?? "";
    const obj = parseJsonObject(content);
    const out = new Map();
    if (obj) items.forEach((s, i) => {
      const v = obj[String(i + 1)];
      if (validTranslation(s, v)) out.set(s, v.trim());
    });
    return out;
  } finally {
    clearTimeout(timer);
  }
}

function loadBundle(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    return j.entries ?? {};
  } catch {
    return {};
  }
}

function saveBundle(file, locale, entries) {
  // Shipped file: never write machine data (paths, hosts, IPs, URLs, e-mails).
  const safe = sanitizeEntries(entries).entries;
  const sorted = Object.fromEntries(Object.entries(safe).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ locale, generatedAt: new Date().toISOString(), count: Object.keys(sorted).length, entries: sorted }) + "\n");
  fs.renameSync(tmp, file);
}

async function translateLocale(o, locale, source) {
  fs.mkdirSync(o.outDir, { recursive: true });
  const file = path.join(o.outDir, `${locale}.json`);
  const entries = loadBundle(file);
  let todo = source.filter((s) => !(s in entries) && !isUnsafeCatalogString(s));
  if (o.limit) todo = todo.slice(0, o.limit);
  const total = todo.length;
  console.log(`[${locale}] ${Object.keys(entries).length} done, ${total} to translate`);
  const batches = [];
  // group by length so a batch stays well-formed and quick
  for (let i = 0; i < todo.length; ) {
    const b = [];
    let chars = 0;
    while (i < todo.length && b.length < o.batch && chars < 2400) {
      chars += todo[i].length;
      b.push(todo[i++]);
    }
    batches.push(b);
  }
  let done = 0;
  let failed = 0;
  let lastSave = Date.now();
  const t0 = Date.now();
  let next = 0;
  const worker = async () => {
    while (next < batches.length) {
      const b = batches[next++];
      let got = new Map();
      try {
        got = await complete(o, locale, b);
      } catch (e) {
        console.warn(`[${locale}] batch error: ${e.message}`);
      }
      // retry missing ones in small groups
      const missing = b.filter((s) => !got.has(s));
      if (missing.length && missing.length < b.length) {
        for (let k = 0; k < missing.length; k += 5) {
          try {
            const r = await complete(o, locale, missing.slice(k, k + 5));
            for (const [s, v] of r) got.set(s, v);
          } catch {
            /* keep English */
          }
        }
      }
      for (const [s, v] of got) entries[s] = v;
      done += b.length;
      failed += b.filter((s) => !got.has(s)).length;
      if (Date.now() - lastSave > 20_000) {
        saveBundle(file, locale, entries);
        lastSave = Date.now();
        const rate = done / ((Date.now() - t0) / 1000);
        console.log(`[${locale}] ${done}/${total} (${failed} failed) ${rate.toFixed(1)} str/s eta ${Math.round((total - done) / Math.max(rate, 0.01) / 60)} min`);
      }
    }
  };
  await Promise.all(Array.from({ length: o.concurrency }, worker));
  saveBundle(file, locale, entries);
  console.log(`[${locale}] finished: ${Object.keys(entries).length} entries, ${failed} failed, ${Math.round((Date.now() - t0) / 1000)} s`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const o = args();
  const src = JSON.parse(fs.readFileSync(o.source, "utf8")).strings;
  let source = src;
  if (o.priority) {
    const pri = JSON.parse(fs.readFileSync(o.priority, "utf8"));
    const list = Array.isArray(pri) ? pri : pri.strings;
    const set = new Set(list);
    source = [...list.filter((s) => s && s.length < 600), ...src.filter((s) => !set.has(s))];
  }
  for (const loc of o.locales) await translateLocale(o, loc, source);
}
