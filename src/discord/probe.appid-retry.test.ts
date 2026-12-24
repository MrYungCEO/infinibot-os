import { describe, expect, it } from "vitest";
import { resolveDiscordApplicationIdWithRetry } from "./probe.js";

const ok = () => new Response(JSON.stringify({ id: "123" }), { status: 200 });

describe("resolveDiscordApplicationIdWithRetry", () => {
  it("retries after a timeout / network error and returns the id", async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls++;
      if (calls < 3) throw new Error("aborted");
      return ok();
    }) as unknown as typeof fetch;
    await expect(
      resolveDiscordApplicationIdWithRetry("a.b.c", [10, 10, 10], fetcher),
    ).resolves.toBe("123");
    expect(calls).toBe(3);
  });

  it("gives up after the last try", async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls++;
      return new Response("{}", { status: 401 });
    }) as unknown as typeof fetch;
    await expect(
      resolveDiscordApplicationIdWithRetry("a.b.c", [10, 10], fetcher),
    ).resolves.toBeUndefined();
    expect(calls).toBe(2);
  });

  it("stops at the first success", async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls++;
      return ok();
    }) as unknown as typeof fetch;
    await expect(
      resolveDiscordApplicationIdWithRetry("a.b.c", [10, 10, 10], fetcher),
    ).resolves.toBe("123");
    expect(calls).toBe(1);
  });
});
