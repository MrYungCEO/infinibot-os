import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { KanbanStore } from "../tasks/store.js";
import {
  buildProjectCoverSvg,
  normalizeProjectThumbnail,
  pickProjectIcon,
  pickProjectPreviewUrl,
  projectCoverDataUrl,
  resolveProjectThumbnail,
  wrapThumbTitle,
} from "./thumbnail.js";

describe("project thumbnail field", () => {
  it("normalizes valid thumbnail values and rejects unsafe ones", () => {
    expect(normalizeProjectThumbnail("https://x.test/a.png")).toBe("https://x.test/a.png");
    expect(normalizeProjectThumbnail("  data:image/png;base64,AAAA ")).toBe(
      "data:image/png;base64,AAAA",
    );
    expect(normalizeProjectThumbnail("/covers/project/p1/a.png")).toBe("covers/project/p1/a.png");
    expect(normalizeProjectThumbnail("javascript:alert(1)")).toBeNull();
    expect(normalizeProjectThumbnail("file:///etc/passwd")).toBeNull();
    expect(normalizeProjectThumbnail("covers/../../etc/passwd")).toBeNull();
    expect(normalizeProjectThumbnail("")).toBeNull();
    expect(normalizeProjectThumbnail(undefined)).toBeNull();
    expect(normalizeProjectThumbnail(42)).toBeNull();
  });

  it("resolves explicit thumbnail → cover → coverUrl → generated, never blank", () => {
    const base = { id: "p1", name: "Signal Vault" };
    expect(
      resolveProjectThumbnail({
        ...base,
        thumbnail: "https://x.test/t.png",
        thumbnailSource: "screenshot",
      }),
    ).toEqual({
      src: "https://x.test/t.png",
      source: "screenshot",
      isPath: false,
    });
    expect(
      resolveProjectThumbnail({
        ...base,
        thumbnail: "covers/project/p1/a.png",
        thumbnailSource: "upload",
      }).isPath,
    ).toBe(true);
    expect(
      resolveProjectThumbnail(base, { source: "upload", path: "covers/project/p1/c.png" }),
    ).toEqual({
      src: "covers/project/p1/c.png",
      source: "cover",
      isPath: true,
    });
    expect(resolveProjectThumbnail(base, { source: "link", url: "https://x.test/c.gif" }).src).toBe(
      "https://x.test/c.gif",
    );
    expect(resolveProjectThumbnail({ ...base, coverUrl: "https://notion.test/c.jpg" }).src).toBe(
      "https://notion.test/c.jpg",
    );
    const gen = resolveProjectThumbnail(base);
    expect(gen.source).toBe("generated");
    expect(gen.src.startsWith("data:image/svg+xml")).toBe(true);
    // An invalid explicit value falls through to the default instead of rendering a broken image.
    expect(resolveProjectThumbnail({ ...base, thumbnail: "javascript:x" }).source).toBe(
      "generated",
    );
  });

  it("old projects without the field still load from the store (backward compatible)", () => {
    const dir = mkdtempSync(join(tmpdir(), "proj-thumb-"));
    // A pre-thumbnail install: project_meta without the new columns.
    const db = new Database(join(dir, "kanban.db"));
    db.exec(`CREATE TABLE project_meta (projectId TEXT PRIMARY KEY, businessId TEXT, mediaProjectId TEXT,
      githubRepoUrl TEXT, githubRepoOwner TEXT, githubRepoName TEXT, githubDefaultBranch TEXT,
      githubLocalPath TEXT, githubLastSyncAt INTEGER, githubSyncStatus TEXT, updatedAt INTEGER NOT NULL);
      INSERT INTO project_meta (projectId, businessId, updatedAt) VALUES ('old-1', 'biz-1', 1);`);
    db.close();
    const store = new KanbanStore(dir);
    const old = store.getProjectMeta("old-1");
    expect(old?.businessId).toBe("biz-1");
    expect(old?.thumbnail).toBeUndefined();

    store.setProjectMeta("old-1", {
      thumbnail: "covers/project/old-1/x.png",
      thumbnailSource: "upload",
    });
    expect(store.getProjectMeta("old-1")).toMatchObject({
      businessId: "biz-1",
      thumbnail: "covers/project/old-1/x.png",
      thumbnailSource: "upload",
    });
    // Unrelated patches keep the thumbnail; null clears it.
    store.setProjectMeta("old-1", { businessId: "biz-2" });
    expect(store.getProjectMeta("old-1")?.thumbnail).toBe("covers/project/old-1/x.png");
    store.setProjectMeta("old-1", { thumbnail: null, thumbnailSource: null });
    expect(store.getProjectMeta("old-1")?.thumbnail).toBeUndefined();
    expect(store.getProjectMeta("old-1")?.businessId).toBe("biz-2");
  });
});

describe("default thumbnail generation", () => {
  it("builds a deterministic, brand dark+gold SVG with the name and an icon (no emoji)", () => {
    const p = { id: "p-voice", name: "Voice Agents Studio", status: "In progress" };
    const a = buildProjectCoverSvg(p);
    expect(a).toBe(buildProjectCoverSvg(p));
    expect(a.startsWith("<svg")).toBe(true);
    expect(a).toContain("Voice Agents");
    expect(a).toContain("#0a0a0c"); // obsidian ground
    expect(a).toMatch(/hsl\((3\d|4\d|5[0-2]) 72% 62%\)/); // gold family (bronze → champagne)
    expect(a).toContain('<path d="M12 1a3 3 0 0 0-3 3v8'); // mic icon path (icons.ts)
    // No emoji / pictographs anywhere.
    expect(/\p{Extended_Pictographic}/u.test(a)).toBe(false);
    // Regenerate gives a different composition.
    expect(buildProjectCoverSvg(p, { variant: 1 })).not.toBe(a);
  });

  it("can leave the title off (cards print it below) and stays a valid SVG", () => {
    const svg = buildProjectCoverSvg({ id: "c", name: "Card Cover Name" }, { title: false });
    expect(svg).not.toContain("Card Cover Name</text>");
    expect(svg.trim().endsWith("</svg>")).toBe(true);
    expect(svg).toContain("feTurbulence");
  });

  it("escapes markup in project names", () => {
    const svg = buildProjectCoverSvg({ id: "x", name: `<script>alert("x")</script> & co` });
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain("&amp; co");
  });

  it("wraps long names to two lines and picks icons from the name", () => {
    expect(wrapThumbTitle("A really quite long project name that keeps going", 20)).toHaveLength(2);
    expect(wrapThumbTitle("")).toEqual(["Untitled project"]);
    expect(wrapThumbTitle("Hire Editor\n\u{1F3A5} Hiring: video")).toEqual(["Hire Editor"]);
    expect(wrapThumbTitle("\u{1F680} Launch Pad")).toEqual(["Launch Pad"]);
    expect(pickProjectIcon({ name: "Infinitrade Trading Desk" })).toBe("chart");
    expect(pickProjectIcon({ name: "KinglyVault landing site" })).toBe("globe");
    expect(pickProjectIcon({ name: "Robo Arm" })).toBe("bot");
    // Unmatched names vary by id (stable per project) instead of all sharing one icon.
    expect(pickProjectIcon({ id: "a", name: "Zzz" })).toBe(
      pickProjectIcon({ id: "a", name: "Zzz" }),
    );
    const spread = new Set(
      ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"].map((id) =>
        pickProjectIcon({ id, name: "Zzz", type: ["AI Projects"] }),
      ),
    );
    expect(spread.size).toBeGreaterThan(2);
    expect(pickProjectIcon({ name: "Infinitrade", type: ["AI Projects"] })).not.toBe("brain");
    expect(pickProjectIcon({ name: "Zzz", customIcon: "icon:rocket" })).toBe("rocket");
    expect(projectCoverDataUrl({ id: "a", name: "A" })).toMatch(
      /^data:image\/svg\+xml;charset=utf-8,%3Csvg/,
    );
  });

  it("prefers the product URL, then the dev server, for live screenshots", () => {
    expect(
      pickProjectPreviewUrl({ productUrl: "https://site.test", devUrl: "http://localhost:5173" }),
    ).toBe("https://site.test");
    expect(pickProjectPreviewUrl({ productUrl: "", devUrl: "http://localhost:5173" })).toBe(
      "http://localhost:5173",
    );
    expect(pickProjectPreviewUrl({ productUrl: "notaurl" })).toBeNull();
  });
});

describe("generateProjectThumbnail", () => {
  let dir: string;
  const prev = process.env.INFINIBOT_STATE_DIR;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "proj-thumb-gen-"));
    process.env.INFINIBOT_STATE_DIR = dir;
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.INFINIBOT_STATE_DIR;
    else process.env.INFINIBOT_STATE_DIR = prev;
  });

  it("screenshots the live URL when there is one and records it on meta + covers", async () => {
    const { generateProjectThumbnail } = await import("./thumbnail-capture.js");
    const { getKanbanStore } = await import("../tasks/store.js");
    const { getCoversStore } = await import("../covers/store.js");
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    const out = await generateProjectThumbnail(
      { id: "p-shot", name: "Live Site", productUrl: "https://live.test" },
      { screenshot: async (url) => (url === "https://live.test" ? png : Buffer.alloc(0)) },
    );
    expect(out.thumbnailSource).toBe("screenshot");
    expect(out.previewUrl).toBe("https://live.test");
    expect(existsSync(join(dir, "files", out.thumbnail))).toBe(true);
    expect(getKanbanStore(dir).getProjectMeta("p-shot")).toMatchObject({
      thumbnail: out.thumbnail,
      thumbnailSource: "screenshot",
    });
    expect(getCoversStore(dir).get({ objectType: "project", objectId: "p-shot" })?.path).toBe(
      out.thumbnail,
    );
  });

  it("falls back to the generated cover when there is no URL or the screenshot fails", async () => {
    const { generateProjectThumbnail } = await import("./thumbnail-capture.js");
    const noUrl = await generateProjectThumbnail({ id: "p-none", name: "No URL Project" });
    expect(noUrl.thumbnailSource).toBe("generated");
    expect(readFileSync(join(dir, "files", noUrl.thumbnail), "utf8")).toContain("No URL Project");

    const failing = await generateProjectThumbnail(
      { id: "p-fail", name: "Down Site", productUrl: "https://down.test" },
      {
        screenshot: async () => {
          throw new Error("net::ERR_NAME_NOT_RESOLVED");
        },
      },
    );
    expect(failing.thumbnailSource).toBe("generated");
    expect(failing.screenshotError).toContain("ERR_NAME_NOT_RESOLVED");

    await expect(
      generateProjectThumbnail({ id: "p-none", name: "x" }, { mode: "screenshot" }),
    ).rejects.toThrow(/no live URL/);
  });
});
