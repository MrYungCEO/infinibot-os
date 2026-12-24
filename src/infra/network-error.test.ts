import { describe, expect, it } from "vitest";

import {
  classifyNetworkError,
  describeNetworkError,
  testOutboundConnectivity,
} from "./network-error.js";

function fetchFailed(code: string): Error {
  const cause = Object.assign(new Error(`getaddrinfo ${code} discord.com`), { code });
  return Object.assign(new TypeError("fetch failed"), { cause });
}

describe("classifyNetworkError", () => {
  it("reads the undici cause code (DNS)", () => {
    expect(classifyNetworkError(fetchFailed("EAI_AGAIN"))).toMatchObject({
      kind: "dns",
      code: "EAI_AGAIN",
    });
    expect(classifyNetworkError(fetchFailed("ENOTFOUND")).kind).toBe("dns");
  });

  it("maps timeouts, refused, reset, unreachable, TLS", () => {
    expect(classifyNetworkError(new DOMException("t", "TimeoutError")).kind).toBe("timeout");
    expect(classifyNetworkError(fetchFailed("UND_ERR_CONNECT_TIMEOUT")).kind).toBe("timeout");
    expect(classifyNetworkError(fetchFailed("ECONNREFUSED")).kind).toBe("refused");
    expect(classifyNetworkError(fetchFailed("ECONNRESET")).kind).toBe("reset");
    expect(classifyNetworkError(fetchFailed("ENETUNREACH")).kind).toBe("unreachable");
    expect(classifyNetworkError(fetchFailed("CERT_HAS_EXPIRED")).kind).toBe("tls");
  });

  it("unwraps Happy Eyeballs AggregateError", () => {
    const agg = new AggregateError(
      [Object.assign(new Error("x"), { code: "ETIMEDOUT" })],
      "all failed",
    );
    const err = Object.assign(new TypeError("fetch failed"), { cause: agg });
    expect(classifyNetworkError(err)).toMatchObject({ kind: "timeout", code: "ETIMEDOUT" });
  });

  it("falls back to unknown", () => {
    expect(classifyNetworkError(new Error("boom")).kind).toBe("unknown");
  });
});

describe("describeNetworkError", () => {
  it("names the cause and code, never the URL", () => {
    const msg = describeNetworkError("Discord", fetchFailed("EAI_AGAIN"));
    expect(msg).toMatch(
      /^Couldn't reach Discord: its address could not be looked up \(DNS\) \(EAI_AGAIN\)\./,
    );
    expect(msg).toContain("Test connection");
    expect(msg).not.toMatch(/https?:|discord\.com/);
  });
});

describe("testOutboundConnectivity", () => {
  it("counts any HTTP status as reachable and classifies failures", async () => {
    const fetchImpl = (async (url: string) => {
      if (url.includes("bad")) throw fetchFailed("EAI_AGAIN");
      return new Response("x", { status: 401 });
    }) as unknown as typeof fetch;
    const res = await testOutboundConnectivity(
      [
        { label: "Good", url: "https://good.example/v1" },
        { label: "Bad", url: "https://bad.example/" },
      ],
      { fetchImpl },
    );
    expect(res).toMatchObject({ ok: false, reachable: 1, total: 2 });
    expect(res.results[0]).toMatchObject({
      label: "Good",
      host: "good.example",
      ok: true,
      status: 401,
    });
    expect(res.results[1]).toMatchObject({
      label: "Bad",
      ok: false,
      kind: "dns",
      code: "EAI_AGAIN",
    });
  });
});
