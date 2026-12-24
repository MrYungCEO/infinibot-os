/**
 * UI Forge bridge — loads the ui-forge viewer backend (plain ESM, no deps) at
 * runtime so Workspace can show UI Forge runs in its Live / Replay modes.
 *
 *   <UI_FORGE_ROOT>/viewer/lib/timeline.mjs    runs, snapshots, signatures, file resolution
 *   <UI_FORGE_ROOT>/viewer/lib/replay-api.mjs  CPU replay renders + their status
 *
 * UI_FORGE_ROOT defaults to ~/ui-forge. When the checkout is
 * missing everything degrades to
 * "unavailable" instead of throwing at import time.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export type ForgeLine = {
  at?: string;
  role?: string;
  text: string;
  detail?: string;
  kind?: string;
  slot?: string;
  round?: number;
  [key: string]: unknown;
};

export type ForgeShotSet = Record<string, Record<string, { viewport?: string; full?: string }>>;

export type ForgeRound = {
  round: number;
  overall: number | null;
  areas: Record<string, number> | null;
  judge?: string | null;
  independent: { overall: number; judge?: string; areas: Record<string, number> | null } | null;
  decision: string;
  tasks: Array<{ op: string; slot: string; component: string | null }>;
  shots: ForgeShotSet;
  interaction: string | null;
  measuredMotion?: number | null;
  pages?: Array<{ page: string; overall: number; summary: string }>;
};

export type ForgeReplays = Partial<
  Record<ReplayKey, { file: string; bytes: number; mtime: number }>
> & {
  status?: { state?: string; progress?: number; message?: string; [key: string]: unknown };
};

export type ForgeSnapshot = {
  id: string;
  title: string;
  brand?: string | null;
  type?: string | null;
  theme?: string | null;
  brief?: string;
  phase: string;
  round: number;
  best: { round: number; overall: number } | null;
  created?: string;
  updated?: string;
  live: boolean;
  pages: Array<{
    id: string;
    label: string;
    sections: Array<{ id: string; stem: string; component?: string }>;
  }>;
  slots?: Record<string, unknown>;
  rounds: ForgeRound[];
  areas: string[];
  lines: ForgeLine[];
  boxes: { rounds: Record<string, unknown>; source: Record<string, string> };
  hasBuild: boolean;
  replays: ForgeReplays;
  signature: string;
  /** mtime (ms) of the current app build; changes with every live rebuild. */
  builtAt?: number | null;
  [key: string]: unknown;
};

export type ForgeRunSummary = {
  id: string;
  title: string;
  phase: string;
  round: number;
  best: { round: number; overall: number } | null;
  live: boolean;
  source?: string;
  hasBuild?: boolean;
  created?: string;
  updated?: string;
  [key: string]: unknown;
};

export type TimelineModule = {
  FORGE_ROOT: string;
  EXT_RUNS_DIR: string;
  OUT_DIR: string;
  listRuns(): ForgeRunSummary[];
  runSnapshot(id: string): ForgeSnapshot;
  runSignature(id: string): string;
  runFile(id: string, rel: string): string | null;
  runDir(id: string): string;
};

export type ReplayVariant = "16x9" | "9x16";
/** Overlay depth baked into a replay video: sections only, + components, + elements (default, full). */
export type ReplayOverlay = "sections" | "components" | "elements";
/** File key: "16x9" / "9x16" = elements (full) overlays; "<v>.components" / "<v>.sections" = lighter levels. */
export type ReplayKey = ReplayVariant | `${ReplayVariant}.components` | `${ReplayVariant}.sections`;
export const REPLAY_KEYS: readonly ReplayKey[] = [
  "16x9",
  "9x16",
  "16x9.components",
  "9x16.components",
  "16x9.sections",
  "9x16.sections",
];
export function replayKey(variant: ReplayVariant, overlay: ReplayOverlay = "elements"): ReplayKey {
  return overlay === "elements" ? variant : `${variant}.${overlay}`;
}

export type ReplayModule = {
  startReplay(
    id: string,
    opts?: { variant?: ReplayVariant | "both"; force?: boolean; overlay?: ReplayOverlay },
  ): { started: boolean; pid?: number; status?: unknown };
  replayStatus(id: string): {
    status: { state?: string; progress?: number; message?: string } | null;
    files: Partial<Record<ReplayKey, string | null>>;
    [key: string]: unknown;
  };
};

export function forgeRoot(): string {
  const env = process.env.UI_FORGE_ROOT?.trim();
  return env ? path.resolve(env) : path.join(os.homedir(), "ui-forge");
}

type Loaded = {
  root: string;
  timeline: TimelineModule | null;
  replay: ReplayModule | null;
  error?: string;
};
let cached: Loaded | null = null;
let cachedAt = 0;
let overrideModules: { timeline: TimelineModule | null; replay: ReplayModule | null } | null = null;

/** Tests inject fake modules (null = back to the real loader). */
export function __setUiForgeModulesForTest(
  mods: { timeline: TimelineModule | null; replay: ReplayModule | null } | null,
): void {
  overrideModules = mods;
  cached = null;
}

async function load(): Promise<Loaded> {
  if (overrideModules) return { root: "test", ...overrideModules };
  const root = forgeRoot();
  // A missing checkout is re-probed every 30 s so installing ui-forge later works without a restart.
  if (cached && cached.root === root && (cached.timeline || Date.now() - cachedAt < 30_000))
    return cached;
  const tl = path.join(root, "viewer", "lib", "timeline.mjs");
  const rp = path.join(root, "viewer", "lib", "replay-api.mjs");
  let timeline: TimelineModule | null = null;
  let replay: ReplayModule | null = null;
  let error: string | undefined;
  try {
    if (fs.existsSync(tl)) timeline = (await import(pathToFileURL(tl).href)) as TimelineModule;
    else error = `UI Forge not found at ${root}`;
  } catch (err) {
    error = `UI Forge timeline failed to load: ${err instanceof Error ? err.message : String(err)}`;
  }
  try {
    if (fs.existsSync(rp)) replay = (await import(pathToFileURL(rp).href)) as ReplayModule;
  } catch {
    replay = null;
  }
  cached = { root, timeline, replay, error };
  cachedAt = Date.now();
  return cached;
}

export async function getTimeline(): Promise<TimelineModule> {
  const l = await load();
  if (!l.timeline) throw new Error(l.error ?? "UI Forge is not available on this host");
  return l.timeline;
}

export async function getReplayApi(): Promise<ReplayModule> {
  const l = await load();
  if (!l.replay) throw new Error("UI Forge replay renderer is not available on this host");
  return l.replay;
}

export async function uiForgeAvailable(): Promise<{
  available: boolean;
  root: string;
  error?: string;
}> {
  const l = await load();
  return { available: Boolean(l.timeline), root: l.root, error: l.timeline ? undefined : l.error };
}

export const FORGE_RUN_ID_RE = /^[\w.-]+$/;

export function assertRunId(value: unknown): string {
  if (typeof value !== "string" || !FORGE_RUN_ID_RE.test(value) || value.startsWith(".")) {
    throw new Error("runId is required");
  }
  return value;
}

// ── URL mapping (gateway HTTP route: workspace-forge-http.ts) ─────────

export const FORGE_HTTP_PREFIX = "/api/workspace/forge/";

const encodeRel = (rel: string) =>
  rel
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");

export function forgeFileUrl(runId: string, rel: string): string {
  return `${FORGE_HTTP_PREFIX}${encodeURIComponent(runId)}/file/${encodeRel(rel)}`;
}

export function forgeReplayUrl(runId: string, variant: ReplayKey, version?: number): string {
  return `${FORGE_HTTP_PREFIX}${encodeURIComponent(runId)}/replay/replay-${variant}.mp4${version ? `?v=${Math.round(version)}` : ""}`;
}

/** The run's built site, served as a folder so its relative assets resolve. */
export function forgeSiteUrl(runId: string): string {
  return `${FORGE_HTTP_PREFIX}${encodeURIComponent(runId)}/site/`;
}

export function forgeThumbUrl(runId: string, version: number): string {
  return `${FORGE_HTTP_PREFIX}${encodeURIComponent(runId)}/thumb?v=${Math.round(version)}`;
}

type MappedReplay = { url: string; bytes: number; mtime: number } | null;
export type MappedReplays = Record<ReplayKey, MappedReplay> & {
  status: { state?: string; progress?: number; message?: string; overlay?: ReplayOverlay } | null;
};

export function mapReplays(runId: string, r: ForgeReplays | undefined | null): MappedReplays {
  const one = (v: ReplayKey): MappedReplay => {
    const e = r?.[v];
    return e ? { url: forgeReplayUrl(runId, v, e.mtime), bytes: e.bytes, mtime: e.mtime } : null;
  };
  const st = r?.status;
  const out = {} as Record<ReplayKey, MappedReplay>;
  for (const k of REPLAY_KEYS) out[k] = one(k);
  const overlay = st?.overlay;
  return {
    ...out,
    status: st
      ? {
          state: st.state,
          progress: st.progress,
          message: st.message,
          ...(overlay === "sections" || overlay === "components" || overlay === "elements"
            ? { overlay }
            : {}),
        }
      : null,
  };
}

/** Imported (unscored) timelines produce "Judge: round N scored undefined" lines — drop them. */
export function cleanLines(lines: ForgeLine[]): ForgeLine[] {
  return lines.filter((l) => !(l.kind === "score" && /scored (undefined|null)\b/.test(l.text)));
}

/** Run-relative paths → gateway URLs; absolute paths never leave the gateway. */
export function mapSnapshot(snap: ForgeSnapshot) {
  const id = snap.id;
  const rounds = snap.rounds.map((r) => {
    const shots: ForgeShotSet = {};
    for (const [page, byW] of Object.entries(r.shots ?? {})) {
      for (const [w, v] of Object.entries(byW ?? {})) {
        (shots[page] ??= {})[w] = {
          ...(v.viewport ? { viewport: forgeFileUrl(id, v.viewport) } : {}),
          ...(v.full ? { full: forgeFileUrl(id, v.full) } : {}),
        };
      }
    }
    return { ...r, shots, interaction: r.interaction ? forgeFileUrl(id, r.interaction) : null };
  });
  const { slots, ...rest } = snap;
  return {
    ...rest,
    slotStatus: Object.fromEntries(
      Object.entries((slots ?? {}) as Record<string, { status?: string } | null>).map(([k, v]) => [
        k,
        v?.status ?? "",
      ]),
    ),
    lines: cleanLines(snap.lines),
    rounds,
    buildUrl: snap.hasBuild ? forgeFileUrl(id, "app/dist/index.html") : null,
    replays: mapReplays(id, snap.replays),
  };
}

export type MappedSnapshot = ReturnType<typeof mapSnapshot>;
