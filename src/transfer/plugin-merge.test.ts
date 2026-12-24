import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { exportBundle } from "./export.js";
import {
  importBundle,
  readKeptPluginData,
  rollbackJournal,
  useIncomingPluginData,
} from "./import.js";
import { decidePluginJson, isPristineJson, unionById } from "./plugin-merge.js";
import { countArmed } from "./transform.js";

const PASS = "correct horse battery staple";
let root: string;

function write(file: string, data: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));

/** What a freshly installed Infinitrade writes before the user sets anything up. */
const DEFAULT_SETTINGS = {
  version: 1,
  killSwitch: { engaged: false },
  aliases: {},
  alerts: { telegram: true, inApp: true },
  sources: [],
  profiles: [],
  accounts: {},
  migrations: { routes: "2026-11-01T00:00:00.000Z" },
};

function src(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `Source ${id}`,
    chatId: `-100${id.length}${id.charCodeAt(0)}`,
    enabled: true,
    mode: "copy",
    live: { armed: false },
    updatedAt: "2026-11-10T00:00:00.000Z",
    ...extra,
  };
}

/** Source instance: 3 signal sources + 2 routes (one armed LIVE), a custom strategy, a profile. */
function makeSource(home: string) {
  const state = path.join(home, ".infinibot");
  write(
    path.join(state, "infinibot.json"),
    JSON.stringify({ plugins: { entries: { infinitrade: { enabled: true } } } }),
  );
  const it = path.join(state, "plugin-data/infinitrade");
  write(
    path.join(it, "copier/settings.json"),
    JSON.stringify({
      ...DEFAULT_SETTINGS,
      aliases: { GOLDX: "XAUUSD" },
      sources: [
        src("atm", {
          live: {
            armed: true,
            armedAt: "2026-11-04T00:00:00Z",
            accountId: "acc1",
            phrase: "ARM LIVE",
          },
          strategy: {
            id: "strat-1",
            rules: [{ when: "tp1", then: "breakeven" }],
            modules: [{ id: "mod-1", code: "x" }],
          },
        }),
        src("vip"),
        src("scalp"),
        src("atm-r2", { routeOf: "atm", account: "acc2" }),
        src("vip-r2", { routeOf: "vip", account: "acc2" }),
      ],
      profiles: [{ id: "prof-1", name: "Safe" }],
      accounts: { acc1: { killSwitch: { engaged: false }, autoTrade: { live: { armed: true } } } },
    }),
  );
  write(
    path.join(it, "omnitrade/indicators.json"),
    JSON.stringify({ version: 1, indicators: [{ id: "ind-src", name: "Src" }] }),
  );
  write(path.join(it, "omnitrade/state.json"), JSON.stringify({ watchlist: ["XAUUSD", "US30"] }));
  write(
    path.join(it, "broker/desk.json"),
    JSON.stringify({
      version: 1,
      connections: [
        { id: "conn-src", broker: "tradelocker", status: "connected", lastError: null },
      ],
      accounts: [{ id: "acc1", connectionId: "conn-src", liveEnabled: false }],
      primaryAccountId: "acc1",
    }),
  );
  write(path.join(it, "secrets/broker-logins.enc"), crypto.randomBytes(64));
  write(path.join(it, "secrets/.key"), crypto.randomBytes(32));
  return { home, state };
}

/** A target that is in use (has chat history) and has a fresh Infinitrade install. */
function makeTarget(home: string) {
  const state = path.join(home, ".infinibot");
  write(
    path.join(state, "agents/main/sessions/s1.jsonl"),
    `${JSON.stringify({ role: "user", content: "hi" })}\n`,
  );
  const it = path.join(state, "plugin-data/infinitrade");
  write(path.join(it, "copier/settings.json"), JSON.stringify(DEFAULT_SETTINGS));
  return { home, state, it };
}

async function bundleOf(home: string, state: string, components = ["plugin-data", "secrets"]) {
  const out = path.join(root, `b-${crypto.randomBytes(3).toString("hex")}.ibbundle`);
  await exportBundle({
    stateDir: state,
    homeDir: home,
    outPath: out,
    components,
    passphrase: PASS,
  });
  return out;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ib-pmerge-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("plugin-merge rules", () => {
  it("detects a pristine default doc and real content", () => {
    expect(isPristineJson(DEFAULT_SETTINGS)).toBe(true);
    expect(isPristineJson({ ...DEFAULT_SETTINGS, sources: [src("a")] })).toBe(false);
    expect(isPristineJson([])).toBe(true);
    expect(isPristineJson([{ id: "x" }])).toBe(false);
  });

  it("unions by id: incoming wins, the target's newer copy is kept", () => {
    const u = unionById(
      [
        { id: "a", v: "t", updatedAt: "2026-11-12" },
        { id: "b", v: "t", updatedAt: "2026-11-01" },
        { id: "own" },
      ],
      [
        { id: "a", v: "i", updatedAt: "2026-11-10" },
        { id: "b", v: "i", updatedAt: "2026-11-05" },
        { id: "new" },
      ],
    );
    expect(
      u.out.map((x) => `${(x as { id: string }).id}:${(x as { v?: string }).v ?? ""}`),
    ).toEqual(["a:t", "b:i", "own:", "new:"]);
    expect(u).toMatchObject({ added: 1, updated: 1, keptNewer: 1 });
  });

  it("Infinitrade settings: default target → incoming; both with content → union; engaged kill switch stays", () => {
    const incoming = JSON.stringify({ ...DEFAULT_SETTINGS, sources: [src("a")] });
    const ctx = { pluginId: "infinitrade", rel: "copier/settings.json", secretsUsable: true };
    expect(
      decidePluginJson({
        ...ctx,
        targetText: JSON.stringify(DEFAULT_SETTINGS),
        incomingText: incoming,
      }).action,
    ).toBe("incoming");
    const d = decidePluginJson({
      ...ctx,
      targetText: JSON.stringify({
        ...DEFAULT_SETTINGS,
        killSwitch: { engaged: true, reason: "owner" },
        sources: [src("own")],
      }),
      incomingText: incoming,
    });
    expect(d.action).toBe("merged");
    const doc = (d as { doc: { sources: { id: string }[]; killSwitch: { engaged: boolean } } }).doc;
    expect(doc.sources.map((s) => s.id)).toEqual(["own", "a"]);
    expect(doc.killSwitch.engaged).toBe(true);
  });

  it("an unknown plugin's real data is kept; its default file takes the incoming one", () => {
    const ctx = { pluginId: "someplugin", rel: "state.json", secretsUsable: false };
    expect(
      decidePluginJson({
        ...ctx,
        targetText: '{"items":[{"id":"x"}]}',
        incomingText: '{"items":[{"id":"y"}]}',
      }).action,
    ).toBe("keep");
    expect(
      decidePluginJson({
        ...ctx,
        targetText: '{"items":[],"enabled":true}',
        incomingText: '{"items":[{"id":"y"}]}',
      }).action,
    ).toBe("incoming");
  });

  it("plugins can declare their own merge rules in infinibot.plugin.json", () => {
    const d = decidePluginJson({
      pluginId: "someplugin",
      rel: "lists/main.json",
      secretsUsable: false,
      targetText: '{"items":[{"id":"x"}]}',
      incomingText: '{"items":[{"id":"y"}]}',
      declared: [{ file: "lists/*.json", arrays: ["items"] }],
    });
    expect(d.action).toBe("merged");
    expect((d as { doc: { items: { id: string }[] } }).doc.items.map((x) => x.id)).toEqual([
      "x",
      "y",
    ]);
  });
});

describe("instance transfer: Infinitrade copier carries over", () => {
  it("target with a default copier settings.json takes the source's 3 sources + 2 routes (disarmed)", async () => {
    const s = makeSource(path.join(root, "src"));
    const t = makeTarget(path.join(root, "tgt"));
    const bundle = await bundleOf(s.home, s.state);
    const rep = await importBundle({
      bundlePath: bundle,
      stateDir: t.state,
      homeDir: t.home,
      passphrase: PASS,
      pluginInstaller: null,
    });
    expect(rep.error).toBeUndefined();
    expect(rep.ok).toBe(true);
    // auto mode on an in-use target = merge (the case that used to drop everything)
    expect(rep.components.find((c) => c.id === "plugin-data")?.mode).toBe("merge");
    const got = readJson(path.join(t.it, "copier/settings.json"));
    expect(got.sources.map((x: { id: string }) => x.id)).toEqual([
      "atm",
      "vip",
      "scalp",
      "atm-r2",
      "vip-r2",
    ]);
    expect(got.sources.filter((x: { routeOf?: string }) => x.routeOf)).toHaveLength(2);
    expect(got.sources[0].strategy.modules[0].id).toBe("mod-1");
    expect(got.profiles).toEqual([{ id: "prof-1", name: "Safe" }]);
    expect(got.aliases).toEqual({ GOLDX: "XAUUSD" });
    expect(countArmed(got)).toBe(0);
    expect(got.sources[0].live.disarmedBy).toBe("instance-transfer");
    expect(rep.infinitrade.armedOnTarget).toBe(0);
    expect(rep.checks.filter((c) => c.status === "fail")).toEqual([]);
  });

  it("target with its own different sources → union by id, everything disarmed, incoming copy kept aside", async () => {
    const s = makeSource(path.join(root, "src"));
    const t = makeTarget(path.join(root, "tgt"));
    write(
      path.join(t.it, "copier/settings.json"),
      JSON.stringify({
        ...DEFAULT_SETTINGS,
        sources: [
          src("own", { live: { armed: true, phrase: "ARM LIVE" } }),
          // same id as the source's, but edited here later: the target's copy wins
          src("vip", { name: "VIP edited here", updatedAt: "2026-11-15T00:00:00.000Z" }),
        ],
      }),
    );
    write(
      path.join(t.it, "omnitrade/indicators.json"),
      JSON.stringify({ version: 1, indicators: [{ id: "ind-tgt" }] }),
    );
    const bundle = await bundleOf(s.home, s.state);
    const rep = await importBundle({
      bundlePath: bundle,
      stateDir: t.state,
      homeDir: t.home,
      passphrase: PASS,
      pluginInstaller: null,
    });
    expect(rep.error).toBeUndefined();
    expect(rep.ok).toBe(true);
    const got = readJson(path.join(t.it, "copier/settings.json"));
    expect(got.sources.map((x: { id: string }) => x.id)).toEqual([
      "own",
      "vip",
      "atm",
      "scalp",
      "atm-r2",
      "vip-r2",
    ]);
    expect(got.sources[1].name).toBe("VIP edited here");
    expect(countArmed(got)).toBe(0);
    expect(
      readJson(path.join(t.it, "omnitrade/indicators.json")).indicators.map(
        (x: { id: string }) => x.id,
      ),
    ).toEqual(["ind-tgt", "ind-src"]);
    const pd = rep.components.find((c) => c.id === "plugin-data");
    expect(pd?.merged).toBeGreaterThanOrEqual(2);
    expect(rep.keptPluginData?.[0]?.pluginId).toBe("infinitrade");
    expect(rep.keptPluginData?.[0]?.files.map((f) => `${f.rel}:${f.how}`)).toContain(
      "plugin-data/infinitrade/copier/settings.json:merged",
    );
    expect(rep.checks.find((c) => c.id === "infinitrade")?.status).toBe("ok");
  });

  it("“Use the incoming version” re-applies kept/merged files with replace, disarmed, and can be undone", async () => {
    const s = makeSource(path.join(root, "src"));
    const t = makeTarget(path.join(root, "tgt"));
    const ownSettings = { ...DEFAULT_SETTINGS, sources: [src("own")] };
    write(path.join(t.it, "copier/settings.json"), JSON.stringify(ownSettings));
    // No merge rule for this file and both have data: kept from the target.
    const ownState = { watchlist: ["EURUSD"] };
    write(path.join(t.it, "omnitrade/state.json"), JSON.stringify(ownState));
    const bundle = await bundleOf(s.home, s.state);
    const rep = await importBundle({
      bundlePath: bundle,
      stateDir: t.state,
      homeDir: t.home,
      passphrase: PASS,
      pluginInstaller: null,
    });
    expect(rep.ok).toBe(true);
    expect(readJson(path.join(t.it, "omnitrade/state.json"))).toEqual(ownState);
    const kept = await readKeptPluginData(t.state, rep.importId);
    const files = kept[0]?.files ?? [];
    expect(files.find((f) => f.rel === "plugin-data/infinitrade/omnitrade/state.json")?.how).toBe(
      "kept",
    );
    expect(rep.components.find((c) => c.id === "plugin-data")?.note).toMatch(
      /Use the incoming version/,
    );

    const use = await useIncomingPluginData({
      stateDir: t.state,
      importId: rep.importId,
      pluginId: "infinitrade",
    });
    expect(use.error).toBeUndefined();
    expect(use.ok).toBe(true);
    expect(use.applied.map((a) => a.rel)).toEqual(
      expect.arrayContaining([
        "plugin-data/infinitrade/omnitrade/state.json",
        "plugin-data/infinitrade/copier/settings.json",
      ]),
    );
    expect(readJson(path.join(t.it, "omnitrade/state.json"))).toEqual({
      watchlist: ["XAUUSD", "US30"],
    });
    const after = readJson(path.join(t.it, "copier/settings.json"));
    // exactly the source's copier (the target's own source is gone), still disarmed
    expect(after.sources.map((x: { id: string }) => x.id)).toEqual([
      "atm",
      "vip",
      "scalp",
      "atm-r2",
      "vip-r2",
    ]);
    expect(countArmed(after)).toBe(0);
    expect(
      (await readKeptPluginData(t.state, rep.importId))[0]?.files.every((f) => f.appliedAt),
    ).toBe(true);

    // Undo the re-apply: back to the merged state.
    const rb = await rollbackJournal(use.rollbackDir as string);
    expect(rb.restored).toBeGreaterThanOrEqual(2);
    expect(readJson(path.join(t.it, "omnitrade/state.json"))).toEqual(ownState);
    expect(
      readJson(path.join(t.it, "copier/settings.json")).sources.map((x: { id: string }) => x.id),
    ).toContain("own");
  });

  it("keeps this instance's broker connection when the incoming logins can't be decrypted (no passphrase)", async () => {
    const s = makeSource(path.join(root, "src"));
    const t = makeTarget(path.join(root, "tgt"));
    write(
      path.join(t.it, "broker/desk.json"),
      JSON.stringify({
        version: 1,
        connections: [
          { id: "conn-tgt", broker: "tradelocker", status: "connected", lastError: null },
        ],
        accounts: [{ id: "acc-tgt", connectionId: "conn-tgt" }],
        primaryAccountId: "acc-tgt",
      }),
    );
    const out = path.join(root, "nopass.ibbundle");
    await exportBundle({
      stateDir: s.state,
      homeDir: s.home,
      outPath: out,
      components: ["plugin-data"],
    });
    const rep = await importBundle({
      bundlePath: out,
      stateDir: t.state,
      homeDir: t.home,
      pluginInstaller: null,
    });
    expect(rep.ok).toBe(true);
    const desk = readJson(path.join(t.it, "broker/desk.json"));
    expect(desk.primaryAccountId).toBe("acc-tgt");
    expect(desk.connections[0]).toMatchObject({ id: "conn-tgt", status: "connected" });
    expect(desk.connections.find((c: { id: string }) => c.id === "conn-src")).toMatchObject({
      status: "error",
    });
    // The copier still came over.
    expect(readJson(path.join(t.it, "copier/settings.json")).sources).toHaveLength(5);
  });

  it("dry run predicts the merge instead of reporting the copier as kept", async () => {
    const s = makeSource(path.join(root, "src"));
    const t = makeTarget(path.join(root, "tgt"));
    write(
      path.join(t.it, "copier/settings.json"),
      JSON.stringify({ ...DEFAULT_SETTINGS, sources: [src("own")] }),
    );
    const bundle = await bundleOf(s.home, s.state);
    const rep = await importBundle({
      bundlePath: bundle,
      stateDir: t.state,
      homeDir: t.home,
      passphrase: PASS,
      dryRun: true,
      pluginInstaller: null,
    });
    const pd = rep.components.find((c) => c.id === "plugin-data");
    expect(pd?.merged).toBe(1);
    expect(pd?.note).toMatch(/will be merged/);
    // nothing written
    expect(readJson(path.join(t.it, "copier/settings.json")).sources).toHaveLength(1);
  });
});
