import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createPairing, decodeCode, handleTransferInbox, sendToInstance } from "./direct.js";
import {
  isDue,
  loadSchedule,
  openPassphrase,
  runScheduledBackup,
  saveSchedule,
  sealPassphrase,
} from "./schedule.js";

let root: string;
let server: http.Server | null = null;

function write(file: string, data: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

function source(home: string) {
  const state = path.join(home, ".infinibot");
  write(
    path.join(state, "infinibot.json"),
    JSON.stringify({
      gateway: { port: 18789 },
      agents: { defaults: { workspace: path.join(home, "infinibot") }, list: [{ id: "main" }] },
      channels: { telegram: { enabled: true, botToken: "123:telegram-fake-token-xxxxxxxx" } },
      plugins: { entries: { infinitrade: { enabled: true } } },
    }),
  );
  write(path.join(state, "agents/main/sessions/s1.jsonl"), '{"role":"user","text":"hi"}\n');
  write(path.join(state, "files/big.bin"), crypto.randomBytes(9 * 1024 * 1024)); // > 1 chunk compressed
  write(
    path.join(state, "plugin-data/infinitrade/copier/settings.json"),
    JSON.stringify({ sources: [{ id: "a", live: { armed: true, phrase: "ARM" } }] }),
  );
  write(path.join(home, "infinibot/MEMORY.md"), "memory\n");
  return state;
}

async function listen(stateDir: string, homeDir: string): Promise<string> {
  server = http.createServer((req, res) => {
    void handleTransferInbox(req, res, {
      stateDir,
      homeDir,
      importOverrides: {
        pluginInstaller: {
          check: async () => ({ available: true, how: "bundled" }),
          install: async () => ({ ok: true }),
        },
      },
    }).then((handled) => {
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  const addr = server.address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ib-direct-test-"));
});
afterEach(async () => {
  if (server) await new Promise((r) => server!.close(r));
  server = null;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("direct transfer (pairing code)", () => {
  it("streams with resume, imports + verifies on the target, then releases moved channels on the source", async () => {
    const srcHome = path.join(root, "src");
    const srcState = source(srcHome);
    const tHome = path.join(root, "tgt");
    const tState = path.join(tHome, ".infinibot");
    write(path.join(tState, "infinibot.json"), JSON.stringify({ gateway: { port: 20001 } }));
    const base = await listen(tState, tHome);
    const { code, pairing } = createPairing({
      stateDir: tState,
      urls: ["http://127.0.0.1:1", base],
    });
    expect(decodeCode(code).id).toBe(pairing.id);
    // Token stored hashed only.
    expect(fs.readFileSync(path.join(tState, "transfer/pairings.json"), "utf8")).not.toContain(
      decodeCode(code).token,
    );

    // Flaky network: the first upload's response is lost after the server stored the chunk.
    let dropped = false;
    const flaky: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      if (!dropped && init?.method === "PUT") {
        dropped = true;
        throw new Error("socket hang up (simulated)");
      }
      return res;
    };
    const logs: string[] = [];
    const res = await sendToInstance({
      code,
      stateDir: srcState,
      homeDir: srcHome,
      passphrase: "transfer passphrase 1",
      channels: { telegram: "move" },
      fetchImpl: flaky,
      pollMs: 100,
      log: (m) => logs.push(m),
    });
    expect(dropped).toBe(true);
    // The trace names the address it picked; the outbox (bundle + manifest sidecar) is emptied.
    expect(logs.some((m) => m.startsWith("transfer: using http://127.0.0.1:"))).toBe(true);
    expect(fs.readdirSync(path.join(srcState, "transfer", "outbox"))).toEqual([]);
    expect(res.report?.ok).toBe(true);
    expect(res.report?.error).toBeUndefined();
    // Target got everything, token restored, LIVE disarmed.
    const tcfg = JSON.parse(fs.readFileSync(path.join(tState, "infinibot.json"), "utf8"));
    expect(tcfg.channels.telegram).toMatchObject({
      enabled: true,
      botToken: "123:telegram-fake-token-xxxxxxxx",
    });
    expect(tcfg.gateway.port).toBe(20001);
    expect(fs.readFileSync(path.join(tState, "files/big.bin"))).toEqual(
      fs.readFileSync(path.join(srcState, "files/big.bin")),
    );
    expect(
      JSON.parse(
        fs.readFileSync(path.join(tState, "plugin-data/infinitrade/copier/settings.json"), "utf8"),
      ).sources[0].live.armed,
    ).toBe(false);
    expect(fs.readFileSync(path.join(tHome, "infinibot/MEMORY.md"), "utf8")).toBe("memory\n");
    // Source: moved channel switched off; still armed locally (source keeps trading).
    expect(res.channelsReleased).toEqual(["telegram"]);
    expect(
      JSON.parse(fs.readFileSync(path.join(srcState, "infinibot.json"), "utf8")).channels.telegram
        .enabled,
    ).toBe(false);
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(srcState, "plugin-data/infinitrade/copier/settings.json"),
          "utf8",
        ),
      ).sources[0].live.armed,
    ).toBe(true);
  });

  it("receiver-side modes win: a code made with Plugin data = replace overrides the sender's merge", async () => {
    const srcHome = path.join(root, "src");
    const srcState = source(srcHome);
    const tHome = path.join(root, "tgt");
    const tState = path.join(tHome, ".infinibot");
    write(path.join(tState, "infinibot.json"), JSON.stringify({ gateway: { port: 20001 } }));
    // In use + its own copier source + an unrelated plugin file of its own.
    write(path.join(tState, "agents/main/sessions/t.jsonl"), '{"role":"user","text":"x"}\n');
    write(
      path.join(tState, "plugin-data/infinitrade/copier/settings.json"),
      JSON.stringify({ sources: [{ id: "own", live: { armed: false } }] }),
    );
    const base = await listen(tState, tHome);
    const { code } = createPairing({
      stateDir: tState,
      urls: [base],
      modes: { "plugin-data": "replace", bogus: "nope" as never },
    });
    const res = await sendToInstance({
      code,
      stateDir: srcState,
      homeDir: srcHome,
      components: ["plugin-data"],
      modes: { "plugin-data": "merge" },
      pollMs: 100,
    });
    expect(res.report?.ok).toBe(true);
    expect(res.report?.components.find((c) => c.id === "plugin-data")?.mode).toBe("replace");
    const got = JSON.parse(
      fs.readFileSync(path.join(tState, "plugin-data/infinitrade/copier/settings.json"), "utf8"),
    );
    expect(got.sources.map((x: { id: string }) => x.id)).toEqual(["a"]);
    expect(got.sources[0].live.armed).toBe(false);
  });

  it("rejects a wrong token and a reused code", async () => {
    const tState = path.join(root, "t/.infinibot");
    const base = await listen(tState, path.join(root, "t"));
    const { pairing } = createPairing({ stateDir: tState, urls: [base] });
    const bad = await fetch(`${base}/transfer-inbox/${pairing.id}`, {
      headers: { authorization: "Bearer nope" },
    });
    expect(bad.status).toBe(401);
    const forged = `IBT1.${Buffer.from(JSON.stringify({ u: [base], i: pairing.id, t: "x".repeat(43) })).toString("base64url")}`;
    await expect(
      sendToInstance({ code: forged, stateDir: path.join(root, "s/.infinibot") }),
    ).rejects.toThrow(/can't reach the receiving instance[\s\S]*a different InfiniBot answered/);
  });

  it("backup inbox stores bundles with retention (scheduled backup → cloud storage)", async () => {
    const srcHome = path.join(root, "src");
    const srcState = source(srcHome);
    const tState = path.join(root, "cloud/.infinibot");
    const base = await listen(tState, path.join(root, "cloud"));
    const { code } = createPairing({ stateDir: tState, urls: [base], purpose: "backup", keep: 2 });
    const s = loadSchedule(srcState);
    s.enabled = true;
    s.everyHours = 24;
    s.keep = 2;
    s.dir = path.join(root, "backups");
    s.components = ["notes", "agents", "config"];
    s.remoteCode = code;
    s.passphraseEnc = sealPassphrase(srcState, "schedule pass 123");
    saveSchedule(srcState, s);
    expect(openPassphrase(srcState, s.passphraseEnc)).toBe("schedule pass 123");
    expect(isDue(loadSchedule(srcState))).toBe(true);
    for (let i = 0; i < 3; i += 1) {
      const r = await runScheduledBackup(srcState, {
        homeDir: srcHome,
        now: new Date(Date.UTC(2026, 10, 14, 10 + i)),
      });
      expect(r?.ok).toBe(true);
      expect(r?.remote).toMatch(/\.ibbundle$/);
    }
    expect(fs.readdirSync(s.dir).filter((f) => f.endsWith(".ibbundle"))).toHaveLength(2);
    const stored = fs.readdirSync(path.join(tState, "transfer/backups-received"))[0] as string;
    expect(fs.readdirSync(path.join(tState, "transfer/backups-received", stored))).toHaveLength(2);
    expect(isDue(loadSchedule(srcState), Date.UTC(2026, 10, 14, 13))).toBe(false);
  });
});
