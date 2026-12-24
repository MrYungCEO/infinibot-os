import { describe, expect, it } from "vitest";
import { fetchInviteForCode } from "../cli/federation-work-cli.js";
import { formatCode, generateCode, normalizeCode, PairingCodeStore } from "./pairing-code.js";

describe("pairing codes", () => {
  it("generates 8-char Crockford codes and normalises typos", () => {
    const c = generateCode();
    expect(c).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(normalizeCode("k7qf-29xm")).toBe("K7QF29XM");
    expect(normalizeCode("O1IL")).toBe("0111");
    expect(formatCode("K7QF29XM")).toBe("K7QF-29XM");
  });

  it("is single-use and expires", () => {
    let now = 0;
    const s = new PairingCodeStore(() => now);
    const e = s.create("invite-1", "laptop", 60_000);
    expect(s.redeem(formatCode(e.code).toLowerCase(), "1.1.1.1")).toMatchObject({ ok: true });
    expect(s.redeem(e.code, "1.1.1.1")).toEqual({ ok: false, reason: "used" });
    const e2 = s.create("invite-2", "pc", 60_000);
    now = 61_000;
    expect(s.redeem(e2.code, "2.2.2.2")).toEqual({ ok: false, reason: "expired" });
  });

  it("rate-limits guessing per IP and globally", () => {
    const s = new PairingCodeStore(() => 0, { perIpFailuresPerMin: 3, globalFailuresPerMin: 5 });
    const good = s.create("inv", "x");
    for (let i = 0; i < 3; i++) expect(s.redeem("AAAA-AAAA", "9.9.9.9").ok).toBe(false);
    expect(s.redeem(good.code, "9.9.9.9")).toEqual({ ok: false, reason: "rate-limited" });
    s.redeem("BBBB-BBBB", "8.8.8.8");
    s.redeem("BBBB-BBBB", "7.7.7.7");
    expect(s.redeem(good.code, "6.6.6.6")).toEqual({ ok: false, reason: "locked" });
  });

  it("CLI join --code fetches the invite and explains failures", async () => {
    const ok = (async () =>
      new Response(
        JSON.stringify({ ok: true, invite: "infinibot-invite-v1:abc" }),
      )) as unknown as typeof fetch;
    expect(await fetchInviteForCode("100.1.2.3:18789", "K7QF-29XM", ok)).toBe(
      "infinibot-invite-v1:abc",
    );
    const used = (async () =>
      new Response(JSON.stringify({ ok: false, reason: "used" }), {
        status: 404,
      })) as unknown as typeof fetch;
    await expect(fetchInviteForCode("http://x", "K", used)).rejects.toThrow(/make a new one/);
  });
});
