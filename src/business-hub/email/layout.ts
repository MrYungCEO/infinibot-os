/**
 * Business hub email — branded HTML layouts + the private-URL guard.
 *
 * PURE module (no node / db imports): the gateway's render pipeline and the
 * control UI's live template preview both import it, so what the owner
 * previews is byte-for-byte what recipients get.
 *
 * Layouts are email-client safe: table-based, inline CSS, 600px max, no
 * external CSS / JS / web fonts (system font stack), bgcolor attributes as
 * the dark-mode-proof fallback for every background, bulletproof CTA buttons
 * and a footer with the unsubscribe link + postal-address slot. Variables
 * (`{{first_name|there}}`, `{{unsubscribe_url}}`, …) are left in place and
 * filled in later by `renderString` (values are HTML-escaped there).
 */

import { coerceString } from "../../shared/text/coerce.js";

export type EmailLayoutId = "none" | "kv-premium";

export const EMAIL_LAYOUTS: ReadonlyArray<{ id: EmailLayoutId; label: string; hint: string }> = [
  { id: "none", label: "Plain", hint: "Sent exactly as written (plain text, or your own HTML)." },
  {
    id: "kv-premium",
    label: "InfiniBot Premium",
    hint: "Dark + gold branded layout: logo header, headline, CTA buttons, compliant footer.",
  },
];

export function normalizeLayout(v: unknown): EmailLayoutId {
  return v === "kv-premium" ? "kv-premium" : "none";
}

/** Public, https-hosted InfiniBot logo (gold globe + infinity on transparent, 160 px PNG; email clients do not render SVG). */
export const KV_LOGO_URL = "https://infinibotos.com/assets/landing/logos/infinibot-logo-160.png";
export const KV_SITE_URL = "https://infinibotos.com";

// ── Variables (shared with templates.ts) ─────────────────────────────────────

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const VAR_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_.]*)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g;

/**
 * Render `{{name}}` / `{{name|default}}`. `custom.<key>` reads the custom
 * map. Values are HTML-escaped when `html` is true (defaults are escaped too).
 */
export function renderString(
  tpl: string,
  vars: Record<string, unknown>,
  custom: Record<string, unknown>,
  opts: { html: boolean },
): { out: string; unknown: string[] } {
  const unknown = new Set<string>();
  const out = tpl.replace(VAR_RE, (_m, rawName: string, def: string | undefined) => {
    const name = rawName.toLowerCase();
    let value: unknown;
    if (name.startsWith("custom.")) {
      const key = rawName.slice("custom.".length);
      value = custom[key] ?? custom[key.toLowerCase()];
    } else if (name in vars) {
      value = vars[name];
    } else {
      unknown.add(rawName);
    }
    let s =
      value === null || value === undefined || value === ""
        ? (def ?? "")
        : typeof value === "object"
          ? JSON.stringify(value)
          : coerceString(value);
    if (opts.html) s = escapeHtml(s);
    return s;
  });
  return { out, unknown: [...unknown] };
}

// ── Private URL guard ────────────────────────────────────────────────────────

const PRIVATE_SUFFIXES = [
  ".ts.net",
  ".local",
  ".localhost",
  ".internal",
  ".lan",
  ".home.arpa",
  ".intranet",
];

function privateIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) // CGNAT — Tailscale 100.x addresses
  );
}

/** Host that real email recipients cannot reach (Tailscale, LAN, loopback, …). */
export function isPrivateHost(rawHost: string): boolean {
  const host = rawHost
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || PRIVATE_SUFFIXES.some((s) => host.endsWith(s))) return true;
  if (!host.includes(".") && !host.includes(":")) return true; // bare intranet name
  if (privateIpv4(host)) return true;
  if (host.includes(":")) {
    return host === "::1" || host === "::" || /^f[cd]/.test(host) || host.startsWith("fe80");
  }
  return false;
}

/** True for an http(s) URL whose host recipients cannot reach. Non-URLs are not private. */
export function isPrivateUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return isPrivateHost(u.hostname);
  } catch {
    return false;
  }
}

/** Every private http(s) URL (or bare ts.net / localhost reference) in a string. */
export function findPrivateUrls(s: string): string[] {
  const out = new Set<string>();
  for (const m of s.matchAll(/https?:\/\/[^\s"'<>()]+/gi)) {
    const url = m[0].replace(/&amp;/g, "&").replace(/[.,;:!?]+$/, "");
    if (isPrivateUrl(url)) out.add(url);
  }
  for (const m of s.matchAll(/[a-z0-9.-]*\.ts\.net\b|\blocalhost:\d+/gi)) out.add(m[0]);
  return [...out];
}

// ── Plain text → branded HTML body ───────────────────────────────────────────

export const FONT_STACK =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Helvetica,Arial,sans-serif";

const C = {
  page: "#07070a",
  card: "#111114",
  cardEdge: "#2b2414",
  gold: "#d4af37",
  goldLight: "#f3d77a",
  goldDeep: "#b8901f",
  heading: "#ffffff",
  body: "#d9d5cc",
  muted: "#8d887c",
  rule: "#262219",
} as const;

const URL_RE = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)])/g;
/** A line that is "Label → https://…" (or "Label: https://…") becomes a CTA button. */
const CTA_ARROW_RE = /^(.{2,140}?)\s*(?:→|->|—>)\s*(https?:\/\/\S+)\s*$/;
const CTA_COLON_RE = /^([^.,:!?]{2,40}?)\s*:\s*(https?:\/\/\S+)\s*$/;

function prettyUrl(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "");
    return `${u.host.replace(/^www\./, "")}${path}`;
  } catch {
    return url;
  }
}

function linkify(escaped: string): string {
  return escaped.replace(URL_RE, (url) => {
    const href = url.replace(/&amp;/g, "&");
    return `<a href="${escapeHtml(href)}" target="_blank" style="color:${C.goldLight};text-decoration:underline;font-weight:600">${escapeHtml(prettyUrl(href))}</a>`;
  });
}

/** Bulletproof button: td bgcolor (Outlook) + gradient (modern clients) + padded anchor. */
export function ctaButton(label: string, href: string, primary = true): string {
  const bg = primary ? C.gold : C.card;
  const style = primary
    ? `background:${C.gold};background-image:linear-gradient(135deg,${C.goldLight} 0%,${C.gold} 55%,${C.goldDeep} 100%);border-radius:10px;`
    : `background:${C.card};border:1px solid ${C.gold};border-radius:10px;`;
  const color = primary ? "#0b0b0d" : C.goldLight;
  return `<table role="presentation" class="kv-btn" cellspacing="0" cellpadding="0" border="0" style="margin:6px 0 14px 0;border-collapse:separate"><tr><td align="center" bgcolor="${bg}" style="${style}mso-padding-alt:14px 26px"><a href="${escapeHtml(href)}" target="_blank" style="display:inline-block;padding:14px 26px;font-family:${FONT_STACK};font-size:15px;line-height:20px;font-weight:700;color:${color};text-decoration:none;border-radius:10px;letter-spacing:.2px">${label}&nbsp;&rarr;</a></td></tr></table>`;
}

const P_STYLE = `margin:0 0 16px 0;font-family:${FONT_STACK};font-size:16px;line-height:26px;color:${C.body}`;

/** Split a text template into headline (leading "# …" line) + body. */
export function splitHeadline(text: string): { headline: string | null; body: string } {
  const m = /^\s*#\s+(.+?)\s*(?:\r?\n|$)/.exec(text);
  return m ? { headline: m[1], body: text.slice(m[0].length) } : { headline: null, body: text };
}

/**
 * Convert plain-text copy into branded HTML blocks: paragraphs, "Label → URL"
 * lines → CTA buttons (first is solid gold, the rest outlined), bare URLs →
 * gold links, "— Name" sign-off → signature, "- item" lines → bullets.
 */
export function textToBodyHtml(text: string): string {
  const paras = text
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  let ctas = 0;
  const blocks: string[] = [];
  for (const p of paras) {
    const lines = p.split("\n");
    const cta =
      lines.length === 1 ? (CTA_ARROW_RE.exec(lines[0]) ?? CTA_COLON_RE.exec(lines[0])) : null;
    if (cta) {
      blocks.push(ctaButton(escapeHtml(cta[1].trim()), cta[2], ctas++ === 0));
      continue;
    }
    if (/^[—–]\s*\S/.test(p) && lines.length <= 2) {
      blocks.push(
        `<p style="margin:26px 0 0 0;font-family:${FONT_STACK};font-size:16px;line-height:24px;color:${C.goldLight};font-weight:700;letter-spacing:.3px">${escapeHtml(p).replace(/\n/g, "<br>")}</p>`,
      );
      continue;
    }
    if (lines.every((l) => /^\s*[-•*]\s+/.test(l))) {
      const items = lines
        .map(
          (l) =>
            `<tr><td valign="top" style="padding:0 10px 8px 0;font-family:${FONT_STACK};font-size:16px;line-height:26px;color:${C.gold}">&#9670;</td><td style="padding:0 0 8px 0;font-family:${FONT_STACK};font-size:16px;line-height:26px;color:${C.body}">${linkify(escapeHtml(l.replace(/^\s*[-•*]\s+/, "")))}</td></tr>`,
        )
        .join("");
      blocks.push(
        `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 12px 0">${items}</table>`,
      );
      continue;
    }
    blocks.push(`<p style="${P_STYLE}">${linkify(escapeHtml(p)).replace(/\n/g, "<br>")}</p>`);
  }
  return blocks.join("\n");
}

// ── InfiniBot Premium shell (layout id stays `kv-premium`: stored in the hub DB) ───────────────────────────────────────────────

export type LayoutInput = {
  subject: string;
  /** Body HTML fragment (already-safe HTML). */
  bodyHtml: string;
  headline?: string | null;
  preheader?: string | null;
};

function preheaderText(bodyHtml: string): string {
  return bodyHtml
    .replace(/<table class="kv-btn"[\s\S]*?<\/table>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\{\{[^}]*\}\}/g, "")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[\s,.;:!?—–-]+/, "")
    .slice(0, 110);
}

export function renderKvPremium(input: LayoutInput): string {
  const pre = escapeHtml(input.preheader ?? preheaderText(input.bodyHtml));
  const headline = input.headline?.trim()
    ? `<h1 class="kv-h1" style="margin:0 0 22px 0;font-family:${FONT_STACK};font-size:30px;line-height:36px;font-weight:800;color:${C.heading};letter-spacing:-.4px">${escapeHtml(input.headline.trim())}</h1>`
    : "";
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,address=no,email=no,date=no,url=no">
<meta name="color-scheme" content="dark">
<meta name="supported-color-schemes" content="dark">
<title>${escapeHtml(input.subject)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><style>table,td,p,a,h1,span{font-family:Arial,Helvetica,sans-serif!important}</style><![endif]-->
<style>
:root{color-scheme:dark;supported-color-schemes:dark}
body{margin:0!important;padding:0!important;width:100%!important;background:${C.page}}
a{text-decoration:none}
@media only screen and (max-width:620px){
.kv-px{padding-left:22px!important;padding-right:22px!important}
.kv-h1{font-size:25px!important;line-height:31px!important}
.kv-btn{width:100%!important}
.kv-btn a{display:block!important}
}
[data-ogsc] .kv-h1{color:#ffffff!important}
</style>
</head>
<body bgcolor="${C.page}" style="margin:0;padding:0;background:${C.page};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;color:${C.page}">${pre}${"&#8199;&#65279;&#847; ".repeat(30)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${C.page}" style="background:${C.page}">
<tr><td align="center" style="padding:28px 12px 36px 12px">
<!--[if mso]><table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;width:100%">
<tr><td style="padding:0 4px 18px 4px">
<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>
<td width="44" height="44" align="center" valign="middle" bgcolor="${C.card}" style="width:44px;height:44px;border-radius:12px;background:${C.card};border:1px solid ${C.cardEdge}"><a href="${KV_SITE_URL}" target="_blank" data-ib-notrack><img src="${KV_LOGO_URL}" width="40" height="40" alt="InfiniBot" style="display:block;width:40px;height:40px;border:0;outline:none"></a></td>
<td style="padding-left:12px;font-family:${FONT_STACK};font-size:15px;line-height:18px;font-weight:800;letter-spacing:4px;color:${C.goldLight}">INFINIBOT</td>
</tr></table>
</td></tr>
<tr><td bgcolor="${C.card}" style="background:${C.card};border:1px solid ${C.cardEdge};border-radius:18px;overflow:hidden">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
<tr><td height="4" bgcolor="${C.gold}" style="height:4px;line-height:4px;font-size:4px;background:${C.gold};background-image:linear-gradient(90deg,${C.goldDeep},${C.goldLight},${C.goldDeep});border-radius:18px 18px 0 0">&nbsp;</td></tr>
<tr><td class="kv-px" style="padding:38px 44px 30px 44px">
${headline}${input.bodyHtml}
</td></tr>
</table>
</td></tr>
<tr><td class="kv-px" align="center" style="padding:26px 30px 0 30px;font-family:${FONT_STACK};font-size:12px;line-height:19px;color:${C.muted}">
<p style="margin:0 0 8px 0;font-family:${FONT_STACK};font-size:12px;line-height:19px;color:${C.muted}"><span style="color:${C.goldLight};font-weight:700;letter-spacing:2px">INFINIBOT</span><br>{{company_name|InfiniBot}} &middot; {{physical_address}}</p>
<p style="margin:0;font-family:${FONT_STACK};font-size:12px;line-height:19px;color:${C.muted}">You're getting this because you signed up with {{company_name|us}}. <a href="{{unsubscribe_url}}" target="_blank" data-ib-notrack style="color:${C.gold};text-decoration:underline">Unsubscribe</a></p>
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>`;
}

const LAYOUT_TEXT_FOOTER =
  "\n\n--\nInfiniBot · {{company_name|InfiniBot}} · {{physical_address}}\nUnsubscribe: {{unsubscribe_url}}\n";

/**
 * Apply a layout to a template's source. Returns null for `none`. A template
 * whose html is already a full document (`<html` / `<!doctype`) is never
 * re-wrapped. `text` is the plain-text alternative source (the caller derives
 * it from html when this returns an empty string).
 */
export function applyLayout(
  layout: EmailLayoutId,
  t: { subject: string; html: string; text: string },
): { html: string; text: string } | null {
  if (layout === "none") return null;
  if (/<html[\s>]|<!doctype/i.test(t.html)) return { html: t.html, text: t.text };
  const fromText = !t.html.trim();
  const { headline, body } = splitHeadline(fromText ? t.text : "");
  const bodyHtml = fromText ? textToBodyHtml(body) : t.html;
  const html = renderKvPremium({ subject: t.subject, bodyHtml, headline });
  const textSrc = fromText ? (headline ? `${headline}\n\n${body.trim()}` : t.text.trim()) : "";
  return { html, text: textSrc ? `${textSrc}${LAYOUT_TEXT_FOOTER}` : "" };
}

/** Sample variables for UI previews (mirrors templates.ts SAMPLE_CONTACT). */
export const PREVIEW_VARS: Record<string, unknown> = {
  first_name: "Jane",
  last_name: "Doe",
  name: "Jane Doe",
  email: "jane@example.com",
  company: null,
  title: "Head of Growth",
  city: "Austin",
  unsubscribe_url: "#unsubscribe-preview",
  sender_name: "InfiniBot",
  sender_email: "hello@example.com",
  physical_address: "[Postal address]",
  company_name: "InfiniBot",
};

/** Client-side preview: layout → variables (HTML-escaped). */
export function previewLayoutHtml(
  layout: EmailLayoutId,
  t: { subject: string; html: string; text: string },
  vars: Record<string, unknown> = PREVIEW_VARS,
): string {
  const applied = applyLayout(layout, t);
  const html =
    applied?.html ??
    (t.html.trim()
      ? t.html
      : `<pre style="white-space:pre-wrap;font:14px/1.6 ${FONT_STACK};margin:16px">${escapeHtml(t.text)}</pre>`);
  return renderString(html, vars, {}, { html: true }).out;
}
