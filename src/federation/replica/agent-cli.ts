/**
 * Standalone replica agent — the same engine as the gateway, bundled into one
 * file (dist/replica-agent.cjs) for satellites whose installed gateway
 * predates in-process replica sync (a read-only desktop install). Runs under
 * the desktop app's own runtime:
 *
 *   set ELECTRON_RUN_AS_NODE=1
 *   "C:\Program Files\InfiniBot\InfiniBot.exe" replica-agent.cjs --app "C:\Program Files\InfiniBot\resources\app" [--snapshot] [--loop 60]
 *
 * Auth: the satellite's own signed device credential
 * (<state>/federation/satellite-credential.json), sent only to the master URL
 * stored next to it. Nothing secret is printed or logged.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { issuesFromValidation, rawConfigDeps } from "./config-file.js";
import type { SqliteCtor } from "./journal.js";
import {
  installPluginBundle,
  listPluginIds,
  openReplicaNode,
  runSatelliteSync,
  snapshotStateDir,
} from "./sync.js";
import { exchangeUrlFromMasterUrl, postExchange } from "./transport.js";

type Args = {
  app?: string;
  stateDir: string;
  snapshot: boolean;
  loop: number;
  status: boolean;
  master?: string;
};

function parseArgs(argv: string[]): Args {
  const a: Args = {
    stateDir: process.env.INFINIBOT_STATE_DIR || path.join(os.homedir(), ".infinibot"),
    snapshot: false,
    loop: 0,
    status: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--app") a.app = argv[++i];
    else if (k === "--state-dir") a.stateDir = argv[++i]!;
    else if (k === "--snapshot") a.snapshot = true;
    else if (k === "--loop") a.loop = Number(argv[++i]) || 60;
    else if (k === "--status") a.status = true;
    else if (k === "--master") a.master = argv[++i];
  }
  return a;
}

function logLine(stateDir: string, msg: string): void {
  try {
    fs.mkdirSync(path.join(stateDir, "replica"), { recursive: true });
    fs.appendFileSync(
      path.join(stateDir, "replica", "agent.log"),
      `${new Date().toISOString()} ${msg}\n`,
    );
  } catch {
    /* best effort */
  }
}

function acquireLock(stateDir: string): (() => void) | null {
  const file = path.join(stateDir, "replica", "agent.lock");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    const st = fs.statSync(file);
    if (Date.now() - st.mtimeMs < 30 * 60_000) return null;
    fs.rmSync(file, { force: true });
  } catch {
    /* no lock */
  }
  try {
    fs.writeFileSync(file, String(process.pid), { flag: "wx" });
  } catch {
    return null;
  }
  return () => fs.rmSync(file, { force: true });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const appDir = args.app;
  const req = createRequire(appDir ? path.join(appDir, "package.json") : __filename);
  const Sqlite = req("better-sqlite3") as SqliteCtor;

  // Config parse/validate with THIS node's own gateway code (its schema).
  let parse: (raw: string) => unknown = (raw) => JSON.parse(raw);
  let validate: (cfg: unknown) => string[] = () => [];
  if (appDir) {
    try {
      const mod = (await import(
        pathToFileURL(path.join(appDir, "dist", "config", "config.js")).href
      )) as {
        parseConfigJson5?: (raw: string) => { ok: boolean; parsed?: unknown };
        validateConfigObjectWithPlugins?: (raw: unknown) => unknown;
        validateConfigObject?: (raw: unknown) => unknown;
      };
      if (mod.parseConfigJson5) {
        const p = mod.parseConfigJson5;
        parse = (raw) => {
          const r = p(raw);
          if (!r.ok) throw new Error("config parse failed");
          return r.parsed;
        };
      }
      const v = mod.validateConfigObjectWithPlugins ?? mod.validateConfigObject;
      if (v) validate = (cfg) => issuesFromValidation(v(cfg));
    } catch (err) {
      logLine(
        args.stateDir,
        `config module unavailable, plugin/agent entries deferred: ${String(err)}`,
      );
      validate = () => ["validator unavailable"];
    }
  }
  const pluginRoots = [
    appDir ? path.join(appDir, "extensions") : "",
    path.join(args.stateDir, "extensions"),
  ].filter(Boolean);
  const node = openReplicaNode({
    stateDir: args.stateDir,
    role: "satellite",
    Sqlite,
    log: {
      info: (m) => logLine(args.stateDir, m),
      warn: (m) => logLine(args.stateDir, `WARN ${m}`),
    },
    config: rawConfigDeps({
      file: path.join(args.stateDir, "infinibot.json"),
      parse,
      validate,
      pluginAvailable: (id) => listPluginIds(pluginRoots).includes(id),
    }),
  });

  if (args.status) {
    console.log(
      JSON.stringify({
        deviceId: node.engine.deviceId,
        seq: node.journal.currentSeq(),
        stores: node.journal.stats(),
        pending: node.journal.pendingCount(),
        master: node.journal.peer("master"),
      }),
    );
    node.close();
    return;
  }

  if (args.snapshot) {
    const snap = snapshotStateDir(args.stateDir, Sqlite, "pre-replica");
    logLine(
      args.stateDir,
      `snapshot ${snap.dest} files=${snap.files} dbs=${snap.dbs} errors=${snap.errors.length}`,
    );
    console.log(JSON.stringify({ snapshot: snap }));
  }

  const credFile = path.join(args.stateDir, "federation", "satellite-credential.json");
  const cred = JSON.parse(fs.readFileSync(credFile, "utf-8")) as {
    token?: unknown;
    masterUrl?: string;
  };
  const masterUrl = args.master ?? cred.masterUrl;
  if (!cred.token || !masterUrl)
    throw new Error("satellite is not paired (no credential/master url)");
  const url = exchangeUrlFromMasterUrl(masterUrl);

  const once = async () => {
    const release = acquireLock(args.stateDir);
    if (!release) {
      logLine(args.stateDir, "another replica agent run holds the lock; skipping");
      return { skipped: true };
    }
    try {
      const t0 = Date.now();
      const report = await runSatelliteSync(node, {
        post: (r) => postExchange(url, cred.token, r),
        havePlugins: () => listPluginIds(pluginRoots),
        installPlugin: (b) => installPluginBundle(args.stateDir, b),
        log: {
          info: (m) => logLine(args.stateDir, m),
          warn: (m) => logLine(args.stateDir, `WARN ${m}`),
        },
      });
      const line = `sync ok=${report.ok} rounds=${report.rounds} pushed=${report.pushed} pulled=${report.pulled} applied=${report.applied} deferred=${report.deferred} failed=${report.failed} installed=${report.installed.join(",") || "-"} ms=${Date.now() - t0}${report.error ? ` error=${report.error}` : ""}`;
      logLine(args.stateDir, line);
      return report;
    } finally {
      release();
    }
  };

  if (args.loop > 0) {
    for (;;) {
      try {
        await once();
      } catch (err) {
        logLine(args.stateDir, `WARN round failed: ${String(err)}`);
      }
      await new Promise((r) => setTimeout(r, args.loop * 1000));
    }
  }
  const report = await once();
  console.log(
    JSON.stringify({
      report,
      deviceId: node.engine.deviceId,
      pending: node.journal.pendingCount(),
    }),
  );
  node.close();
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(`replica-agent: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
