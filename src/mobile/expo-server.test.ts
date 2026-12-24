import { describe, expect, it } from "vitest";
import {
  buildExpoStartArgs,
  buildSystemdRunArgs,
  chooseFreePort,
  classifyExpoFailure,
  cleanPtyText,
  findReusableExpoServer,
  hostFitsMode,
  isExpoStartCmdline,
  judgeManifest,
  parseSsListeners,
  qrPng,
  qrSvg,
  tailscaleIpv4,
  waitForExpoReady,
  type ManifestHealth,
} from "./expo-server.js";

const SS = `LISTEN 0      4096                                127.0.0.1:8080       0.0.0.0:*
LISTEN 0      4096                100.64.0.1%tailscale0:8081       0.0.0.0:*
LISTEN 0      511                                         *:8082             *:*    users:(("node",pid=4192029,fd=84))
LISTEN 0      511                                         *:8083             *:*    users:(("node",pid=59413,fd=112))
LISTEN 0      511                                      [::]:18789          [::]:*    users:(("node",pid=1234,fd=30))`;

const manifest = (host: string, port: number) =>
  JSON.stringify({ launchAsset: { url: `http://${host}:${port}/index.bundle?platform=ios` } });

describe("parseSsListeners", () => {
  it("reads ports and the pids we can see (tailscale serve has none)", () => {
    const l = parseSsListeners(SS);
    expect(l.map((x) => x.port)).toEqual([8080, 8081, 8082, 8083, 18789]);
    expect(l.find((x) => x.port === 8081)!.pids).toEqual([]);
    expect(l.find((x) => x.port === 8082)!.pids).toEqual([4192029]);
  });
});

describe("judgeManifest (health = manifest for expo-platform: ios)", () => {
  it("builds exp:// from the advertised bundle host", () => {
    expect(judgeManifest(manifest("100.64.0.1", 8082), 8082)).toEqual({
      ok: true,
      host: "100.64.0.1",
      port: 8082,
      expUrl: "exp://100.64.0.1:8082",
    });
  });
  it("tunnel https manifests have no port", () => {
    const h = judgeManifest(
      JSON.stringify({ launchAsset: { url: "https://abc.exp.direct/index.bundle" } }),
      8081,
    );
    expect(h.expUrl).toBe("exp://abc.exp.direct");
  });
  it("rejects HTML / missing launchAsset", () => {
    expect(judgeManifest("<html>", 1).ok).toBe(false);
    expect(judgeManifest("{}", 1).ok).toBe(false);
  });
});

describe("findReusableExpoServer", () => {
  const procs: Record<number, { cmd: string; cwd: string }> = {
    4192029: {
      cmd: "node node_modules/.bin/expo start --lan --port 8082 --max-workers 2",
      cwd: "/p/mobile",
    },
    59413: { cmd: "node node_modules/.bin/expo start --lan --port 8083", cwd: "/other/mobile" },
    1234: { cmd: "node dist/entry.js gateway", cwd: "/p" },
  };
  const deps = (probe: (port: number) => ManifestHealth) => ({
    listeners: () => parseSsListeners(SS),
    readCmdline: (pid: number) => procs[pid]?.cmd ?? null,
    readCwd: (pid: number) => procs[pid]?.cwd ?? null,
    probe: async (port: number) => probe(port),
  });

  it("reuses the healthy server for the same project (the 8082 case)", async () => {
    const probed: number[] = [];
    const r = await findReusableExpoServer(
      "/p/mobile",
      "tailscale",
      "100.64.0.1",
      deps((port) => {
        probed.push(port);
        return judgeManifest(manifest("100.64.0.1", port), port);
      }),
    );
    expect(r).toEqual({
      port: 8082,
      pid: 4192029,
      host: "100.64.0.1",
      expUrl: "exp://100.64.0.1:8082",
    });
    // 8083 belongs to another project; the gateway isn't expo — neither is probed.
    expect(probed).toEqual([8082]);
  });

  it("ignores an unhealthy server", async () => {
    const r = await findReusableExpoServer(
      "/p/mobile",
      "tailscale",
      "100.64.0.1",
      deps(() => ({ ok: false, error: "ECONNREFUSED" })),
    );
    expect(r).toBeNull();
  });

  it("tailscale mode won't reuse a server advertising the LAN IP", async () => {
    const r = await findReusableExpoServer(
      "/p/mobile",
      "tailscale",
      "100.64.0.1",
      deps((port) => judgeManifest(manifest("192.168.1.20", port), port)),
    );
    expect(r).toBeNull();
  });

  it("recognises expo start command lines only", () => {
    expect(isExpoStartCmdline("node /x/node_modules/.bin/expo start --lan")).toBe(true);
    expect(isExpoStartCmdline("node /x/node_modules/@expo/cli/build/bin/cli start")).toBe(true);
    expect(isExpoStartCmdline("node dist/entry.js gateway")).toBe(false);
    expect(hostFitsMode("100.1.2.3", "lan")).toBe(true);
    expect(hostFitsMode("127.0.0.1", "lan")).toBe(false);
  });
});

describe("chooseFreePort", () => {
  it("skips listeners (incl. tailscale serve on 8081) without killing them", async () => {
    const busy = new Set(parseSsListeners(SS).map((l) => l.port));
    const port = await chooseFreePort(8081, { busy, isFree: async () => true });
    expect(port).toBe(8084);
  });
  it("also respects a bind test", async () => {
    const port = await chooseFreePort(8081, { isFree: async (p) => p >= 8090 });
    expect(port).toBe(8090);
  });
  it("returns null when the whole range is taken", async () => {
    expect(await chooseFreePort(8081, { span: 3, isFree: async () => false })).toBeNull();
  });
});

describe("waitForExpoReady + classifyExpoFailure (timeout/error surfacing)", () => {
  const clock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => void (t += ms) };
  };

  it("resolves ready once the manifest answers", async () => {
    let n = 0;
    const c = clock();
    const r = await waitForExpoReady({
      probe: async () =>
        ++n >= 3
          ? judgeManifest(manifest("100.1.1.1", 8084), 8084)
          : { ok: false, error: "ECONNREFUSED" },
      isAlive: () => true,
      timeoutMs: 60_000,
      ...c,
    });
    expect(r.ok).toBe(true);
  });

  it("times out (the 41 h hang) and keeps the real log in the error", async () => {
    const c = clock();
    const r = await waitForExpoReady({
      probe: async () => ({ ok: false, error: "ECONNREFUSED" }),
      isAlive: () => true,
      timeoutMs: 10_000,
      ...c,
    });
    expect(r).toMatchObject({ ok: false, reason: "timeout" });
    const f = classifyExpoFailure({
      reason: "timeout",
      timeoutMs: 10_000,
      log: [
        "[expo-runner] online",
        "Starting project at /p/mobile",
        "? Use port 8085 instead? » (Y/n)",
      ],
    });
    expect(f.kind).toBe("port-busy");
    expect(f.error).toContain("Use port 8085 instead?");
    const plain = classifyExpoFailure({
      reason: "timeout",
      timeoutMs: 10_000,
      log: ["Starting Metro Bundler"],
    });
    expect(plain.kind).toBe("timeout");
    expect(plain.error).toContain("within 10 s");
    expect(plain.error).toContain("Starting Metro Bundler");
  });

  it("reports an early exit with the cause", async () => {
    const r = await waitForExpoReady({
      probe: async () => ({ ok: false }),
      isAlive: () => false,
      timeoutMs: 10_000,
      ...clock(),
    });
    expect(r).toMatchObject({ ok: false, reason: "exited" });
    const f = classifyExpoFailure({
      reason: "exited",
      log: ["Error: ENOSPC: System limit for number of file watchers reached, watch '/x'"],
    });
    expect(f.kind).toBe("inotify");
    expect(
      classifyExpoFailure({ reason: "exited", log: ["Run npx expo login to continue"] }).kind,
    ).toBe("login-needed");
  });

  it("shows the error line, not the stack, and the pty exit code", () => {
    const f = classifyExpoFailure({
      reason: "exited",
      log: [
        "Starting Metro Bundler",
        "TypeError: Environment variable CI is not a boolean",
        "    at Object.boolish (/x/getenv/index.js:70:15)",
        'Script done on 2026-11-15 04:00:27+07:00 [COMMAND_EXIT_CODE="1"]',
      ],
    });
    expect(f.error).toContain("(code 1)");
    expect(f.error).toContain("TypeError: Environment variable CI");
    expect(f.error).not.toContain("at Object.boolish");
  });

  it("can be cancelled by Stop", async () => {
    const r = await waitForExpoReady({
      probe: async () => ({ ok: false }),
      isAlive: () => true,
      timeoutMs: 10_000,
      cancelled: () => true,
      ...clock(),
    });
    expect(r).toMatchObject({ ok: false, reason: "cancelled" });
  });
});

describe("spawn command", () => {
  it("runs the project-local expo in a pty inside its own user unit", () => {
    const args = buildSystemdRunArgs({
      unit: "infinibot-expo-8084-x",
      projectDir: "/p/mobile",
      expoBin: "/p/mobile/node_modules/.bin/expo",
      expoArgs: buildExpoStartArgs("tailscale", 8084),
      logPath: "/s/expo-8084.log",
      env: {
        PATH: "/node/bin:/usr/bin",
        REACT_NATIVE_PACKAGER_HOSTNAME: "100.64.0.1",
        SECRET_X: "nope",
      },
    });
    expect(args).toContain("--user");
    expect(args).toContain("--unit=infinibot-expo-8084-x");
    expect(args).toContain("--setenv=REACT_NATIVE_PACKAGER_HOSTNAME=100.64.0.1");
    expect(args.some((a) => a.includes("SECRET_X"))).toBe(false);
    expect(args.some((a) => a.startsWith("--setenv=CI"))).toBe(false);
    expect(args.slice(-4)).toEqual([
      "/usr/bin/script",
      "-qfc",
      "exec '/p/mobile/node_modules/.bin/expo' 'start' '--lan' '--port' '8084' '--max-workers' '2'",
      "/s/expo-8084.log",
    ]);
  });

  it("parses tailscale ip -4", () => {
    expect(tailscaleIpv4(() => ({ status: 0, stdout: "100.64.0.1\n" }))).toBe("100.64.0.1");
    expect(tailscaleIpv4(() => ({ status: 1, stdout: "" }))).toBeNull();
  });

  it("strips pty escape codes", () => {
    expect(cleanPtyText("\x1b[2K\x1b[1G› Metro waiting on \x1b[4mexp://1.2.3.4:8084\x1b[24m")).toBe(
      "› Metro waiting on exp://1.2.3.4:8084",
    );
  });
});

describe("QR", () => {
  it("renders SVG and a valid PNG", () => {
    expect(qrSvg("exp://100.64.0.1:8082")).toMatch(/^<svg[\s\S]*<path d="M/);
    const png = qrPng("exp://100.64.0.1:8082");
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(png.length).toBeGreaterThan(200);
  });
});
