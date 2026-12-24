#!/usr/bin/env node
/**
 * Disk janitor entry point (systemd user unit `infinibot-disk-janitor.service`).
 *
 *   node dist/infra/disk/janitor-cli.js [--dry-run] [--reason <why>]
 *        [--steps worktrees,tmp,docker,pnpm,npm,logs] [--grace-hours 24]
 *        [--strip-after-hours 12] [--json]
 *
 * One run at a time (lock file in <stateDir>/disk-janitor/lock). Writes
 * last-run.json / last-dry-run.json + runs.jsonl next to it and prints a summary.
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveStateDir } from "../../config/paths.js";
import {
  ALL_STEPS,
  formatJanitorSummary,
  janitorDir,
  runDiskJanitor,
  type JanitorStep,
} from "./janitor.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function loadCleanupConfig(): Promise<{
  enabled?: boolean;
  graceHours?: number;
  stripBuildOutputAfterHours?: number;
  protectedPaths?: string[];
}> {
  try {
    const { loadConfig } = await import("../../config/config.js");
    return loadConfig().agents?.defaults?.subagents?.worktreeCleanup ?? {};
  } catch {
    return {};
  }
}

async function main(): Promise<number> {
  const dryRun = process.argv.includes("--dry-run");
  const stateDir = resolveStateDir();
  const dir = janitorDir(stateDir);
  mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, "lock");
  if (existsSync(lock)) {
    const pid = Number.parseInt(readFileSync(lock, "utf8"), 10);
    if (Number.isFinite(pid) && pid !== process.pid && pidAlive(pid)) {
      console.log(`disk janitor already running (pid ${pid})`);
      return 0;
    }
  }
  writeFileSync(lock, String(process.pid));
  try {
    const cfg = await loadCleanupConfig();
    const steps = (
      arg("--steps")
        ?.split(",")
        .map((s) => s.trim()) as JanitorStep[] | undefined
    )?.filter((s) => ALL_STEPS.includes(s));
    // This CLI runs out of the live checkout's dist/: that checkout is protected too.
    const ownCheckout = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "..",
    );
    const num = (v: string | undefined) =>
      v !== undefined && Number.isFinite(Number(v)) ? Number(v) : undefined;
    const report = await runDiskJanitor({
      dryRun,
      steps,
      reason: arg("--reason") ?? (process.env.INVOCATION_ID ? "systemd-timer" : "manual"),
      stateDir,
      graceHours: num(arg("--grace-hours")) ?? cfg.graceHours,
      stripAfterHours: num(arg("--strip-after-hours")) ?? cfg.stripBuildOutputAfterHours,
      worktreeRemovalEnabled: cfg.enabled !== false,
      protectedPaths: [ownCheckout, ...(cfg.protectedPaths ?? [])],
      repos: [ownCheckout],
      log: (l) => console.log(`[disk-janitor] ${l}`),
    });
    if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
    else console.log(formatJanitorSummary(report));
    return 0;
  } finally {
    try {
      unlinkSync(lock);
    } catch {
      /* ignore */
    }
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error("[disk-janitor] failed:", err);
    process.exit(1);
  },
);
