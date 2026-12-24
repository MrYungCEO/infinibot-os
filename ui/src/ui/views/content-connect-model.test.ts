import { describe, expect, it } from "vitest";
import {
  CONNECT_PLATFORMS,
  classifyConnectError,
  IG_FLOW_STEPS,
  IG_REQUIRED_SCOPES,
  IG_TOKEN_STEPS,
  igDaysLeft,
  igHealth,
  igHealthBanner,
  igStepIndex,
  tokenFormatProblem,
} from "./content-connect-model.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 3, 12);

describe("guided flow", () => {
  it("runs requirements → guide → paste → confirm → connected", () => {
    expect(IG_FLOW_STEPS.map((s) => s.id)).toEqual(["requirements", "guide", "paste", "confirm", "connected"]);
    expect(igStepIndex("confirm")).toBe(3);
  });
  it("asks for all four Graph permissions in the guide", () => {
    const text = IG_TOKEN_STEPS.map((s) => `${s.detail} ${s.code ?? ""}`).join(" ");
    for (const s of IG_REQUIRED_SCOPES) expect(text).toContain(s);
    expect(IG_TOKEN_STEPS[0].link?.href).toMatch(/developers\.facebook\.com\/tools\/explorer/);
  });
});

describe("classifyConnectError — gateway messages → fixes", () => {
  const cases: Array<[string, string, string]> = [
    ["Your Instagram token has expired (Graph error 190). Generate a fresh token…", "token_expired", "guide"],
    ["That Instagram token is invalid (Graph error 190). Copy the whole token…", "token_invalid", "paste"],
    ["Your token is missing a permission (Graph error 10/200): instagram_manage_insights.", "missing_permission", "guide"],
    ["No Instagram Business or Creator account is linked to this token. Switch Instagram to a Professional account…", "not_business", "requirements"],
    ["Instagram is rate-limiting requests right now (Graph error 4/17/32).", "rate_limited", "paste"],
    ["Couldn't reach Instagram (graph.facebook.com). Check this machine's internet connection", "network", "paste"],
    ["Instagram is not connected (or its token expired). Open Connect Instagram…", "not_connected", "requirements"],
    ["weird failure", "unknown", "paste"],
  ];
  for (const [msg, kind, step] of cases) {
    it(`${kind}`, () => {
      const v = classifyConnectError(new Error(msg));
      expect(v.kind).toBe(kind);
      expect(v.fixStep).toBe(step);
      expect(v.fix.length).toBeGreaterThan(10);
      expect(v.message).toBe(msg);
    });
  }
});

describe("token health", () => {
  it("derives health, days left and banner copy", () => {
    expect(igHealth(null, NOW)).toBe("disconnected");
    expect(igHealth({ connected: true, tokenExpiresAt: NOW + 30 * DAY }, NOW)).toBe("ok");
    expect(igHealth({ connected: true, tokenExpiresAt: NOW + 3 * DAY }, NOW)).toBe("expiring");
    expect(igHealth({ connected: true, tokenExpiresAt: NOW - 1 }, NOW)).toBe("expired");
    expect(igHealth({ connected: true, expired: true }, NOW)).toBe("expired");
    expect(igHealth({ connected: true }, NOW)).toBe("unknown");
    expect(igDaysLeft({ connected: true, tokenExpiresAt: NOW + 3.5 * DAY }, NOW)).toBe(3);
    expect(igHealthBanner({ connected: true, accountName: "my.handle", tokenExpiresAt: NOW - DAY }, NOW)).toMatch(
      /@my\.handle's token expired .* Reconnect/,
    );
    expect(igHealthBanner({ connected: true, tokenExpiresAt: NOW + 1.2 * DAY }, NOW)).toMatch(/expires in 1 day /);
    expect(igHealthBanner({ connected: true, tokenExpiresAt: NOW + 40 * DAY }, NOW)).toBeNull();
  });
});

describe("tokenFormatProblem", () => {
  it("catches empty, split, IGAA and truncated tokens", () => {
    expect(tokenFormatProblem("")).toMatch(/Paste/);
    expect(tokenFormatProblem("EAAB xyz")).toMatch(/spaces/);
    expect(tokenFormatProblem(`IGAA${"x".repeat(60)}`)).toMatch(/EAA/);
    expect(tokenFormatProblem("EAAshort")).toMatch(/too short/);
    expect(tokenFormatProblem(`EAA${"x".repeat(120)}`)).toBeNull();
  });
});

describe("platforms", () => {
  it("only marks really-wired platforms as live", () => {
    const live = CONNECT_PLATFORMS.filter((p) => p.support === "live").map((p) => p.id);
    expect(live).toEqual(["instagram", "youtube", "manychat"]);
    expect(CONNECT_PLATFORMS.find((p) => p.id === "tiktok")?.support).toBe("soon");
  });
});
