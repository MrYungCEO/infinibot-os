import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { mergeHistoryPanels, type ChatPanelRef } from "../shared/chat-panels/panel-ref.js";
import { listSessionPanels, recordSessionPanel } from "./session-ledger.js";

const ref = (id: string): ChatPanelRef => ({
  v: 1,
  panelId: id,
  kind: "content-studio.hooks",
  query: { setId: "h" },
  title: "Hooks",
  display: "inline",
  summary: "10 hooks",
  count: 10,
  empty: false,
  error: null,
  link: { tab: "content-pages", label: "Open" },
  refreshMs: 0,
  ts: 1,
});

describe("session panel ledger", () => {
  it("records and lists cards per session, filtered by time", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-"));
    recordSessionPanel(
      "agent:cmo:cmo-chat",
      { ts: 1000, tool: "content_growth", ref: ref("a") },
      dir,
    );
    recordSessionPanel(
      "agent:cmo:cmo-chat",
      { ts: 5000, tool: "content_growth", ref: ref("b") },
      dir,
    );
    recordSessionPanel("agent:main:other", { ts: 5000, tool: "x", ref: ref("c") }, dir);
    expect(
      listSessionPanels("agent:cmo:cmo-chat", { stateDir: dir }).map((p) => p.ref.panelId),
    ).toEqual(["a", "b"]);
    expect(
      listSessionPanels("agent:cmo:cmo-chat", { stateDir: dir, sinceTs: 2000 }).map(
        (p) => p.ref.panelId,
      ),
    ).toEqual(["b"]);
    expect(listSessionPanels("agent:none", { stateDir: dir })).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("merges ledger cards into history by time, once", () => {
    const t0 = 1794715000000;
    const msgs = [
      { role: "user", content: "q", timestamp: t0 },
      { role: "assistant", content: [{ type: "text", text: "a" }], timestamp: t0 + 30_000 },
    ];
    const merged = mergeHistoryPanels(msgs, [
      { ts: t0 + 10_000, tool: "content_growth", ref: ref("a") },
    ]);
    expect(merged.map((m) => (m as { role: string }).role)).toEqual([
      "user",
      "toolResult",
      "assistant",
    ]);
    expect(mergeHistoryPanels(merged, [{ ts: t0 + 10_000, ref: ref("a") }])).toHaveLength(3);
    expect(mergeHistoryPanels(msgs, undefined)).toBe(msgs);
    // CLI turn: user stamped at turn end (after the card) → card still follows the question.
    const cli = [
      { role: "assistant", content: [{ type: "text", text: "earlier" }], timestamp: t0 },
      { role: "user", content: "q", timestamp: t0 + 60_000 },
      { role: "assistant", content: [{ type: "text", text: "a" }], timestamp: t0 + 60_001 },
    ];
    const m2 = mergeHistoryPanels(cli, [{ ts: t0 + 30_000, ref: ref("z") }]);
    expect(m2.map((m) => (m as { role: string }).role)).toEqual([
      "assistant",
      "user",
      "toolResult",
      "assistant",
    ]);
  });
});
