import { describe, expect, it } from "vitest";
import { contentPathAllowed, proxyContent } from "./content-api.js";

const okJson = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("content.api proxy", () => {
  it("only forwards content-API paths", () => {
    expect(contentPathAllowed("/api/content/resources?type=all")).toBe(true);
    expect(contentPathAllowed("/api/content")).toBe(true);
    expect(contentPathAllowed("/api/me/entitlements")).toBe(true);
    expect(contentPathAllowed("/api/retention/state")).toBe(true);
    expect(contentPathAllowed("/api/retention/other")).toBe(false);
    expect(contentPathAllowed("/api/admin/tenants")).toBe(false);
    expect(contentPathAllowed("/api/content/../admin")).toBe(false);
    expect(contentPathAllowed("https://evil.example/api/content")).toBe(false);
  });

  it("sends the account token and the legacy credential, never a linking step", async () => {
    let seen: { url: string; headers: Record<string, string> } | null = null;
    const out = await proxyContent(
      { path: "/api/content/courses" },
      {
        env: { INFINIBOT_CLOUD_URL: "https://cloud.test" },
        accountToken: () => "acct.jwt.sig",
        legacyToken: async () => "legacy-cli-token",
        fetchImpl: (async (url: string, init: RequestInit) => {
          seen = { url, headers: init.headers as Record<string, string> };
          return okJson({ courses: [{ slug: "a", title: "A" }] });
        }) as unknown as typeof fetch,
      },
    );
    expect(out).toEqual({ ok: true, status: 200, body: { courses: [{ slug: "a", title: "A" }] } });
    expect(seen!.url).toBe("https://cloud.test/api/content/courses");
    expect(seen!.headers.authorization).toBe("Bearer acct.jwt.sig");
    expect(seen!.headers["x-ib-legacy-content-token"]).toBe("legacy-cli-token");
  });

  it("anonymous when signed out; errors never say 'not found'", async () => {
    const out = await proxyContent(
      { path: "/api/content/lessons/9" },
      {
        env: { INFINIBOT_CLOUD_URL: "https://cloud.test" },
        accountToken: () => null,
        legacyToken: async () => null,
        fetchImpl: (async (_u: string, init: RequestInit) => {
          expect((init.headers as Record<string, string>).authorization).toBeUndefined();
          return okJson({ error: "missing", message: "gone" }, 404);
        }) as unknown as typeof fetch,
      },
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(`${out.error} ${out.message}`).not.toMatch(/not found/i);
  });
});
