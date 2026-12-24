/**
 * Layer bands for the native video editor.
 *
 * The renderer stacks by `clip.z` only. Before this module, `clip.add` stored
 * z = 0 when it was omitted (only captions hard-coded 50), so a title added
 * before a full-frame B-roll image silently rendered *under* it. Track kind
 * and order were ignored.
 *
 * Bands give every clip a z inside a fixed range derived from what it is:
 *
 *   background / B-roll   0–9
 *   main video           10–19
 *   overlays / graphics  20–39
 *   titles / lower 3rds  40–49
 *   captions             50–99
 *
 * - z omitted → derived from the band + track position + clip order.
 * - explicit z → clamped into the clip's band.
 * - `props.layerBand` pins a clip to a band (set by `layer.set_layer`).
 *
 * Compositions opt in with `meta.layerBands = "v1"` (new compositions get it
 * automatically). Older compositions keep their raw z until `layers.migrate`
 * is applied after a dry-run report, so their look never changes silently.
 */
import type { Clip, CompositionWithChildren, Track } from "./types.js";

export type LayerBand = "background" | "main" | "overlay" | "title" | "captions";
export const LAYER_BANDS: Record<LayerBand, { min: number; max: number; label: string }> = {
  background: { min: 0, max: 9, label: "background / B-roll" },
  main: { min: 10, max: 19, label: "main video" },
  overlay: { min: 20, max: 39, label: "overlays / graphics" },
  title: { min: 40, max: 49, label: "titles / lower-thirds" },
  captions: { min: 50, max: 99, label: "captions" },
};
export const LAYER_BAND_NAMES = Object.keys(LAYER_BANDS) as LayerBand[];
export const LAYER_BANDS_VERSION = "v1";

export function isBanded(comp: { meta?: Record<string, unknown> }): boolean {
  return comp.meta?.layerBands === LAYER_BANDS_VERSION;
}

const BG_TRACK_RE = /\b(b-?roll|background|bg|backdrop)\b/i;
const TITLE_RE = /\b(title|lower[- ]?third|headline|heading|kicker|label)\b/i;

type P = Record<string, unknown>;
const propsOf = (c: Clip): P => (c.props ?? {}) as unknown as P;

/** The band a clip belongs to. Audio clips have no band (null). */
export function bandOf(clip: Clip, track: Track | undefined, tracks: Track[]): LayerBand | null {
  const p = propsOf(clip);
  if (clip.kind === "audio" || track?.kind === "audio") return null;
  const pinned = p.layerBand;
  if (typeof pinned === "string" && pinned in LAYER_BANDS) return pinned as LayerBand;
  if (clip.kind === "captions") return "captions";
  if (clip.kind === "video" || clip.kind === "image") {
    if (track?.kind === "video") {
      if (BG_TRACK_RE.test(track.name ?? "") || p.role === "background" || p.role === "broll")
        return "background";
      return "main";
    }
    // media on an overlay track = graphic / picture-in-picture
    return "overlay";
  }
  if (clip.kind === "text") {
    const role = String(p.role ?? "");
    if (role === "body" || role === "callout" || role === "label-small") return "overlay";
    return "title";
  }
  if (clip.kind === "block") {
    const blockId = String(p.blockId ?? "");
    if (TITLE_RE.test(blockId) || TITLE_RE.test(clip.label ?? "")) return "title";
    return "overlay";
  }
  // shape, subcomp, null
  if (track?.kind === "video" && clip.kind === "shape" && isFullFrame(clip)) return "background";
  return "overlay";
}

export function clampToBand(z: number, band: LayerBand): number {
  const b = LAYER_BANDS[band];
  if (!Number.isFinite(z)) return b.min;
  return Math.max(b.min, Math.min(b.max, Math.round(z)));
}

/**
 * Default z for a clip that has none: band floor + an offset from the track's
 * position among tracks feeding the same band (later/higher tracks stack
 * above), capped at the band ceiling.
 */
export function deriveZ(
  clip: Pick<Clip, "kind" | "props" | "trackId"> & Partial<Clip>,
  comp: Pick<CompositionWithChildren, "tracks" | "clips">,
): number | null {
  const track = comp.tracks.find((t) => t.id === clip.trackId);
  const band = bandOf(clip as Clip, track, comp.tracks);
  if (!band) return 0;
  const b = LAYER_BANDS[band];
  const sameBandTracks = comp.tracks
    .filter((t) => t.kind === track?.kind)
    .sort((a, c) => a.sortOrder - c.sortOrder);
  const ti = Math.max(
    0,
    sameBandTracks.findIndex((t) => t.id === track?.id),
  );
  const span = b.max - b.min + 1;
  // 2 slots per track inside the band leave room for bring_to_front within a track
  return clampToBand(b.min + Math.min(span - 1, ti * 2), band);
}

/** Effective z for every clip of a composition (banded comps only; else raw z). */
export function effectiveZMap(comp: CompositionWithChildren): Map<string, number> {
  const out = new Map<string, number>();
  const trackById = new Map(comp.tracks.map((t) => [t.id, t] as const));
  for (const c of comp.clips) {
    if (!isBanded(comp)) {
      out.set(c.id, c.z);
      continue;
    }
    const band = bandOf(c, trackById.get(c.trackId), comp.tracks);
    out.set(c.id, band ? clampToBand(c.z, band) : c.z);
  }
  return out;
}

/** z for a new clip: derived when omitted, clamped when explicit. */
export function zForNewClip(
  input: { kind: Clip["kind"]; trackId: string; props: unknown; z?: number },
  comp: Pick<CompositionWithChildren, "tracks" | "clips">,
): number {
  const probe = { ...input, props: input.props as Clip["props"] } as unknown as Clip;
  const track = comp.tracks.find((t) => t.id === input.trackId);
  const band = bandOf(probe, track, comp.tracks);
  if (!band) return input.z ?? 0;
  if (input.z === undefined || input.z === null || !Number.isFinite(input.z))
    return deriveZ(probe, comp) ?? 0;
  return clampToBand(input.z, band);
}

// ── geometry ────────────────────────────────────────────────────────

export type Rect = { x: number; y: number; w: number; h: number };
/** Clip rect in canvas % (translator defaults: x/y 0, width/height 100; captions sit at y 80). */
export function rectOf(clip: Clip): Rect {
  const p = propsOf(clip);
  const n = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  if (clip.kind === "captions")
    return { x: n(p.x, 0), y: n(p.y, 80), w: n(p.width, 100), h: n(p.height, 14) };
  return { x: n(p.x, 0), y: n(p.y, 0), w: n(p.width, 100), h: n(p.height, 100) };
}
export function isFullFrame(clip: Clip): boolean {
  const r = rectOf(clip);
  return r.x <= 1 && r.y <= 1 && r.x + r.w >= 99 && r.y + r.h >= 99;
}
function overlapArea(a: Rect, b: Rect): number {
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return w * h;
}
function timeOverlap(a: Clip, b: Clip): number {
  return Math.max(
    0,
    Math.min(a.startSec + a.durationSec, b.startSec + b.durationSec) -
      Math.max(a.startSec, b.startSec),
  );
}
/** Opaque = would hide what is under it (full alpha media/shape/block with a background). */
export function isOpaque(clip: Clip): boolean {
  const p = propsOf(clip);
  const opacity = typeof p.opacity === "number" ? p.opacity : 1;
  if (opacity < 0.85) return false;
  if (p.transparent === true || p.cutout === true) return false;
  if (clip.kind === "video") return true;
  if (clip.kind === "image") {
    const src = String(p.src ?? "");
    return !/\.(png|webp|svg|gif)(\?|$)/i.test(src) || p.opaque === true; // PNG/WebP/SVG may carry alpha
  }
  if (clip.kind === "shape") {
    const fill = String(p.fill ?? "#ffffff");
    return (
      !/transparent|rgba\([^)]*,\s*0(\.[0-7]\d*)?\s*\)|#[0-9a-f]{6}[0-7][0-9a-f]\b/i.test(fill) &&
      p.shape !== "line"
    );
  }
  if (clip.kind === "block") return p.opaque === true;
  return false;
}
const VISUAL_PROP_KEYS = [
  "x",
  "y",
  "width",
  "height",
  "rotation",
  "animateIn",
  "animateOut",
  "animationPresetId",
  "customKeyframes",
  "keyframeLanes",
  "effects",
  "parentClipId",
] as const;

// ── lint ────────────────────────────────────────────────────────────

export type LayerIssueCode =
  | "text-occluded"
  | "captions-not-on-top"
  | "off-canvas"
  | "equal-z-overlap"
  | "base-track-gap"
  | "audio-visual-props"
  | "z-out-of-band";
export type LayerFix =
  | { op: "set_z"; clipId: string; z: number }
  | { op: "set_props"; clipId: string; props: Record<string, unknown>; unset?: string[] }
  | { op: "resize"; clipId: string; durationSec: number };
export interface LayerIssue {
  code: LayerIssueCode;
  severity: "error" | "warn";
  clipIds: string[];
  message: string;
  /** Deterministic fix the linter can apply. */
  fix?: LayerFix[];
  /** When no safe auto-fix exists: a precise repair task for the agent. */
  task?: string;
}

export interface LintOptions {
  minGapSec?: number;
}

export function lintLayers(comp: CompositionWithChildren, opts: LintOptions = {}): LayerIssue[] {
  const issues: LayerIssue[] = [];
  const trackById = new Map(comp.tracks.map((t) => [t.id, t] as const));
  const zOf = effectiveZMap(comp);
  const visible = comp.clips.filter((c) => !trackById.get(c.trackId)?.hidden && c.kind !== "null");
  const visual = visible.filter(
    (c) => c.kind !== "audio" && trackById.get(c.trackId)?.kind !== "audio",
  );
  const label = (c: Clip) =>
    `${c.kind} "${(c.label ?? String(propsOf(c).text ?? c.id)).slice(0, 40)}" (${c.id})`;
  const usedZ = new Map<string, number>(zOf);

  // z outside its band (banded comps store clamped values; legacy data may not)
  if (isBanded(comp)) {
    for (const c of visual) {
      const band = bandOf(c, trackById.get(c.trackId), comp.tracks);
      if (band && clampToBand(c.z, band) !== c.z) {
        issues.push({
          code: "z-out-of-band",
          severity: "warn",
          clipIds: [c.id],
          message: `${label(c)} has z ${c.z} outside the ${LAYER_BANDS[band].label} band ${LAYER_BANDS[band].min}-${LAYER_BANDS[band].max}`,
          fix: [{ op: "set_z", clipId: c.id, z: clampToBand(c.z, band) }],
        });
      }
    }
  }

  // captions on top of every visual they share time with
  for (const cap of visual.filter((c) => c.kind === "captions")) {
    const above = visual.filter(
      (o) =>
        o.id !== cap.id &&
        o.kind !== "captions" &&
        timeOverlap(o, cap) > 0 &&
        (usedZ.get(o.id) ?? 0) >= (usedZ.get(cap.id) ?? 0),
    );
    if (above.length) {
      const z = Math.max(
        LAYER_BANDS.captions.min,
        Math.min(LAYER_BANDS.captions.max, Math.max(...above.map((o) => usedZ.get(o.id) ?? 0)) + 1),
      );
      issues.push({
        code: "captions-not-on-top",
        severity: "error",
        clipIds: [cap.id, ...above.map((o) => o.id)],
        message: `captions ${cap.id} render under ${above.map(label).join(", ")}`,
        fix: [{ op: "set_z", clipId: cap.id, z }],
      });
      usedZ.set(cap.id, z);
    }
  }

  // text occluded by an opaque layer above it
  for (const t of visual.filter(
    (c) =>
      c.kind === "text" ||
      c.kind === "captions" ||
      (c.kind === "block" && bandOf(c, trackById.get(c.trackId), comp.tracks) === "title"),
  )) {
    const tr = rectOf(t);
    const tArea = Math.max(1, tr.w * tr.h);
    const occluders = visual.filter(
      (o) =>
        o.id !== t.id &&
        isOpaque(o) &&
        timeOverlap(o, t) > 0.05 &&
        (usedZ.get(o.id) ?? 0) > (usedZ.get(t.id) ?? 0) &&
        overlapArea(rectOf(o), tr) / tArea > 0.2,
    );
    if (occluders.length) {
      const top = Math.max(...occluders.map((o) => usedZ.get(o.id) ?? 0));
      const band = bandOf(t, trackById.get(t.trackId), comp.tracks) ?? "title";
      const wantZ = top + 1;
      const fix: LayerFix[] =
        wantZ <= LAYER_BANDS[band].max || !isBanded(comp)
          ? [{ op: "set_z", clipId: t.id, z: isBanded(comp) ? clampToBand(wantZ, band) : wantZ }]
          : occluders.map((o) => ({
              op: "set_z" as const,
              clipId: o.id,
              z: Math.max(0, (usedZ.get(t.id) ?? 0) - 1),
            }));
      issues.push({
        code: "text-occluded",
        severity: "error",
        clipIds: [t.id, ...occluders.map((o) => o.id)],
        message: `${label(t)} is covered by opaque ${occluders.map(label).join(", ")}`,
        fix,
      });
      usedZ.set(t.id, wantZ);
    }
  }

  // off-canvas
  for (const c of visual) {
    if (c.kind === "captions") continue;
    const r = rectOf(c);
    const inside = overlapArea(r, { x: 0, y: 0, w: 100, h: 100 }) / Math.max(1, r.w * r.h);
    const animated = !!(
      propsOf(c).keyframeLanes ||
      propsOf(c).customKeyframes ||
      propsOf(c).parentClipId
    );
    if (inside <= 0.001) {
      issues.push({
        code: "off-canvas",
        severity: "error",
        clipIds: [c.id],
        message: `${label(c)} is entirely off-canvas (x ${r.x}%, y ${r.y}%, ${r.w}×${r.h}%)`,
        ...(animated
          ? {
              task: `Check ${c.id}'s keyframes: it starts off-canvas; make sure it animates into view or delete it.`,
            }
          : {
              fix: [
                {
                  op: "set_props" as const,
                  clipId: c.id,
                  props: {
                    x: Math.max(0, Math.min(100 - Math.min(r.w, 100), r.x)),
                    y: Math.max(0, Math.min(100 - Math.min(r.h, 100), r.y)),
                  },
                },
              ],
            }),
      });
    } else if (
      inside < 0.7 &&
      !isFullFrame(c) &&
      !animated &&
      (c.kind === "text" || c.kind === "block")
    ) {
      issues.push({
        code: "off-canvas",
        severity: "warn",
        clipIds: [c.id],
        message: `${label(c)} is ${Math.round((1 - inside) * 100)}% outside the canvas`,
        fix: [
          {
            op: "set_props",
            clipId: c.id,
            props: {
              x: Math.max(0, Math.min(100 - Math.min(r.w, 100), r.x)),
              y: Math.max(0, Math.min(100 - Math.min(r.h, 100), r.y)),
            },
          },
        ],
      });
    }
  }

  // overlapping clips with equal z (stacking then depends on array order = undefined to the author)
  const seen = new Set<string>();
  for (const a of visual) {
    for (const b of visual) {
      if (a.id >= b.id) continue;
      const key = `${a.id}|${b.id}`;
      if (seen.has(key)) continue;
      if ((usedZ.get(a.id) ?? 0) !== (usedZ.get(b.id) ?? 0)) continue;
      if (timeOverlap(a, b) <= 0.05 || overlapArea(rectOf(a), rectOf(b)) <= 1) continue;
      seen.add(key);
      const later = a.createdAt >= b.createdAt ? a : b;
      const band = bandOf(later, trackById.get(later.trackId), comp.tracks);
      const z = (usedZ.get(later.id) ?? 0) + 1;
      const fz = band && isBanded(comp) ? clampToBand(z, band) : z;
      issues.push({
        code: "equal-z-overlap",
        severity: "warn",
        clipIds: [a.id, b.id],
        message: `${label(a)} and ${label(b)} overlap with the same z ${usedZ.get(a.id)}; stacking is ambiguous`,
        ...(fz !== usedZ.get(later.id)
          ? { fix: [{ op: "set_z" as const, clipId: later.id, z: fz }] }
          : {
              task: `Band ${band} is full at z ${fz}: use layer.send_behind on one of ${a.id} / ${b.id}.`,
            }),
      });
      usedZ.set(later.id, fz);
    }
  }

  // gaps on the base (lowest) video track
  const base = comp.tracks
    .filter((t) => t.kind === "video" && !t.hidden)
    .sort((a, b) => a.sortOrder - b.sortOrder)[0];
  if (base) {
    const clips = comp.clips
      .filter((c) => c.trackId === base.id)
      .sort((a, b) => a.startSec - b.startSec);
    const minGap = opts.minGapSec ?? 0.05;
    let cursor = 0;
    let prev: Clip | undefined;
    for (const c of clips) {
      const gap = c.startSec - cursor;
      if (gap > minGap) {
        const small = gap <= 0.5 && prev;
        issues.push({
          code: "base-track-gap",
          severity: "warn",
          clipIds: [prev?.id, c.id].filter(Boolean) as string[],
          message: `base track "${base.name}" is empty from ${cursor.toFixed(2)}s to ${c.startSec.toFixed(2)}s (${gap.toFixed(2)}s of bare background)`,
          ...(small && prev
            ? {
                fix: [
                  {
                    op: "resize" as const,
                    clipId: prev.id,
                    durationSec: c.startSec - prev.startSec,
                  },
                ],
              }
            : {
                task: `Fill ${cursor.toFixed(2)}-${c.startSec.toFixed(2)}s on track ${base.id}: extend a neighbour, add B-roll, or move ${c.id} to ${cursor.toFixed(2)}s.`,
              }),
        });
      }
      cursor = Math.max(cursor, c.startSec + c.durationSec);
      prev = c;
    }
    if (clips.length && comp.durationSec - cursor > Math.max(minGap, 0.1)) {
      issues.push({
        code: "base-track-gap",
        severity: "warn",
        clipIds: prev ? [prev.id] : [],
        message: `base track ends at ${cursor.toFixed(2)}s but the composition runs to ${comp.durationSec.toFixed(2)}s`,
        ...(prev && comp.durationSec - cursor <= 0.5
          ? {
              fix: [
                {
                  op: "resize" as const,
                  clipId: prev.id,
                  durationSec: comp.durationSec - prev.startSec,
                },
              ],
            }
          : {
              task: `Extend the last base clip or shorten the composition to ${cursor.toFixed(2)}s.`,
            }),
      });
    }
  }

  // audio clips carrying visual props (ignored by the renderer; usually a mis-targeted edit)
  for (const c of visible.filter((x) => x.kind === "audio")) {
    const bad = VISUAL_PROP_KEYS.filter((k) => propsOf(c)[k] !== undefined);
    if (bad.length)
      issues.push({
        code: "audio-visual-props",
        severity: "warn",
        clipIds: [c.id],
        message: `audio clip ${c.id} has visual props ${bad.join(", ")} (they do nothing)`,
        fix: [{ op: "set_props", clipId: c.id, props: {}, unset: [...bad] }],
      });
  }
  return issues;
}

// ── semantic moves ─────────────────────────────────────────────────

/** z that puts `clip` above every clip it overlaps in time inside its band. */
export function bringToFrontZ(comp: CompositionWithChildren, clipId: string): number {
  const clip = comp.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error(`clip ${clipId} not found`);
  const trackById = new Map(comp.tracks.map((t) => [t.id, t] as const));
  const zOf = effectiveZMap(comp);
  const band = bandOf(clip, trackById.get(clip.trackId), comp.tracks);
  const peers = comp.clips.filter(
    (o) =>
      o.id !== clip.id &&
      timeOverlap(o, clip) > 0 &&
      (!band || bandOf(o, trackById.get(o.trackId), comp.tracks) === band),
  );
  const top = peers.length
    ? Math.max(...peers.map((o) => zOf.get(o.id) ?? 0)) + 1
    : (zOf.get(clip.id) ?? 0);
  return band && isBanded(comp) ? clampToBand(Math.max(top, zOf.get(clip.id) ?? 0), band) : top;
}
/** {z, band} that puts `clip` directly behind `target` (moving it into the target's band if needed). */
export function sendBehind(
  comp: CompositionWithChildren,
  clipId: string,
  targetId: string,
): { z: number; band: LayerBand | null } {
  const trackById = new Map(comp.tracks.map((t) => [t.id, t] as const));
  const target = comp.clips.find((c) => c.id === targetId);
  const clip = comp.clips.find((c) => c.id === clipId);
  if (!clip || !target) throw new Error(`clip ${!clip ? clipId : targetId} not found`);
  const zOf = effectiveZMap(comp);
  const tz = zOf.get(target.id) ?? 0;
  const band = bandOf(target, trackById.get(target.trackId), comp.tracks);
  if (!band || !isBanded(comp)) return { z: tz - 1, band };
  const z = tz - 1;
  if (z >= LAYER_BANDS[band].min) return { z, band };
  // target sits on the band floor: drop into the band below at its ceiling
  const order = LAYER_BAND_NAMES;
  const lower = order[Math.max(0, order.indexOf(band) - 1)];
  return { z: LAYER_BANDS[lower].max, band: lower };
}

// ── migration ───────────────────────────────────────────────────────

export interface MigrationChange {
  clipId: string;
  label: string;
  band: LayerBand | null;
  fromZ: number;
  toZ: number;
}
export interface MigrationReport {
  compositionId: string;
  name: string;
  alreadyBanded: boolean;
  changes: MigrationChange[];
  /** Overlapping visual pairs whose front/back order would flip — i.e. the look would change. */
  orderFlips: Array<{ a: string; b: string; before: string; after: string }>;
  lintBefore: LayerIssue[];
  lintAfter: LayerIssue[];
  changesLook: boolean;
}

/**
 * Proposed banded z for every clip of a legacy composition, preserving the
 * current relative order inside each band (stable rank → spread over the band).
 */
export function planMigration(comp: CompositionWithChildren): MigrationReport {
  const trackById = new Map(comp.tracks.map((t) => [t.id, t] as const));
  const changes: MigrationChange[] = [];
  const next = new Map<string, number>();
  const byBand = new Map<LayerBand, Clip[]>();
  for (const c of comp.clips) {
    const band = bandOf(c, trackById.get(c.trackId), comp.tracks);
    if (!band) {
      next.set(c.id, c.z);
      continue;
    }
    const arr = byBand.get(band) ?? [];
    arr.push(c);
    byBand.set(band, arr);
  }
  for (const [band, clips] of byBand) {
    const b = LAYER_BANDS[band];
    const span = b.max - b.min;
    const sorted = [...clips].sort(
      (a, c) =>
        a.z - c.z ||
        (trackById.get(a.trackId)?.sortOrder ?? 0) - (trackById.get(c.trackId)?.sortOrder ?? 0) ||
        a.createdAt - c.createdAt,
    );
    const distinct = [
      ...new Set(sorted.map((c) => `${c.z}|${trackById.get(c.trackId)?.sortOrder ?? 0}`)),
    ];
    for (const c of sorted) {
      const rank = distinct.indexOf(`${c.z}|${trackById.get(c.trackId)?.sortOrder ?? 0}`);
      const z =
        b.min +
        (distinct.length <= 1
          ? 0
          : Math.round((rank / (distinct.length - 1)) * Math.min(span, distinct.length - 1)));
      next.set(c.id, z);
    }
  }
  for (const c of comp.clips) {
    const z = next.get(c.id) ?? c.z;
    if (z !== c.z)
      changes.push({
        clipId: c.id,
        label: c.label ?? c.kind,
        band: bandOf(c, trackById.get(c.trackId), comp.tracks),
        fromZ: c.z,
        toZ: z,
      });
  }
  // which overlapping pairs flip order?
  const visual = comp.clips.filter(
    (c) => c.kind !== "audio" && c.kind !== "null" && !trackById.get(c.trackId)?.hidden,
  );
  const orderFlips: MigrationReport["orderFlips"] = [];
  const idx = new Map(comp.clips.map((c, i) => [c.id, i] as const));
  const front = (a: Clip, b: Clip, z: (c: Clip) => number) =>
    z(a) !== z(b) ? (z(a) > z(b) ? a.id : b.id) : idx.get(a.id)! > idx.get(b.id)! ? a.id : b.id;
  for (let i = 0; i < visual.length; i++) {
    for (let j = i + 1; j < visual.length; j++) {
      const a = visual[i],
        b = visual[j];
      if (timeOverlap(a, b) <= 0.05 || overlapArea(rectOf(a), rectOf(b)) <= 1) continue;
      const before = front(a, b, (c) => c.z);
      const after = front(a, b, (c) => next.get(c.id) ?? c.z);
      if (before !== after) orderFlips.push({ a: a.id, b: b.id, before, after });
    }
  }
  const migrated: CompositionWithChildren = {
    ...comp,
    meta: { ...comp.meta, layerBands: LAYER_BANDS_VERSION },
    clips: comp.clips.map((c) => ({ ...c, z: next.get(c.id) ?? c.z })),
  };
  return {
    compositionId: comp.id,
    name: comp.name,
    alreadyBanded: isBanded(comp),
    changes,
    orderFlips,
    lintBefore: lintLayers(comp),
    lintAfter: lintLayers(migrated),
    changesLook: orderFlips.length > 0,
  };
}

/** Apply lint fixes to a clip list (pure; returns patches for the store). */
export function fixesToPatches(
  issues: LayerIssue[],
): Map<
  string,
  { z?: number; props?: Record<string, unknown>; unset?: string[]; durationSec?: number }
> {
  const out = new Map<
    string,
    { z?: number; props?: Record<string, unknown>; unset?: string[]; durationSec?: number }
  >();
  for (const i of issues) {
    for (const f of i.fix ?? []) {
      const cur = out.get(f.clipId) ?? {};
      if (f.op === "set_z") cur.z = f.z;
      if (f.op === "set_props") {
        cur.props = { ...(cur.props ?? {}), ...f.props };
        if (f.unset) cur.unset = [...(cur.unset ?? []), ...f.unset];
      }
      if (f.op === "resize") cur.durationSec = f.durationSec;
      out.set(f.clipId, cur);
    }
  }
  return out;
}
