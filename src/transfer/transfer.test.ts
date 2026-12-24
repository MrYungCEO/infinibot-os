import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { classifyStatePath } from "./components.js";
import { collect, decryptStream, encryptStream } from "./crypto.js";
import { exportBundle } from "./export.js";
import {
  findIncompleteImports,
  importBundle,
  inspectBundle,
  isComplete,
  migrateManifest,
  readImportState,
  recoverIncompleteImports,
  rollbackJournal,
  SimulatedCrashError,
  type PluginInstaller,
} from "./import.js";
import { readTar, TarWriter } from "./tar.js";
import { disarmLive, makePathRewriter, splitConfigSecrets } from "./transform.js";

const BOT_TOKEN = "123456:AAFAKE-telegram-bot-token-abcdefghijk";
const API_KEY = "sk-ant-fake-0123456789abcdefghij";
const GW_TOKEN = "gw-target-token-should-stay";
const PASS = "correct horse battery staple";

let root: string;

function write(file: string, data: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

function sqlite(file: string, rows: number, meta?: Record<string, unknown>) {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, v TEXT)",
  );
  for (let i = 0; i < rows; i += 1) db.prepare("INSERT INTO items (v) VALUES (?)").run(`row-${i}`);
  if (meta) {
    db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)");
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(
      "memory_index_meta_v1",
      JSON.stringify(meta),
    );
  }
  // Leave the DB open-style state: WAL not checkpointed (as on a live gateway).
  db.close();
}

function sqliteRows(file: string): number {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  const n = (db.prepare("SELECT COUNT(*) AS n FROM items").get() as { n: number }).n;
  db.close();
  return n;
}

function sha(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function listFiles(dir: string, base = dir): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p, base));
    else out.push(path.relative(base, p).split(path.sep).join("/"));
  }
  return out.sort();
}

/** A source instance with fixture data in every component. */
function makeSource(home: string) {
  const state = path.join(home, ".infinibot");
  const ws = path.join(home, "infinibot");
  const coderWs = path.join(home, "work", "coder-ws");
  write(
    path.join(state, "infinibot.json"),
    JSON.stringify(
      {
        meta: { lastTouchedVersion: "2026.11.14" },
        gateway: { port: 18789, auth: { mode: "token", token: "gw-source-token" } },
        models: { providers: { anthropic: { apiKey: API_KEY, maxTokens: 4096 } } },
        agents: {
          defaults: { workspace: ws },
          list: [
            { id: "main", default: true },
            {
              id: "coder",
              workspace: coderWs,
              tools: { profile: "coding", alsoAllow: ["claude_coder"] },
            },
          ],
        },
        channels: {
          telegram: { enabled: true, botToken: BOT_TOKEN, allowFrom: ["123456789"] },
          discord: { enabled: true, token: "discord-fake-token-zzzzzzzzzz" },
        },
        plugins: {
          entries: {
            infinitrade: { enabled: true },
            flypic: { enabled: true },
            "paid-pro": { enabled: true },
            "custom-x": { enabled: true },
          },
          installs: {
            flypic: {
              source: "registry",
              version: "2026.11.3",
              registryUrl: "https://cloud.infinibotos.com",
            },
            "paid-pro": {
              source: "registry",
              version: "1.2.0",
              registryUrl: "https://cloud.infinibotos.com",
            },
          },
        },
        cron: { enabled: true },
        integrations: {
          gmail: {
            accounts: [
              {
                email: "owner@example.com",
                clientId: "cid.apps.googleusercontent.com",
                clientSecret: "gmail-client-secret-x",
                refreshToken: "1//gmail-refresh-token-x",
              },
            ],
          },
        },
        localRuntimes: { llamacpp: { path: "/opt/llama" } },
      },
      null,
      2,
    ),
  );
  write(
    path.join(state, "agents/main/sessions/s1.jsonl"),
    `${JSON.stringify({ role: "user", text: "hi" })}\n${JSON.stringify({ role: "assistant", text: "hello" })}\n`,
  );
  write(
    path.join(state, "agents/main/sessions/s2.jsonl"),
    `${JSON.stringify({ role: "user", text: `see ${state}/reports/r1.md` })}\n`,
  );
  write(
    path.join(state, "agents/main/sessions/sessions.json"),
    JSON.stringify({
      "agent:main:main": { file: path.join(state, "agents/main/sessions/s1.jsonl") },
    }),
  );
  write(
    path.join(state, "agents/coder/sessions/c1.jsonl"),
    `${JSON.stringify({ role: "user", text: "build" })}\n`,
  );
  write(
    path.join(state, "agents/main/agent/auth-profiles.json"),
    JSON.stringify({ anthropic: { key: API_KEY } }),
  );
  write(path.join(state, "agents/main/agent/IDENTITY.md"), "# Main\n");
  sqlite(path.join(state, "memory/main.sqlite"), 5, {
    provider: "openai",
    model: "text-embedding-3-small",
    vectorDims: 1536,
  });
  write(path.join(state, "notes/idea.md"), "# Note\n");
  write(path.join(state, "ideas/i1.json"), JSON.stringify({ id: "i1" }));
  sqlite(path.join(state, "kanban.db"), 3);
  write(path.join(state, "reports/r1.md"), "# Report\n");
  write(path.join(state, "files/upload.bin"), crypto.randomBytes(3 * 1024 * 1024 + 17));
  write(path.join(state, "workflows/w1.json"), JSON.stringify({ id: "w1", steps: [] }));
  write(
    path.join(state, "cron/jobs.json"),
    JSON.stringify({ jobs: [{ id: "j1", schedule: "0 9 * * *" }] }),
  );
  write(path.join(state, "skills/my-skill/SKILL.md"), "---\nname: my-skill\n---\n");
  write(
    path.join(state, "mcp-servers.json"),
    JSON.stringify({
      servers: { gh: { command: "gh-mcp", env: { GITHUB_TOKEN: "ghp_fakefakefakefakefake" } } },
    }),
  );
  write(path.join(state, "extensions/custom-x/index.js"), "export default {};\n");
  write(
    path.join(state, "extensions/custom-x/package.json"),
    JSON.stringify({ name: "custom-x", version: "0.1.0" }),
  );
  write(
    path.join(state, "extensions/flypic/index.js"),
    "/* marketplace code — must not be copied */\n",
  );
  write(
    path.join(state, "plugin-data/infinitrade/copier/settings.json"),
    JSON.stringify({
      sources: [
        {
          id: "atm",
          name: "ATM SIGNALS",
          enabled: true,
          mode: "copy",
          live: {
            armed: true,
            armedAt: "2026-11-04T00:00:00Z",
            accountId: "acc1",
            phrase: "ARM LIVE",
          },
          sizing: { mode: "fixed", lots: 0.1 },
        },
        {
          id: "atm-r2",
          name: "ATM route 2",
          routeOf: "atm",
          enabled: true,
          mode: "copy",
          live: { armed: false },
        },
      ],
      autoTrade: { live: { armed: true, phrase: "ARM LIVE" } },
    }),
  );
  write(
    path.join(state, "plugin-data/infinitrade/copier/journal.json"),
    JSON.stringify([{ id: "t1" }, { id: "t2" }]),
  );
  write(
    path.join(state, "plugin-data/infinitrade/copier/strategy/reports.json"),
    JSON.stringify({ s1: { pf: 1.4 } }),
  );
  write(
    path.join(state, "plugin-data/infinitrade/omnitrade/indicators.json"),
    JSON.stringify([{ id: "ind1" }]),
  );
  write(
    path.join(state, "plugin-data/infinitrade/secrets/broker-logins.enc"),
    crypto.randomBytes(64),
  );
  write(path.join(state, "plugin-data/infinitrade/secrets/.key"), crypto.randomBytes(32));
  write(path.join(state, "plugin-data/flypic/history.json"), JSON.stringify({ jobs: 4 }));
  write(path.join(state, "voice.json"), JSON.stringify({ voice: "af_heart" }));
  write(path.join(state, "voice/clones/owner.json"), JSON.stringify({ ref: "clone-1" }));
  sqlite(path.join(state, "business-hub.db"), 7);
  write(path.join(state, "telegram/update-offset-default.json"), JSON.stringify({ offset: 991 }));
  write(path.join(state, "users/u1/notes/user-note.md"), "user note\n");
  write(path.join(state, "approvals/a1.json"), JSON.stringify({ id: "a1" }));
  write(path.join(state, "verification/run1/PROOF.md"), "proof\n");
  write(path.join(state, "media/img.png"), crypto.randomBytes(2048));
  write(path.join(state, "mystery-feature.json"), JSON.stringify({ x: 1 }));
  write(path.join(state, ".env"), "OPENAI_API_KEY=sk-fakeenvkey\n");
  write(path.join(state, "secure/vault/item.json"), JSON.stringify({ v: "vault-secret-value" }));
  // machine-specific (must NOT travel)
  write(path.join(state, "logs/gateway.log"), "log\n");
  write(path.join(state, "gateway.pid"), "999999\n");
  write(path.join(state, "identity/device.json"), JSON.stringify({ id: "device-1" }));
  write(path.join(state, "browser/Default/Cookies"), "cookie-db");
  write(path.join(state, "infinibot.json.bak"), "{}");
  write(path.join(state, "kanban.db-wal"), "");
  // workspaces
  write(path.join(ws, "AGENTS.md"), "# Agents\n");
  write(path.join(ws, "MEMORY.md"), "- remember: likes gold\n");
  write(path.join(ws, "memory/2026-11-14.md"), "today\n");
  write(path.join(ws, "node_modules/x/index.js"), "skip\n");
  write(path.join(coderWs, "NOTES.md"), `workspace at ${coderWs}\n`);
  return { home, state, ws, coderWs };
}

function fakeInstaller(log: string[]): PluginInstaller {
  return {
    async check(p) {
      if (p.id === "infinitrade") return { available: true, how: "bundled" };
      if (p.origin === "local") return { available: true, how: "bundle-code" };
      if (p.id === "paid-pro")
        return {
          available: true,
          how: "marketplace",
          needsEntitlement: true,
          entitled: false,
          reason: "licence needed",
        };
      if (p.origin === "marketplace")
        return { available: true, how: "marketplace", needsEntitlement: false };
      return { available: true, how: "bundled" };
    },
    async install(p) {
      log.push(`${p.id}@${p.version}`);
      return { ok: true, version: p.version };
    },
  };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ib-transfer-test-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("tar + crypto primitives", () => {
  it("round-trips long names, empty and large entries", async () => {
    const { PassThrough } = await import("node:stream");
    const pt = new PassThrough();
    const chunks: Buffer[] = [];
    pt.on("data", (c) => chunks.push(c));
    const w = new TarWriter(pt);
    const long = `${"deep/".repeat(40)}file-ünïcode.json`;
    const big = crypto.randomBytes(1024 * 1024 * 2 + 3);
    await w.addBuffer(long, Buffer.from("x"));
    await w.addBuffer("empty", Buffer.alloc(0));
    await w.addBuffer("big.bin", big);
    await w.finish();
    pt.end();
    const names: string[] = [];
    let bigBack: Buffer | null = null;
    for await (const e of readTar([Buffer.concat(chunks)])) {
      names.push(e.name);
      const body = Buffer.concat(
        await (async () => {
          const a: Buffer[] = [];
          for await (const c of e.body()) a.push(c);
          return a;
        })(),
      );
      if (e.name === "big.bin") bigBack = body;
    }
    expect(names).toEqual([long, "empty", "big.bin"]);
    expect(bigBack?.equals(big)).toBe(true);
  });

  it("encrypts in frames; wrong passphrase and truncation are rejected", async () => {
    const data = crypto.randomBytes(3 * 1024 * 1024 + 5);
    const enc = await collect(encryptStream([data], PASS));
    expect(enc.includes(data.subarray(0, 64))).toBe(false);
    expect((await collect(decryptStream([enc], PASS))).equals(data)).toBe(true);
    await expect(collect(decryptStream([enc], "wrong passphrase!"))).rejects.toThrow(
      /wrong passphrase/,
    );
    await expect(
      collect(decryptStream([enc.subarray(0, enc.length - 40)], PASS)),
    ).rejects.toThrow();
  });

  it("splits config secrets but leaves limits alone; disarms LIVE", () => {
    const { redacted, secrets } = splitConfigSecrets({
      a: { botToken: "t", maxTokens: 5, tokenizer: "cl100k" },
      mcp: { env: { X: "y" } },
    });
    expect(secrets.map((s) => s.path.join("."))).toEqual(["a.botToken", "mcp.env.X"]);
    expect((redacted as { a: { maxTokens: number; tokenizer: string } }).a.tokenizer).toBe(
      "cl100k",
    );
    const doc = { sources: [{ live: { armed: true, phrase: "ARM" } }], liveArmed: true };
    expect(disarmLive(doc)).toBe(2);
    expect(doc.sources[0]?.live).toEqual({ armed: false, disarmedBy: "instance-transfer" });
  });

  it("rewrites POSIX and Windows paths on boundaries only", () => {
    const rw = makePathRewriter([
      { from: "/home/a", to: "/data/home" },
      { from: "C:\\Users\\a", to: "/root" },
    ])!;
    expect(rw('"/home/a/x" "/home/ab/y"').text).toBe('"/data/home/x" "/home/ab/y"');
    expect(rw('{"p":"C:\\\\Users\\\\a\\\\infinibot\\\\x.md"}').text).toBe(
      '{"p":"/root/infinibot/x.md"}',
    );
  });

  it("writes JSON-escaped Windows target paths (win→win, posix→win) that still parse", () => {
    const w2w = makePathRewriter([
      { from: "C:\\Users\\old\\.infinibot", to: "C:\\Users\\sam\\.infinibot" },
    ])!;
    const doc1 = JSON.stringify(
      { ws: "C:\\Users\\old\\.infinibot\\workspace\\main", n: 1 },
      null,
      2,
    );
    const out1 = w2w(doc1, true).text;
    expect(JSON.parse(out1)).toEqual({ ws: "C:\\Users\\sam\\.infinibot\\workspace\\main", n: 1 });

    const p2w = makePathRewriter([
      { from: "/home/user/.infinibot", to: "C:\\Users\\sam\\.infinibot" },
    ])!;
    const doc2 = JSON.stringify({
      a: "/home/user/.infinibot/agents/main",
      b: ["/home/user/.infinibot"],
    });
    const parsed2 = JSON.parse(p2w(doc2, true).text) as { a: string; b: string[] };
    expect(parsed2.a).toBe("C:\\Users\\sam\\.infinibot/agents/main");
    expect(parsed2.b[0]).toBe("C:\\Users\\sam\\.infinibot");
    // non-JSON text keeps raw backslashes
    expect(p2w("dir=/home/user/.infinibot\n").text).toBe("dir=C:\\Users\\sam\\.infinibot\n");

    const w2p = makePathRewriter([{ from: "C:\\Users\\old", to: "/home/me" }])!;
    const doc3 = JSON.stringify({ p: "C:\\Users\\old\\notes\\a.md" });
    expect(JSON.parse(w2p(doc3, true).text)).toEqual({ p: "/home/me/notes/a.md" });
  });

  it("classifies the inventory", () => {
    expect(classifyStatePath("logs/a.log").skip).toBe(true);
    expect(classifyStatePath("identity/device.json").skip).toBe(true);
    expect(classifyStatePath("plugin-data/infinitrade/secrets/x.enc")).toMatchObject({
      component: "secrets",
      secret: true,
    });
    expect(classifyStatePath("agents/main/agent/auth-profiles.json")).toMatchObject({
      component: "secrets",
      secret: true,
    });
    expect(classifyStatePath("users/u1/notes/x.md").component).toBe("notes");
    expect(classifyStatePath("kanban.db-wal").skip).toBe(true);
    expect(classifyStatePath("brand-new-thing/x.json").component).toBe("other-state");
  });
});

describe("export → import round trip", () => {
  it("full encrypted round trip into a fresh instance: every component ✓, checksums equal", async () => {
    const src = makeSource(path.join(root, "src-home"));
    const bundle = path.join(root, "out", "full.ibbundle");
    const exp = await exportBundle({
      stateDir: src.state,
      homeDir: src.home,
      outPath: bundle,
      passphrase: PASS,
      bundledPluginsDir: path.join(root, "bundled"),
    });
    expect(fs.existsSync(bundle)).toBe(true);
    // Secrets never in plaintext anywhere in the bundle.
    const raw = gunzipSync(fs.readFileSync(bundle));
    for (const s of [
      BOT_TOKEN,
      API_KEY,
      "vault-secret-value",
      "sk-fakeenvkey",
      "ghp_fakefakefakefakefake",
    ]) {
      expect(raw.includes(Buffer.from(s))).toBe(false);
    }
    // Machine-specific files and marketplace plugin code are not in it.
    const names = exp.manifest.files.map((f) => f.p);
    expect(
      names.some(
        (n) =>
          n.includes("logs/") ||
          n.includes("identity/") ||
          n.includes("browser/") ||
          n.endsWith("gateway.pid"),
      ),
    ).toBe(false);
    expect(names.some((n) => n.includes("extensions/flypic/"))).toBe(false);
    expect(names).toContain("data/state/extensions/custom-x/index.js");
    expect(names).toContain("data/ws-main/MEMORY.md");
    expect(names).not.toContain("data/ws-main/node_modules/x/index.js");
    expect(exp.manifest.uncovered).toContain("mystery-feature.json");
    expect(exp.manifest.infinitrade).toMatchObject({
      present: true,
      sources: 1,
      routes: 1,
      armedOnSource: 2,
      journalEntries: 2,
    });
    expect(exp.manifest.memory[0]).toMatchObject({ model: "text-embedding-3-small" });

    // Fresh target with its own machine settings.
    const tHome = path.join(root, "tgt-home");
    const tState = path.join(tHome, ".infinibot");
    write(
      path.join(tState, "infinibot.json"),
      JSON.stringify({ gateway: { port: 19999, auth: { mode: "token", token: GW_TOKEN } } }),
    );
    const installs: string[] = [];
    const rep = await importBundle({
      bundlePath: bundle,
      stateDir: tState,
      homeDir: tHome,
      passphrase: PASS,
      pluginInstaller: fakeInstaller(installs),
      channels: { telegram: "move", discord: "copy" },
      targetEmbedding: { provider: "openai", model: "text-embedding-3-small" },
    });
    expect(rep.error).toBeUndefined();
    expect(rep.ok).toBe(true);
    expect(isComplete(rep) || rep.components.every((c) => c.status !== "fail")).toBe(true);
    for (const c of rep.components) expect(c.status, `${c.id}: ${c.note ?? ""}`).not.toBe("fail");
    expect(rep.components.find((c) => c.id === "agents")).toMatchObject({ status: "ok" });

    // Byte-identical files (everything not transformed).
    const same = [
      "files/upload.bin",
      "notes/idea.md",
      "skills/my-skill/SKILL.md",
      "plugin-data/infinitrade/copier/journal.json",
      "plugin-data/infinitrade/secrets/broker-logins.enc",
      "plugin-data/infinitrade/secrets/.key",
      "voice/clones/owner.json",
      "users/u1/notes/user-note.md",
      "secure/vault/item.json",
      ".env",
      "extensions/custom-x/index.js",
      "mystery-feature.json",
      "media/img.png",
    ];
    for (const f of same) expect(sha(path.join(tState, f)), f).toBe(sha(path.join(src.state, f)));
    expect(sha(path.join(tHome, "infinibot/MEMORY.md"))).toBe(sha(path.join(src.ws, "MEMORY.md")));
    // SQLite DBs: consistent snapshot incl. WAL rows.
    expect(sqliteRows(path.join(tState, "business-hub.db"))).toBe(7);
    expect(sqliteRows(path.join(tState, "kanban.db"))).toBe(3);
    expect(sqliteRows(path.join(tState, "memory/main.sqlite"))).toBe(5);
    // Machine stuff stayed home.
    expect(fs.existsSync(path.join(tState, "identity/device.json"))).toBe(false);
    expect(fs.existsSync(path.join(tState, "logs/gateway.log"))).toBe(false);
    expect(fs.existsSync(path.join(tState, "extensions/flypic"))).toBe(false);

    // Config: secrets restored, target machine keys kept, paths rewritten, channels move/copy.
    const cfg = JSON.parse(fs.readFileSync(path.join(tState, "infinibot.json"), "utf8"));
    expect(cfg.channels.telegram.botToken).toBe(BOT_TOKEN);
    expect(cfg.channels.telegram.enabled).toBe(true);
    expect(cfg.channels.discord.enabled).toBe(false);
    expect(cfg.models.providers.anthropic.apiKey).toBe(API_KEY);
    expect(cfg.models.providers.anthropic.maxTokens).toBe(4096);
    expect(cfg.gateway).toEqual({ port: 19999, auth: { mode: "token", token: GW_TOKEN } });
    expect(cfg.localRuntimes).toBeUndefined();
    expect(cfg.agents.defaults.workspace).toBe(path.join(tHome, "infinibot"));
    expect(cfg.agents.list[1].workspace).toBe(path.join(tHome, "work", "coder-ws"));
    const mcp = JSON.parse(fs.readFileSync(path.join(tState, "mcp-servers.json"), "utf8"));
    expect(mcp.servers.gh.env.GITHUB_TOKEN).toBe("ghp_fakefakefakefakefake");
    expect(fs.readFileSync(path.join(tState, "agents/main/sessions/s2.jsonl"), "utf8")).toContain(
      `${tState}/reports/r1.md`,
    );
    expect(fs.readFileSync(path.join(tHome, "work/coder-ws/NOTES.md"), "utf8")).toContain(
      path.join(tHome, "work", "coder-ws"),
    );

    // Infinitrade: identical apart from LIVE; nothing armed.
    const it2 = JSON.parse(
      fs.readFileSync(path.join(tState, "plugin-data/infinitrade/copier/settings.json"), "utf8"),
    );
    expect(it2.sources[0].live.armed).toBe(false);
    expect(it2.sources[0].live.phrase).toBeUndefined();
    expect(it2.sources[0].live.accountId).toBe("acc1");
    expect(it2.sources[0].sizing).toEqual({ mode: "fixed", lots: 0.1 });
    expect(it2.autoTrade.live.armed).toBe(false);
    expect(rep.infinitrade).toMatchObject({
      armedOnTarget: 0,
      stateIdentical: true,
      disarmedFlags: 2,
    });

    // Plugins: marketplace re-download, paid needs licence, local code copied.
    expect(installs).toEqual(["flypic@2026.11.3"]);
    expect(rep.plugins.find((p) => p.id === "paid-pro")?.error).toMatch(/licence/);
    expect(rep.checks.find((c) => c.id === "session")?.status).toBe("ok");
    expect(rep.checks.find((c) => c.id === "checksums")?.status).toBe("ok");
    expect(fs.existsSync(path.join(rep.rollbackDir!, "journal.jsonl"))).toBe(true);
  });

  it("without a passphrase secrets are skipped (never plaintext) and the import says so", async () => {
    const src = makeSource(path.join(root, "src-home"));
    const bundle = path.join(root, "nopass.ibbundle");
    const exp = await exportBundle({ stateDir: src.state, homeDir: src.home, outPath: bundle });
    expect(exp.manifest.secrets.encrypted).toBe(false);
    const raw = gunzipSync(fs.readFileSync(bundle));
    expect(raw.includes(Buffer.from(BOT_TOKEN))).toBe(false);
    expect(raw.includes(Buffer.from("vault-secret-value"))).toBe(false);
    const tState = path.join(root, "t/.infinibot");
    const rep = await importBundle({
      bundlePath: bundle,
      stateDir: tState,
      homeDir: path.join(root, "t"),
      pluginInstaller: fakeInstaller([]),
    });
    expect(rep.ok).toBe(true);
    const cfg = JSON.parse(fs.readFileSync(path.join(tState, "infinibot.json"), "utf8"));
    expect(cfg.channels.telegram.botToken).toBeUndefined();
    expect(JSON.stringify(cfg)).not.toContain("__IB_TRANSFER_SECRET__");
    // Required secrets the bundle didn't carry become "" (reconnect) so settings still load.
    expect(cfg.integrations.gmail.accounts[0]).toMatchObject({
      email: "owner@example.com",
      refreshToken: "",
      clientSecret: "",
    });
    expect(rep.warnings.join(" ")).toMatch(/reconnect needed/);
    expect(fs.existsSync(path.join(tState, "secure/vault/item.json"))).toBe(false);
    expect(rep.checks.find((c) => c.id === "secrets")?.status).toBe("warn");
  });

  it("wrong passphrase fails preflight and writes nothing", async () => {
    const src = makeSource(path.join(root, "src-home"));
    const bundle = path.join(root, "b.ibbundle");
    await exportBundle({
      stateDir: src.state,
      homeDir: src.home,
      outPath: bundle,
      passphrase: PASS,
    });
    const tState = path.join(root, "t/.infinibot");
    const rep = await importBundle({
      bundlePath: bundle,
      stateDir: tState,
      homeDir: path.join(root, "t"),
      passphrase: "not the passphrase",
      pluginInstaller: fakeInstaller([]),
    });
    expect(rep.ok).toBe(false);
    expect(rep.error).toMatch(/preflight failed/);
    expect(fs.existsSync(path.join(tState, "notes"))).toBe(false);
  });

  it("detects a tampered bundle", async () => {
    const src = makeSource(path.join(root, "src-home"));
    const bundle = path.join(root, "b.ibbundle");
    const exp = await exportBundle({
      stateDir: src.state,
      homeDir: src.home,
      outPath: bundle,
      components: ["notes"],
    });
    // Re-pack with one byte changed in notes/idea.md.
    const { PassThrough } = await import("node:stream");
    const { createGunzip, gzipSync } = await import("node:zlib");
    const pt = new PassThrough();
    const parts: Buffer[] = [];
    pt.on("data", (c) => parts.push(c));
    const w = new TarWriter(pt);
    const gz = createGunzip();
    fs.createReadStream(bundle).pipe(gz);
    for await (const e of readTar(gz)) {
      const a: Buffer[] = [];
      for await (const c of e.body()) a.push(c);
      let body = Buffer.concat(a);
      if (e.name.endsWith("notes/idea.md")) body = Buffer.from("# Tampered\n");
      await w.addBuffer(e.name, body);
    }
    await w.finish();
    pt.end();
    fs.writeFileSync(bundle, gzipSync(Buffer.concat(parts)));
    const ins = await inspectBundle(bundle);
    expect(exp.manifest.files.length).toBeGreaterThan(0);
    expect(ins.integrity.ok).toBe(false);
    expect(ins.integrity.mismatches.some((m) => m.endsWith("notes/idea.md"))).toBe(true);
  });

  it("rolls back a mid-import failure: the target is byte-for-byte unchanged", async () => {
    const src = makeSource(path.join(root, "src-home"));
    const bundle = path.join(root, "b.ibbundle");
    await exportBundle({
      stateDir: src.state,
      homeDir: src.home,
      outPath: bundle,
      passphrase: PASS,
    });
    const tHome = path.join(root, "tgt");
    const tState = path.join(tHome, ".infinibot");
    write(path.join(tState, "infinibot.json"), JSON.stringify({ gateway: { port: 1 } }));
    write(path.join(tState, "notes/idea.md"), "# target's own note\n");
    write(path.join(tState, "agents/main/sessions/old.jsonl"), '{"role":"user","text":"old"}\n');
    const before = new Map(listFiles(tState).map((f) => [f, sha(path.join(tState, f))]));
    const rep = await importBundle({
      bundlePath: bundle,
      stateDir: tState,
      homeDir: tHome,
      passphrase: PASS,
      pluginInstaller: fakeInstaller([]),
      defaultMode: "replace",
      failAfterFiles: 6,
    });
    expect(rep.ok).toBe(false);
    expect(rep.rolledBack).toBe(true);
    const after = new Map(
      listFiles(tState)
        .filter((f) => !f.startsWith("transfer/"))
        .map((f) => [f, sha(path.join(tState, f))]),
    );
    expect(after).toEqual(before);
    expect(fs.existsSync(path.join(tHome, "infinibot"))).toBe(false);
  });

  describe("crash mid-import: write-ahead journal, resume, boot recovery", () => {
    const tgtFiles = (dir: string) =>
      new Map(
        listFiles(dir)
          .filter((f) => !f.startsWith("transfer/"))
          .map((f) => [f, sha(path.join(dir, f))]),
      );
    const seedTarget = (tState: string) => {
      write(path.join(tState, "infinibot.json"), JSON.stringify({ gateway: { port: 1 } }));
      write(path.join(tState, "notes/idea.md"), "# target's own note\n");
      write(path.join(tState, "agents/main/sessions/old.jsonl"), '{"role":"user","text":"old"}\n');
    };

    it("a crash leaves the journal 'applying'; boot recovery RESUMES to the same result as a clean import", async () => {
      const src = makeSource(path.join(root, "src-home"));
      // A >1 MB session that mentions the source home → exercises the line-streamed rewrite.
      const big = Array.from({ length: 12000 }, (_, i) =>
        JSON.stringify({ role: "user", text: `turn ${i} in ${src.home}/infinibot/notes/x.md` }),
      ).join("\n");
      write(path.join(src.state, "agents/main/sessions/big.jsonl"), `${big}\n`);
      const bundle = path.join(root, "plain.ibbundle");
      await exportBundle({ stateDir: src.state, homeDir: src.home, outPath: bundle });
      const common = { pluginInstaller: fakeInstaller([]), defaultMode: "replace" as const };

      // Reference: a clean, uninterrupted import.
      const refHome = path.join(root, "ref");
      const refState = path.join(refHome, ".infinibot");
      seedTarget(refState);
      const ref = await importBundle({
        bundlePath: bundle,
        stateDir: refState,
        homeDir: refHome,
        ...common,
      });
      expect(ref.ok).toBe(true);

      const tHome = path.join(root, "tgt");
      const tState = path.join(tHome, ".infinibot");
      seedTarget(tState);
      await expect(
        importBundle({
          bundlePath: bundle,
          stateDir: tState,
          homeDir: tHome,
          ...common,
          crashAfterFiles: 7,
        }),
      ).rejects.toBeInstanceOf(SimulatedCrashError);
      const pending = await findIncompleteImports(tState);
      expect(pending).toHaveLength(1);
      expect(pending[0].state.status).toBe("applying");
      expect(pending[0].state.written).toBe(7);
      expect(pending[0].state.needsPassphrase).toBe(false);

      const res = await recoverIncompleteImports(tState, {
        importOverrides: { pluginInstaller: fakeInstaller([]), homeDir: tHome },
      });
      expect(res.map((r) => r.action)).toEqual(["resumed"]);
      expect(res[0].report?.ok).toBe(true);
      const resume = res[0].report?.checks.find((c) => c.id === "resume");
      expect(resume?.detail).toMatch(/7 file\(s\) already written were kept/);
      expect(isComplete(res[0].report!)).toBe(isComplete(ref));
      expect((await readImportState(pending[0].dir))?.status).toBe("done");
      expect(await findIncompleteImports(tState)).toHaveLength(0);
      // Byte-identical to the clean import (paths rewritten to each target's own home).
      const norm = (dir: string, home: string) =>
        new Map(
          listFiles(dir)
            .filter((f) => !f.startsWith("transfer/"))
            .map((f) => [
              f,
              crypto
                .createHash("sha256")
                .update(fs.readFileSync(path.join(dir, f), "utf8").split(home).join("<HOME>"))
                .digest("hex"),
            ]),
        );
      expect(norm(tState, tHome)).toEqual(norm(refState, refHome));
      const bigOut = fs.readFileSync(path.join(tState, "agents/main/sessions/big.jsonl"), "utf8");
      expect(bigOut.includes(src.home)).toBe(false);
      expect(bigOut.endsWith("\n")).toBe(true);
      expect(bigOut.split("\n").filter(Boolean)).toHaveLength(12000);
    });

    it("boot recovery ROLLS BACK when it can't resume (encrypted bundle, no passphrase): target byte-identical", async () => {
      const src = makeSource(path.join(root, "src-home"));
      const bundle = path.join(root, "enc.ibbundle");
      await exportBundle({
        stateDir: src.state,
        homeDir: src.home,
        outPath: bundle,
        passphrase: PASS,
      });
      const tHome = path.join(root, "tgt");
      const tState = path.join(tHome, ".infinibot");
      seedTarget(tState);
      const before = tgtFiles(tState);
      await expect(
        importBundle({
          bundlePath: bundle,
          stateDir: tState,
          homeDir: tHome,
          passphrase: PASS,
          pluginInstaller: fakeInstaller([]),
          defaultMode: "replace",
          crashAfterFiles: 9,
        }),
      ).rejects.toBeInstanceOf(SimulatedCrashError);
      expect(tgtFiles(tState)).not.toEqual(before);
      const res = await recoverIncompleteImports(tState);
      expect(res.map((r) => r.action)).toEqual(["rolled-back"]);
      expect(res[0].detail).toMatch(/passphrase/);
      expect(tgtFiles(tState)).toEqual(before);
      expect(fs.existsSync(path.join(tHome, "infinibot"))).toBe(false);
      expect(await findIncompleteImports(tState)).toHaveLength(0);
      // Recovery is idempotent: a second boot does nothing.
      expect(await recoverIncompleteImports(tState)).toEqual([]);
    });

    it("rolls back when the bundle is gone, and after 2 failed boot attempts", async () => {
      const src = makeSource(path.join(root, "src-home"));
      const bundle = path.join(root, "plain.ibbundle");
      await exportBundle({ stateDir: src.state, homeDir: src.home, outPath: bundle });
      const tHome = path.join(root, "tgt");
      const tState = path.join(tHome, ".infinibot");
      seedTarget(tState);
      const before = tgtFiles(tState);
      const crash = () =>
        importBundle({
          bundlePath: bundle,
          stateDir: tState,
          homeDir: tHome,
          pluginInstaller: fakeInstaller([]),
          defaultMode: "replace",
          crashAfterFiles: 5,
        }).catch((e) => e);
      expect(await crash()).toBeInstanceOf(SimulatedCrashError);
      const [{ dir, state }] = await findIncompleteImports(tState);
      fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ ...state, attempts: 2 }));
      const r1 = await recoverIncompleteImports(tState);
      expect(r1[0].action).toBe("rolled-back");
      expect(r1[0].detail).toMatch(/tried 2×/);
      expect(tgtFiles(tState)).toEqual(before);

      expect(await crash()).toBeInstanceOf(SimulatedCrashError);
      fs.renameSync(bundle, `${bundle}.gone`);
      const r2 = await recoverIncompleteImports(tState);
      expect(r2[0].action).toBe("rolled-back");
      expect(r2[0].detail).toMatch(/no longer on disk/);
      expect(tgtFiles(tState)).toEqual(before);
    });

    it("a running gateway re-saving its config after the import verified it is a note, not a failure", async () => {
      const src = makeSource(path.join(root, "src-home"));
      const bundle = path.join(root, "plain.ibbundle");
      await exportBundle({ stateDir: src.state, homeDir: src.home, outPath: bundle });
      const tHome = path.join(root, "tgt");
      const tState = path.join(tHome, ".infinibot");
      seedTarget(tState);
      const base = fakeInstaller([]);
      let resaved = 0;
      const installer: PluginInstaller = {
        ...base,
        async install(p, ctx) {
          // What a live gateway's hot reload / plugin agent reconcile does.
          const f = path.join(tState, "infinibot.json");
          const cfg = JSON.parse(fs.readFileSync(f, "utf8"));
          cfg.meta = { ...cfg.meta, lastTouchedAt: "resaved-by-gateway" };
          fs.writeFileSync(f, JSON.stringify(cfg, null, 2));
          resaved += 1;
          return base.install(p, ctx);
        },
      };
      const opts = {
        bundlePath: bundle,
        stateDir: tState,
        homeDir: tHome,
        pluginInstaller: installer,
        defaultMode: "replace" as const,
      };
      const running = await importBundle({ ...opts, allowRunning: true });
      expect(resaved).toBeGreaterThan(0);
      expect(running.ok).toBe(true);
      expect(running.warnings.some((w) => /re-saved by the running gateway/.test(w))).toBe(true);
    });

    it("write-ahead: a record whose original was never moved aside leaves the original; torn last line ignored", async () => {
      const tState = path.join(root, "wal", ".infinibot");
      const dir = path.join(tState, "transfer", "rollback", "imp-wal-test");
      write(path.join(tState, "keep.txt"), "original\n");
      write(path.join(tState, "new.txt"), "imported\n");
      write(path.join(tState, "moved.txt"), "imported over\n");
      write(path.join(dir, "files", "2-moved.txt"), "moved original\n");
      const tmpFile = path.join(tState, "big.db.ib-import-imp-wal-test");
      write(tmpFile, "half streamed");
      write(
        path.join(dir, "journal.jsonl"),
        [
          JSON.stringify({
            dest: path.join(tState, "keep.txt"),
            backup: path.join(dir, "files", "0-keep.txt"),
            existed: true,
          }),
          JSON.stringify({ dest: path.join(tState, "new.txt"), backup: null, existed: false }),
          JSON.stringify({
            dest: path.join(tState, "moved.txt"),
            backup: path.join(dir, "files", "2-moved.txt"),
            existed: true,
          }),
          JSON.stringify({ tmp: tmpFile }),
          '{"dest":"/torn',
        ].join("\n"),
      );
      const r = await rollbackJournal(dir);
      expect(r).toEqual({ restored: 1, removed: 1, untouched: 1 });
      expect(fs.readFileSync(path.join(tState, "keep.txt"), "utf8")).toBe("original\n");
      expect(fs.existsSync(path.join(tState, "new.txt"))).toBe(false);
      expect(fs.readFileSync(path.join(tState, "moved.txt"), "utf8")).toBe("moved original\n");
      expect(fs.existsSync(tmpFile)).toBe(false);
    });
  });

  it("channel copy imports switched off; move keeps it live", async () => {
    const src = makeSource(path.join(root, "src-home"));
    const bundle = path.join(root, "b.ibbundle");
    await exportBundle({
      stateDir: src.state,
      homeDir: src.home,
      outPath: bundle,
      passphrase: PASS,
      components: ["config", "secrets"],
    });
    for (const mode of ["copy", "move"] as const) {
      const tState = path.join(root, `t-${mode}/.infinibot`);
      const rep = await importBundle({
        bundlePath: bundle,
        stateDir: tState,
        homeDir: path.join(root, `t-${mode}`),
        passphrase: PASS,
        pluginInstaller: null,
        channels: { telegram: mode },
      });
      expect(rep.ok).toBe(true);
      const cfg = JSON.parse(fs.readFileSync(path.join(tState, "infinibot.json"), "utf8"));
      expect(cfg.channels.telegram.enabled).toBe(mode === "move");
      expect(cfg.channels.telegram.botToken).toBe(BOT_TOKEN);
      expect(rep.channels.find((c) => c.id === "telegram")?.mode).toBe(mode);
    }
  });

  it("merge keeps differing target files, takes append-only growth and empty placeholders", async () => {
    const src = makeSource(path.join(root, "src-home"));
    const bundle = path.join(root, "b.ibbundle");
    await exportBundle({
      stateDir: src.state,
      homeDir: src.home,
      outPath: bundle,
      components: ["notes", "agents", "business"],
    });
    const tState = path.join(root, "t/.infinibot");
    write(path.join(tState, "notes/idea.md"), "# target edit\n");
    write(path.join(tState, "ideas/i1.json"), "[]");
    write(
      path.join(tState, "agents/main/sessions/s1.jsonl"),
      `${JSON.stringify({ role: "user", text: "hi" })}\n`,
    );
    write(path.join(tState, "agents/main/sessions/target-only.jsonl"), "{}\n");
    sqlite(path.join(tState, "business-hub.db"), 0);
    const rep = await importBundle({
      bundlePath: bundle,
      stateDir: tState,
      homeDir: path.join(root, "t"),
      defaultMode: "merge",
      pluginInstaller: null,
    });
    expect(rep.ok).toBe(true);
    expect(fs.readFileSync(path.join(tState, "notes/idea.md"), "utf8")).toBe("# target edit\n");
    expect(JSON.parse(fs.readFileSync(path.join(tState, "ideas/i1.json"), "utf8"))).toEqual({
      id: "i1",
    });
    expect(
      fs
        .readFileSync(path.join(tState, "agents/main/sessions/s1.jsonl"), "utf8")
        .split("\n")
        .filter(Boolean),
    ).toHaveLength(2);
    expect(fs.existsSync(path.join(tState, "agents/main/sessions/target-only.jsonl"))).toBe(true);
    expect(sqliteRows(path.join(tState, "business-hub.db"))).toBe(7);
    expect(rep.components.find((c) => c.id === "notes")?.keptTarget).toBe(1);
  });

  it("merge into a target with its own Infinitrade files succeeds (kept files never fail the check)", async () => {
    const src = makeSource(path.join(root, "src-home"));
    const bundle = path.join(root, "it.ibbundle");
    await exportBundle({
      stateDir: src.state,
      homeDir: src.home,
      outPath: bundle,
      components: ["plugin-data:infinitrade"],
    });
    const tHome = path.join(root, "t");
    const tState = path.join(tHome, ".infinibot");
    // The receiving PC already uses Infinitrade: its own (different, unarmed) trading files.
    const tgtSettings = {
      sources: [{ id: "own", name: "Target source", enabled: true, live: { armed: false } }],
    };
    const it = path.join(tState, "plugin-data/infinitrade");
    write(path.join(it, "copier/settings.json"), JSON.stringify(tgtSettings));
    write(path.join(it, "copier/journal.json"), JSON.stringify([{ id: "target-trade" }]));
    write(path.join(it, "copier/strategy/reports.json"), JSON.stringify({ own: { pf: 2 } }));
    write(path.join(it, "omnitrade/indicators.json"), JSON.stringify([{ id: "target-ind" }]));
    const rep = await importBundle({
      bundlePath: bundle,
      stateDir: tState,
      homeDir: tHome,
      defaultMode: "merge",
      pluginInstaller: null,
    });
    expect(rep.error).toBeUndefined();
    expect(rep.ok).toBe(true);
    expect(rep.infinitrade.armedOnTarget).toBe(0);
    const check = rep.checks.find((c) => c.id === "infinitrade");
    expect(check).toBeDefined();
    expect(["ok", "warn"]).toContain(check?.status);
    expect(rep.checks.filter((c) => c.status === "fail")).toEqual([]);
    // Merge unions both copiers by id (nothing rolled back, nothing armed): the
    // target's own source stays and the source's sources/routes arrive.
    const merged = JSON.parse(fs.readFileSync(path.join(it, "copier/settings.json"), "utf8"));
    expect(merged.sources.map((x: { id: string }) => x.id)).toEqual(["own", "atm", "atm-r2"]);
    expect(
      merged.sources.every((x: { live?: { armed?: boolean } }) => x.live?.armed === false),
    ).toBe(true);
    expect(rep.keptPluginData?.[0]?.pluginId).toBe("infinitrade");
  });

  it("full import with Plugin data set to SKIP leaves the target's Infinitrade files and succeeds", async () => {
    const src = makeSource(path.join(root, "src-home"));
    const bundle = path.join(root, "full.ibbundle");
    await exportBundle({
      stateDir: src.state,
      homeDir: src.home,
      outPath: bundle,
      components: ["notes", "plugin-data"],
    });
    const tHome = path.join(root, "t");
    const tState = path.join(tHome, ".infinibot");
    const tgtSettings = { sources: [{ id: "own", enabled: true, live: { armed: false } }] };
    const it = path.join(tState, "plugin-data/infinitrade");
    write(path.join(it, "copier/settings.json"), JSON.stringify(tgtSettings));
    write(path.join(it, "copier/journal.json"), JSON.stringify([{ id: "target-trade" }]));
    write(path.join(it, "omnitrade/indicators.json"), JSON.stringify([{ id: "target-ind" }]));
    const rep = await importBundle({
      bundlePath: bundle,
      stateDir: tState,
      homeDir: tHome,
      defaultMode: "replace",
      modes: { "plugin-data": "skip" },
      pluginInstaller: null,
    });
    expect(rep.error).toBeUndefined();
    expect(rep.ok).toBe(true);
    expect(rep.infinitrade.armedOnTarget).toBe(0);
    // Nothing of Infinitrade was written, so nothing is compared: not even a warning.
    expect(rep.checks.find((c) => c.id === "infinitrade")?.status).toBe("ok");
    expect(rep.checks.filter((c) => c.status === "fail")).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(it, "copier/settings.json"), "utf8"))).toEqual(
      tgtSettings,
    );
  });

  it("selective + dry-run export", async () => {
    const src = makeSource(path.join(root, "src-home"));
    const dry = await exportBundle({
      stateDir: src.state,
      homeDir: src.home,
      dryRun: true,
      components: "full",
    });
    expect(dry.outPath).toBeNull();
    expect(dry.manifest.totals.files).toBeGreaterThan(20);
    expect(dry.manifest.secrets.configSecrets).toBeGreaterThan(0);
    const sel = await exportBundle({
      stateDir: src.state,
      homeDir: src.home,
      outPath: path.join(root, "notes.ibbundle"),
      components: ["notes"],
    });
    expect(new Set(sel.manifest.files.map((f) => f.c))).toEqual(new Set(["notes"]));
  });

  it("migrates a legacy `infinibot backup` zip (format v1) and refuses newer formats", async () => {
    const src = makeSource(path.join(root, "src-home"));
    const prev = process.env.INFINIBOT_STATE_DIR;
    process.env.INFINIBOT_STATE_DIR = src.state;
    let zip: string;
    try {
      const { createBackup } = await import("../infra/backup.js");
      zip = path.join(root, "legacy.zip");
      await createBackup({ outPath: zip, workspaceDir: src.ws });
    } finally {
      if (prev === undefined) delete process.env.INFINIBOT_STATE_DIR;
      else process.env.INFINIBOT_STATE_DIR = prev;
    }
    const tHome = path.join(root, "t");
    const tState = path.join(tHome, ".infinibot");
    const rep = await importBundle({
      bundlePath: zip,
      stateDir: tState,
      homeDir: tHome,
      pluginInstaller: null,
    });
    expect(rep.error).toBeUndefined();
    expect(rep.ok).toBe(true);
    expect(rep.checks.find((c) => c.id === "migration")?.detail).toMatch(/v1 zip/);
    expect(sha(path.join(tState, "notes/idea.md"))).toBe(
      sha(path.join(src.state, "notes/idea.md")),
    );
    expect(
      JSON.parse(fs.readFileSync(path.join(tState, "infinibot.json"), "utf8")).channels.telegram
        .botToken,
    ).toBe(BOT_TOKEN);
    expect(
      JSON.parse(
        fs.readFileSync(path.join(tState, "plugin-data/infinitrade/copier/settings.json"), "utf8"),
      ).sources[0].live.armed,
    ).toBe(false);
    expect(fs.readFileSync(path.join(tHome, "infinibot/MEMORY.md"), "utf8")).toContain(
      "likes gold",
    );
    expect(() => migrateManifest({ formatVersion: 99 } as never)).toThrow(/newer InfiniBot/);
  });

  it("refuses to write into a running gateway's state dir unless allowed", async () => {
    const src = makeSource(path.join(root, "src-home"));
    const bundle = path.join(root, "b.ibbundle");
    await exportBundle({
      stateDir: src.state,
      homeDir: src.home,
      outPath: bundle,
      components: ["notes"],
    });
    const tState = path.join(root, "t/.infinibot");
    write(path.join(tState, "gateway.pid"), String(process.ppid));
    const rep = await importBundle({
      bundlePath: bundle,
      stateDir: tState,
      homeDir: path.join(root, "t"),
      pluginInstaller: null,
    });
    expect(rep.ok).toBe(false);
    expect(rep.checks.find((c) => c.id === "running")?.status).toBe("fail");
    const rep2 = await importBundle({
      bundlePath: bundle,
      stateDir: tState,
      homeDir: path.join(root, "t"),
      pluginInstaller: null,
      allowRunning: true,
    });
    expect(rep2.ok).toBe(true);
  });
});

describe("selective transfer into an existing instance (cloud tenant case)", () => {
  it("plugin-data:<id> moves only that plugin; no-secret merge keeps the target's own keys", async () => {
    const src = makeSource(path.join(root, "src-home"));
    const bundle = path.join(root, "sel.ibbundle");
    const exp = await exportBundle({
      stateDir: src.state,
      homeDir: src.home,
      outPath: bundle,
      components: ["config", "plugin-data:infinitrade", "notes"],
    });
    expect(exp.manifest.files.some((f) => f.p.includes("plugin-data/flypic/"))).toBe(false);
    expect(
      exp.manifest.files.some((f) => f.p.includes("plugin-data/infinitrade/copier/settings.json")),
    ).toBe(true);
    const tHome = path.join(root, "tenant");
    const tState = path.join(tHome, ".infinibot");
    write(
      path.join(tState, "infinibot.json"),
      JSON.stringify({
        gateway: { port: 8080 },
        agents: {
          list: [{ id: "coder", tools: { allow: ["read", "exec"] } }, { id: "tenant-only" }],
        },
        models: { providers: { anthropic: { apiKey: "sk-tenant-own-key-123456" } } },
        channels: { telegram: { enabled: true, botToken: "tenant-bot-token" } },
      }),
    );
    write(path.join(tState, "plugin-data/flypic/history.json"), JSON.stringify({ tenant: true }));
    const rep = await importBundle({
      bundlePath: bundle,
      stateDir: tState,
      homeDir: tHome,
      pluginInstaller: null,
      defaultMode: "replace",
      modes: { config: "merge" },
    });
    expect(rep.ok).toBe(true);
    const cfg = JSON.parse(fs.readFileSync(path.join(tState, "infinibot.json"), "utf8"));
    expect(cfg.models.providers.anthropic.apiKey).toBe("sk-tenant-own-key-123456");
    expect(cfg.channels.telegram.botToken).toBe("tenant-bot-token");
    expect(cfg.channels.telegram.enabled).toBe(false); // copy → off
    // Same-id agent: the incoming definition wins whole (no allow + alsoAllow mix); target-only agents stay.
    expect(cfg.agents.list.map((a: { id: string }) => a.id).sort()).toEqual([
      "coder",
      "main",
      "tenant-only",
    ]);
    expect(cfg.agents.list.find((a: { id: string }) => a.id === "coder").tools).toEqual({
      profile: "coding",
      alsoAllow: ["claude_coder"],
    });
    // The tenant's other plugin data is untouched by a per-plugin replace.
    expect(
      JSON.parse(fs.readFileSync(path.join(tState, "plugin-data/flypic/history.json"), "utf8")),
    ).toEqual({ tenant: true });
    expect(
      JSON.parse(
        fs.readFileSync(path.join(tState, "plugin-data/infinitrade/copier/settings.json"), "utf8"),
      ).sources[0].live.armed,
    ).toBe(false);
  });
});
