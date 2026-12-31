import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { isKeepReadable, isPnpmInstall, runDiskJanitor } from "./janitor.js";

const DAY = 86_400_000;

function old(p: string, days: number) {
  const t = new Date(Date.now() - days * DAY);
  utimesSync(p, t, t);
}

describe("janitor tmp + logs steps", () => {
  it("dry run keeps everything; real run deletes only old, unused /tmp/ib-* scratch", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "janitor-tmp-"));
    const tmp = path.join(root, "tmp");
    const stateDir = path.join(root, "state");
    for (const n of ["ib-old", "IB-old2", "ib-new", "ib-inuse", "other-old"]) {
      mkdirSync(path.join(tmp, n, "sub"), { recursive: true });
      writeFileSync(path.join(tmp, n, "sub", "f"), "x".repeat(5000));
    }
    for (const n of ["ib-old", "IB-old2", "ib-inuse", "other-old"]) {
      old(path.join(tmp, n, "sub", "f"), 5);
      old(path.join(tmp, n, "sub"), 5);
      old(path.join(tmp, n), 5);
    }
    const procs = [{ pid: 7, cwd: "/", cmdline: `ffmpeg -i ${path.join(tmp, "ib-inuse")}/in.mp4` }];
    const dry = await runDiskJanitor({
      dryRun: true,
      steps: ["tmp"],
      tmpDir: tmp,
      stateDir,
      procs,
    });
    expect(
      dry.items
        .filter((i) => i.action === "would-delete")
        .map((i) => path.basename(i.path!))
        .sort(),
    ).toEqual(["IB-old2", "ib-old"]);
    expect(existsSync(path.join(tmp, "ib-old"))).toBe(true);

    const real = await runDiskJanitor({
      dryRun: false,
      steps: ["tmp"],
      tmpDir: tmp,
      stateDir,
      procs,
    });
    expect(existsSync(path.join(tmp, "ib-old"))).toBe(false);
    expect(existsSync(path.join(tmp, "IB-old2"))).toBe(false);
    expect(existsSync(path.join(tmp, "ib-new"))).toBe(true);
    expect(existsSync(path.join(tmp, "ib-inuse"))).toBe(true);
    expect(existsSync(path.join(tmp, "other-old"))).toBe(true);
    expect(real.items.find((i) => i.path?.endsWith("ib-inuse"))?.reasons?.[0]).toMatch(
      /in use by pid 7/,
    );
    rmSync(root, { recursive: true, force: true });
  });

  it("never deletes when the process scan is unavailable", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "janitor-noproc-"));
    const tmp = path.join(root, "tmp");
    mkdirSync(path.join(tmp, "ib-old"), { recursive: true });
    old(path.join(tmp, "ib-old"), 5);
    await runDiskJanitor({
      dryRun: false,
      steps: ["tmp"],
      tmpDir: tmp,
      stateDir: path.join(root, "s"),
      procs: null,
    });
    expect(existsSync(path.join(tmp, "ib-old"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it("gzips old coder logs + verification raw logs, keeps RESULT/verdict files readable", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "janitor-logs-"));
    const stateDir = path.join(root, "state");
    const run = path.join(stateDir, "subagents", "durable", "coder-x");
    mkdirSync(run, { recursive: true });
    writeFileSync(path.join(run, "stdout.log"), "line\n".repeat(10_000));
    writeFileSync(path.join(run, "meta.json"), "{}");
    old(path.join(run, "stdout.log"), 20);
    const ver = path.join(stateDir, "verification", "coder-x");
    mkdirSync(ver, { recursive: true });
    writeFileSync(path.join(ver, "build.log"), "b".repeat(300 * 1024));
    writeFileSync(path.join(ver, "RESULT.log"), "r".repeat(300 * 1024));
    writeFileSync(path.join(ver, "review-thread.jsonl"), "v".repeat(300 * 1024));
    for (const f of ["build.log", "RESULT.log", "review-thread.jsonl"]) old(path.join(ver, f), 20);
    const fresh = path.join(stateDir, "subagents", "durable", "coder-fresh");
    mkdirSync(fresh, { recursive: true });
    writeFileSync(path.join(fresh, "stdout.log"), "line\n".repeat(10_000));

    const dry = await runDiskJanitor({
      dryRun: true,
      steps: ["logs"],
      stateDir,
      aliveSessions: new Set(),
    });
    expect(dry.items.filter((i) => i.action === "would-gzip").length).toBe(2);
    expect(existsSync(path.join(run, "stdout.log"))).toBe(true);

    await runDiskJanitor({ dryRun: false, steps: ["logs"], stateDir, aliveSessions: new Set() });
    expect(existsSync(path.join(run, "stdout.log"))).toBe(false);
    expect(existsSync(path.join(run, "stdout.log.gz"))).toBe(true);
    expect(existsSync(path.join(ver, "build.log.gz"))).toBe(true);
    expect(readFileSync(path.join(ver, "RESULT.log"), "utf8").length).toBe(300 * 1024);
    expect(existsSync(path.join(ver, "review-thread.jsonl"))).toBe(true);
    expect(existsSync(path.join(fresh, "stdout.log"))).toBe(true);
    expect(isKeepReadable("verdict.json")).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it("docker step: strictly scopes to infinibot.managed=1 containers and never touches user containers, images, or volumes", async () => {
    const calls: string[] = [];
    const exec = (cmd: string, args: string[]) => {
      calls.push(`${cmd} ${args.join(" ")}`);
      return args[0] === "container" ? "Total reclaimed space: 1.5GB" : "";
    };
    const stateDir = mkdtempSync(path.join(os.tmpdir(), "janitor-docker-"));
    await runDiskJanitor({ dryRun: true, steps: ["docker"], stateDir, exec });
    expect(calls.some((c) => c.includes("prune"))).toBe(false);
    expect(calls.some((c) => c.includes("label=infinibot.managed=1"))).toBe(true);
    calls.length = 0;
    const r = await runDiskJanitor({ dryRun: false, steps: ["docker"], stateDir, exec });
    expect(calls).toContain(
      "docker container prune -f --filter label=infinibot.managed=1 --filter until=48h",
    );
    expect(calls.join("\n")).not.toMatch(/image prune|volume|system prune|-a\b/);
    expect(r.items.find((i) => i.action === "docker container prune")?.bytes).toBe(1.5e9);
    // Default janitor run must NEVER touch docker, pnpm, or npm
    calls.length = 0;
    await runDiskJanitor({ dryRun: false, stateDir, exec, repos: [], procs: [] });
    expect(calls).toEqual([]);
    rmSync(stateDir, { recursive: true, force: true });
  });

  it("pnpm step skips the weekly prune while a pnpm install runs", async () => {
    const stateDir = mkdtempSync(path.join(os.tmpdir(), "janitor-pnpm-"));
    const calls: string[] = [];
    const exec = (cmd: string, args: string[]) => (calls.push(`${cmd} ${args.join(" ")}`), "");
    const busy = await runDiskJanitor({
      dryRun: false,
      steps: ["pnpm"],
      stateDir,
      exec,
      procs: [{ pid: 9, cwd: "/x", cmdline: "node /usr/bin/pnpm install --frozen-lockfile" }],
    });
    expect(busy.items[0]).toMatchObject({ action: "skip" });
    expect(calls).toEqual([]);
    await runDiskJanitor({ dryRun: false, steps: ["pnpm"], stateDir, exec, procs: [] });
    expect(calls).toEqual(["pnpm store prune"]);
    // weekly: a second run right after skips
    await runDiskJanitor({ dryRun: false, steps: ["pnpm"], stateDir, exec, procs: [] });
    expect(calls).toEqual(["pnpm store prune"]);
    rmSync(stateDir, { recursive: true, force: true });
  });

  it("isPnpmInstall only matches pnpm itself, not a prompt that mentions it", () => {
    expect(
      isPnpmInstall("node /home/u/.nvm/versions/node/v22/bin/pnpm install --frozen-lockfile"),
    ).toBe(true);
    expect(isPnpmInstall("/usr/local/bin/pnpm --dir x add lodash")).toBe(true);
    expect(isPnpmInstall("pnpm i")).toBe(true);
    expect(isPnpmInstall("/home/u/.local/bin/claude -p run pnpm install then build")).toBe(false);
    expect(isPnpmInstall("node dist/entry.js gateway pnpm install")).toBe(false);
    expect(isPnpmInstall("pnpm build")).toBe(false);
  });
});
