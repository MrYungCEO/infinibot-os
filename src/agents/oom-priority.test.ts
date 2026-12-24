import { describe, expect, it } from "vitest";

import { sweepOomPriority, type OomFs } from "./oom-priority.js";

function fakeProc(
  procs: Array<{ pid: number; ppid: number; uid: number; adj: number; cmd: string }>,
) {
  const adj = new Map(procs.map((p) => [p.pid, p.adj]));
  const writes: Array<[number, string]> = [];
  const fs: OomFs = {
    listPids: () => procs.map((p) => p.pid),
    read: (path) => {
      const [, pidS, file] = /^\/proc\/(\d+)\/(.+)$/.exec(path)!;
      const p = procs.find((x) => x.pid === Number(pidS));
      if (!p) throw new Error("ENOENT");
      if (file === "status")
        return `Name:\tx\nPPid:\t${p.ppid}\nUid:\t${p.uid}\t${p.uid}\t${p.uid}\t${p.uid}\n`;
      if (file === "oom_score_adj") return `${adj.get(p.pid)}\n`;
      if (file === "cmdline") return p.cmd.split(" ").join("\0");
      throw new Error("ENOENT");
    },
    write: (path, data) => {
      const pid = Number(/^\/proc\/(\d+)\//.exec(path)![1]);
      writes.push([pid, data]);
      adj.set(pid, Number(data));
    },
  };
  return { fs, writes, adj };
}

describe("sweepOomPriority", () => {
  it("raises agent children above the gateway; leaves gateway, ancestors, edge and root alone", () => {
    const { fs, writes } = fakeProc([
      { pid: 1, ppid: 0, uid: 0, adj: 0, cmd: "/fly/init" },
      {
        pid: 622,
        ppid: 1,
        uid: 1000,
        adj: -900,
        cmd: "bash /app/deploy/fly/gateway/entrypoint.sh",
      },
      { pid: 649, ppid: 622, uid: 1000, adj: -900, cmd: "infinibot-gateway" },
      { pid: 650, ppid: 622, uid: 1000, adj: -900, cmd: "node deploy/fly/gateway/edge.mjs" },
      { pid: 700, ppid: 649, uid: 1000, adj: -900, cmd: "claude -p task" },
      { pid: 701, ppid: 700, uid: 1000, adj: -900, cmd: "node /app/dist/cli/mcp-stdio.js" },
      { pid: 702, ppid: 1, uid: 1000, adj: 800, cmd: "tmux new-session" },
      { pid: 613, ppid: 1, uid: 0, adj: 0, cmd: "/.fly/hallpass" },
    ]);
    const changed = sweepOomPriority({ selfPid: 649, uid: 1000, childAdj: 500, fs });
    expect(changed.sort()).toEqual([700, 701]);
    expect(writes).toEqual([
      [700, "500"],
      [701, "500"],
    ]);
  });
  it("is idempotent", () => {
    const { fs } = fakeProc([
      { pid: 649, ppid: 1, uid: 1000, adj: -900, cmd: "infinibot-gateway" },
      { pid: 700, ppid: 649, uid: 1000, adj: -900, cmd: "codex exec" },
    ]);
    expect(sweepOomPriority({ selfPid: 649, uid: 1000, childAdj: 500, fs })).toEqual([700]);
    expect(sweepOomPriority({ selfPid: 649, uid: 1000, childAdj: 500, fs })).toEqual([]);
  });
});
