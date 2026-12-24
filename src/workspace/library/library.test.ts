import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./builder.js", () => ({
  runLibraryBuild: vi.fn(async () => ({ ok: true, bytes: 1, cssBytes: 1, ms: 1 })),
}));

import { applyChange, neutralMode, rebuild, undoLast } from "./apply.js";
import { scopeSelector } from "./build-worker.js";
import { runLibraryBuild } from "./builder.js";
import { cleanProps } from "./components.js";
import { imageEdits, scanImages, toQuery } from "./images.js";
import { comfyGraph, searchMedia, titleMatch } from "./media.js";
import { builtinSwatches, fitBrand, rankPacks } from "./packs.js";
import {
  inside,
  injectEntry,
  readManifest,
  resolveLibraryProject,
  stripEntry,
  type LibraryProject,
} from "./project.js";
import { brandColours, parseColour, recolourCss, roleOfVar } from "./recolour.js";
import { isPreviewPath } from "./service.js";

const postcss = createRequire(import.meta.url)("postcss") as {
  parse: (c: string) => { nodes?: unknown[] };
};
let dir: string;
let p: LibraryProject;
const PAGE = `<!doctype html><html><head><title>Cafe</title><link rel="stylesheet" href="a.css"></head><body><h1>Cafe</h1><img src="" alt="Coffee bar"><img src="gone.jpg" alt=""><h3>Fresh bread</h3><img src="gone.jpg" alt=""><h3>Iced tea</h3><img src="ok.png" alt="ok"></body></html>`;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-lib-"));
  vi.stubEnv("INFINIBOT_STATE_DIR", path.join(dir, "state"));
  const app = path.join(dir, "app");
  fs.mkdirSync(path.join(app, "sub"), { recursive: true });
  fs.writeFileSync(path.join(app, "index.html"), PAGE);
  fs.writeFileSync(path.join(app, "sub", "b.html"), "<html><head></head><body></body></html>");
  fs.writeFileSync(path.join(app, "ok.png"), "x");
  fs.writeFileSync(path.join(app, "a.css"), "body{background:#101418}");
  const r = resolveLibraryProject("d1", app, "static");
  if (!r.ok) throw new Error(r.reason);
  p = r.project;
  vi.mocked(runLibraryBuild).mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});
const index = () => fs.readFileSync(path.join(p.app, "index.html"), "utf8");
const item = (id: string) => ({
  id,
  kind: "component" as const,
  name: id,
  page: "/",
  anchor: { mode: "end" as const },
  file: `sections/${id}.tsx`,
});
const add = (id: string) =>
  applyChange(p, {
    label: `Added ${id}`,
    files: { [`sections/${id}.tsx`]: `// ${id}` },
    update: (m) => void m.items.push(item(id)),
  });

describe("library changes", () => {
  it("adds to every page, then undo removes every trace", async () => {
    await add("hero");
    expect(index()).toContain('data-ib-page="/" src="ib-library/library.js');
    expect(fs.readFileSync(path.join(p.app, "sub/b.html"), "utf8")).toContain(
      'data-ib-page="/sub/b.html" src="/ib-library/library.js',
    );
    await undoLast(p);
    expect(index()).toBe(PAGE);
    expect(fs.existsSync(p.src)).toBe(false);
  });
  it("loads once however often it changes, and undo goes back one step", async () => {
    await add("a");
    await add("b");
    expect(index().match(/<script defer data-ib-library/g)).toHaveLength(1);
    expect((await undoLast(p)).label).toBe("Added b");
    expect(readManifest(p).items.map((i) => i.id)).toEqual(["a"]);
    expect(fs.existsSync(path.join(p.src, "src/sections/b.tsx"))).toBe(false);
    expect(fs.existsSync(path.join(p.src, "src/sections/a.tsx"))).toBe(true);
  });
  it("leaves the app untouched when the build fails", async () => {
    vi.mocked(runLibraryBuild).mockRejectedValueOnce(new Error("nope"));
    await expect(add("bad")).rejects.toThrow("nope");
    expect(index()).toBe(PAGE);
    expect(fs.existsSync(p.src)).toBe(false);
  });
  it("undo keeps edits the user made to the page since", async () => {
    await add("a");
    fs.writeFileSync(
      path.join(p.app, "index.html"),
      index().replace("<h1>Cafe</h1>", "<h1>New name</h1>"),
    );
    await undoLast(p);
    expect(index()).toBe(PAGE.replace("<h1>Cafe</h1>", "<h1>New name</h1>"));
  });
  it("rebuild keeps hand-edited section sources", async () => {
    await add("a");
    fs.writeFileSync(path.join(p.src, "src/sections/a.tsx"), "// mine");
    await rebuild(p);
    expect(fs.readFileSync(path.join(p.src, "src/sections/a.tsx"), "utf8")).toBe("// mine");
  });
  it("only recolours the app when a style is chosen", async () => {
    await add("a");
    expect(vi.mocked(runLibraryBuild).mock.lastCall![0]).toMatchObject({ theme: { mode: "dark" } });
    expect(vi.mocked(runLibraryBuild).mock.lastCall![0].recolour).toBeUndefined();
    await applyChange(p, {
      label: "t",
      update: (m) => void (m.theme = { id: "x", name: "X", mode: "light" }),
    });
    expect(vi.mocked(runLibraryBuild).mock.lastCall![0].recolour?.css.join()).toContain("#101418");
    expect(index()).toContain("ib-library/theme.css");
  });
  it("refuses paths outside the app", () => {
    expect(() => inside(p.app, "../../etc/passwd")).toThrow();
    expect(isPreviewPath("/v1/previews/media/../../x.png")).toBe(false);
    expect(isPreviewPath("/v1/previews/components/kit/faq/thumb.webp")).toBe(true);
  });
});

describe("entry files", () => {
  it("adds and removes the block in a Next.js layout", () => {
    const next = { ...p, mode: "next" as const, base: "/ib-library/" };
    const src = "export default () => (<html><body>{children}</body></html>);";
    const out = injectEntry(next, "layout.tsx", src, { theme: true, stamp: "1" });
    expect(out).toContain('<link rel="stylesheet" href="/ib-library/theme.css?v=1" />');
    expect(stripEntry(out).replace(/\s+/g, "")).toBe(src.replace(/\s+/g, ""));
  });
  it("says why when a stack is not supported", () => {
    expect(resolveLibraryProject("d", p.app, "django")).toMatchObject({ ok: false });
  });
});

describe("images", () => {
  it("finds missing images and what they should show", () => {
    const found = scanImages(p);
    expect(found.map((i) => [i.missing, i.query])).toEqual([
      ["empty", "coffee bar"],
      ["not-found", "fresh bread"],
      ["not-found", "iced tea"],
      [null, "ok"],
    ]);
  });
  it("fills two identical tags separately and undoes both", async () => {
    const miss = scanImages(p).filter((i) => i.missing);
    const edits = imageEdits(
      p,
      miss.map((i, n) => ({ id: i.id, media: `p${n}.webp`, alt: "new alt" })),
    );
    await applyChange(p, {
      label: "fill",
      edits,
      update: (m) =>
        void m.credits.push({
          file: "p0.webp",
          title: null,
          creator: "A",
          source: "s",
          licence: "by",
          licenceUrl: null,
          landing: null,
          required: true,
        }),
    });
    expect(index()).toContain(
      '<h1>Cafe</h1><img src="ib-library/media/p0.webp" alt="Coffee bar"><img src="ib-library/media/p1.webp" alt="new alt"><h3>Fresh bread</h3><img src="ib-library/media/p2.webp" alt="new alt">',
    );
    await undoLast(p);
    expect(index()).toBe(PAGE);
  });
  it("makes a search from a sentence", () =>
    expect(toQuery("Photo of the <b>team</b> at work!")).toBe("team work"));
});

describe("colours", () => {
  const swatches = {
    canvas: "#05061a",
    surface: "#0e1130",
    ink: "#eef0ff",
    "ink-muted": "#a3a9d6",
    line: "#262b55",
    brand: "#8b8bff",
    "brand-2": "#3ee0f5",
    accent: "#f472b6",
  };
  const run = (css: string) =>
    recolourCss(postcss.parse as never, {
      css: [css],
      swatches,
      brandInk: "#000000",
      fonts: { sans: "S", display: "D" },
    });
  it("gives each colour the pack colour with the same job", () => {
    const out = run(
      ":root{--bg:#fff;--accent:#b5502d;--text:#111} .btn{background:#b5502d;color:#fff} .card{background:#f4f4f4;border:1px solid #ddd} p{color:#777}",
    );
    expect(out).toContain("--bg: #05061a");
    expect(out).toContain("--accent: #8b8bff");
    expect(out).toMatch(/\.btn[^}]*background: #8b8bff;\s*color: #000000/);
    expect(out).toMatch(/\.card[^}]*background: #0e1130;\s*border: 1px solid #262b55/);
    expect(out).toContain("color: #a3a9d6");
  });
  it("does not reach into library sections and keeps media queries", () => {
    const out = run("body{background:#fff} @media (min-width:600px){h2{color:#111}}");
    expect(out).toMatch(/@media \(min-width:600px\) \{\s*html:root h2:where\(:not\(\.ib-lib/);
  });
  it("reads colours and names", () => {
    expect(parseColour("hsl(0 100% 50%)")?.rgb).toEqual([255, 0, 0]);
    expect(parseColour("#fff8")?.a).toBeCloseTo(0.53, 1);
    expect(roleOfVar("--primary-foreground")).toBe("brand-ink");
    expect(roleOfVar("--muted-foreground")).toBe("ink-muted");
    expect(brandColours([":root{--brand:#b5502d} a{color:#2244cc}"])[0]).toBe("#b5502d");
  });
  it("keeps a brand colour readable and ranks near hues first", () => {
    expect(fitBrand("#b5502d", "#fbf7f0")).toBe("#b5502d");
    expect(fitBrand("#101060", "#05061a")).not.toBe("#101060");
    const pack = (id: string, brand: string) => ({
      id,
      name: id,
      description: "",
      defaultMode: "light" as const,
      swatches: { light: { canvas: "#ffffff", brand, "brand-2": brand, accent: brand } },
    });
    expect(
      rankPacks([pack("blue", "#2244cc"), pack("rust", "#c0562f")], ["#b5502d"], null).map(
        (m) => m.id,
      ),
    ).toEqual(["rust", "blue"]);
  });
  it("reads built-in themes and the app's own light or dark", () => {
    expect(
      builtinSwatches(
        "[data-theme='x'] { --c-canvas: 9 9 11; --font-sans: 'Geist Variable', sans }",
        "x",
      ),
    ).toMatchObject({ swatches: { canvas: "#09090b" }, fonts: { sans: "Geist Variable" } });
    expect(neutralMode([":root{--bg:#0b0b0b}body{background:var(--bg)}"])).toBe("dark");
    expect(neutralMode(["p{color:red}"])).toBe("light");
  });
});

it("does not call cached photos checked, and retries with fewer words", async () => {
  const asked: string[] = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url!, "http://x");
    res.setHeader("content-type", "application/json");
    if (u.pathname !== "/v1/media") return void res.end('{"engines":[]}');
    const q = u.searchParams.get("q")!;
    asked.push(q);
    const title = q === "coffee shop" ? "A coffee shop" : "Old castle";
    res.end(
      JSON.stringify({
        items: [
          {
            preview: `/v1/previews/media/${asked.length}.webp`,
            title,
            ...(q === "sushi" ? { gate: { subject: 9 } } : {}),
          },
        ],
      }),
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  vi.stubEnv("UI_FORGE_LIBRARY_URL", base);
  vi.stubEnv("INFINIBOT_GPU_BROKER", "http://127.0.0.1:9");
  const r = await searchMedia("coffee shop interior by sea", "card", 3);
  expect([r.checked, r.items[0]!.title]).toEqual([false, "A coffee shop"]);
  expect(asked).toEqual(["coffee shop interior by sea", "coffee shop"]);
  expect((await searchMedia("sushi", "card", 3)).checked).toBe(true);
  server.close();
});

it("prefers photos whose title names the subject", () => {
  expect(titleMatch("Two coffee cups in a shop", "coffee shops interior")).toBe(2);
  expect(titleMatch("Old castle", "coffee shop")).toBe(0);
  expect(titleMatch(undefined, "coffee")).toBe(0);
});

it("scopes kit CSS, cleans demo props, builds the image graph", () => {
  expect(scopeSelector("body")).toBe(".ib-lib");
  expect(scopeSelector(".glass")).toBe(".ib-lib .glass");
  expect(cleanProps({ accent: "#6366f1", color: "#fff", title: "Hi" })).toEqual({
    color: "#fff",
    title: "Hi",
  });
  expect(comfyGraph("cat", 8, 4, 1, "x")["7"].inputs).toMatchObject({ width: 8, height: 4 });
});
