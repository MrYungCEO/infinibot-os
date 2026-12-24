import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { taskEnv, WorkRunner } from "./work-runner.js";

const g = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let root: string;
let remote: string;
let baseSha: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "fedrun-"));
  const seed = path.join(root, "seed");
  fs.mkdirSync(seed);
  g(seed, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(seed, "README"), "x\n");
  g(seed, "add", ".");
  g(seed, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
  baseSha = g(seed, "rev-parse", "HEAD");
  remote = path.join(root, "remote.git");
  g(root, "clone", "-q", "--bare", seed, remote);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

async function waitFor(fn: () => boolean, ms = 15000): Promise<void> {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("WorkRunner", () => {
  it("runs a command in its worktree, checkpoints, and reports synced on exit", async () => {
    const r = new WorkRunner({ stateDir: path.join(root, "devA"), deviceName: "devA" });
    const script = 'for i in 1 2 3; do echo "step $i" > "step$i.txt"; sleep 0.3; done';
    const res = await r.run({
      taskId: "job1",
      attempt: 1,
      title: "demo",
      repo: { remoteUrl: remote },
      baseSha,
      run: { kind: "command", cmd: "sh", args: ["-c", script] },
      checkpointEverySec: 2,
    });
    expect(res.ok).toBe(true);
    await waitFor(() => r.status(["job1"])[0]?.state === "exited");
    const st = r.status(["job1"])[0];
    expect(st.exitCode).toBe(0);
    expect(st.synced).toBe(true);
    expect(st.branch).toBe("fed/job1/deva");
    const files = g(remote, "ls-tree", "-r", "--name-only", "fed/job1/deva");
    expect(files).toContain("step3.txt");
    expect(st.lastCheckpointSha).toBe(g(remote, "rev-parse", "fed/job1/deva"));
    r.stopAll();
  });

  it("surfaces a bad base sha as a dispatch error", async () => {
    const r = new WorkRunner({ stateDir: path.join(root, "devA"), deviceName: "devA" });
    const res = await r.run({
      taskId: "bad",
      attempt: 1,
      title: "x",
      repo: { remoteUrl: remote },
      baseSha: "f".repeat(40),
      run: { kind: "command", cmd: "true" },
      checkpointEverySec: 5,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("not present");
  });

  it("after a device crash, flushes the interrupted job's work and marks it failed for resume", async () => {
    const stateDir = path.join(root, "devB");
    const r1 = new WorkRunner({ stateDir, deviceName: "devB" });
    await r1.run({
      taskId: "crash",
      attempt: 1,
      title: "c",
      repo: { remoteUrl: remote },
      baseSha,
      run: { kind: "command", cmd: "sleep", args: ["30"] },
      checkpointEverySec: 60,
    });
    const wt = r1.detail("crash")!.worktree!;
    fs.writeFileSync(path.join(wt, "half-done.txt"), "uncommitted at crash time\n");
    // Simulate the process dying: kill the child without letting r1 handle it.
    const pid = r1.detail("crash")!.pid!;
    r1.stopAll();
    // r1 is abandoned; a fresh process boots from the same state dir.
    const jobsFile = path.join(stateDir, "federation", "work", "jobs.json");
    const saved = JSON.parse(fs.readFileSync(jobsFile, "utf8"));
    expect(saved.jobs[0].state).toBe("running");
    process.kill(pid, "SIGKILL");
    // Rewrite to "running" in case r1's exit handler raced (the real crash case has no handler).
    saved.jobs[0].state = "running";
    fs.writeFileSync(jobsFile, JSON.stringify(saved));
    const r2 = new WorkRunner({ stateDir, deviceName: "devB" });
    await r2.ready;
    const st = r2.status(["crash"])[0];
    expect(st.state).toBe("failed");
    expect(st.error).toContain("interrupted");
    expect(g(remote, "show", "fed/crash/devb:half-done.txt")).toContain(
      "uncommitted at crash time",
    );
  });

  it("strips gateway secrets from task env", () => {
    const env = taskEnv(
      {
        PATH: "/bin",
        INFINIBOT_GATEWAY_PASSWORD: "x",
        INFINIBOT_STATE_DIR: "/s",
        OPENAI_API_KEY: "k",
      },
      { FED_TASK_ID: "1" },
    );
    expect(env.INFINIBOT_GATEWAY_PASSWORD).toBeUndefined();
    expect(env.INFINIBOT_STATE_DIR).toBeUndefined();
    expect(env.PATH).toBe("/bin");
    expect(env.FED_TASK_ID).toBe("1");
  });
});
