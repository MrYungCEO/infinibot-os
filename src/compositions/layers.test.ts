import { describe, expect, it } from "vitest";
import type { Clip, CompositionWithChildren, Track } from "./types.js";
import { compositionToHyperframes } from "./hyperframes-translator.js";
import {
  LAYER_BANDS,
  bandOf,
  bringToFrontZ,
  clampToBand,
  deriveZ,
  effectiveZMap,
  lintLayers,
  planMigration,
  sendBehind,
  zForNewClip,
} from "./layers.js";

const T = (id: string, kind: Track["kind"], sortOrder: number, name = kind): Track => ({
  id,
  compositionId: "c",
  kind,
  name,
  sortOrder,
  muted: false,
  locked: false,
  hidden: false,
});
let n = 0;
const C = (over: Partial<Clip> & Pick<Clip, "kind" | "trackId">): Clip => ({
  id: over.id ?? `k${++n}`,
  compositionId: "c",
  startSec: 0,
  durationSec: 4,
  z: 0,
  props: {} as Clip["props"],
  createdAt: n,
  updatedAt: n,
  ...over,
});
const comp = (tracks: Track[], clips: Clip[], banded = true): CompositionWithChildren => ({
  id: "c",
  name: "vf-test-layers",
  slug: "vf-test-layers",
  widthPx: 1280,
  heightPx: 720,
  fps: 30,
  durationSec: 4,
  bgColor: "#000",
  meta: banded ? { layerBands: "v1" } : {},
  createdAt: 0,
  updatedAt: 0,
  tracks,
  clips,
});

const tracks = [
  T("tv", "video", 0, "Main"),
  T("tb", "video", 1, "B-roll"),
  T("to", "overlay", 2),
  T("ta", "audio", 3),
];

describe("layer bands", () => {
  it("assigns bands from clip kind + track", () => {
    expect(bandOf(C({ kind: "video", trackId: "tv" }), tracks[0], tracks)).toBe("main");
    expect(bandOf(C({ kind: "image", trackId: "tb" }), tracks[1], tracks)).toBe("background");
    expect(bandOf(C({ kind: "image", trackId: "to" }), tracks[2], tracks)).toBe("overlay");
    expect(bandOf(C({ kind: "text", trackId: "to" }), tracks[2], tracks)).toBe("title");
    expect(bandOf(C({ kind: "captions", trackId: "to" }), tracks[2], tracks)).toBe("captions");
    expect(bandOf(C({ kind: "audio", trackId: "ta" }), tracks[3], tracks)).toBeNull();
    expect(
      bandOf(
        C({ kind: "text", trackId: "to", props: { layerBand: "overlay" } as never }),
        tracks[2],
        tracks,
      ),
    ).toBe("overlay");
  });

  it("derives z when omitted (the old default was 0 for everything) and clamps explicit z", () => {
    const c = comp(tracks, []);
    expect(zForNewClip({ kind: "text", trackId: "to", props: {} }, c)).toBe(LAYER_BANDS.title.min);
    expect(zForNewClip({ kind: "image", trackId: "tb", props: {} }, c)).toBeLessThanOrEqual(
      LAYER_BANDS.background.max,
    );
    expect(zForNewClip({ kind: "video", trackId: "tv", props: {} }, c)).toBe(LAYER_BANDS.main.min);
    expect(zForNewClip({ kind: "text", trackId: "to", props: {}, z: 0 }, c)).toBe(40);
    expect(zForNewClip({ kind: "text", trackId: "to", props: {}, z: 999 }, c)).toBe(49);
    expect(zForNewClip({ kind: "captions", trackId: "to", props: {}, z: 3 }, c)).toBe(50);
    expect(clampToBand(25, "overlay")).toBe(25);
    expect(deriveZ(C({ kind: "shape", trackId: "to" }), c)).toBe(20);
  });

  it("translator stacks banded comps by band: a title added before a full-frame B-roll image renders above it", () => {
    const title = C({
      id: "title",
      kind: "text",
      trackId: "to",
      z: 0,
      props: { text: "Hello", x: 10, y: 10, width: 80, height: 20 } as never,
    });
    const broll = C({
      id: "broll",
      kind: "image",
      trackId: "tb",
      z: 0,
      props: { src: "/x.jpg" } as never,
    });
    const legacy = compositionToHyperframes(comp(tracks, [title, broll], false));
    const banded = compositionToHyperframes(comp(tracks, [title, broll], true));
    const z = (r: ReturnType<typeof compositionToHyperframes>, id: string) =>
      (r.elements.find((e) => e.id === id) as { zIndex: number }).zIndex;
    expect(z(legacy, "title")).toBe(z(legacy, "broll")); // the bug: equal z, order decided by array order
    expect(z(banded, "title")).toBeGreaterThan(z(banded, "broll"));
    expect(z(banded, "title")).toBe(40);
  });
});

describe("layer lint", () => {
  it("flags text occluded by an opaque layer and fixes it by raising the text", () => {
    const t = C({
      id: "t",
      kind: "text",
      trackId: "to",
      z: 40,
      props: { text: "Specs", x: 10, y: 10, width: 50, height: 10 } as never,
    });
    const img = C({
      id: "i",
      kind: "image",
      trackId: "to",
      z: 45,
      props: { src: "/a.jpg", layerBand: "title" } as never,
    });
    const issues = lintLayers(comp(tracks, [t, img]));
    const occ = issues.find((i) => i.code === "text-occluded");
    expect(occ?.clipIds).toEqual(["t", "i"]);
    expect(occ?.fix).toEqual([{ op: "set_z", clipId: "t", z: 46 }]);
  });

  it("does not flag text over a transparent PNG cutout", () => {
    const t = C({ id: "t", kind: "text", trackId: "to", z: 40, props: { text: "Specs" } as never });
    const png = C({
      id: "p",
      kind: "image",
      trackId: "to",
      z: 45,
      props: { src: "/cutout.png", layerBand: "title" } as never,
    });
    expect(lintLayers(comp(tracks, [t, png])).some((i) => i.code === "text-occluded")).toBe(false);
  });

  it("flags captions that are not on top", () => {
    const cap = C({
      id: "cap",
      kind: "captions",
      trackId: "to",
      z: 50,
      props: { cues: [] } as never,
    });
    const block = C({
      id: "b",
      kind: "block",
      trackId: "to",
      z: 60,
      props: { blockId: "x" } as never,
    });
    const issues = lintLayers(comp(tracks, [cap, block], false));
    const i = issues.find((x) => x.code === "captions-not-on-top");
    expect(i?.fix?.[0]).toMatchObject({ op: "set_z", clipId: "cap", z: 61 });
  });

  it("flags off-canvas clips, equal-z overlaps, base-track gaps and audio with visual props", () => {
    const off = C({
      id: "off",
      kind: "text",
      trackId: "to",
      z: 40,
      props: { text: "lost", x: 120, y: 10, width: 20, height: 10 } as never,
    });
    const a = C({
      id: "a",
      kind: "shape",
      trackId: "to",
      z: 22,
      props: { x: 0, y: 0, width: 50, height: 50 } as never,
    });
    const b = C({
      id: "b",
      kind: "shape",
      trackId: "to",
      z: 22,
      props: { x: 10, y: 10, width: 50, height: 50 } as never,
    });
    const v1 = C({
      id: "v1",
      kind: "video",
      trackId: "tv",
      z: 10,
      startSec: 0,
      durationSec: 1.5,
      props: { src: "/v.mp4" } as never,
    });
    const v2 = C({
      id: "v2",
      kind: "video",
      trackId: "tv",
      z: 10,
      startSec: 1.8,
      durationSec: 2.2,
      props: { src: "/v.mp4" } as never,
    });
    const au = C({
      id: "au",
      kind: "audio",
      trackId: "ta",
      z: 0,
      props: { src: "/a.mp3", x: 10, opacity: 1 } as never,
    });
    const codes = lintLayers(comp(tracks, [off, a, b, v1, v2, au])).map((i) => i.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "off-canvas",
        "equal-z-overlap",
        "base-track-gap",
        "audio-visual-props",
      ]),
    );
    const gap = lintLayers(comp(tracks, [v1, v2])).find((i) => i.code === "base-track-gap");
    expect(gap?.fix).toEqual([{ op: "resize", clipId: "v1", durationSec: 1.8 }]);
  });
});

describe("semantic moves", () => {
  it("bring_to_front stays inside the band; send_behind drops into the band below at the floor", () => {
    const a = C({ id: "a", kind: "shape", trackId: "to", z: 20 });
    const b = C({ id: "b", kind: "shape", trackId: "to", z: 30 });
    const t = C({ id: "t", kind: "text", trackId: "to", z: 40 });
    const c = comp(tracks, [a, b, t]);
    expect(bringToFrontZ(c, "a")).toBe(31);
    expect(sendBehind(c, "t", "b")).toEqual({ z: 29, band: "overlay" });
    const floor = comp(tracks, [
      C({ id: "x", kind: "shape", trackId: "to", z: 20 }),
      C({ id: "y", kind: "text", trackId: "to", z: 41 }),
    ]);
    expect(sendBehind(floor, "y", "x")).toEqual({ z: 19, band: "main" });
  });
});

describe("migration dry run", () => {
  it("preserves relative order inside bands and reports order flips across bands", () => {
    const v = C({ id: "v", kind: "video", trackId: "tv", z: 0, props: { src: "/v.mp4" } as never });
    const t = C({
      id: "t",
      kind: "text",
      trackId: "to",
      z: 5,
      props: { text: "x", width: 50, height: 10 } as never,
    });
    const legacyImgOverText = C({
      id: "i",
      kind: "image",
      trackId: "tv",
      z: 9,
      props: { src: "/i.jpg" } as never,
    });
    const r = planMigration(comp(tracks, [v, t, legacyImgOverText], false));
    expect(r.alreadyBanded).toBe(false);
    expect(r.changes.find((c) => c.clipId === "t")?.toZ).toBe(40);
    // image z9 was above text z5; after banding text(40) is above image(main 10-19): a visible change → reported
    expect(r.changesLook).toBe(true);
    expect(r.orderFlips).toEqual([{ a: "t", b: "i", before: "i", after: "t" }]);
    expect(r.lintBefore.some((i) => i.code === "text-occluded")).toBe(true);
    expect(r.lintAfter.some((i) => i.code === "text-occluded")).toBe(false);
    // effective z of a legacy comp is untouched
    expect(effectiveZMap(comp(tracks, [v, t, legacyImgOverText], false)).get("t")).toBe(5);
  });
});
