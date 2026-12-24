import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { handleWorkspaceForgeHttpRequest } from "../../gateway/workspace-forge-http.js";
import { workspaceForgeHandlers } from "../../gateway/server-methods/workspace-forge.js";
import { groupForgeProjects, prepareRunApp, runReport, type ForgeProjectRun } from "./projects.js";
import { currentForgeJob, parseStartInput, startForgeRun } from "./start-run.js";
import { __setUiForgeModulesForTest, type TimelineModule } from "./ui-forge.js";

const run = (id: string, title: string, o: Partial<ForgeProjectRun> = {}): ForgeProjectRun => ({
  id,
  title,
  phase: "done",
  live: false,
  hasBuild: true,
  best: null,
  created: id.slice(0, 12),
  ...o,
});

describe("groupForgeProjects", () => {
  it("folds versions of one site into one project, newest first", () => {
    const projects = groupForgeProjects([
      run("202612190806-halden-field-recorder", "Halden R1"),
      run("202612190631-atelier-nord-v7", "Atelier Nord – 3D Architecture Studio"),
      run("202612190602-atelier-nord-v6", "Atelier Nord", { phase: "slots" }),
      run("202612190601-atelier-nord-v6", "atelier-nord-v6", { phase: "plan", hasBuild: false }),
      run("202612181935-atelier-nord", "Atelier Nord"),
    ]);
    expect(projects.map((p) => p.title)).toEqual(["Halden R1", "Atelier Nord"]);
    expect(projects[1]!.versions.map((v) => v.label)).toEqual(["v7", "v6 (2)", "v6", "v1"]);
    expect(projects[1]!.coverRunId).toBe("202612190631-atelier-nord-v7");
  });
  it("numbers repeat builds and merges different slugs with the same planned title", () => {
    const projects = groupForgeProjects([
      run("202612190443-halcyon-control", "Halcyon – Boutique Agency"),
      run("202612181730-halcyon-ai-agency", "Halcyon – Boutique Agency"),
      run("202612181521-halcyon-ai-agency", "Halcyon – Boutique Agency"),
    ]);
    expect(projects).toHaveLength(1);
    expect(projects[0]!.versions.map((v) => v.label)).toEqual(["v3", "v2", "v1"]);
  });
  it("opens an unfinished project on its newest finished build, and a live one on the live run", () => {
    const stopped = run("202612190643-desk", "Desk", { phase: "slots" });
    const done = run("202612190541-desk", "Desk");
    expect(groupForgeProjects([stopped, done])[0]!.coverRunId).toBe(done.id);
    const live = groupForgeProjects([
      run("202612200000-new", "New"),
      { ...stopped, live: true },
      done,
    ]);
    expect(live[0]!.live).toBe(true);
    expect(live[0]!.coverRunId).toBe(stopped.id);
  });
  it("names a run that was never planned after its slug", () => {
    const [p] = groupForgeProjects([run("202612190601-kettle-and-salt", "kettle-and-salt")]);
    expect(p!.title).toBe("Kettle And Salt");
  });
});

// ── With files ──────────────────────────────────────────────────────

let tmp: string;
let live: boolean;
const saved = { ...process.env };
const dir = (id = "r1") => path.join(tmp, "runs", id);

function put(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "forge-projects-"));
  live = false;
  process.env.UI_FORGE_ROOT = tmp;
  process.env.INFINIBOT_STATE_DIR = path.join(tmp, "state");
  __setUiForgeModulesForTest({
    timeline: {
      runDir: (id: string) => dir(id),
      listRuns: () => [{ ...run("other", "Other site"), round: 0, live }],
    } as unknown as TimelineModule,
    replay: null,
  });
  put(path.join(tmp, "secret.txt"), "secret");
  put(path.join(dir(), "state.json"), "state");
});
afterEach(() => {
  __setUiForgeModulesForTest(null);
  process.env = { ...saved };
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Raw request: fetch() would normalise ../ away before it reached the route. */
async function get(url: string, method = "GET") {
  const server = http.createServer((req, res) => void handleWorkspaceForgeHttpRequest(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    return await new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>(
      (resolve, reject) => {
        http
          .request({ port: (server.address() as AddressInfo).port, path: url, method }, (res) => {
            let body = "";
            res.on("data", (c) => (body += c));
            res.on("end", () => resolve({ status: res.statusCode!, body, headers: res.headers }));
          })
          .on("error", reject)
          .end();
      },
    );
  } finally {
    server.close();
  }
}
const SITE = "/api/workspace/forge/r1/site";

describe("site route", () => {
  it("serves the Vite build with its assets", async () => {
    put(path.join(dir(), "app/index.html"), '<script type="module" src="/src/main.tsx"></script>');
    put(path.join(dir(), "app/dist/index.html"), "built");
    put(path.join(dir(), "app/dist/assets/a.js"), "js");
    expect((await get(`${SITE}/`)).body).toBe("built");
    expect((await get(`${SITE}/about`)).status).toBe(404);
    const js = await get(`${SITE}/assets/a.js`);
    expect(js.headers["content-type"]).toContain("javascript");
    const bare = await get(SITE);
    expect([bare.status, bare.headers.location]).toEqual([302, "site/"]);
  });
  it("serves a plain-HTML app from app/ but not its dotfiles or packages", async () => {
    put(path.join(dir(), "app/index.html"), "plain");
    put(path.join(dir(), "app/.env"), "KEY");
    put(path.join(dir(), "app/node_modules/x/index.js"), "pkg");
    expect((await get(`${SITE}/`)).body).toBe("plain");
    expect((await get(`${SITE}/.env`)).status).toBe(404);
    expect((await get(`${SITE}/node_modules/x/index.js`)).status).toBe(404);
  });
  it("points root-relative links of the build at the route it is served from", async () => {
    const dist = path.join(dir(), "app/dist");
    put(
      path.join(dist, "index.html"),
      '<link href="/icon.svg"><a href="/kitchen">k</a><img src="/kit/a.webp">',
    );
    put(path.join(dist, "icon.svg"), "<svg/>");
    put(path.join(dist, "kit/a.webp"), "img");
    put(path.join(dist, "assets/a.css"), "i{background:url(/kit/a.webp)}");
    put(path.join(dist, "assets/a.js"), 'x=`/kit/${n}`;y="https://cdn.x/kit/a";z="//kit/a"');
    expect((await get(`${SITE}/`)).body).toBe(
      `<link href="${SITE}/icon.svg"><a href="/kitchen">k</a><img src="${SITE}/kit/a.webp">`,
    );
    expect((await get(`${SITE}/assets/a.css`)).body).toBe(`i{background:url(${SITE}/kit/a.webp)}`);
    const js = await get(`${SITE}/assets/a.js`);
    expect(js.body).toBe(`x=\`${SITE}/kit/\${n}\`;y="https://cdn.x/kit/a";z="//kit/a"`);
    expect(Number(js.headers["content-length"])).toBe(js.body.length);
    expect((await get(`${SITE}/kit/a.webp`)).body).toBe("img");
  });
  it("has no site for an app that was never built", async () => {
    put(path.join(dir(), "app/index.html"), '<script type="module" src="/src/main.tsx"></script>');
    expect((await get(`${SITE}/`)).status).toBe(404);
  });
  it("never leaves the site folder", async () => {
    put(path.join(dir(), "app/dist/index.html"), "built");
    fs.symlinkSync(path.join(tmp, "secret.txt"), path.join(dir(), "app/dist/link.txt"));
    for (const p of [
      "/../../state.json",
      "/%2e%2e/%2e%2e/state.json",
      "/..%2f..%2fstate.json",
      "/%2Fetc%2Fpasswd",
      "//etc/passwd",
      "/link.txt",
    ]) {
      const res = await get(SITE + p);
      expect([400, 403, 404], p).toContain(res.status);
    }
    expect((await get("/api/workspace/forge/..%2f../site/secret.txt")).status).toBe(400);
    expect((await get(`${SITE}/`, "POST")).status).toBe(405);
  });
});

describe("run files", () => {
  it("shortens the home folder in the report", () => {
    expect(runReport(dir())).toBeNull();
    put(path.join(dir(), "report.md"), `output: ${os.homedir()}/Portfolio/x`);
    expect(runReport(dir())).toBe("output: ~/Portfolio/x");
  });
  it("repairs a dead node_modules link and leaves a working one alone", () => {
    const kit = path.join(tmp, "kit/template/node_modules");
    const other = path.join(tmp, "other-kit");
    fs.mkdirSync(kit, { recursive: true });
    fs.mkdirSync(other);
    put(path.join(dir(), "app/index.html"), "x");
    const link = path.join(dir(), "app/node_modules");
    fs.symlinkSync(path.join(tmp, "gone"), link);
    expect(prepareRunApp(dir(), tmp)).toBe(path.join(dir(), "app"));
    expect(fs.readlinkSync(link)).toBe(kit);
    fs.unlinkSync(link);
    fs.symlinkSync(other, link);
    prepareRunApp(dir(), tmp);
    expect(fs.readlinkSync(link)).toBe(other);
  });
});

describe("starting a build", () => {
  const brief = "A calm landing page for a ceramics studio";

  /** Fake CLI: records its argv, names the run, then stays alive (or fails). */
  function fakeForge(body: string) {
    put(
      path.join(tmp, "bin/ui-forge.mjs"),
      `import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(path.join(tmp, "argv.json"))}, JSON.stringify(process.argv.slice(2)));${body}`,
    );
  }
  async function withModel<T>(fn: () => Promise<T>): Promise<T> {
    const server = http.createServer((_q, s) => s.end("{}"));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    put(
      path.join(tmp, "forge.config.json"),
      JSON.stringify({ roles: { coder: { baseUrl: `http://127.0.0.1:${port}/v1` } } }),
    );
    try {
      return await fn();
    } finally {
      server.close();
    }
  }
  const input = (o = {}) => parseStartInput({ brief, ...o });

  it("validates the brief and the reference link", () => {
    expect(() => parseStartInput({ brief: "site" })).toThrow(/Describe/);
    expect(() => input({ ref: "file:///etc/passwd" })).toThrow(/http/);
    expect(() => input({ ref: "--model evil" })).toThrow(/http/);
    expect(input({ brief: `--ref ${brief}` }).brief).toBe(`ref ${brief}`);
    expect(input({ ref: "https://example.com", type: "dashboard" })).toMatchObject({
      ref: "https://example.com/",
      type: "dashboard",
    });
  });

  it("starts the CLI detached, returns the run id and refuses a second build", async () => {
    fakeForge(`console.log('run: 202612191200-ceramics  dir: /x');setTimeout(() => {}, 20000);`);
    await withModel(async () => {
      const [a, b] = await Promise.allSettled([
        startForgeRun(input({ ref: "https://example.com/" })),
        startForgeRun(input()),
      ]);
      expect(b).toMatchObject({ status: "rejected", reason: { code: "FORGE_BUSY" } });
      if (a.status !== "fulfilled") throw a.reason;
      expect(a.value).toMatchObject({ runId: "202612191200-ceramics", state: "running" });
      expect(JSON.parse(fs.readFileSync(path.join(tmp, "argv.json"), "utf8"))).toEqual([
        "new",
        "--type",
        "website",
        "--brief",
        brief,
        "--ref",
        "https://example.com/",
      ]);
      await expect(startForgeRun(input())).rejects.toMatchObject({ code: "FORGE_BUSY" });
      process.kill(-a.value.pid);
      await expect.poll(() => currentForgeJob()!.state).toBe("done");
    });
  });

  it("reports why a build ended before it began", async () => {
    fakeForge(`console.error('ui-forge error: Error: could not open the page');process.exit(1);`);
    await withModel(async () => {
      const job = await startForgeRun(input());
      expect(job).toMatchObject({ state: "failed", runId: null, error: "could not open the page" });
    });
  });

  it("refuses while a build started elsewhere is live", async () => {
    fakeForge("");
    live = true;
    await withModel(async () => {
      await expect(startForgeRun(input())).rejects.toThrow(/Other site.*being built/);
    });
    expect(fs.existsSync(path.join(tmp, "argv.json"))).toBe(false);
  });

  it("says the local model is down, over RPC, without starting anything", async () => {
    fakeForge("");
    put(
      path.join(tmp, "forge.config.json"),
      JSON.stringify({ roles: { coder: { baseUrl: "http://127.0.0.1:1/v1" } } }),
    );
    let error: { code: string; message: string } | undefined;
    await workspaceForgeHandlers["workspace.forge.start"]!({
      params: { brief },
      respond: (_ok: boolean, _p: unknown, e: typeof error) => (error = e),
    } as never);
    expect(error).toMatchObject({ code: "FORGE_MODEL_DOWN" });
    expect(error!.message).toMatch(/Basalt, port 1\) isn't running/);
    expect(fs.existsSync(path.join(tmp, "argv.json"))).toBe(false);
  });
});
