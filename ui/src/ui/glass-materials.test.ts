import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  AA,
  GLASS_MATERIALS,
  TEXT_TIERS,
  contrastRatio,
  photoExtremes,
  requiredScrim,
  scrimmed,
  secondaryTextContrast,
  surfaceColor,
  tierAlpha,
  type GlassTheme,
  type GlassTier,
} from "./glass-materials";

const here = path.dirname(fileURLToPath(import.meta.url));
const tokensCss = fs.readFileSync(path.resolve(here, "../styles/glass/tokens.css"), "utf8");

/** The `:root { … }` block, or the `:root[data-theme="light"] { … }` block. */
function block(selector: string): string {
  const start = tokensCss.indexOf(`${selector} {`);
  expect(start, `${selector} block`).toBeGreaterThanOrEqual(0);
  return tokensCss.slice(start, tokensCss.indexOf("\n}", start));
}

describe("contrast maths", () => {
  it("matches known WCAG ratios", () => {
    expect(contrastRatio([1, 1, 1], [0, 0, 0])).toBeCloseTo(21, 5);
    expect(contrastRatio([1, 1, 1], [1, 1, 1])).toBeCloseTo(1, 5);
    // #767676 on white is the classic 4.54:1.
    const g = 0x76 / 255;
    expect(contrastRatio([g, g, g], [1, 1, 1])).toBeCloseTo(4.54, 1);
  });
});

describe("tier tokens stay in sync with glass-materials.ts", () => {
  const cases: Array<[GlassTheme, string]> = [
    ["dark", ":root"],
    ['light', ':root[data-theme="light"]'],
  ];
  for (const [theme, sel] of cases) {
    for (const tier of ["chrome", "regular", "thick"] as GlassTier[]) {
      it(`${theme} ${tier}`, () => {
        const spec = GLASS_MATERIALS[theme].tiers[tier];
        const re = new RegExp(
          `--glass-${tier}-fill: rgb\\((\\d+) (\\d+) (\\d+) / calc\\(([\\d.]+) - ([\\d.]+) \\* var\\(--glass-clarity\\)\\)\\);`,
        );
        const m = re.exec(block(sel));
        expect(m, `--glass-${tier}-fill in ${sel}`).not.toBeNull();
        expect(m!.slice(1, 4).map(Number)).toEqual(spec.rgb);
        expect(Number(m![4])).toBeCloseTo(spec.alphaMax, 5);
        expect(Number(m![5])).toBeCloseTo(spec.alphaMax - spec.alphaMin, 5);
        const blur = new RegExp(
          `--glass-${tier}-blur: blur\\((\\d+)px\\) saturate\\((\\d+)%\\) brightness\\(([\\d.]+)\\);`,
        ).exec(block(sel));
        expect(blur, `--glass-${tier}-blur in ${sel}`).not.toBeNull();
        expect(Number(blur![1])).toBe(spec.blur);
        expect(Number(blur![2]) / 100).toBeCloseTo(spec.saturate, 5);
        expect(Number(blur![3])).toBeCloseTo(spec.brightness, 5);
      });
    }
  }

  it("secondary-text alpha matches --glass-fg-2", () => {
    expect(block(":root")).toContain(`--glass-fg-2: rgba(255, 255, 255, ${GLASS_MATERIALS.dark.fg2Alpha});`);
  });

  it("reduced transparency forces solid surfaces in every theme", () => {
    const rt = tokensCss.slice(tokensCss.indexOf("@media (prefers-reduced-transparency: reduce)"));
    const body = rt.slice(0, rt.indexOf("\n}\n"));
    expect(body).toContain(":root[data-theme]");
    for (const t of ["chrome", "regular", "thick"]) {
      expect(body).toContain(`--glass-${t}-fill: var(--glass-solid);`);
      expect(body).toContain(`--glass-${t}-blur: none;`);
    }
  });

  it("has an opaque fallback when backdrop-filter is unsupported", () => {
    expect(tokensCss).toMatch(/@supports not \(\(backdrop-filter: blur\(1px\)\)/);
  });
});

describe("WCAG AA on every material over light and dark photos", () => {
  const clarities = [0, 0.25, 0.5, 0.6, 0.75, 1];
  const photos = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1];

  for (const theme of ["dark", "light"] as GlassTheme[]) {
    it(`${theme}: any photo, any clarity, any dim → secondary text ≥ 4.5:1 after the auto scrim`, () => {
      for (const c of clarities) {
        for (const photo of photos) {
          for (const dim of [0, 0.25, 0.5, 0.8]) {
            // The controller measures the photo's worst region for the theme.
            const s = requiredScrim(theme, photo, c, dim);
            expect(s).toBeGreaterThanOrEqual(dim - 1e-9);
            for (const tier of [...TEXT_TIERS, "thick"] as GlassTier[]) {
              const ratio = secondaryTextContrast(theme, tier, c, scrimmed(theme, photo, s));
              expect(ratio, `${theme} ${tier} clarity ${c} photo ${photo} dim ${dim}`).toBeGreaterThanOrEqual(AA);
            }
          }
        }
      }
    });
  }

  it("does not dim a dark photo needlessly (dark theme)", () => {
    expect(requiredScrim("dark", 0.2, 0.6, 0.1)).toBeCloseTo(0.1, 5);
  });

  it("a pure white photo at default clarity gets a moderate, not opaque, scrim", () => {
    const s = requiredScrim("dark", 1, 0.6, 0);
    expect(s).toBeGreaterThan(0.2);
    expect(s).toBeLessThan(0.5);
  });

  it("dark chrome is clear frosted glass, not smoked: light-grey tint, lighter than a dark photo", () => {
    const spec = GLASS_MATERIALS.dark.tiers.chrome;
    expect(Math.min(...spec.rgb)).toBeGreaterThanOrEqual(128);
    expect(tierAlpha(spec, 0.6)).toBeLessThanOrEqual(0.2);
    expect(surfaceColor("dark", "chrome", 0.6, 0.1)[0]).toBeGreaterThan(0.1);
    // A typical bright photo (98th pct 0.85) needs no more than the default 25% dim.
    expect(requiredScrim("dark", 0.85, 0.6, 0.25)).toBeCloseTo(0.25, 2);
  });

  it("the thick tier alone is AA over a white photo with no scrim", () => {
    expect(secondaryTextContrast("dark", "thick", 1, 1)).toBeGreaterThanOrEqual(AA);
  });
});

describe("photoExtremes", () => {
  it("reads percentiles from RGBA samples", () => {
    const px: number[] = [];
    for (let i = 0; i < 100; i++) px.push(i * 2, i * 2, i * 2, 255);
    const s = photoExtremes(px);
    expect(s.bright).toBeCloseTo(196 / 255, 2);
    expect(s.dark).toBeCloseTo(4 / 255, 2);
    expect(s.mean).toBeGreaterThan(0.3);
  });
  it("is conservative on an empty sample", () => {
    expect(photoExtremes([])).toEqual({ bright: 1, dark: 0, mean: 0.5 });
  });
});
