import { beforeEach, describe, expect, it, vi } from "vitest";

// The live Notion check is the only thing this file controls; everything else
// (catalogue, offer_setup tool, registry) is the real code.
const status = vi.hoisted(() => ({
  current: { configured: true, connected: true, needsReconnect: false, state: "valid" } as Record<
    string,
    unknown
  >,
}));
vi.mock("../databases/notion-key-check.js", () => ({
  notionConnectionStatus: async () => status.current,
}));

import { createOfferSetupTool } from "../agents/tools/setup-offer-tools.js";
import { findConnection, isOfferSatisfied, liveCatalogSources } from "./catalog.js";

const notion = () => findConnection("notion")!;

function details(r: unknown): Record<string, unknown> {
  const res = r as { details?: Record<string, unknown>; content?: Array<{ text?: string }> };
  return res.details ?? JSON.parse(res.content?.[0]?.text ?? "{}");
}

describe("Notion 'connected' = a key Notion accepts (not just a set env var)", () => {
  beforeEach(() => {
    process.env.NOTION_API_KEY = "ntn_fake_stale_env";
  });

  it("the catalogue checks Notion live, not the env var", () => {
    expect(notion().check).toBe("notion");
  });

  it("valid key → connected → offer_setup returns 'already'", async () => {
    status.current = { configured: true, connected: true, needsReconnect: false, state: "valid" };
    expect(await liveCatalogSources.connectionConnected(notion())).toBe(true);
    const tool = createOfferSetupTool({});
    const r = details(
      await tool.execute("t1", { kind: "connection", id: "notion", reason: "test" }),
    );
    expect(r.status).toBe("already");
  });

  it("401 (revoked) → not connected → offer_setup shows the reconnect card (no 'already')", async () => {
    status.current = {
      configured: true,
      connected: false,
      needsReconnect: true,
      state: "invalid",
      code: "NOTION_AUTH_FAILED",
    };
    expect(await liveCatalogSources.connectionConnected(notion())).toBe(false);
    expect(await isOfferSatisfied("connection", { id: "notion" } as never)).toBe(false);
    const tool = createOfferSetupTool({});
    const r = details(
      await tool.execute("t2", {
        kind: "connection",
        id: "notion",
        reason: "reconnect",
        waitSec: 0,
      }),
    );
    expect(r.status).not.toBe("already");
    expect(String(r.status)).toMatch(/pending|done|expired|declined/);
  });
});
