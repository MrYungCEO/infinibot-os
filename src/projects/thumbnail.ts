/**
 * Project thumbnails — shared by the gateway (kanban.projects.thumbnail RPC,
 * kanban store meta) and the control UI (project cards, project header,
 * workspace switcher, project pickers). Pure: no Node or DOM APIs, so the UI
 * imports it directly (ui/src/ui/projects/project-thumb.ts).
 *
 * Every project gets a thumbnail:
 *   1. an explicit `thumbnail` (upload / link / live-URL screenshot), else
 *   2. the project's cover (covers.* store) or legacy Notion `coverUrl`, else
 *   3. a generated brand cover: obsidian + gold, the project name and a
 *      Lucide icon (same path data as ui/src/ui/icons.ts) — never blank,
 *      never an emoji.
 */

export type ProjectThumbnailSource = "upload" | "link" | "screenshot" | "generated" | "cover";

export interface ProjectThumbInput {
  id?: string;
  name?: string;
  status?: string;
  type?: string[];
  description?: string;
  customIcon?: string;
  thumbnail?: string | null;
  thumbnailSource?: string | null;
  coverUrl?: string | null;
}

/**
 * Inner SVG markup of the Lucide icons used for generated covers. Copied from
 * ui/src/ui/icons.ts (24×24 viewBox, stroke = currentColor) so the gateway can
 * render the same art without Lit.
 */
export const PROJECT_COVER_ICONS: Record<string, string> = {
  layers:
    '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 12.5-8.97 4.39a2 2 0 0 1-1.73.12L2 14"/><path d="m22 17.5-8.97 4.39a2 2 0 0 1-1.73.12L2 19"/>',
  bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
  brain:
    '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/>',
  mic: '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="23"/><line x1="8" x2="16" y1="23" y2="23"/>',
  dollarSign:
    '<line x1="12" x2="12" y1="2" y2="22"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
  filmStrip:
    '<rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="2" y1="7" x2="7" y2="7"/><line x1="2" y1="17" x2="7" y2="17"/><line x1="17" y1="17" x2="22" y2="17"/><line x1="17" y1="7" x2="22" y2="7"/>',
  globe:
    '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  smartphone: '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  chart: '<path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/>',
  penTool:
    '<path d="m12 19 7-7 3 3-7 7-3-3z"/><path d="m18 13-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><path d="m2 2 7.586 7.586"/><circle cx="11" cy="11" r="2"/>',
  penLine:
    '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>',
  users:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  briefcase:
    '<rect width="20" height="14" x="2" y="7" rx="2" ry="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  rocket:
    '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>',
  book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
  image:
    '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  flame:
    '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.5-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  sparkles:
    '<path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/>',
};

const ICON_RULES: Array<[RegExp, string]> = [
  [/\b(robo|robot|droid|hardware)/i, "bot"],
  [/(voice|audio|podcast|caal|call)/i, "mic"],
  [/(\bagents?\b|llm|brain|intelligence|\bai\b)/i, "brain"],
  [/(trade|trading|chart|signal|market|forex|indicator)/i, "chart"],
  [/(money|finance|income|invoice|pay|revenue)/i, "dollarSign"],
  [/(video|film|reel|media|youtube|stream)/i, "filmStrip"],
  [/(mobile|ios|android|\bapp\b)/i, "smartphone"],
  [/(web|site|landing|seo|domain)/i, "globe"],
  [/(design|brand|logo|ui\b|ux\b)/i, "penTool"],
  [/(content|blog|copy|post|newsletter|writing)/i, "penLine"],
  [/(client|crm|lead|community|team)/i, "users"],
  [/(course|lesson|learn|academy|ebook|book)/i, "book"],
  [/(launch|growth|startup|scale)/i, "rocket"],
  [/(photo|image|gallery|art)/i, "image"],
  [/(code|dev|cli|api|backend|gateway|server)/i, "terminal"],
  [/(business|agency|company|os\b)/i, "briefcase"],
];

/** Icons for projects whose name says nothing about them — varied by id so covers don't repeat. */
const FALLBACK_ICONS = [
  "layers",
  "rocket",
  "sparkles",
  "briefcase",
  "terminal",
  "globe",
  "penTool",
  "image",
  "book",
  "flame",
];

/** Lucide icon key for a project's generated cover (explicit `icon:<key>` wins when known). */
export function pickProjectIcon(
  p: Pick<ProjectThumbInput, "name" | "type" | "description" | "customIcon"> & { id?: string },
): string {
  const custom =
    typeof p.customIcon === "string" && p.customIcon.startsWith("icon:")
      ? p.customIcon.slice(5)
      : "";
  if (custom && PROJECT_COVER_ICONS[custom]) return custom;
  const name = p.name ?? "";
  for (const [re, key] of ICON_RULES) if (re.test(name)) return key;
  // Generic types ("AI Projects") say little; only specific ones count.
  const types = (p.type ?? []).filter((t) => !/^ai projects?$/i.test(t)).join(" ");
  for (const [re, key] of ICON_RULES) if (types && re.test(types)) return key;
  const desc = (p.description ?? "").slice(0, 160);
  // Descriptions mention "AI"/"agents" constantly — too generic for the brain glyph.
  for (const [re, key] of ICON_RULES) if (key !== "brain" && re.test(desc)) return key;
  return FALLBACK_ICONS[thumbHash(p.id || name || "x") % FALLBACK_ICONS.length]!;
}

/** Stable 32-bit FNV-1a hash so a project's cover never shifts between renders. */
export function thumbHash(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function escapeXml(s: string): string {
  return s.replace(
    /[<>&"']/g,
    (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!,
  );
}

/** Split a name into ≤2 lines of ≤maxChars, ellipsising the overflow. */
export function wrapThumbTitle(name: string, maxChars = 20): string[] {
  // First line only, and never an emoji / pictograph on a cover.
  const clean = (name.split(/\r?\n/)[0] ?? "")
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]/gu, "")
    .trim();
  const words = clean.replace(/\s+/g, " ").split(" ").filter(Boolean);
  if (!words.length) return ["Untitled project"];
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= maxChars || !cur) {
      cur = next;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  const out = lines
    .slice(0, 2)
    .map((l) => (l.length > maxChars ? `${l.slice(0, maxChars - 1)}…` : l));
  if (lines.length > 2) out[1] = `${out[1]!.replace(/…$/, "").slice(0, maxChars - 1)}…`;
  return out;
}

export interface ProjectCoverOptions {
  /** Variant counter — "Regenerate" bumps it for a fresh composition. */
  variant?: number;
  /** Print the project name on the cover (default true). Cards that show the title below pass false. */
  title?: boolean;
  width?: number;
  height?: number;
}

/**
 * The generated brand cover (16:9 SVG): obsidian ground, warm gold light
 * seeded from the project id, a hairline gold frame, an icon tile, the
 * project name, and a large faint watermark of the icon.
 */
export function buildProjectCoverSvg(p: ProjectThumbInput, opts: ProjectCoverOptions = {}): string {
  const W = opts.width ?? 1280;
  const H = opts.height ?? 720;
  const variant = Math.max(0, Math.floor(opts.variant ?? 0));
  const seed = `${p.id || p.name || "project"}#${variant}`;
  const h = thumbHash(seed);
  const iconKey = pickProjectIcon(p);
  const icon = PROJECT_COVER_ICONS[iconKey] ?? PROJECT_COVER_ICONS.layers!;
  const title = wrapThumbTitle(p.name || "Untitled project", 22);
  const showTitle = opts.title !== false;
  const glowX = 58 + (h % 34); // % across
  const glowY = -8 + ((h >>> 5) % 30);
  const angle = 115 + ((h >>> 9) % 40);
  // Gold family only, but from bronze (30) through champagne (52) so covers read distinct.
  const hue = 30 + ((h >>> 13) % 23);
  const lineGap = 36 + ((h >>> 17) % 14);
  const titleSize = 84;
  const titleY = H - 142 - (title.length - 1) * (titleSize * 1.06);
  const id = `p${h.toString(36)}`;
  const gold = `hsl(${hue} 72% 62%)`;
  // Four compositions so a grid of generated covers never looks samey.
  const style = (h >>> 21) % 4;
  let decorDefs = "";
  let decor = "";
  if (style === 0) {
    decorDefs = `<pattern id="${id}weave" width="${lineGap}" height="${lineGap}" patternUnits="userSpaceOnUse" patternTransform="rotate(${angle})"><line x1="0" y1="0" x2="0" y2="${lineGap}" stroke="${gold}" stroke-opacity=".08" stroke-width="1"/></pattern>`;
    decor = `<rect width="${W}" height="${H}" fill="url(#${id}weave)"/>`;
  } else if (style === 1) {
    decorDefs = `<pattern id="${id}dots" width="${lineGap}" height="${lineGap}" patternUnits="userSpaceOnUse"><circle cx="${lineGap / 2}" cy="${lineGap / 2}" r="1.6" fill="${gold}" fill-opacity=".16"/></pattern>`;
    decor = `<rect width="${W}" height="${H}" fill="url(#${id}dots)"/>`;
  } else if (style === 2) {
    const cx = W - 120 - (h % 200);
    const cy = -60 + ((h >>> 4) % 140);
    decor = Array.from(
      { length: 9 },
      (_, i) =>
        `<circle cx="${cx}" cy="${cy}" r="${120 + i * 74}" fill="none" stroke="${gold}" stroke-opacity="${(0.16 - i * 0.014).toFixed(3)}" stroke-width="1.4"/>`,
    ).join("");
  } else {
    decor = Array.from({ length: 7 }, (_, i) => {
      const y = 120 + i * 92 + ((h >>> (i % 8)) % 30);
      return `<path d="M0 ${y} C ${W * 0.3} ${y - 60 - i * 6}, ${W * 0.6} ${y + 70}, ${W} ${y - 20}" fill="none" stroke="${gold}" stroke-opacity="${(0.15 - i * 0.015).toFixed(3)}" stroke-width="1.4"/>`;
    }).join("");
  }
  const goldDeep = `hsl(${hue - 4} 64% 38%)`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeXml(p.name || "Project")} cover">
<defs>
<linearGradient id="${id}bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#14110b"/><stop offset=".55" stop-color="#0a0a0c"/><stop offset="1" stop-color="#100e0b"/></linearGradient>
<radialGradient id="${id}glow" cx="${glowX}%" cy="${glowY}%" r="75%"><stop offset="0" stop-color="${gold}" stop-opacity="${(0.42 + ((h >>> 3) % 30) / 100).toFixed(2)}"/><stop offset=".42" stop-color="${goldDeep}" stop-opacity=".16"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
<filter id="${id}grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="${h % 97}"/><feColorMatrix values="0 0 0 0 .95  0 0 0 0 .82  0 0 0 0 .5  0 0 0 .07 0"/></filter>
<radialGradient id="${id}orb" cx="${100 - glowX}%" cy="${80 + ((h >>> 11) % 30)}%" r="${40 + ((h >>> 15) % 25)}%"><stop offset="0" stop-color="hsl(${hue + (((h >>> 7) % 3) - 1) * 14} 70% ${44 + ((h >>> 9) % 14)}%)" stop-opacity=".3"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
<radialGradient id="${id}low" cx="8%" cy="112%" r="60%"><stop offset="0" stop-color="${goldDeep}" stop-opacity=".30"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
<linearGradient id="${id}gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f6e2b0"/><stop offset=".5" stop-color="${gold}"/><stop offset="1" stop-color="${goldDeep}"/></linearGradient>
<linearGradient id="${id}text" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fbf3df"/><stop offset="1" stop-color="#e2c888"/></linearGradient>
${decorDefs}
</defs>
<rect width="${W}" height="${H}" fill="url(#${id}bg)"/>
${decor}
<rect width="${W}" height="${H}" fill="url(#${id}glow)"/>
<rect width="${W}" height="${H}" fill="url(#${id}low)"/>
<rect width="${W}" height="${H}" fill="url(#${id}orb)"/>
<rect width="${W}" height="${H}" filter="url(#${id}grain)"/>
<g transform="translate(${W - 440} 70) scale(16.5)" fill="none" stroke="url(#${id}gold)" stroke-opacity=".19" stroke-width=".9" stroke-linecap="round" stroke-linejoin="round">${icon}</g>
<rect x="28" y="28" width="${W - 56}" height="${H - 56}" rx="26" fill="none" stroke="${gold}" stroke-opacity=".28" stroke-width="2"/>
<g transform="${showTitle ? "translate(84 92)" : `translate(${W / 2 - 84} ${H / 2 - 84}) scale(1.5)`}">
<rect width="112" height="112" rx="28" fill="#0c0b09" fill-opacity=".72" stroke="url(#${id}gold)" stroke-width="2.5"/>
<g transform="translate(26 26) scale(2.5)" fill="none" stroke="url(#${id}gold)" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${icon}</g>
</g>
${
  showTitle
    ? title
        .map(
          (line, i) =>
            `<text x="84" y="${Math.round(titleY + i * titleSize * 1.06)}" font-family="Inter, 'SF Pro Display', 'Segoe UI', system-ui, sans-serif" font-size="${titleSize}" font-weight="700" letter-spacing="-2" fill="url(#${id}text)">${escapeXml(line)}</text>`,
        )
        .join("\n")
    : ""
}
${showTitle ? `<rect x="84" y="${H - 96}" width="${180 + (h % 160)}" height="4" rx="2" fill="url(#${id}gold)" fill-opacity=".85"/>` : ""}
</svg>`;
}

/** The generated cover as a `data:image/svg+xml` URI (drop-in for <img src>). */
export function projectCoverDataUrl(p: ProjectThumbInput, opts: ProjectCoverOptions = {}): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(buildProjectCoverSvg(p, opts))}`;
}

/**
 * Validate a stored thumbnail value. Accepts http(s) URLs, protocol-relative
 * URLs, `data:image/…` URIs and files-root-relative paths (no traversal).
 * Returns null for anything else so a bad value never reaches an <img>.
 */
export function normalizeProjectThumbnail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v) return null;
  if (/^https?:\/\//i.test(v) || v.startsWith("//")) return v;
  if (/^data:image\/[a-z0-9.+-]+[;,]/i.test(v)) return v;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return null; // javascript:, file:, …
  if (v.split(/[\\/]/).some((seg) => seg === "..")) return null;
  return v.replace(/^\/+/, "");
}

export interface ResolvedProjectThumb {
  /** Image src (URL / data URI) or a files-root path when `isPath`. */
  src: string;
  source: ProjectThumbnailSource;
  /** True when `src` is a files-root path that must be fetched via files.download. */
  isPath: boolean;
}

/**
 * Which thumbnail a project shows. Precedence: explicit `thumbnail` → covers
 * store cover (`cover`) → legacy `coverUrl` → generated brand cover. Always
 * returns something, so no card is ever blank.
 */
export function resolveProjectThumbnail(
  p: ProjectThumbInput,
  cover?: { source?: string; url?: string; path?: string } | null,
  opts: ProjectCoverOptions = {},
): ResolvedProjectThumb {
  const explicit = normalizeProjectThumbnail(p.thumbnail);
  if (explicit) {
    const src = (p.thumbnailSource as ProjectThumbnailSource) || "link";
    return { src: explicit, source: src, isPath: !/^(https?:|data:|\/\/)/i.test(explicit) };
  }
  if (cover) {
    if (cover.source === "upload" && cover.path)
      return { src: cover.path, source: "cover", isPath: true };
    const url = normalizeProjectThumbnail(cover.url);
    if (url) return { src: url, source: "cover", isPath: !/^(https?:|data:|\/\/)/i.test(url) };
  }
  const legacy = normalizeProjectThumbnail(p.coverUrl);
  if (legacy && /^(https?:|data:|\/\/)/i.test(legacy))
    return { src: legacy, source: "cover", isPath: false };
  return { src: projectCoverDataUrl(p, opts), source: "generated", isPath: false };
}

/** Best URL to screenshot for a project's live thumbnail (product URL, then a dev server). */
export function pickProjectPreviewUrl(p: {
  productUrl?: string | null;
  devUrl?: string | null;
}): string | null {
  for (const raw of [p.productUrl, p.devUrl]) {
    const v = typeof raw === "string" ? raw.trim() : "";
    if (/^https?:\/\//i.test(v)) return v;
  }
  return null;
}
