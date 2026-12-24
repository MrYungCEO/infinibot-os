/** Style packs as the panel shows them, and "Match my brand". */
import path from "node:path";

import { forgeRoot } from "../forge/ui-forge.js";
import {
  brandColours,
  chroma,
  hue,
  lightness,
  parseColour,
  toHex,
  type Rgb,
  type Swatches,
} from "./recolour.js";
import { read } from "./project.js";
import { libraryGet } from "./service.js";
import type { StylePack } from "./types.js";

const KEYS = ["canvas", "surface", "ink", "ink-muted", "line", "brand", "brand-2", "accent"];

/** The four built-in themes come without colours from the API: read them from the kit's own CSS. */
export function builtinSwatches(
  css: string,
  id: string,
): { swatches: Swatches; fonts: Record<string, string> } | null {
  const at = css.indexOf(`[data-theme='${id}'] {`);
  if (at < 0) return null;
  const block = css.slice(at, css.indexOf("}", at));
  const swatches: Swatches = {};
  for (const k of KEYS) {
    const v = new RegExp(`--c-${k}:\\s*(\\d+) (\\d+) (\\d+)`).exec(block);
    if (v) swatches[k] = toHex([Number(v[1]), Number(v[2]), Number(v[3])]);
  }
  const font = (k: string) => new RegExp(`--font-${k}:\\s*'([^']+)'`).exec(block)?.[1] ?? "Inter";
  return { swatches, fonts: { sans: font("sans"), display: font("display") } };
}

export async function listPacks(): Promise<StylePack[]> {
  const { packs } = await libraryGet<{ packs: StylePack[] }>("/v1/packs");
  let css = "";
  return packs.map((p) => {
    if (p.swatches) return p;
    css ||= read(path.join(forgeRoot(), "kit", "template", "src", "kit", "theme.css"));
    const b = builtinSwatches(css, p.id);
    return b ? { ...p, fonts: b.fonts, swatches: { [p.defaultMode ?? "light"]: b.swatches } } : p;
  });
}

export async function findPack(id: string): Promise<StylePack> {
  const pack = (await listPacks()).find((k) => k.id === id);
  if (!pack) throw new Error("This style is not in the library any more.");
  return pack;
}

function contrast(a: Rgb, b: Rgb): number {
  const lum = (c: Rgb) => {
    const [r, g, bl] = c.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The brand colour, moved only as far as needed to stay readable on the style's page colour. */
export function fitBrand(brand: string, canvas: string): string {
  const bg = parseColour(canvas)!.rgb;
  const to = lightness(bg) < 0.5 ? 255 : 0;
  const base = parseColour(brand)!.rgb;
  for (let t = 0; t <= 0.8; t += 0.08) {
    const c = base.map((v) => Math.round(v + (to - v) * t)) as Rgb;
    if (contrast(c, bg) >= 3.2) return toHex(c);
  }
  return toHex(base);
}

export type BrandMatch = { id: string; mode: "light" | "dark"; reason: string; brand: string };

function hueGap(a: Rgb, b: Rgb): number {
  const d = Math.abs(hue(a) - hue(b));
  return Math.min(d, 360 - d);
}

/** Packs ordered by how close their brand colours are to yours. */
export function rankPacks(
  packs: StylePack[],
  colours: string[],
  prefer: "light" | "dark" | null,
): BrandMatch[] {
  const mine = colours.map((c) => parseColour(c)?.rgb).filter((c): c is Rgb => !!c);
  const main = mine.find((c) => chroma(c) > 0.2) ?? mine[0];
  if (!main) return [];
  return packs
    .flatMap((p) =>
      (["light", "dark"] as const).flatMap((mode) => {
        const s = p.swatches?.[mode];
        if (!s?.brand || !s.canvas) return [];
        const own = [s.brand, s["brand-2"], s.accent]
          .filter(Boolean)
          .map((c) => parseColour(c!)!.rgb);
        const gaps = own.map((c) => hueGap(main, c) + (chroma(c) < 0.12 ? 60 : 0));
        const best = Math.min(gaps[0]!, (gaps[1] ?? 180) + 14, (gaps[2] ?? 180) + 20);
        const score =
          best + (prefer && mode !== prefer ? 55 : 0) + (mode === p.defaultMode ? 0 : 6);
        const reason =
          best < 22
            ? "Very close to your colour"
            : best < 55
              ? "Suits your colour"
              : "Quiet base that lets your colour lead";
        return [{ id: p.id, mode, reason, brand: fitBrand(toHex(main), s.canvas), score }];
      }),
    )
    .sort((a, b) => a.score - b.score)
    .filter((m, i, all) => all.findIndex((x) => x.id === m.id) === i)
    .map(({ score: _score, ...m }) => m);
}

export { brandColours };
