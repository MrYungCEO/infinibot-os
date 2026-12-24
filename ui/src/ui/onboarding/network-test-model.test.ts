import { describe, expect, it } from "vitest";

import { isNetworkErrorText, summarizeNetworkTest } from "./network-test-model";

describe("network-test helpers", () => {
  it("recognizes the gateway's network-failure wording only", () => {
    expect(isNetworkErrorText("Couldn't reach Discord: the connection timed out (TimeoutError).")).toBe(true);
    expect(isNetworkErrorText("OpenAI rejected this key (HTTP 401).")).toBe(false);
    expect(isNetworkErrorText(null)).toBe(false);
  });

  it("summarizes all / some / none reachable", () => {
    const r = (ok: boolean) => ({ label: "x", host: "x", ok, ms: 1 });
    expect(summarizeNetworkTest({ ok: true, reachable: 2, total: 2, results: [r(true), r(true)] })).toMatch(/^Connected/);
    expect(summarizeNetworkTest({ ok: false, reachable: 1, total: 2, results: [r(true), r(false)] })).toMatch(/^Partly connected: 1 of 2/);
    expect(summarizeNetworkTest({ ok: false, reachable: 0, total: 2, results: [r(false), r(false)] })).toMatch(/^No connection/);
  });
});
