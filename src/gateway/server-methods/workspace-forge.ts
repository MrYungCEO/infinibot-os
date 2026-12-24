/**
 * Workspace Live / Replay — UI Forge runs inside App Builder (Workspace).
 *
 *   workspace.forge.runs                         → { available, root, runs[], projects[], job } (projects = runs of one site)
 *   workspace.forge.report       { runId }       → { markdown | null }
 *   workspace.forge.openApp      { runId }       → { path, name } of the run's app, ready for directories.create
 *   workspace.forge.start        { brief, type?, ref? } → starts a build (one at a time) → job { runId | null, state }
 *   workspace.forge.startStatus                  → { job } for the last build started here
 *   workspace.forge.snapshot     { runId }       → snapshot (file paths mapped to /api/workspace/forge/… URLs)
 *   workspace.forge.subscribe    { runId }       → live follow; pushes 'workspace.forge.update' to this connection
 *   workspace.forge.unsubscribe  { runId? }      → stop following (all runs when runId is omitted)
 *   workspace.replay.render      { runId, variant?, force?, overlay? } → starts a niced CPU replay render (overlay: elements | components | sections)
 *   workspace.replay.status      { runId }       → { status, files: { '16x9' | '9x16' | '<v>.components' | '<v>.sections': url|null } }
 *   workspace.replay.importProject { directoryId } → converts a Workspace app's git timeline into an ext-run
 *   workspace.replay.importStatus  { runId? | directoryId? } → import job progress
 *
 * Backend: <UI_FORGE_ROOT>/viewer/lib/{timeline,replay-api}.mjs (src/workspace/forge/ui-forge.ts).
 * Files are served by src/gateway/workspace-forge-http.ts.
 */
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../../config/paths.js";
import { getDirectoryStore } from "../../directories/store.js";
import { listWorkspaceVersions } from "../../workspace/versions.js";
import {
  importJobFor,
  importJobs,
  startTimelineImport,
} from "../../workspace/forge/import-project.js";
import {
  coverShot,
  forgeProjectTitle,
  groupForgeProjects,
  prepareRunApp,
  runReport,
  siteRoot,
} from "../../workspace/forge/projects.js";
import {
  currentForgeJob,
  ForgeStartError,
  parseStartInput,
  startForgeRun,
} from "../../workspace/forge/start-run.js";
import { subscribeForgeRun, unsubscribeForgeRun } from "../../workspace/forge/live-hub.js";
import {
  assertRunId,
  forgeRoot,
  forgeSiteUrl,
  forgeThumbUrl,
  getReplayApi,
  getTimeline,
  mapReplays,
  mapSnapshot,
  uiForgeAvailable,
  forgeReplayUrl,
  REPLAY_KEYS,
  type ReplayKey,
  type ReplayOverlay,
  type ReplayVariant,
} from "../../workspace/forge/ui-forge.js";
import { isLocalPeer } from "./federation-files.js";
import type { GatewayRequestHandlers, RespondFn } from "./types.js";

export const WORKSPACE_FORGE_READ_METHODS = [
  "workspace.forge.runs",
  "workspace.forge.snapshot",
  "workspace.forge.report",
  "workspace.forge.startStatus",
  "workspace.forge.subscribe",
  "workspace.forge.unsubscribe",
  "workspace.replay.status",
  "workspace.replay.importStatus",
] as const;

export const WORKSPACE_FORGE_WRITE_METHODS = [
  "workspace.forge.start",
  "workspace.forge.openApp",
  "workspace.replay.render",
  "workspace.replay.importProject",
] as const;

function fail(respond: RespondFn, err: unknown, code = "WORKSPACE_FORGE_ERROR") {
  respond(false, undefined, { code, message: err instanceof Error ? err.message : String(err) });
}

function variantOf(v: unknown): ReplayVariant | "both" {
  return v === "9x16" || v === "both" ? v : "16x9";
}

function overlayOf(v: unknown): ReplayOverlay {
  return v === "sections" || v === "components" ? v : "elements";
}

/** Gateway URLs for a run's cover and built site (null when it has none yet). */
function runFiles(dir: string, runId: string): { thumbUrl: string | null; siteUrl: string | null } {
  const cover = coverShot(dir);
  return {
    thumbUrl: cover ? forgeThumbUrl(runId, cover.mtime) : null,
    siteUrl: siteRoot(dir) ? forgeSiteUrl(runId) : null,
  };
}

export const workspaceForgeHandlers: GatewayRequestHandlers = {
  "workspace.forge.runs": async ({ respond }) => {
    try {
      const avail = await uiForgeAvailable();
      if (!avail.available) {
        respond(true, { available: false, root: avail.root, error: avail.error, runs: [] });
        return;
      }
      const tl = await getTimeline();
      const job = currentForgeJob();
      const building = job?.state === "running" ? job.runId : null;
      const runs = tl.listRuns().map((r) => ({
        ...runFiles(tl.runDir(r.id), r.id),
        rounds: r.rounds ?? [],
        id: r.id,
        title: r.title,
        brand: r.brand ?? null,
        type: r.type ?? null,
        phase: r.phase,
        round: r.round,
        best: r.best,
        // A quiet build of ours is still live; one that crashed is not, whatever its files say.
        live: r.id === building || (r.live && !(job?.runId === r.id && job.state === "failed")),
        source: r.source ?? "ui-forge",
        hasBuild: Boolean(r.hasBuild),
        created: r.created,
        updated: r.updated,
        replays: mapReplays(r.id, r.replays as never),
      }));
      const projects = groupForgeProjects(runs.filter((r) => r.source === "ui-forge"));
      respond(true, { available: true, root: avail.root, runs, projects, job });
    } catch (err) {
      fail(respond, err);
    }
  },

  "workspace.forge.report": async ({ params, respond }) => {
    try {
      const runId = assertRunId(params.runId);
      const tl = await getTimeline();
      respond(true, { runId, markdown: runReport(tl.runDir(runId)) });
    } catch (err) {
      fail(respond, err);
    }
  },

  "workspace.forge.openApp": async ({ params, respond }) => {
    try {
      const runId = assertRunId(params.runId);
      const tl = await getTimeline();
      const runs = tl.listRuns().filter((r) => (r.source ?? "ui-forge") === "ui-forge");
      const run = runs.find((r) => r.id === runId);
      if (!run) throw new Error("This UI Forge build was not found");
      const job = currentForgeJob();
      if (job?.runId === runId ? job.state === "running" : run.live) {
        throw new Error("This site is still being built. Open it when the build is finished.");
      }
      const project = groupForgeProjects(runs).find((p) =>
        p.versions.some((v) => v.runId === runId),
      );
      const version = project?.versions.find((v) => v.runId === runId);
      const label = version && project!.versions.length > 1 ? ` ${version.label}` : "";
      respond(true, {
        runId,
        path: prepareRunApp(tl.runDir(runId), forgeRoot()),
        name: `${project?.title ?? forgeProjectTitle(run)}${label}`,
      });
    } catch (err) {
      fail(respond, err);
    }
  },

  "workspace.forge.start": async ({ params, respond }) => {
    try {
      respond(true, await startForgeRun(parseStartInput(params)));
    } catch (err) {
      fail(respond, err, err instanceof ForgeStartError ? err.code : undefined);
    }
  },

  "workspace.forge.startStatus": async ({ respond }) => {
    respond(true, { job: currentForgeJob() });
  },

  "workspace.forge.snapshot": async ({ params, respond }) => {
    try {
      const runId = assertRunId(params.runId);
      const tl = await getTimeline();
      respond(true, mapSnapshot(tl.runSnapshot(runId)));
    } catch (err) {
      fail(respond, err);
    }
  },

  "workspace.forge.subscribe": async ({ params, client, context, respond }) => {
    try {
      const runId = assertRunId(params.runId);
      const connId = client?.connId;
      if (!connId) throw new Error("subscribe needs a live connection");
      respond(true, await subscribeForgeRun(runId, connId, context.broadcast));
    } catch (err) {
      fail(respond, err);
    }
  },

  "workspace.forge.unsubscribe": async ({ params, client, respond }) => {
    const connId = client?.connId;
    const runId = typeof params.runId === "string" && params.runId ? params.runId : undefined;
    respond(true, { removed: connId ? unsubscribeForgeRun(connId, runId) : 0 });
  },

  "workspace.replay.render": async ({ params, respond }) => {
    try {
      const runId = assertRunId(params.runId);
      const api = await getReplayApi();
      const res = api.startReplay(runId, {
        variant: variantOf(params.variant),
        force: params.force === true,
        overlay: overlayOf(params.overlay),
      });
      respond(true, { runId, ...res });
    } catch (err) {
      fail(respond, err);
    }
  },

  "workspace.replay.status": async ({ params, respond }) => {
    try {
      const runId = assertRunId(params.runId);
      const api = await getReplayApi();
      const st = api.replayStatus(runId);
      const files = Object.fromEntries(REPLAY_KEYS.map((k) => [k, null])) as Record<
        ReplayKey,
        string | null
      >;
      for (const v of REPLAY_KEYS) {
        const f = st.files?.[v];
        if (f) {
          let mtime = 0;
          try {
            mtime = fs.statSync(f).mtimeMs;
          } catch {
            /* vanished between status and stat */
          }
          files[v] = forgeReplayUrl(runId, v, mtime);
        }
      }
      respond(true, { runId, status: st.status ?? null, files });
    } catch (err) {
      fail(respond, err);
    }
  },

  "workspace.replay.importProject": async ({ params, respond }) => {
    try {
      const directoryId =
        typeof params.directoryId === "string" && params.directoryId
          ? params.directoryId
          : typeof params.project === "string"
            ? params.project
            : "";
      if (!directoryId) throw new Error("directoryId is required");
      const entry = getDirectoryStore(resolveStateDir()).get(directoryId);
      if (!entry) throw new Error("Workspace app was not found");
      if (entry.peerId && !isLocalPeer(entry.peerId)) {
        throw new Error("Timelines can only be imported for apps on this machine");
      }
      const dirPath = path.resolve(entry.path.replace(/\\/g, "/"));
      if (!fs.existsSync(dirPath))
        throw new Error("Workspace directory does not exist on this host");
      const tl = await getTimeline();
      const job = startTimelineImport({
        directoryId,
        dirPath,
        name: entry.name || path.basename(dirPath),
        extRunsDir: tl.EXT_RUNS_DIR,
        checkpoints: listWorkspaceVersions(directoryId).map((v) => ({
          commit: v.commit,
          createdAt: v.createdAt,
          description: v.description,
        })),
        maxSteps:
          typeof params.maxSteps === "number" ? Math.max(2, Math.min(24, params.maxSteps)) : 12,
      });
      respond(true, job);
    } catch (err) {
      fail(respond, err);
    }
  },

  "workspace.replay.importStatus": async ({ params, respond }) => {
    if (typeof params.directoryId === "string" && params.directoryId) {
      respond(true, { job: importJobFor(params.directoryId) ?? null });
      return;
    }
    const runId = typeof params.runId === "string" ? params.runId : null;
    respond(true, {
      job: runId ? (importJobs().find((j) => j.runId === runId) ?? null) : null,
      jobs: importJobs(),
    });
  },
};
