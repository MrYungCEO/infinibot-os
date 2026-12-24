/**
 * Applies a style pack to the app's OWN look: every colour in the app's CSS is
 * mapped to the pack colour with the same job (page, panel, text, quiet text,
 * line, brand, accent) and written as overrides. The app's files are not
 * changed, so removing the theme brings the old look back exactly.
 */

export type Rgb = [number, number, number];
type Rgba = { rgb: Rgb; a: number };

type Decl = { type: "decl"; prop: string; value: string; important?: boolean };
type Rule = {
  type: string;
  selector?: string;
  selectors?: string[];
  name?: string;
  params?: string;
  nodes?: Array<Rule | Decl>;
};

const NAMED: Record<string, Rgb> = {
  white: [255, 255, 255],
  black: [0, 0, 0],
  red: [255, 0, 0],
  orange: [255, 165, 0],
  gold: [255, 215, 0],
  yellow: [255, 255, 0],
  green: [0, 128, 0],
  blue: [0, 0, 255],
  navy: [0, 0, 128],
  purple: [128, 0, 128],
  pink: [255, 192, 203],
  teal: [0, 128, 128],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  silver: [192, 192, 192],
  whitesmoke: [245, 245, 245],
  beige: [245, 245, 220],
  ivory: [255, 255, 240],
  crimson: [220, 20, 60],
  tomato: [255, 99, 71],
  coral: [255, 127, 80],
};
const NAMES = Object.keys(NAMED).join("|");
export const COLOUR_RE = new RegExp(
  `#[0-9a-f]{3,8}\\b|rgba?\\([^()]*\\)|hsla?\\([^()]*\\)|(?<![\\w-])(?:${NAMES})(?![\\w-])`,
  "gi",
);

function hslToRgb(h: number, s: number, l: number): Rgb {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) =>
    Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
  return [f(0), f(8), f(4)];
}

export function parseColour(raw: string): Rgba | null {
  const s = raw.trim().toLowerCase();
  if (NAMED[s]) return { rgb: NAMED[s]!, a: 1 };
  const hex = /^#([0-9a-f]{3,8})$/.exec(s)?.[1];
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex;
    if (full.length !== 6 && full.length !== 8) return null;
    const n = (i: number) => Number.parseInt(full.slice(i, i + 2), 16);
    return { rgb: [n(0), n(2), n(4)], a: full.length === 8 ? n(6) / 255 : 1 };
  }
  const fn = /^(rgb|hsl)a?\(([^)]*)\)$/.exec(s);
  if (!fn || /var\(|calc\(/.test(s)) return null;
  const parts = fn[2]!.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const num = (v: string) => Number.parseFloat(v);
  const a = parts[3] ? (parts[3].endsWith("%") ? num(parts[3]) / 100 : num(parts[3])) : 1;
  if (parts.slice(0, 3).some((p) => Number.isNaN(num(p)))) return null;
  if (fn[1] === "hsl")
    return { rgb: hslToRgb(num(parts[0]!), num(parts[1]!) / 100, num(parts[2]!) / 100), a };
  return { rgb: [num(parts[0]!), num(parts[1]!), num(parts[2]!)].map(Math.round) as Rgb, a };
}

export function lightness([r, g, b]: Rgb): number {
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}
/** Colourfulness 0..1 (chroma, so near-black and near-white tints count as neutral). */
export function chroma([r, g, b]: Rgb): number {
  return (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
}
export function hue([r, g, b]: Rgb): number {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (!d) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}
export function toHex(rgb: Rgb): string {
  return `#${rgb
    .map((v) =>
      Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export type Role =
  | "canvas"
  | "surface"
  | "ink"
  | "ink-muted"
  | "line"
  | "brand"
  | "brand-2"
  | "accent"
  | "brand-ink";
export type Swatches = Record<string, string>;

const VAR_ROLES: Array<[RegExp, Role]> = [
  [
    /(^|-)(on-(primary|accent|brand)|primary-foreground|accent-foreground|btn-text|button-text)($|-)/,
    "brand-ink",
  ],
  [
    /muted-foreground|text-(muted|dim|soft|secondary|2|light)|fg-(muted|dim)|(^|-)(muted|dim|subtle|faint)($|-)/,
    "ink-muted",
  ],
  [/border|line|stroke|divider|outline|rule|ring/, "line"],
  [
    /surface|card|panel|popover|elevated|bg-(alt|soft|2|3|card|panel|elev)|background-(alt|2)/,
    "surface",
  ],
  [/(^|-)(bg|background|canvas|page|paper|base|cream)($|-)/, "canvas"],
  [/(^|-)(text|fg|foreground|ink|body|heading|copy)($|-)/, "ink"],
  [/secondary|accent-2|brand-2|highlight/, "brand-2"],
  [/accent/, "accent"],
  [/primary|brand|gold|main|cta|theme/, "brand"],
];

export function roleOfVar(name: string): Role | null {
  const n = name.replace(/^--/, "").toLowerCase();
  return VAR_ROLES.find(([re]) => re.test(n))?.[1] ?? null;
}

const BG = /^(background|background-color|background-image|fill)$/;
const TEXT = /^(color|caret-color|-webkit-text-fill-color)$/;
const LINE =
  /^(border|border-(top|right|bottom|left|block|inline)|border-color|border-(top|right|bottom|left)-color|outline|outline-color|column-rule|stroke|text-decoration-color)$/;

/** The job a colour does, from the property it is used in and how it sits against the page. */
export function roleOf(prop: string, c: Rgba, page: Rgb): Role | null {
  const colourful = chroma(c.rgb) > 0.22 && lightness(c.rgb) > 0.12 && lightness(c.rgb) < 0.95;
  const gap = Math.abs(lightness(c.rgb) - lightness(page));
  if (TEXT.test(prop))
    return colourful ? "brand" : gap > 0.62 ? "ink" : gap > 0.22 ? "ink-muted" : "brand-ink";
  if (LINE.test(prop)) return colourful && c.a > 0.5 ? "brand" : "line";
  if (BG.test(prop)) {
    if (colourful) return "brand";
    // A dark button on a light page (and the reverse) is the app's strong fill.
    if (gap > 0.6 && c.a > 0.6) return "brand";
    if (c.a < 0.3) return "ink";
    return gap < 0.035 ? "canvas" : "surface";
  }
  return null;
}

function withAlpha(hex: string, a: number): string {
  if (a >= 0.995) return hex;
  const c = parseColour(hex)!;
  return `rgba(${c.rgb.join(", ")}, ${Number(a.toFixed(3))})`;
}

/** Second brand hues in one app map to the pack's second colour and accent, so they stay different. */
class Hues {
  private seen: number[] = [];
  role(rgb: Rgb): Role {
    const h = hue(rgb);
    let i = this.seen.findIndex((s) => Math.min(Math.abs(s - h), 360 - Math.abs(s - h)) < 38);
    if (i < 0) {
      this.seen.push(h);
      i = this.seen.length - 1;
    }
    return (["brand", "brand-2", "accent"] as Role[])[Math.min(i, 2)]!;
  }
}

function scoped(selector: string): string {
  return splitSelectors(selector)
    .map((sel) => {
      const s = sel.trim();
      if (/^(:root|html|:host)$/.test(s)) return "html:root";
      const pseudo = /(::[\w-]+(\([^)]*\))?)$/.exec(s)?.[1] ?? "";
      const head = pseudo ? s.slice(0, -pseudo.length) || "*" : s;
      const rooted = /^(:root|html)(?=[\s.[:#>])/.test(head)
        ? head.replace(/^(:root|html)/, "html:root")
        : `html:root ${head}`;
      return `${rooted}:where(:not(.ib-lib, .ib-lib *, .ib-lib-credits, .ib-lib-credits *))${pseudo}`;
    })
    .join(", ");
}

export function splitSelectors(sel: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of sel) {
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.filter((s) => s.trim());
}

/** Page background of the app: the body / html rule, else the first background variable. */
export function pageColour(decls: Array<{ selector: string; prop: string; value: string }>): Rgb {
  const vars = new Map<string, string>();
  for (const d of decls)
    if (d.prop.startsWith("--") && !vars.has(d.prop)) vars.set(d.prop, d.value);
  const resolve = (v: string, depth = 0): string =>
    depth > 4
      ? v
      : v.replace(/var\((--[\w-]+)[^)]*\)/g, (_, n: string) =>
          resolve(vars.get(n) ?? "", depth + 1),
        );
  let found: Rgb | null = null;
  for (const want of [/(^|,\s*)body\b/, /(^|,\s*)(html|:root)\b/]) {
    for (const d of decls) {
      if (!want.test(d.selector) || !/^background(-color|-image)?$/.test(d.prop)) continue;
      const all = [...resolve(d.value).matchAll(COLOUR_RE)]
        .map((m) => parseColour(m[0]))
        .filter((c): c is Rgba => !!c && c.a > 0.6);
      if (all.length) found = all[all.length - 1]!.rgb;
    }
    if (found) return found;
  }
  for (const [name, value] of vars) {
    if (roleOfVar(name) === "canvas") {
      const c = parseColour(value);
      if (c) return c.rgb;
    }
  }
  return [255, 255, 255];
}

export type RecolourInput = {
  css: string[];
  swatches: Swatches;
  brandInk: string;
  fonts: { sans: string; display: string };
  radius?: number;
};

/** The override sheet (`ib-library/theme.css`). `parse` is postcss.parse. */
export function recolourCss(
  parse: (css: string) => { nodes?: unknown[] },
  input: RecolourInput,
): string {
  const sheets = input.css.flatMap((css) => {
    try {
      return [parse(css) as { nodes?: Array<Rule | Decl> }];
    } catch {
      return [];
    }
  });
  const flat: Array<{ selector: string; prop: string; value: string }> = [];
  const gather = (nodes: Array<Rule | Decl> | undefined, selector: string) => {
    for (const n of nodes ?? []) {
      if (n.type === "decl")
        flat.push({ selector, prop: (n as Decl).prop.toLowerCase(), value: (n as Decl).value });
      else gather((n as Rule).nodes, (n as Rule).selector ?? selector);
    }
  };
  for (const s of sheets) gather(s.nodes, "");
  const page = pageColour(flat);
  const hues = new Hues();
  const pick = (role: Role): string =>
    role === "brand-ink"
      ? input.brandInk
      : (input.swatches[role] ?? input.swatches.brand ?? "#888888");
  const colourOf = (role: Role, c: Rgba): string => {
    const r = role === "brand" && chroma(c.rgb) > 0.22 ? hues.role(c.rgb) : role;
    return withAlpha(pick(r), c.a);
  };

  const decls = (rule: Rule): string[] => {
    const out: string[] = [];
    const own = (rule.nodes ?? []).filter((n): n is Decl => n.type === "decl");
    // Text on a brand-coloured fill must stay readable on the new brand colour.
    const onBrand = own.some((d) => {
      if (!/^background(-color|-image)?$/.test(d.prop.toLowerCase())) return false;
      const cs = [...d.value.matchAll(COLOUR_RE)]
        .map((m) => parseColour(m[0]))
        .filter((c): c is Rgba => !!c && c.a > 0.6);
      const viaVar = /var\((--[\w-]+)/.exec(d.value)?.[1];
      return (
        (cs.length > 0 && cs.every((c) => roleOf("background", c, page) === "brand")) ||
        (!cs.length && !!viaVar && ["brand", "accent", "brand-2"].includes(roleOfVar(viaVar) ?? ""))
      );
    });
    for (const d of own) {
      const prop = d.prop.toLowerCase();
      const imp = d.important ? " !important" : "";
      if (prop.startsWith("--")) {
        const c = parseColour(d.value);
        if (c) {
          const named = roleOfVar(prop) ?? roleOf("background", c, page);
          // "accent" is often an app's only brand colour: colourful values go by order, not by name.
          const role =
            named && ["brand", "brand-2", "accent"].includes(named) && chroma(c.rgb) > 0.22
              ? hues.role(c.rgb)
              : named;
          if (role)
            out.push(
              `${d.prop}: ${withAlpha(pick(role), role === "line" ? Math.max(c.a, 0.5) : c.a)}${imp}`,
            );
        } else if (/^[\d.]+(deg)?\s+[\d.]+%\s+[\d.]+%$/.test(d.value.trim())) {
          const role = roleOfVar(prop);
          if (role) out.push(`${d.prop}: ${hslTriplet(pick(role))}${imp}`);
        } else if (
          /font/.test(prop) &&
          /sans|serif|mono|,/.test(d.value) &&
          !/mono/i.test(prop + d.value)
        )
          out.push(
            `${d.prop}: ${/head|display|title|serif/.test(prop) ? input.fonts.display : input.fonts.sans}${imp}`,
          );
        continue;
      }
      if (prop === "font-family" || prop === "font") {
        if (/mono|courier|icon|awesome/i.test(d.value) || prop === "font") continue;
        out.push(
          `font-family: ${/h[1-3]\b|title|logo|brand|headline/.test(rule.selector ?? "") ? input.fonts.display : input.fonts.sans}${imp}`,
        );
        continue;
      }
      if (onBrand && TEXT.test(prop) && !/transparent/.test(d.value)) {
        out.push(`${d.prop}: ${input.brandInk}${imp}`);
        continue;
      }
      let changed = false;
      const value = d.value.replace(COLOUR_RE, (m) => {
        const c = parseColour(m);
        const role = c && roleOf(prop, c, page);
        if (!c || !role) return m;
        changed = true;
        return colourOf(role, c);
      });
      if (changed && !/url\(/.test(value)) out.push(`${d.prop}: ${value}${imp}`);
    }
    return out;
  };

  const emit = (nodes: Array<Rule | Decl> | undefined, pad: string): string => {
    let s = "";
    for (const n of nodes ?? []) {
      if (n.type === "rule") {
        const d = decls(n as Rule);
        if (d.length)
          s += `${pad}${scoped((n as Rule).selector ?? "")} {\n${d.map((x) => `${pad}  ${x};`).join("\n")}\n${pad}}\n`;
      } else if (
        n.type === "atrule" &&
        /^(media|supports|layer|container)$/.test((n as Rule).name ?? "") &&
        (n as Rule).nodes
      ) {
        const inner = emit((n as Rule).nodes, `${pad}  `);
        // A layer would lose to the app's own unlayered rules: emit its content directly.
        if (inner)
          s +=
            (n as Rule).name === "layer"
              ? inner
              : `${pad}@${(n as Rule).name} ${(n as Rule).params} {\n${inner}${pad}}\n`;
      }
    }
    return s;
  };

  const sw = input.swatches;
  const not = ":where(:not(.ib-lib, .ib-lib *))";
  const base = `html:root { color-scheme: ${lightness(parseColour(sw.canvas!)!.rgb) < 0.45 ? "dark" : "light"}; --ib-canvas: ${sw.canvas}; --ib-surface: ${sw.surface}; --ib-ink: ${sw.ink}; --ib-brand: ${sw.brand}; --ib-accent: ${sw.accent}; }
html:root body { background-color: ${sw.canvas}; color: ${sw.ink}; font-family: ${input.fonts.sans}; }
html:root :is(h1, h2, h3)${not} { font-family: ${input.fonts.display}; }
html:root ::selection { background: ${sw.brand}; color: ${input.brandInk}; }
`;
  return base + sheets.map((s) => emit(s.nodes, "")).join("");
}

function hslTriplet(hex: string): string {
  const { rgb } = parseColour(hex)!;
  const max = Math.max(...rgb) / 255;
  const min = Math.min(...rgb) / 255;
  const l = (max + min) / 2;
  const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  return `${Math.round(hue(rgb))} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

/** Colours the app really uses, strongest first (for "Match my brand"). */
export function brandColours(css: string[]): string[] {
  const score = new Map<string, number>();
  for (const sheet of css) {
    for (const m of sheet.matchAll(/([\w-]+)\s*:\s*([^;{}]+)/g)) {
      const prop = m[1]!.toLowerCase();
      for (const c of m[2]!.matchAll(COLOUR_RE)) {
        const col = parseColour(c[0]);
        if (!col || col.a < 0.6 || chroma(col.rgb) < 0.25) continue;
        const hex = toHex(col.rgb);
        const named = prop.startsWith("--") && ["brand", "accent"].includes(roleOfVar(prop) ?? "");
        score.set(
          hex,
          (score.get(hex) ?? 0) +
            (named ? 8 : prop.startsWith("background") ? 3 : 1) * (0.5 + chroma(col.rgb)),
        );
      }
    }
  }
  return [...score]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([h]) => h);
}
