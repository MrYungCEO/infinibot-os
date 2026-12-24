import { describe, expect, it } from "vitest";
import { isCloudSetupContext, MISSING_TOKEN_DETAIL, resolveSetupEntry } from "./setup-entry";

const base = { search: "", cloudBuild: false, lastRedirectAt: null, now: 1_000_000 };

describe("resolveSetupEntry", () => {
  it("cloud member with no token on /app/setup (the old dead end) goes to the app root, where onboarding opens the AI brain step", () => {
    const e = resolveSetupEntry({ ...base, token: "", pathname: "/app/setup", hostname: "cloud.infinibotos.com", cloudBuild: true });
    expect(e).toEqual({ kind: "cloud-redirect", href: "/app/" });
  });

  it("keeps the deep-link query (Setup › AI brain / Coders) when redirecting", () => {
    const e = resolveSetupEntry({ ...base, token: "", pathname: "/app/setup", search: "?view=coders", hostname: "cloud.infinibotos.com", cloudBuild: true });
    expect(e).toEqual({ kind: "cloud-redirect", href: "/app/?view=coders" });
  });

  it("cloud /app/setup.html → the SPA Setup route", () => {
    const e = resolveSetupEntry({ ...base, token: "", pathname: "/app/setup.html", hostname: "cloud.infinibotos.com", cloudBuild: true });
    expect(e).toEqual({ kind: "cloud-redirect", href: "/app/setup" });
  });

  it("a redirect that just happened goes to the app root (no loop)", () => {
    const e = resolveSetupEntry({ ...base, token: "", pathname: "/app/setup.html", hostname: "cloud.infinibotos.com", cloudBuild: true, lastRedirectAt: 995_000 });
    expect(e).toEqual({ kind: "cloud-redirect", href: "/app/" });
  });

  it("a tenant gateway host counts as cloud even without the cloud build flag", () => {
    expect(isCloudSetupContext({ pathname: "/setup.html", hostname: "ib-gw-abc.fly.dev", cloudBuild: false })).toBe(true);
  });

  it("local quickstart with a token is unchanged: the local wizard runs", () => {
    const e = resolveSetupEntry({ ...base, token: "abc123", pathname: "/", hostname: "127.0.0.1" });
    expect(e).toEqual({ kind: "local-wizard", token: "abc123" });
  });

  it("a token wins even in a cloud context (never breaks a real quickstart link)", () => {
    const e = resolveSetupEntry({ ...base, token: "abc123", pathname: "/app/setup", hostname: "cloud.infinibotos.com", cloudBuild: true });
    expect(e.kind).toBe("local-wizard");
  });

  it("local with no token shows the improved notice with next steps", () => {
    const e = resolveSetupEntry({ ...base, token: "", pathname: "/setup.html", hostname: "localhost" });
    expect(e).toEqual({ kind: "missing-token" });
    expect(MISSING_TOKEN_DETAIL).toMatch(/Run `infinibot quickstart`/);
    expect(MISSING_TOKEN_DETAIL).toMatch(/#token=/);
    expect(MISSING_TOKEN_DETAIL).toMatch(/cloud\.infinibotos\.com\/app/);
  });
});
