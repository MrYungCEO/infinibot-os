/**
 * Secret masking for live terminal output. Same rules as the transcript views
 * (logging redaction, always on), plus the quoted snake_case / backslash-escaped
 * JSON fields that show up when a CLI logs a config file inside a JSON string.
 */

import { redactSensitiveText } from "../../logging/redact.js";

const QUOTED_FIELD =
  /(\\*["'])((?:[A-Za-z0-9]+[_-])*(?:api[_-]?key|token|secret|password|passwd|private[_-]?key|access[_-]?key)|apiKey|accessToken|refreshToken|clientSecret|privateKey|botToken)\1(\s*[:=]\s*)(\\*["'])([^"'\\\s]{4,})/gi;
const BASIC_AUTH_URL = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@"']+:)([^\s@/"']{3,})(@)/gi;

export function maskSecrets(text: string): string {
  if (!text) return text;
  const pre = text.replace(QUOTED_FIELD, "$1$2$1$3$4***").replace(BASIC_AUTH_URL, "$1***$3");
  try {
    return redactSensitiveText(pre, { mode: "tools" });
  } catch {
    return pre;
  }
}

// eslint-disable-next-line no-control-regex
const ANSI_RE =
  /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()*+][0-9A-Za-z]|\x1b[@-Z\\-_0-9=<>]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

/**
 * Mask a captured screen. Colour codes can split a token, so every line is
 * judged without them; a line that contains a secret loses its colours.
 */
export function maskScreen(screen: string): string {
  if (!screen) return screen;
  const colored = screen.split("\n");
  const plain = stripAnsi(screen);
  const masked = maskSecrets(plain).split("\n");
  // A multi-line block (private key) collapsed: give up the colours entirely.
  if (masked.length !== colored.length) return masked.join("\n");
  const plainLines = plain.split("\n");
  return colored.map((line, i) => (masked[i] === plainLines[i] ? line : masked[i])).join("\n");
}
