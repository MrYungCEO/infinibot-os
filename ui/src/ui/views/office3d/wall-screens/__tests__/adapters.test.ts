import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fetchSource, isNotConnected, SOURCES, type Rpc } from "../sources";
import { WALL_SCREEN_SOURCE_IDS } from "../types";

const dir = path.join(__dirname, "fixtures");
const fixture = (m: string): unknown => JSON.parse(fs.readFileSync(path.join(dir, `${m}.json`), "utf8"));
const has = (m: string) => fs.existsSync(path.join(dir, `${m}.json`));
/** Replays made-up RPC responses in the real shapes. */
const liveRpc: Rpc = async (m) => {
  if (!has(m)) throw new Error(`unknown method: ${m}`);
  return fixture(m);
};
const deadRpc: Rpc = async (m) => {
  throw new Error(`unknown method: ${m}`);
};
const NOW = Date.parse("2026-11-29T11:00:00Z");

describe("data source adapters (real RPC shape → panel model)", () => {
  it("every source has a fixture-backed live panel", async () => {
    for (const id of WALL_SCREEN_SOURCE_IDS) {
      const m = await fetchSource(id, liveRpc, () => NOW);
      expect(m.state, id).toBe("live");
      expect(m.kpis.length, id).toBeGreaterThan(0);
      expect(m.title).toBe(SOURCES[id].title);
      for (const k of m.kpis) expect(k.value, `${id}:${k.label}`).not.toMatch(/NaN|undefined/);
    }
  });

  it("CEO: approvals and needs-you", async () => {
    const m = await fetchSource("ceo-kpis", liveRpc, () => NOW);
    const k = Object.fromEntries(m.kpis.map((x) => [x.label, x.value]));
    expect(k["Approvals waiting"]).toBe("0");
    expect(m.rows.length).toBeGreaterThan(0);
  });

  it("Engineering runs: counts statuses from subagents.list", async () => {
    const m = await fetchSource("eng-runs", liveRpc, () => NOW);
    const runs = (fixture("subagents.list") as { subagents: unknown[] }).subagents.length;
    expect(m.kpis[0]!.value).toBe(String(runs));
    expect(m.segments!.reduce((a, s) => a + s.value, 0)).toBe(runs);
  });

  it("Kanban: columns sum to all tasks; commits listed", async () => {
    const m = await fetchSource("eng-kanban", liveRpc, () => NOW);
    const n = (fixture("kanban.tasks.list") as unknown[]).length;
    expect(m.segments!.reduce((a, s) => a + s.value, 0)).toBe(n);
    expect(m.rowsTitle).toBe("Recent commits");
  });

  it("Auditor: VERIFIED/UNVERIFIED/FAILED from verification.list states", async () => {
    const m = await fetchSource("audit-verdicts", liveRpc, () => NOW);
    const recs = (fixture("verification.list") as { records: Array<{ state: string }> }).records;
    const k = Object.fromEntries(m.kpis.map((x) => [x.label, x.value]));
    expect(k.VERIFIED).toBe(String(recs.filter((r) => r.state === "verified").length));
    expect(k.FAILED).toBe(String(recs.filter((r) => r.state === "failed").length));
    expect(m.rows[0]!.meta).toMatch(/evidence/);
  });

  it("Creative: stage counts from content-studio.board.get", async () => {
    const m = await fetchSource("creative-pipeline", liveRpc, () => NOW);
    const b = fixture("content-studio.board.get") as { items: unknown[]; stages: unknown[] };
    expect(m.segments!.length).toBe(b.stages.length);
    expect(m.segments!.reduce((a, s) => a + s.value, 0)).toBe(b.items.length);
  });

  it("Lobby: gateway online, GPU, local LLM states, disk shown as not connected", async () => {
    const m = await fetchSource("lobby-health", liveRpc, () => NOW);
    expect(m.kpis[0]!.value).toBe("ONLINE");
    expect(m.rows.some((r) => r.label === "Disk free" && r.value === "not connected")).toBe(true);
    expect(m.rows.some((r) => /Ollama/.test(r.label))).toBe(true);
  });

  it("Trading: equity / balance / open P&L from infinitrade.accounts", async () => {
    const m = await fetchSource("trading-summary", liveRpc, () => NOW);
    expect(m.kpis.map((k) => k.label)).toEqual(["Equity", "Balance", "Open P&L", "Accounts"]);
    expect(m.kpis[0]!.value).toBe("$2,120");
  });

  it("unavailable source → not-connected state with the reason, never fake numbers", async () => {
    for (const id of WALL_SCREEN_SOURCE_IDS) {
      const m = await fetchSource(id, deadRpc, () => NOW);
      expect(["not-connected", "error"], id).toContain(m.state);
      expect(m.message, id).toBeTruthy();
      expect(m.sources.every((s) => !s.ok)).toBe(true);
      for (const k of m.kpis) expect(k.value, `${id}`).toMatch(/OFFLINE|not connected|—/);
    }
    const m = await fetchSource("trading-summary", async () => ({ accounts: [], connected: false }), () => NOW);
    expect(m.state).toBe("not-connected");
  });

  it("partial outage keeps live data and marks the missing part", async () => {
    const rpc: Rpc = async (m) => {
      if (m === "credits.summary") throw new Error("unknown method: credits.summary");
      return liveRpc(m);
    };
    const m = await fetchSource("finance", rpc, () => NOW);
    expect(m.state).toBe("live");
    expect(m.rows.some((r) => /Token spend/.test(r.label) && r.value === "not connected")).toBe(true);
    expect(m.sources.find((s) => s.name === "credits.summary")!.ok).toBe(false);
  });

  it("classifies not-connected errors", () => {
    expect(isNotConnected("unknown method: content-studio.board.get")).toBe(true);
    expect(isNotConnected("plugin not enabled")).toBe(true);
    expect(isNotConnected("gateway timeout after 20000ms")).toBe(false);
  });
});
