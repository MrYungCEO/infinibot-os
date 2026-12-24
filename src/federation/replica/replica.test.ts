import Database from "better-sqlite3";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SqliteCtor } from "./journal.js";
import {
  compareVersions,
  decideIncoming,
  GENESIS_TS,
  hashValue,
  localChangeTimestamp,
  parseTimestampHint,
  planTombstones,
  stableStringify,
  tombstoneGroup,
} from "./merge.js";
import { isExcludedSqlite } from "./registry.js";
import {
  handleMasterExchange,
  installPluginBundle,
  listPluginIds,
  openReplicaNode,
  runSatelliteSync,
  snapshotStateDir,
  type ReplicaNode,
} from "./sync.js";
import { rawConfigDeps } from "./config-file.js";
import { exchangeUrlFromMasterUrl, postExchange } from "./transport.js";
import type { ExchangeRequest, JournalEntry, ReplicaChange } from "./types.js";

const Sqlite = Database as unknown as SqliteCtor;

// ── Pure merge rules ─────────────────────────────────────────────────────────

describe("replica merge rules", () => {
  const v = (updatedAt: number, deviceId: string, role: "master" | "satellite" = "satellite") => ({
    updatedAt,
    deviceId,
    role,
  });

  it("last writer wins; ties go to the master, then the higher deviceId", () => {
    expect(compareVersions(v(2, "a"), v(1, "b"))).toBeGreaterThan(0);
    expect(compareVersions(v(1, "a"), v(2, "b"))).toBeLessThan(0);
    expect(compareVersions(v(5, "a", "master"), v(5, "z"))).toBeGreaterThan(0);
    expect(compareVersions(v(5, "z"), v(5, "a"))).toBeGreaterThan(0);
    expect(compareVersions(v(5, "a"), v(5, "a"))).toBe(0);
  });

  it("decideIncoming applies newer versions and tombstones, skips stale/equal ones", () => {
    const local: JournalEntry = {
      store: "s",
      key: "k",
      hash: "h",
      updatedAt: 10,
      deviceId: "a",
      role: "satellite",
      deleted: false,
      seq: 1,
      src: "self",
    };
    const remote = (updatedAt: number, deleted = false): ReplicaChange => ({
      store: "s",
      key: "k",
      value: deleted ? null : { x: 1 },
      deleted,
      updatedAt,
      deviceId: "b",
      role: "satellite",
    });
    expect(decideIncoming(undefined, remote(1))).toBe("apply");
    expect(decideIncoming(local, remote(11))).toBe("apply");
    expect(decideIncoming(local, remote(11, true))).toBe("apply");
    expect(decideIncoming(local, remote(9))).toBe("skip");
    // A stale write never resurrects a newer tombstone.
    expect(decideIncoming({ ...local, deleted: true, updatedAt: 20 }, remote(15))).toBe("skip");
    // Same version but our copy was lost (suppressed wipe): take it back.
    expect(
      decideIncoming({ ...local, hash: "", deviceId: "b" }, { ...remote(10), deviceId: "b" }),
    ).toBe("apply");
  });

  it("never lets an empty store or a mass wipe tombstone a non-empty one", () => {
    expect(planTombstones({ previouslyLive: 10, missing: ["a", "b"], scannedCount: 8 })).toEqual({
      tombstone: ["a", "b"],
      suppressed: false,
    });
    expect(
      planTombstones({ previouslyLive: 10, missing: Array(10).fill("x"), scannedCount: 0 }),
    ).toMatchObject({
      suppressed: true,
      reason: "empty-store",
    });
    const many = Array.from({ length: 80 }, (_, i) => `k${i}`);
    expect(planTombstones({ previouslyLive: 100, missing: many, scannedCount: 20 })).toMatchObject({
      suppressed: true,
      reason: "mass-delete",
    });
    expect(
      planTombstones({ previouslyLive: 1000, missing: many, scannedCount: 920 }).suppressed,
    ).toBe(false);
    // Removing the last couple of items of a tiny group is a normal edit.
    expect(
      planTombstones({ previouslyLive: 2, missing: ["a", "b"], scannedCount: 0 }).suppressed,
    ).toBe(false);
    expect(tombstoneGroup('r\u0000contacts\u0000["c1"]')).toBe("r\u0000contacts");
    expect(tombstoneGroup("c:main")).toBe("_");
  });

  it("timestamps genesis records low and later edits at/after their hint", () => {
    expect(localChangeTimestamp({ genesis: true, now: 100 })).toBe(GENESIS_TS);
    expect(localChangeTimestamp({ genesis: true, hint: 50, now: 100 })).toBe(50);
    expect(localChangeTimestamp({ genesis: false, previous: 40, hint: 60, now: 100 })).toBe(60);
    expect(localChangeTimestamp({ genesis: false, previous: 40, hint: 30, now: 100 })).toBe(100);
    expect(localChangeTimestamp({ genesis: false, previous: 200, now: 100 })).toBe(201);
  });

  it("hashes are key-order independent and parses timestamp columns", () => {
    expect(stableStringify({ b: 1, a: [1, { d: 2, c: 3 }] })).toBe('{"a":[1,{"c":3,"d":2}],"b":1}');
    expect(hashValue({ a: 1, b: 2 })).toBe(hashValue({ b: 2, a: 1 }));
    expect(parseTimestampHint(1_700_000_000)).toBe(1_700_000_000_000);
    expect(parseTimestampHint(1_700_000_000_123)).toBe(1_700_000_000_123);
    expect(parseTimestampHint("2026-12-11 10:00:00")).toBe(Date.parse("2026-12-11T10:00:00Z"));
    expect(parseTimestampHint(null)).toBeUndefined();
  });

  it("keeps execution queues, indexes, secrets and trading state node-local", () => {
    for (const rel of [
      "queue.db",
      "sessions-search.sqlite",
      "memory/main.sqlite",
      "credits/ledger.db",
      "kanban.db",
      "plugin-data/infinitrade/copier/state.db",
      "plugin-data/x/secrets/k.db",
      "backups-content-intel-pre-growth-1115.db",
    ])
      expect(isExcludedSqlite(rel), rel).toBe(true);
    for (const rel of [
      "business-hub.db",
      "agency-operations/agency.db",
      "plugin-data/infinitrade/omnitrade/signals.db",
    ])
      expect(isExcludedSqlite(rel), rel).toBe(false);
  });
});

// ── Two/three simulated nodes ────────────────────────────────────────────────

type Sim = { dir: string; node: ReplicaNode; online: boolean };

let root: string;
let clock: number;
const now = () => clock;

function mkState(name: string, seed: (dir: string) => void): string {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, "ui"), { recursive: true });
  fs.mkdirSync(path.join(dir, "plugin-data", "demo"), { recursive: true });
  fs.mkdirSync(path.join(dir, "extensions"), { recursive: true });
  seed(dir);
  return dir;
}

function hubDb(dir: string): Database.Database {
  const db = new Database(path.join(dir, "business-hub.db"));
  db.exec(
    "CREATE TABLE IF NOT EXISTS contacts (id TEXT PRIMARY KEY, name TEXT, updated_at INTEGER);" +
      "CREATE TABLE IF NOT EXISTS funnels (id TEXT PRIMARY KEY, name TEXT, steps TEXT, updated_at INTEGER);",
  );
  return db;
}

function names(dir: string, table = "contacts"): string[] {
  const db = new Database(path.join(dir, "business-hub.db"), { readonly: true });
  try {
    return (db.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as Array<{ id: string }>).map(
      (r) => r.id,
    );
  } finally {
    db.close();
  }
}

function writeCfg(dir: string, cfg: unknown): void {
  fs.writeFileSync(path.join(dir, "infinibot.json"), JSON.stringify(cfg, null, 2));
}

function readCfg(dir: string): any {
  return JSON.parse(fs.readFileSync(path.join(dir, "infinibot.json"), "utf-8"));
}

function contacts(dir: string): string[] {
  try {
    return (
      JSON.parse(fs.readFileSync(path.join(dir, "ui", "agent-contacts.json"), "utf-8"))
        .contacts as Array<{
        agentId: string;
      }>
    ).map((c) => c.agentId);
  } catch {
    return [];
  }
}

function open(dir: string, role: "master" | "satellite"): ReplicaNode {
  return openReplicaNode({
    stateDir: dir,
    role,
    Sqlite,
    now,
    config: rawConfigDeps({
      file: path.join(dir, "infinibot.json"),
      parse: (raw) => JSON.parse(raw),
      // Toy validator: agents need a string id.
      validate: (cfg: any) =>
        (cfg?.agents?.list ?? [])
          .filter((a: any) => typeof a.id !== "string")
          .map(() => "agents.list: id"),
      pluginAvailable: (id) => listPluginIds([path.join(dir, "extensions")]).includes(id),
    }),
  });
}

let master: Sim;
let satA: Sim;
let satB: Sim;

function masterDeps() {
  return {
    enabledPlugins: () =>
      Object.entries(readCfg(master.dir).plugins?.entries ?? {})
        .filter(([, e]: any) => e?.enabled === true)
        .map(([id]) => id),
    pluginDir: (id: string) => {
      const d = path.join(master.dir, "extensions", id);
      return fs.existsSync(d) ? d : null;
    },
  };
}

async function sync(sat: Sim) {
  return runSatelliteSync(
    sat.node,
    {
      post: async (req: ExchangeRequest) => {
        if (!sat.online || !master.online) throw new Error("offline");
        // Round-trip through JSON like the wire does.
        const res = handleMasterExchange(
          master.node,
          JSON.parse(JSON.stringify(req)),
          masterDeps(),
        );
        return JSON.parse(JSON.stringify(res));
      },
      havePlugins: () => listPluginIds([path.join(sat.dir, "extensions")]),
      installPlugin: (b) => installPluginBundle(sat.dir, b),
    },
    { pageSize: 3 },
  );
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "replica-test-"));
  clock = 1_800_000_000_000;
  const mdir = mkState("master", (dir) => {
    const db = hubDb(dir);
    const ins = db.prepare("INSERT INTO contacts VALUES (?, ?, ?)");
    ins.run("c1", "Ada", 1_799_000_000_000);
    ins.run("c2", "Bo", 1_799_000_000_000);
    ins.run("c3", "Cy", 1_799_000_000_000);
    db.prepare("INSERT INTO funnels VALUES (?, ?, ?, ?)").run(
      "f1",
      "IG → DM → Call",
      '["ig","dm","call"]',
      1,
    );
    db.exec("CREATE TABLE deals (id TEXT PRIMARY KEY, value INTEGER)");
    db.prepare("INSERT INTO deals VALUES ('d1', 500)").run();
    db.close();
    fs.writeFileSync(
      path.join(dir, "ui", "agent-contacts.json"),
      JSON.stringify({
        version: 1,
        contacts: [
          { agentId: "main", pinnedAt: 3 },
          { agentId: "cmo", pinnedAt: 1 },
          { agentId: "cdo", pinnedAt: 2 },
        ],
        readAt: {},
        updatedAt: 5,
      }),
    );
    fs.writeFileSync(
      path.join(dir, "plugin-data", "demo", "offers.json"),
      '{"offers":["starter"]}',
    );
    fs.mkdirSync(path.join(dir, "extensions", "demo"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "extensions", "demo", "infinibot.plugin.json"),
      '{"id":"demo"}',
    );
    fs.writeFileSync(path.join(dir, "extensions", "demo", "index.js"), "export default {}");
    writeCfg(dir, {
      federation: { mode: "master" },
      gateway: { port: 18789 },
      agents: {
        list: [
          { id: "main", name: "INFINI" },
          { id: "cmo", name: "CMO" },
          { id: "cdo", name: "CDO" },
        ],
      },
      plugins: { entries: { demo: { enabled: true, config: { apiKey: "k" } } } },
    });
  });
  const sat = (name: string) =>
    mkState(name, (dir) => {
      hubDb(dir).close(); // older/empty schema: contacts + funnels only, no deals table
      writeCfg(dir, {
        federation: { mode: "satellite" },
        gateway: { port: 18789, bind: "loopback" },
        agents: { list: [{ id: "main", name: "INFINI" }] },
      });
    });
  master = { dir: mdir, node: open(mdir, "master"), online: true };
  satA = { dir: sat("satA"), node: open(path.join(root, "satA"), "satellite"), online: true };
  satB = { dir: sat("satB"), node: open(path.join(root, "satB"), "satellite"), online: true };
});

afterEach(() => {
  for (const s of [master, satA, satB]) s?.node.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("replica sync between simulated nodes", () => {
  it("first sync makes a satellite match the master 1:1 (agents, pins+order, plugins, data)", async () => {
    const r1 = await sync(satA);
    expect(r1.ok).toBe(true);
    expect(r1.installed).toEqual(["demo"]);
    expect(names(satA.dir)).toEqual(["c1", "c2", "c3"]);
    expect(names(satA.dir, "funnels")).toEqual(["f1"]);
    // Table the satellite never had is created from the master's DDL.
    expect(names(satA.dir, "deals")).toEqual(["d1"]);
    expect(contacts(satA.dir)).toEqual(["main", "cmo", "cdo"]);
    expect(
      fs.readFileSync(path.join(satA.dir, "plugin-data", "demo", "offers.json"), "utf-8"),
    ).toContain("starter");
    const cfg = readCfg(satA.dir);
    expect(cfg.agents.list.map((a: any) => a.id)).toEqual(["main", "cmo", "cdo"]);
    expect(cfg.plugins.entries.demo).toEqual({ enabled: true, config: { apiKey: "k" } });
    // Node-local config untouched.
    expect(cfg.federation.mode).toBe("satellite");
    expect(cfg.gateway.bind).toBe("loopback");
    // Idempotent: a second round moves nothing.
    const r2 = await sync(satA);
    expect(r2.pushed).toBe(0);
    expect(r2.pulled).toBe(0);
  });

  it("a joining satellite's existing copies never beat the master's; its own records still replicate", async () => {
    // Satellite already had c1 with a NEWER timestamp (e.g. a seed) and a record only it has.
    const a = new Database(path.join(satA.dir, "business-hub.db"));
    a.prepare("INSERT INTO contacts VALUES ('c1', 'stale satellite copy', ?)").run(clock);
    a.prepare("INSERT INTO contacts VALUES ('sat-own', 'only on laptop', ?)").run(clock);
    a.close();
    await sync(satA);
    for (const dir of [master.dir, satA.dir]) {
      const db = new Database(path.join(dir, "business-hub.db"), { readonly: true });
      expect((db.prepare("SELECT name FROM contacts WHERE id='c1'").get() as any).name).toBe("Ada");
      db.close();
    }
    expect(names(master.dir)).toContain("sat-own");
  });

  it("offline edits on both sides are queued and converge on reconnect", async () => {
    await sync(satA);
    satA.online = false;
    clock += 60_000;
    // Satellite (offline): new contact, unpin cdo, edit plugin data.
    const a = new Database(path.join(satA.dir, "business-hub.db"));
    a.prepare("INSERT INTO contacts VALUES ('sat-1', 'From laptop', ?)").run(clock);
    a.close();
    const doc = JSON.parse(
      fs.readFileSync(path.join(satA.dir, "ui", "agent-contacts.json"), "utf-8"),
    );
    doc.contacts = doc.contacts.filter((c: any) => c.agentId !== "cdo");
    fs.writeFileSync(path.join(satA.dir, "ui", "agent-contacts.json"), JSON.stringify(doc));
    // Master: new contact + an update.
    clock += 1000;
    const m = new Database(path.join(master.dir, "business-hub.db"));
    m.prepare("INSERT INTO contacts VALUES ('master-1', 'From desktop', ?)").run(clock);
    m.prepare("UPDATE contacts SET name = 'Bo (vip)', updated_at = ? WHERE id = 'c2'").run(clock);
    m.close();
    master.node.engine.scan();

    const failed = await sync(satA);
    expect(failed.ok).toBe(false);
    // Nothing lost while offline: the satellite edit is journaled, not yet pushed.
    expect(names(master.dir)).not.toContain("sat-1");

    satA.online = true;
    clock += 1000;
    const ok = await sync(satA);
    expect(ok.ok).toBe(true);
    expect(names(master.dir)).toEqual(["c1", "c2", "c3", "master-1", "sat-1"]);
    expect(names(satA.dir)).toEqual(["c1", "c2", "c3", "master-1", "sat-1"]);
    const nameOf = (dir: string) =>
      (
        new Database(path.join(dir, "business-hub.db"), { readonly: true })
          .prepare("SELECT name FROM contacts WHERE id='c2'")
          .get() as { name: string }
      ).name;
    expect(nameOf(satA.dir)).toBe("Bo (vip)");
    // Unpin travelled to the master as a tombstone.
    expect(contacts(master.dir)).toEqual(["main", "cmo"]);
  });

  it("concurrent edits of one record: last writer wins on every node", async () => {
    await sync(satA);
    satA.online = false;
    clock += 1000;
    const m = new Database(path.join(master.dir, "business-hub.db"));
    m.prepare("UPDATE contacts SET name='master edit', updated_at=? WHERE id='c1'").run(clock);
    m.close();
    master.node.engine.scan();
    clock += 5000;
    const a = new Database(path.join(satA.dir, "business-hub.db"));
    a.prepare("UPDATE contacts SET name='laptop edit (later)', updated_at=? WHERE id='c1'").run(
      clock,
    );
    a.close();
    satA.online = true;
    await sync(satA);
    for (const dir of [master.dir, satA.dir]) {
      const db = new Database(path.join(dir, "business-hub.db"), { readonly: true });
      expect((db.prepare("SELECT name FROM contacts WHERE id='c1'").get() as any).name).toBe(
        "laptop edit (later)",
      );
      db.close();
    }
  });

  it("satellite ↔ satellite via master, deletes become tombstones that stale nodes cannot undo", async () => {
    await sync(satA);
    await sync(satB);
    satB.online = false;
    clock += 1000;
    const a = new Database(path.join(satA.dir, "business-hub.db"));
    a.prepare("DELETE FROM contacts WHERE id='c3'").run();
    a.prepare("INSERT INTO contacts VALUES ('a-only', 'A', ?)").run(clock);
    a.close();
    await sync(satA);
    expect(names(master.dir)).toEqual(["c1", "c2", "a-only"].sort());
    // B was offline and still has c3; it edits something else meanwhile.
    clock += 1000;
    const b = new Database(path.join(satB.dir, "business-hub.db"));
    b.prepare("INSERT INTO contacts VALUES ('b-only', 'B', ?)").run(clock);
    b.close();
    satB.online = true;
    await sync(satB);
    await sync(satA);
    const expected = ["a-only", "b-only", "c1", "c2"];
    expect(names(master.dir)).toEqual(expected);
    expect(names(satA.dir)).toEqual(expected);
    expect(names(satB.dir)).toEqual(expected);
  });

  it("an emptied table never wipes the others, and is restored from the master", async () => {
    const m = new Database(path.join(master.dir, "business-hub.db"));
    const ins = m.prepare("INSERT INTO contacts VALUES (?, 'x', 1)");
    for (let i = 0; i < 60; i++) ins.run(`bulk-${String(i).padStart(2, "0")}`);
    m.close();
    master.node.engine.scan();
    await sync(satA);
    expect(names(satA.dir).length).toBe(63);
    // Satellite's contacts table is emptied (e.g. a plugin re-created its DB).
    const wipe = new Database(path.join(satA.dir, "business-hub.db"));
    wipe.prepare("DELETE FROM contacts").run();
    wipe.close();
    clock += 1000;
    const r = await sync(satA);
    expect(r.ok).toBe(true);
    // Master untouched, satellite restored in the same run (re-pull).
    expect(names(master.dir).length).toBe(63);
    await sync(satA);
    expect(names(satA.dir).length).toBe(63);
    // A small deliberate delete still propagates.
    const del = new Database(path.join(satA.dir, "business-hub.db"));
    del.prepare("DELETE FROM contacts WHERE id IN ('c1','c2')").run();
    del.close();
    await sync(satA);
    expect(names(master.dir)).not.toContain("c1");
    expect(names(master.dir).length).toBe(61);
  });

  it("plugin entries wait for the plugin install, then apply", async () => {
    // B's first exchange: the demo plugin is installed and its entry applied in the same run.
    const r = await sync(satB);
    expect(r.installed).toContain("demo");
    expect(fs.existsSync(path.join(satB.dir, "extensions", "demo", "index.js"))).toBe(true);
    expect(readCfg(satB.dir).plugins.entries.demo.enabled).toBe(true);
    expect(satB.node.journal.pendingCount()).toBe(0);
  });

  it("snapshots every replicated store before the first sync", async () => {
    const snap = snapshotStateDir(master.dir, Sqlite, "pre-replica");
    expect(snap.errors).toEqual([]);
    expect(fs.existsSync(path.join(snap.dest, "infinibot.json"))).toBe(true);
    expect(fs.existsSync(path.join(snap.dest, "ui", "agent-contacts.json"))).toBe(true);
    const copy = new Database(path.join(snap.dest, "sqlite", "business-hub.db"), {
      readonly: true,
    });
    expect((copy.prepare("SELECT COUNT(*) n FROM contacts").get() as any).n).toBe(3);
    copy.close();
  });

  it("exchanges over HTTP with gzip both ways", async () => {
    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const zlib = await import("node:zlib");
      const body = JSON.parse(zlib.gunzipSync(Buffer.concat(chunks)).toString());
      const tok = JSON.parse(
        Buffer.from(String(req.headers["x-infinibot-satellite-token"]), "base64").toString(),
      );
      if (tok.satelliteId !== "sat-a") {
        res.statusCode = 401;
        res.end('{"ok":false,"error":"invalid satellite credential"}');
        return;
      }
      const out = Buffer.from(
        JSON.stringify(handleMasterExchange(master.node, body, masterDeps())),
      );
      res.setHeader("Content-Encoding", "gzip");
      res.end(zlib.gzipSync(out));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const url = exchangeUrlFromMasterUrl(`ws://127.0.0.1:${port}/federation`);
    expect(url).toBe(`http://127.0.0.1:${port}/federation/replica/exchange`);
    try {
      const report = await runSatelliteSync(satA.node, {
        post: (req) => postExchange(url, { satelliteId: "sat-a" }, req),
        havePlugins: () => ["demo"],
      });
      expect(report.ok).toBe(true);
      expect(names(satA.dir)).toEqual(["c1", "c2", "c3"]);
      await expect(
        postExchange(url, { satelliteId: "intruder" }, { deviceId: "x", since: 0, changes: [] }),
      ).rejects.toThrow(/401/);
    } finally {
      server.close();
    }
  });
});
