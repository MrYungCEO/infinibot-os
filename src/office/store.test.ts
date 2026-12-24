import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  MAX_ASSET_BYTES,
  OfficeStore,
  OfficeStoreError,
  applyMeshPatch,
  presetMarkerLayout,
  resolveOfficeAssetPath,
  sniffImageMime,
  validateUploadFilename,
} from "./store.js";

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("rest-of-png"),
]);

function layout(id: string, extra: Record<string, unknown> = {}) {
  return {
    version: 1,
    id,
    name: `Layout ${id}`,
    preset: "custom",
    lighting: "day",
    exterior: "grass",
    rooms: [
      {
        id: "r1",
        name: "Bullpen",
        kind: "bullpen",
        x: 0,
        z: 0,
        w: 10,
        d: 8,
        floor: "herringbone-oak",
        wall: "#eee",
        furniture: [{ id: "f1", type: "desk", x: 1, z: 1, rot: 0 }],
        assignedAgentIds: ["main"],
      },
    ],
    agents: [{ agentId: "main", bodyColor: "#123456", outfit: "suit" }],
    updatedAt: 1,
    ...extra,
  };
}

let dir: string;
let store: OfficeStore;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "office-store-"));
  store = new OfficeStore(dir);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("layouts", () => {
  it("returns a classic-agency marker before anything is saved", () => {
    const l = store.getLayout();
    expect(l.id).toBe("default");
    expect(l.preset).toBe("classic-agency");
    expect(l.rooms).toEqual([]);
    expect(store.listLayouts()).toEqual({ layouts: [], activeId: null });
  });

  it("save → get → list → activate → delete", () => {
    const a = store.saveLayout(layout("a"), { by: "user" });
    expect(a.updatedAt).toBeGreaterThan(1);
    expect(a.updatedBy).toBe("user");
    // first save becomes active automatically
    expect(store.listLayouts().activeId).toBe("a");
    store.saveLayout(layout("b"));
    expect(store.listLayouts().activeId).toBe("a");
    expect(store.getLayout("b").name).toBe("Layout b");
    expect(store.getLayout().id).toBe("a");
    expect(
      store
        .listLayouts()
        .layouts.map((l) => l.id)
        .sort(),
    ).toEqual(["a", "b"]);

    store.activateLayout("b");
    expect(store.getLayout().id).toBe("b");
    expect(fs.existsSync(path.join(dir, "office", "layouts", "b.json"))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "office", "active.json"), "utf8"))).toEqual({
      id: "b",
    });

    const del = store.deleteLayout("b");
    expect(del.activeId).toBe("a");
    expect(() => store.getLayout("b")).toThrow(OfficeStoreError);
    store.deleteLayout("a");
    expect(store.listLayouts()).toEqual({ layouts: [], activeId: null });
  });

  it("save with activate=true switches the active layout", () => {
    store.saveLayout(layout("a"));
    store.saveLayout(layout("b"), { activate: true });
    expect(store.listLayouts().activeId).toBe("b");
  });

  it("keeps extension fields from other branches (passthrough)", () => {
    store.saveLayout(layout("x", { camera: { zoom: 2 } }));
    expect((store.getLayout("x") as Record<string, unknown>).camera).toEqual({ zoom: 2 });
  });

  it("stores a preset marker as-is", () => {
    const m = store.saveLayout(presetMarkerLayout("thailand-villa"), { activate: true });
    expect(m.id).toBe("preset-thailand-villa");
    expect(store.getLayout().preset).toBe("thailand-villa");
    expect(store.getLayout().exterior).toBe("jungle");
  });

  it("rejects bad layouts and path-traversal ids", () => {
    expect(() => store.saveLayout({ ...layout("a"), preset: "nope" })).toThrow(/invalid layout/);
    expect(() => store.saveLayout(layout("../evil"))).toThrow(/invalid layout/);
    expect(() => store.getLayout("../../etc/passwd")).toThrow(/invalid id/);
    expect(() => store.activateLayout("a/b")).toThrow(/invalid id/);
    expect(() => store.deleteLayout("..")).toThrow(/invalid id/);
    expect(() => store.activateLayout("missing")).toThrow(/not found/);
    expect(() =>
      store.saveLayout({ ...layout("a"), backgroundUrl: "javascript:alert(1)" }),
    ).toThrow(/invalid layout/);
  });
});

describe("mesh customization", () => {
  it("defaults to an empty customization", () => {
    expect(store.getMesh()).toEqual({ version: 1, agentImages: {}, updatedAt: 0 });
  });

  it("patch merge: maps per key, null clears, decorations replace", () => {
    store.patchMesh({
      themeId: "neon",
      agentImages: { a: "/office-assets/agent-image-aa.png", b: "https://x/b.png" },
    });
    let m = store.patchMesh(
      {
        agentImages: { b: null, c: "https://x/c.png" },
        roomOverrides: { r1: { name: "War room" } },
      },
      "main",
    );
    expect(m.themeId).toBe("neon");
    expect(m.agentImages).toEqual({ a: "/office-assets/agent-image-aa.png", c: "https://x/c.png" });
    expect(m.roomOverrides).toEqual({ r1: { name: "War room" } });
    expect(m.updatedBy).toBe("main");
    m = store.patchMesh({
      roomOverrides: { r1: { color: "#ff0" } },
      decorations: [{ id: "d1", imageUrl: "https://x/d.png", x: 1, y: 2 }],
    });
    expect(m.roomOverrides).toEqual({ r1: { name: "War room", color: "#ff0" } });
    m = store.patchMesh({
      decorations: [{ id: "d2", imageUrl: "https://x/e.png", x: 3, y: 4 }],
      themeId: null,
    });
    expect(m.decorations?.map((d) => d.id)).toEqual(["d2"]);
    expect(m.themeId).toBeUndefined();
    expect(store.getMesh()).toEqual(m);
  });

  it("applyMeshPatch does not mutate the input", () => {
    const cur = { version: 1 as const, agentImages: { a: "https://x/a.png" }, updatedAt: 0 };
    applyMeshPatch(cur, { agentImages: { a: null } });
    expect(cur.agentImages).toEqual({ a: "https://x/a.png" });
  });
});

describe("asset upload validation", () => {
  it("stores a PNG under a content-hashed name", () => {
    const a = store.saveAsset({
      kind: "background",
      data: PNG,
      mime: "image/png",
      filename: "bg.png",
    });
    expect(a.url).toMatch(/^\/office-assets\/background-[0-9a-f]{32}\.png$/);
    expect(fs.readFileSync(a.file)).toEqual(PNG);
    // same bytes → same name (dedupe)
    expect(store.saveAsset({ kind: "background", data: PNG }).url).toBe(a.url);
  });

  it("rejects traversal filenames", () => {
    for (const f of ["../x.png", "..\\x.png", "a/b.png", "C:x.png", "x\0.png", ""]) {
      expect(() =>
        store.saveAsset({ kind: "background", data: PNG, mime: "image/png", filename: f }),
      ).toThrow(OfficeStoreError);
    }
    expect(validateUploadFilename("my avatar (1).png")).toBe("my avatar (1).png");
  });

  it("rejects oversize files", () => {
    const big = Buffer.alloc(MAX_ASSET_BYTES + 1);
    PNG.copy(big);
    expect(() => store.saveAsset({ kind: "background", data: big, mime: "image/png" })).toThrow(
      /too large/,
    );
  });

  it("rejects bad mimes, svg, mismatches and non-images", () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    expect(() => store.saveAsset({ kind: "decoration", data: svg, mime: "image/svg+xml" })).toThrow(
      /SVG/,
    );
    expect(() => store.saveAsset({ kind: "decoration", data: PNG, mime: "image/svg+xml" })).toThrow(
      /unsupported mime/,
    );
    expect(() => store.saveAsset({ kind: "decoration", data: PNG, mime: "text/html" })).toThrow(
      /unsupported mime/,
    );
    expect(() => store.saveAsset({ kind: "decoration", data: PNG, mime: "image/jpeg" })).toThrow(
      /not image\/jpeg/,
    );
    expect(() =>
      store.saveAsset({ kind: "decoration", data: Buffer.from("<html>"), mime: "image/png" }),
    ).toThrow(/not a supported image/);
    expect(() => store.saveAsset({ kind: "decoration", data: Buffer.alloc(0) })).toThrow(/empty/);
  });

  it("sniffs png/jpeg/gif/webp", () => {
    expect(sniffImageMime(PNG)).toBe("image/png");
    expect(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImageMime(Buffer.from("GIF89a...."))).toBe("image/gif");
    expect(sniffImageMime(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImageMime(Buffer.from("hello world!"))).toBeNull();
  });

  it("resolveOfficeAssetPath refuses traversal and symlink escapes", () => {
    const a = store.saveAsset({ kind: "background", data: PNG });
    const name = path.basename(a.file);
    expect(resolveOfficeAssetPath(store.assetsDir, name)).toBe(fs.realpathSync(a.file));
    expect(resolveOfficeAssetPath(store.assetsDir, `../layouts/${name}`)).toBeNull();
    expect(resolveOfficeAssetPath(store.assetsDir, "..%2Fx.png")).toBeNull();
    expect(resolveOfficeAssetPath(store.assetsDir, "missing-0000.png")).toBeNull();
    const outside = path.join(dir, "secret.png");
    fs.writeFileSync(outside, PNG);
    fs.symlinkSync(outside, path.join(store.assetsDir, "evil-link.png"));
    expect(resolveOfficeAssetPath(store.assetsDir, "evil-link.png")).toBeNull();
  });
});
