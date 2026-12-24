#!/usr/bin/env node
/**
 * Extraction pass for the full-app translation catalog.
 *
 * Walks every UI source file (Lit control UI under ui/src, plus any extra roots
 * passed with --root) with the TypeScript compiler API and collects every
 * user-visible English string:
 *   - static text inside html`` / svg`` templates (each static run between
 *     `${}` holes becomes its own DOM text node in Lit, so each run is a
 *     catalog entry on its own),
 *   - translatable attribute values in templates (title, placeholder,
 *     aria-label, alt, label, data-tooltip …); attributes with holes become
 *     `{0}`-style pattern entries,
 *   - plain string literals / template literals elsewhere that look like UI
 *     prose (toasts, notices, labels in data tables, errors shown to users),
 *     skipping imports, console.*, CSS, selectors, identifiers, URLs and paths.
 *
 * Output: ui/i18n/source-strings.json = { generatedAt, count, strings: [..] }
 * sorted, de-duplicated, whitespace-collapsed. The translator scripts consume
 * this list; the runtime matches rendered text against the same normalisation.
 *
 * Usage: node scripts/i18n/extract-ui-strings.mjs [--root dir]... [--out file]
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { isUnsafeCatalogString } from "./privacy.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");

export const TRANSLATABLE_ATTRS = new Set([
  "title",
  "placeholder",
  "aria-label",
  "aria-description",
  "aria-placeholder",
  "aria-roledescription",
  "alt",
  "label",
  "data-tooltip",
  "data-tip",
  "data-label",
  "tooltip",
  "summary",
]);

/** Collapse whitespace the same way the runtime does. */
export function normalizeText(s) {
  return String(s).replace(/\s+/g, " ").trim();
}

const PROSE_PROP_NAMES = new Set([
  "label",
  "title",
  "subtitle",
  "description",
  "desc",
  "hint",
  "placeholder",
  "tooltip",
  "text",
  "message",
  "empty",
  "emptyText",
  "emptyState",
  "help",
  "helpText",
  "caption",
  "heading",
  "body",
  "cta",
  "ctaLabel",
  "button",
  "buttonLabel",
  "confirmLabel",
  "cancelLabel",
  "summary",
  "blurb",
  "tagline",
  "name",
  "short",
  "headline",
  "detail",
  "details",
  "note",
  "reason",
  "status",
  "statusLabel",
  "badge",
  "error",
  "warning",
  "question",
  "answer",
  "prompt",
  "intro",
  "lead",
  "subhead",
  "kicker",
  "eyebrow",
  "action",
  "actionLabel",
]);

const SKIP_CALLEES = new Set([
  "console.log",
  "console.warn",
  "console.error",
  "console.info",
  "console.debug",
  "require",
  "import",
  "querySelector",
  "querySelectorAll",
  "closest",
  "matches",
  "addEventListener",
  "removeEventListener",
  "dispatchEvent",
  "getElementById",
  "createElement",
  "setAttribute",
  "getAttribute",
  "removeAttribute",
  "hasAttribute",
  "getItem",
  "setItem",
  "removeItem",
  "request",
  "rpc",
  "call",
  "invoke",
  "fetch",
  "postMessage",
  "define",
  "customElement",
  "startsWith",
  "endsWith",
  "includes",
  "indexOf",
  "split",
  "replace",
  "replaceAll",
  "match",
  "test",
  "RegExp",
  "toggle",
  "add",
  "remove",
  "contains",
  "has",
  "get",
  "set",
  "delete",
  "log",
  "debug",
  "on",
  "off",
  "emit",
  "send",
  "mark",
  "measure",
  "getPropertyValue",
  "setProperty",
  "animate",
  "localeCompare",
  "Symbol",
  "Event",
  "CustomEvent",
  "matchMedia",
]);

const BRAND_ONLY = /^(InfiniBot|KinglyVault|FlyPic|InfiniTrade|Robovoice|VectorGames|Vector Games|Kingly Intelligence Systems|InfiniBot Cloud|InfiniBot OS|Claude|Claude Code|Codex|Grok|Gemini|OpenAI|Anthropic|ChatGPT|GitHub|Telegram|Discord|Slack|WhatsApp|Notion|Gmail|Google|Whop|Stripe|Netlify|Fly\.io|Supabase|Ollama|llama\.cpp|OpenRouter|Tailscale|Chrome|YouTube|Instagram|TikTok|X|Twitter|LinkedIn|Facebook|Canva|Excalidraw|TradeLocker|Solana|Kokoro|LiveKit|Calendly|iMessage|Signal|Matrix|Expo|Android|iOS|macOS|Windows|Linux)$/i;

/** Heuristic: does this literal look like user-facing English prose? */
export function looksLikeUiText(raw, { propName, inTemplate } = {}) {
  const s = normalizeText(raw);
  if (!s || s.length < 2 || s.length > 600) return false;
  if (!/[A-Za-z]{2,}/.test(s)) return false;
  if (BRAND_ONLY.test(s)) return false;
  // URLs, paths, emails, data URIs
  if (/^(https?:|wss?:|mailto:|data:|blob:|file:|\/\/|\.{0,2}\/|~\/|#\/)/i.test(s)) return false;
  if (/^[\w.-]+@[\w.-]+\.\w+$/.test(s)) return false;
  // file names / module ids / dotted keys / mime types
  if (/^[\w@.-]+\.(ts|js|mjs|cjs|json|css|html|md|png|jpg|jpeg|svg|webp|gif|mp4|mp3|wav|yaml|yml|toml|sh|py|txt|pdf|zip|gguf)$/i.test(s)) return false;
  if (/^[a-z0-9]+(\.[a-zA-Z0-9_-]+){1,}$/.test(s)) return false; // rpc.method.names / dotted keys
  if (/^[a-z]+\/[a-z0-9.+-]+$/i.test(s) && !/\s/.test(s)) return false; // mime / path seg
  // fonts, tickers, internal globals, selectors with pseudo classes
  if (/^\d{3}\s+[\d.]+px\s/.test(s) || /\b(sans-serif|monospace|serif)\s*$/.test(s)) return false;
  if (/^[A-Z0-9]+:[A-Z0-9.]+$/.test(s)) return false;
  if (/^__\w+/.test(s) || /:(not|hover|focus|has|is|where|nth-child)\(/.test(s)) return false;
  if (/^[a-z-]+(\.[a-z-]+)+(\s|$)/.test(s) && !/\s[a-z]+\s[a-z]+\s/.test(s)) return false;
  // CSS-ish
  if (/[{};]\s*$/.test(s) && /:/.test(s)) return false;
  if (/^(--[\w-]+|[.#][\w-]+)([\s,>+~][.#]?[\w-]+)*$/.test(s)) return false; // selectors / css vars
  if (/^(var\(|calc\(|rgba?\(|hsla?\(|linear-gradient|radial-gradient|translate|rotate|scale|cubic-bezier)/i.test(s)) return false;
  if (/^\d+(\.\d+)?(px|rem|em|%|vh|vw|ms|s|deg|fr)?(\s+\d+(\.\d+)?(px|rem|em|%|vh|vw|ms|s|deg|fr)?)*$/.test(s)) return false;
  // code-ish
  if (/^[\w$]+\(.*\)$/.test(s) && !/\s\w+\s/.test(s)) return false;
  if (/=>|===|!==|&&|\|\||\bfunction\b|\breturn\b\s*[\w(]/.test(s)) return false;
  if ((/^[<[]/.test(s) || /^\{(?!\w+\})/.test(s)) && !inTemplate) return false;
  // identifiers: camelCase, snake_case, kebab-case, CONSTANT without spaces
  if (!/\s/.test(s)) {
    if (/^[a-z][a-z0-9]*([A-Z][a-z0-9]*)+$/.test(s)) return false; // camelCase
    if (/^[a-z0-9]+([_-][a-z0-9]+)+$/i.test(s) && !/^[A-Z][a-z]+(-[A-Za-z]+)+$/.test(s)) return false; // snake / kebab
    if (/^[A-Z0-9_]{2,}$/.test(s)) return false; // CONSTANTS / acronyms
    if (/^[a-z]+$/.test(s)) {
      // lowercase single word: only when it is clearly a label slot
      return Boolean(inTemplate || (propName && PROSE_PROP_NAMES.has(propName)));
    }
    if (/^[A-Z][a-z]+$/.test(s) || /^[A-Z][a-z]+[.!?…:]$/.test(s)) return true; // "Save", "Cancel"
    if (/[0-9]/.test(s) && !/[a-z]{3,}/i.test(s)) return false;
  }
  // class lists: several lowercase tokens with dashes
  if (/^[a-z0-9_-]+(\s+[a-z0-9_-]+)+$/.test(s) && /-/.test(s) && !inTemplate) return false;
  return true;
}

/** Split a template's static html text into text runs + attribute values. */
export function scanTemplateHtml(strings, add) {
  // Join with a hole marker so attributes with holes become patterns.
  const HOLE = "\u0000";
  const src = strings.join(HOLE);
  let i = 0;
  const n = src.length;
  let skipDepthTag = null; // style/script/code/pre → ignore text inside
  let textBuf = "";
  const flushText = () => {
    if (!skipDepthTag && textBuf) {
      const pieces = textBuf.split(HOLE);
      for (const piece of pieces) {
        const v = decodeEntities(piece);
        if (looksLikeUiText(v, { inTemplate: true })) add(normalizeText(v));
      }
      // The whole sentence with its holes ("Show {0} more"): the runtime
      // translates text-only elements split by holes as one sentence.
      if (pieces.length > 1) {
        const stat = pieces.join(" ");
        if (/[A-Za-z]{3,}/.test(stat) && looksLikeUiText(stat, { inTemplate: true })) {
          const pattern = normalizeText(decodeEntities(pieces.map((p, i) => (i === 0 ? p : `{${i - 1}}${p}`)).join("")));
          if (/[A-Za-z]{2,}/.test(pattern.replace(/\{\d+\}/g, ""))) add(pattern);
        }
      }
    }
    textBuf = "";
  };
  while (i < n) {
    const ch = src[i];
    if (ch === "<") {
      // comment
      if (src.startsWith("<!--", i)) {
        const end = src.indexOf("-->", i + 4);
        i = end < 0 ? n : end + 3;
        continue;
      }
      const m = /^<\/?([a-zA-Z][\w-]*)/.exec(src.slice(i, i + 64));
      if (!m) {
        textBuf += ch;
        i++;
        continue;
      }
      flushText();
      const closing = src[i + 1] === "/";
      const tag = m[1].toLowerCase();
      // parse to the end of the tag, collecting attributes
      let j = i + m[0].length;
      const attrRe = /\s*([^\s=>/\u0000]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/y;
      while (j < n && src[j] !== ">") {
        attrRe.lastIndex = j;
        const am = attrRe.exec(src);
        if (!am || am[0].length === 0) {
          j++;
          continue;
        }
        j = attrRe.lastIndex;
        const name = am[1].toLowerCase();
        const value = am[3] ?? am[4] ?? am[5];
        if (value != null && TRANSLATABLE_ATTRS.has(name)) {
          const holes = value.split(HOLE);
          if (holes.length === 1) {
            const v = decodeEntities(value);
            if (looksLikeUiText(v, { inTemplate: true })) add(normalizeText(v));
          } else {
            let k = 0;
            const pattern = holes.map((h, idx) => (idx === 0 ? h : `{${k++}}${h}`)).join("");
            const stat = holes.join(" ").trim();
            if (looksLikeUiText(stat, { inTemplate: true }) && /[A-Za-z]{2,}/.test(stat)) {
              add(normalizeText(decodeEntities(pattern)));
            }
          }
        }
      }
      i = j + 1;
      if (["style", "script", "code", "pre", "kbd", "samp", "textarea"].includes(tag)) {
        if (closing && skipDepthTag === tag) skipDepthTag = null;
        else if (!closing && !src.slice(i - 2, i).includes("/")) skipDepthTag = skipDepthTag ?? tag;
      }
      continue;
    }
    textBuf += ch;
    i++;
  }
  flushText();
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&hellip;/g, "…")
    .replace(/&middot;/g, "·")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&rarr;/g, "→")
    .replace(/&larr;/g, "←")
    .replace(/&times;/g, "×")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

function calleeName(expr) {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) {
    const left = ts.isIdentifier(expr.expression) ? expr.expression.text : "";
    return left === "console" ? `console.${expr.name.text}` : expr.name.text;
  }
  return "";
}

function tagName(node) {
  const tag = node.tag;
  if (ts.isIdentifier(tag)) return tag.text;
  if (ts.isPropertyAccessExpression(tag)) return tag.name.text;
  return "";
}

/** Extract strings from one source file's text. */
export function extractFromSource(text, fileName = "x.ts") {
  const out = new Set();
  const add = (s) => {
    const v = normalizeText(s);
    if (v) out.add(v);
  };
  const kind = /\.tsx$/.test(fileName) ? ts.ScriptKind.TSX : /\.(jsx?|mjs)$/.test(fileName) ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);

  const templateStrings = (tpl) => {
    if (ts.isNoSubstitutionTemplateLiteral(tpl)) return [tpl.text ?? tpl.rawText ?? ""];
    const parts = [tpl.head.text];
    for (const span of tpl.templateSpans) parts.push(span.literal.text);
    return parts;
  };

  const literalContext = (node) => {
    // walk up through parens/conditionals/binary(+, ??, ||) to the "slot"
    let cur = node;
    let parent = node.parent;
    while (
      parent &&
      (ts.isParenthesizedExpression(parent) ||
        ts.isConditionalExpression(parent) ||
        ts.isAsExpression(parent) ||
        (ts.isBinaryExpression(parent) &&
          [ts.SyntaxKind.PlusToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(parent.operatorToken.kind)) ||
        ts.isArrayLiteralExpression(parent) ||
        ts.isTemplateSpan(parent) ||
        ts.isTemplateExpression(parent))
    ) {
      if (ts.isTemplateSpan(parent) || ts.isTemplateExpression(parent)) {
        // inside an html`` hole → treat as template text
        const tagged = parent.parent && ts.isTaggedTemplateExpression(parent.parent) ? parent.parent : parent.parent?.parent;
        if (tagged && ts.isTaggedTemplateExpression(tagged)) {
          const tn = tagName(tagged);
          if (tn === "html" || tn === "svg") return { ok: true, inTemplate: true };
          return { ok: false };
        }
      }
      cur = parent;
      parent = parent.parent;
    }
    if (!parent) return { ok: true };
    if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isImportTypeNode?.(parent) || ts.isExternalModuleReference(parent)) return { ok: false };
    if (ts.isLiteralTypeNode(parent)) return { ok: false };
    if (ts.isElementAccessExpression(parent) && parent.argumentExpression === cur) return { ok: false };
    if (ts.isCaseClause(parent)) return { ok: false };
    if (ts.isBinaryExpression(parent)) {
      const k = parent.operatorToken.kind;
      if ([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.InKeyword, ts.SyntaxKind.InstanceOfKeyword].includes(k)) return { ok: false };
    }
    if (ts.isPropertyAssignment(parent)) {
      if (parent.name === cur) return { ok: false }; // key
      const pn = parent.name && (ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name)) ? parent.name.text : "";
      if (/^(id|key|kind|type|icon|class|className|style|href|src|url|path|route|tab|method|event|value|variant|tone|color|slug|mode|role|ref|selector|tag|testId|provider|model|engine|backend|channel|scope|status|field|sort|align|size|theme|format|mime|ext|lang|locale|font|pattern|regex|cmd|command|args|env|query|param|params|accept|target|rel|anchor|hash|name)$/.test(pn) && pn !== "name" && pn !== "status") return { ok: false };
      if (pn === "name" || pn === "status") return { ok: true, propName: pn };
      return { ok: true, propName: pn };
    }
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
      const cn = calleeName(parent.expression);
      if (SKIP_CALLEES.has(cn)) return { ok: false };
      if (cn === "t") {
        // t(key, params, fallback): key is not prose; fallback is.
        const idx = parent.arguments.indexOf(cur);
        if (idx === 0) return { ok: false };
      }
      return { ok: true, propName: cn };
    }
    if (ts.isVariableDeclaration(parent)) {
      const vn = ts.isIdentifier(parent.name) ? parent.name.text : "";
      if (/(KEY|_ID|PREFIX|SELECTOR|URL|PATH|EVENT|STORAGE|CLASS|STYLE|CSS|ATTR|TAG)$/i.test(vn) || /(Key|Id|Url|Path|Selector|Event|Prefix|Storage|Class|Css|Attr|Tag)$/.test(vn)) return { ok: false };
      return { ok: true, propName: vn };
    }
    if (ts.isReturnStatement(parent) || ts.isArrowFunction(parent) || ts.isThrowStatement(parent) || ts.isBinaryExpression(parent) || ts.isShorthandPropertyAssignment(parent)) return { ok: true };
    if (ts.isJsxAttribute?.(parent) || ts.isJsxExpression?.(parent)) return { ok: true, inTemplate: true };
    return { ok: true };
  };

  const visit = (node) => {
    if (ts.isTaggedTemplateExpression(node)) {
      const tn = tagName(node);
      if (tn === "css" || tn === "unsafeCSS" || tn === "raw") return; // skip CSS entirely
      if (tn === "html" || tn === "svg") {
        scanTemplateHtml(templateStrings(node.template), add);
        // still visit holes (nested templates / literals)
        if (!ts.isNoSubstitutionTemplateLiteral(node.template)) {
          for (const span of node.template.templateSpans) ts.forEachChild(span, visit);
        }
        return;
      }
    }
    if (ts.isJsxText?.(node)) {
      if (looksLikeUiText(node.text, { inTemplate: true })) add(node.text);
      return;
    }
    if (ts.isJsxAttribute?.(node)) {
      const an = node.name?.text ?? node.name?.getText?.();
      const init = node.initializer;
      const lower = String(an || "").toLowerCase();
      if (init && ts.isStringLiteral(init)) {
        if (TRANSLATABLE_ATTRS.has(lower) || /^(accessibilityLabel|accessibilityHint|placeholder|title|label|subtitle|hint)$/.test(an) ) {
          if (looksLikeUiText(init.text, { inTemplate: true })) add(init.text);
        }
        return;
      }
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const ctx = literalContext(node);
      if (ctx.ok && looksLikeUiText(node.text, ctx)) {
        // single words outside templates must be capitalised or in a label slot
        add(node.text);
      }
      return;
    }
    if (ts.isTemplateExpression(node) && !(node.parent && ts.isTaggedTemplateExpression(node.parent))) {
      const ctx = literalContext(node);
      if (ctx.ok) {
        const parts = templateStrings(node);
        const stat = parts.join(" ");
        if (looksLikeUiText(stat, ctx) && /[A-Za-z]{3,}/.test(stat)) {
          let k = 0;
          const pattern = parts.map((p, idx) => (idx === 0 ? p : `{${k++}}${p}`)).join("");
          add(pattern);
        }
      }
      for (const span of node.templateSpans) ts.forEachChild(span, visit);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** `en: "..."` values of the t() key table. */
export function extractEnglishValues(text) {
  const out = new Set();
  for (const m of text.matchAll(/\ben:\s*"((?:[^"\\]|\\.)*)"/g)) {
    try {
      const v = normalizeText(JSON.parse(`"${m[1]}"`));
      if (v) out.add(v);
    } catch {}
  }
  return out;
}

function walk(dir, files = []) {
  try {
    if (fs.statSync(dir).isFile()) return [...files, dir];
  } catch {
    return files;
  }
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const e of entries) {
    if (e.name === "i18n" || e.name === "node_modules" || e.name.startsWith(".") || e.name === "dist" || e.name === "__tests__" || e.name === "test" || e.name === "e2e") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, files);
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(e.name) && !/\.(test|spec|stories|d)\.(ts|tsx|js|jsx|mjs)$/.test(e.name) && !/\.browser\.test\./.test(e.name)) files.push(p);
  }
  return files;
}

export function extractRoots(roots) {
  const all = new Set();
  const perRoot = {};
  for (const root of roots) {
    const files = walk(root);
    let count = 0;
    for (const f of files) {
      const text = fs.readFileSync(f, "utf8");
      if (text.length > 3_000_000) continue;
      // The key table: only its English values are source text (the others are translations).
      const found = path.basename(f) === "i18n.ts" ? extractEnglishValues(text) : extractFromSource(text, f);
      for (const s of found) {
        if (!all.has(s)) count++;
        all.add(s);
      }
    }
    perRoot[path.relative(repo, root)] = { files: files.length, newStrings: count };
  }
  return { strings: [...all].sort((a, b) => a.localeCompare(b, "en")), perRoot };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const roots = [];
  let out = path.join(repo, "ui/i18n/source-strings.json");
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--root") roots.push(path.resolve(args[++i]));
    else if (args[i] === "--out") out = path.resolve(args[++i]);
  }
  if (!roots.length) roots.push(path.join(repo, "ui/src"));
  const { strings: extracted, perRoot } = extractRoots(roots);
  // Strings the coverage audit found on rendered pages that static extraction
  // cannot see (gateway-provided labels, setup checks, plugin data):
  // ui/i18n/harvested-strings.json, kept across re-extractions.
  let harvested = [];
  try {
    harvested = JSON.parse(fs.readFileSync(path.join(repo, "ui/i18n/harvested-strings.json"), "utf8"));
  } catch {}
  // Nothing with machine data (paths, hosts, IPs, URLs, e-mails) is translated or shipped.
  const strings = [...new Set([...extracted, ...harvested.map(normalizeText).filter(Boolean)])]
    .filter((s) => !isUnsafeCatalogString(s))
    .sort((a, b) => a.localeCompare(b, "en"));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), count: strings.length, roots: perRoot, strings }, null, 1) + "\n");
  const words = strings.reduce((n, s) => n + s.split(/\s+/).length, 0);
  console.log(`extracted ${strings.length} strings (${words} words) → ${path.relative(repo, out)}`);
  console.log(JSON.stringify(perRoot));
}
