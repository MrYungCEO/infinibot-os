/**
 * Captured terminal screen → styled text runs (SGR colours, bold, dim,
 * inverse). Everything else in the escape stream is dropped. No DOM.
 */

export interface AnsiSpan {
  text: string;
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

const BASE = ["#3b3f4a", "#f87171", "#4ade80", "#fbbf24", "#60a5fa", "#c084fc", "#22d3ee", "#e4e4e7"];
const BRIGHT = ["#71717a", "#fca5a5", "#86efac", "#fcd34d", "#93c5fd", "#d8b4fe", "#67e8f9", "#fafafa"];

export function ansi256(n: number): string {
  if (n < 8) return BASE[n];
  if (n < 16) return BRIGHT[n - 8];
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    return `rgb(${v},${v},${v})`;
  }
  const i = n - 16;
  const c = (v: number) => (v ? 55 + v * 40 : 0);
  return `rgb(${c(Math.floor(i / 36))},${c(Math.floor(i / 6) % 6)},${c(i % 6)})`;
}

type Style = Omit<AnsiSpan, "text"> & { inverse?: boolean };

function apply(style: Style, codes: number[]): Style {
  let s = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i];
    if (c === 0) s = {};
    else if (c === 1) s.bold = true;
    else if (c === 2) s.dim = true;
    else if (c === 3) s.italic = true;
    else if (c === 4) s.underline = true;
    else if (c === 7) s.inverse = true;
    else if (c === 22) s.bold = s.dim = undefined;
    else if (c === 23) s.italic = undefined;
    else if (c === 24) s.underline = undefined;
    else if (c === 27) s.inverse = undefined;
    else if (c >= 30 && c <= 37) s.fg = BASE[c - 30];
    else if (c >= 90 && c <= 97) s.fg = BRIGHT[c - 90];
    else if (c === 39) s.fg = undefined;
    else if (c >= 40 && c <= 47) s.bg = BASE[c - 40];
    else if (c >= 100 && c <= 107) s.bg = BRIGHT[c - 100];
    else if (c === 49) s.bg = undefined;
    else if (c === 38 || c === 48) {
      let color: string | undefined;
      if (codes[i + 1] === 5) {
        color = ansi256(Math.min(255, codes[i + 2] ?? 0));
        i += 2;
      } else if (codes[i + 1] === 2) {
        color = `rgb(${codes[i + 2] ?? 0},${codes[i + 3] ?? 0},${codes[i + 4] ?? 0})`;
        i += 4;
      }
      if (c === 38) s.fg = color;
      else s.bg = color;
    }
  }
  return s;
}

// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[([0-9;:]*)m|\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()*+][0-9A-Za-z]|\x1b[@-Z\\-_0-9=<>]/g;

export function ansiSpans(input: string): AnsiSpan[] {
  const out: AnsiSpan[] = [];
  let style: Style = {};
  let at = 0;
  const push = (text: string) => {
    if (!text) return;
    const { inverse, ...rest } = style;
    out.push(inverse ? { text, ...rest, fg: rest.bg ?? "#0b0c10", bg: rest.fg ?? "#d4d4d8" } : { text, ...rest });
  };
  for (const m of input.matchAll(ESCAPES)) {
    push(input.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1] !== undefined) style = apply(style, m[1] ? m[1].split(/[;:]/).map((n) => Number(n) || 0) : [0]);
  }
  push(input.slice(at));
  return out;
}
