/**
 * Shared text rules for the full-app translator: normalisation, the
 * "is this translatable UI text?" detector, the "do not translate" lists and
 * the skip selectors. Used by the runtime DOM translator, the coverage audit
 * (scripts/i18n/coverage-audit.mjs mirrors these rules) and the tests.
 */

/** Collapse whitespace exactly like the extraction pass does. */
export function normalizeText(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Product / brand / provider names we never translate. A text that is only
 * one of these (or only these plus punctuation) is left alone; inside a longer
 * sentence the catalog translation keeps them verbatim (the translator prompt
 * says so and the catalog build verifies it).
 */
export const BRAND_NAMES = [
  "InfiniBot",
  "InfiniBot Cloud",
  "InfiniBot OS",
  "KinglyVault",
  "Kingly Vault",
  "Kingly Intelligence Systems",
  "FlyPic",
  "InfiniTrade",
  "Infinitrade",
  "Robovoice",
  "VectorGames",
  "Vector Games",
  "Solatrix",
  "OmniClinic",
  "Monsoon Studio",
  "Droid Swarm",
  "Claude",
  "Claude Code",
  "Codex",
  "Grok",
  "Gemini",
  "OpenAI",
  "Anthropic",
  "ChatGPT",
  "GitHub",
  "Telegram",
  "Discord",
  "Slack",
  "WhatsApp",
  "Notion",
  "Gmail",
  "Google",
  "Whop",
  "Stripe",
  "Netlify",
  "Supabase",
  "Ollama",
  "llama.cpp",
  "OpenRouter",
  "Tailscale",
  "Chrome",
  "YouTube",
  "Instagram",
  "TikTok",
  "LinkedIn",
  "Canva",
  "Excalidraw",
  "TradeLocker",
  "Solana",
  "Kokoro",
  "LiveKit",
  "Calendly",
  "iMessage",
  "Signal",
  "Matrix",
  "Expo",
  "Android",
  "iOS",
  "macOS",
  "Windows",
  "Linux",
  "Qwen",
  "MCP",
  "API",
  "CLI",
  "GPU",
  "CPU",
  "RAM",
  "VRAM",
  "URL",
  "JSON",
  "SDK",
  "OAuth",
];

const BRAND_SET = new Set(BRAND_NAMES.map((b) => b.toLowerCase()));

/**
 * Words that are the same (or acceptable) in every language and so never make
 * a text "still English" on their own: brand names, units, tech acronyms.
 */
export function isBrandOrTechToken(word: string): boolean {
  const w = word.toLowerCase();
  if (BRAND_SET.has(w)) return true;
  if (/^(ok|ai|id|ui|ux|ip|ssh|http|https|www|pdf|csv|png|jpg|mp4|mp3|gif|svg|html|css|js|ts|tsx|npm|pnpm|git|kb|mb|gb|tb|ms|px|fps|hz|khz|mhz|ghz|usd|eur|gbp|btc|eth|sol|vs|etc|tts|stt|llm|vlm|rpc|sms|dm|dms|faq|seo|aeo|kpi|crm|roi|qr|2fa|otp|vpn|dns|tls|ssl|ws|wss|cdp|vad|cuda|wasm|webgl|webrtc|xai|gpt|grok|claude|codex|gemini|qwen|llama|mistral|opus|sonnet|haiku|fable)$/.test(w)) return true;
  return false;
}

/** Text that is code-ish, a path, a URL, an id, a number, a shortcut … */
export function isNonLinguistic(text: string): boolean {
  const s = text.trim().replace(/^[^\p{L}\p{N}~./]+/u, "").replace(/[^\p{L}\p{N})]+$/u, "");
  if (!s) return true;
  if (!/\p{L}{2,}/u.test(s)) return true; // numbers, symbols, emoji, single letters
  if (/^[[{]\s*"/.test(text.trim()) || /^"[\w.-]+"\s*:/.test(text.trim())) return true; // raw JSON
  if (/^(https?:|wss?:|mailto:|data:|file:|\/\/)/i.test(s)) return true;
  if (/^[~.]?\/[\w./@~-]*$/.test(s)) return true; // paths
  if (/^[A-Za-z]:\\/.test(s)) return true; // windows paths
  if (/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(s)) return true; // emails
  if (/^[\w-]+(\.[\w-]+)+$/.test(s) && !/\s/.test(s)) return true; // hosts, dotted ids, file.ext
  if (/^[a-z0-9]+([_:/-][a-z0-9.]+)+$/i.test(s) && !/\s/.test(s)) return true; // model ids, keys
  if (/^[a-z][a-z0-9]*([A-Z][a-z0-9]*)+$/.test(s)) return true; // camelCase
  if (/^[A-Z][a-z0-9]+([A-Z][a-z0-9]+)+$/.test(s)) return true; // PascalCase keys (config fields)
  if (/^[A-Z0-9_]{2,}$/.test(s) && !/^[A-Z]{2,}[A-Z ]*$/.test(s)) return true; // CONST_IDS
  if (/^(⌘|Ctrl|Alt|Shift|Cmd|Meta)(\s*[+-]\s*\S+)+$/i.test(s)) return true; // shortcuts
  if (/^v?\d+(\.\d+)+([-+][\w.]+)?$/.test(s)) return true; // versions
  if (/^[0-9a-f]{7,}$/i.test(s)) return true; // shas
  return false;
}

/** Only brand/tech tokens (plus punctuation/numbers)? */
export function isOnlyBrandTokens(text: string): boolean {
  const s = text.trim();
  if (BRAND_SET.has(s.toLowerCase())) return true;
  const words = s.match(/\p{L}[\p{L}\p{M}'’.-]*/gu) ?? [];
  if (!words.length) return true;
  return words.every((w) => isBrandOrTechToken(w.replace(/[.'’-]+$/, "")));
}

/**
 * Is this text a candidate for translation (UI language, not code/brand)?
 * Conservative: only text with Latin-script words, at least one of which is
 * not a brand/tech token.
 */
export function isTranslatableText(text: string): boolean {
  const s = normalizeText(text);
  if (s.length < 2 || s.length > 2000) return false;
  if (isNonLinguistic(s)) return false;
  if (!/[A-Za-z]{2,}/.test(s)) return false; // already non-Latin → nothing to do
  if (isOnlyBrandTokens(s)) return false;
  return true;
}

/**
 * Elements whose subtree is never translated: code, terminals, editors, form
 * values, user content (chat message bodies, notes, documents), and anything
 * explicitly opted out with translate="no" / .notranslate / data-i18n-skip.
 */
export const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "CODE",
  "PRE",
  "KBD",
  "SAMP",
  "VAR",
  "TEXTAREA",
  "INPUT",
  // SVG is NOT skipped: graph/mesh captions are <text> UI labels; icons have no text nodes.
  "CANVAS",
  "VIDEO",
  "AUDIO",
  "IFRAME",
  "MATH",
]);

export const SKIP_SELECTOR = [
  "[translate='no']",
  ".notranslate",
  "[data-i18n-skip]",
  "[contenteditable='']",
  "[contenteditable='true']",
  "[contenteditable='plaintext-only']",
  // machine output: gateway log lines, event payloads, raw JSON views
  ".ops-log-message",
  ".ops-log-subsystem",
  ".ops-json-view",
  ".ops-event pre",
  // user content: chat message bodies + reasoning + rich cards built from them
  ".chat-text",
  ".chat-thinking",
  ".wc-bubble",
  ".wc-md",
  ".wc-user-imgs",
  // markdown bodies of user documents / notes / AI answers (Learn lessons stay translatable)
  ".md-body:not(.learn-md)",
  ".rs-md",
  ".kgai-md",
  ".kgai-msg",
  ".sidebar-markdown",
  ".ws-doc-preview",
  ".crm-page-md-preview",
  ".kb-preview-markdown",
  ".sadm-task-markdown",
  ".msg.assistant",
  "ib-chat-rich",
  ".chat-bubble .chat-text",
  ".ib-user-content",
  "[data-user-content]",
  // terminals / editors / code views
  ".xterm",
  ".monaco-editor",
  ".cm-editor",
  ".CodeMirror",
  ".hljs",
  ".markdown-body pre",
  ".excalidraw",
].join(",");

/** Attributes the translator rewrites. */
export const TRANSLATED_ATTRS = ["title", "placeholder", "aria-label", "alt", "aria-description", "data-tooltip"] as const;

/** Escape for RegExp. */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * English-word detector (shared with the coverage audit): common English
 * function words + UI vocabulary. A text counts as "still English" when it
 * has Latin words and most of them are in this list or look English.
 */
// Words that are spelled the same in common target languages ("no", "chat",
// "plan", "app", "error", "total" …) are left out on purpose: they must not
// make a correctly translated sentence look English.
const ENGLISH_WORDS = new Set(
  (
    "the an and or but if then else of to in on at by for from with without into onto over under about after before between  " +
    "is are was were be been being am do does did done has have had having can could will would should may might must shall  " +
    "this that these those it its it's you your yours we our they their them he she his her i me my not yes all any some  " +
    "more most less many much few each every other another new old open close save cancel delete remove add edit create update  " +
    "view show hide search filter sort settings setting set up setup start stop run running send sent receive back next done  " +
    "loading load failed fail success saved select choose enable enabled disable disabled connect connected disconnect  " +
    "agent agents file files folder plugin plugins home dashboard task tasks project projects note notes  " +
    "message messages user users account accounts sign log login logout out help learn more about what how why when where who  " +
    "here there now today yesterday ago just minute minutes hour hours day days week weeks month months year years  " +
    "available unavailable active inactive ready waiting pending working none empty nothing found results  " +
    "click tap press type enter drag drop upload download import export copy paste share link links reload refresh retry try again  " +
    "free pricing price upgrade billing pay paid buy subscribe subscription trial  " +
    "voice call calls brain brains key keys access allow allowed permission permissions approve  " +
    "workspace workspaces team teams member members invite owner advanced theme language  " +
    "your yours please thanks welcome get got go going make made need needs want see seen use used using keep let lets"
  ).split(/\s+/),
);

/** Fraction of Latin words in `text` that are English (0..1), and the word count. */
export function englishScore(text: string): { words: number; english: number; ratio: number } {
  const words = (text.match(/[A-Za-z][A-Za-z'’]+/g) ?? []).map((w) => w.toLowerCase().replace(/['’]s$/, ""));
  const content = words.filter((w) => !isBrandOrTechToken(w));
  if (!content.length) return { words: 0, english: 0, ratio: 0 };
  const english = content.filter((w) => ENGLISH_WORDS.has(w) || /(ing|tion|ment|ness|ed|ly)$/.test(w)).length;
  return { words: content.length, english, ratio: english / content.length };
}

/** Does this visible text look like untranslated English? */
export function looksEnglish(text: string): boolean {
  const s = normalizeText(text);
  if (!isTranslatableText(s)) return false;
  const { words, ratio } = englishScore(s);
  if (!words) return false;
  if (words === 1) return ratio === 1;
  return ratio >= 0.34;
}
