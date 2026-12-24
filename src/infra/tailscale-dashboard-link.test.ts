import { describe, expect, it } from "vitest";
import {
  buildDashboardLink,
  buildDashboardUrl,
  listensOnTailnet,
  normalizeBasePath,
  withAccessToken,
  type DashboardLinkInput,
} from "./tailscale-dashboard-link.js";

const DNS = "box.tail1234.ts.net";

function status(
  over: Partial<NonNullable<DashboardLinkInput["status"]>> = {},
): NonNullable<DashboardLinkInput["status"]> {
  return {
    installed: true,
    running: true,
    backendState: "Running",
    loggedIn: true,
    magicDns: true,
    httpsCerts: true,
    dnsName: DNS,
    gatewayPort: 18789,
    gatewayMapping: null,
    nextStep: "create",
    message: "Tailscale is ready. Create your private link.",
    account: "me@example.com",
    ...over,
  };
}

function input(over: Partial<DashboardLinkInput> = {}): DashboardLinkInput {
  return {
    cloud: false,
    status: status(),
    tailnetIPv4: "100.101.102.103",
    bind: "loopback",
    gatewayTls: false,
    auth: { mode: "token", hasToken: true, allowTailscale: false },
    allowInsecureAuth: false,
    ...over,
  };
}

const served = (port = 443) => ({
  hostPort: `${DNS}:${port}`,
  host: DNS,
  port,
  path: "/",
  target: "http://127.0.0.1:18789",
  url: port === 443 ? `https://${DNS}` : `https://${DNS}:${port}`,
  funnel: false,
});

describe("URL building", () => {
  it("omits default ports and adds the dashboard route", () => {
    expect(buildDashboardUrl({ scheme: "https", host: DNS, port: 443 })).toBe(
      `https://${DNS}/dashboard`,
    );
    expect(buildDashboardUrl({ scheme: "https", host: DNS, port: 8443 })).toBe(
      `https://${DNS}:8443/dashboard`,
    );
    expect(buildDashboardUrl({ scheme: "http", host: "100.1.2.3", port: 18789 })).toBe(
      "http://100.1.2.3:18789/dashboard",
    );
    expect(buildDashboardUrl({ scheme: "http", host: "h", port: 80 })).toBe("http://h/dashboard");
  });

  it("trims the MagicDNS trailing dot and brackets IPv6", () => {
    expect(buildDashboardUrl({ scheme: "https", host: `${DNS}.`, port: 443 })).toBe(
      `https://${DNS}/dashboard`,
    );
    expect(buildDashboardUrl({ scheme: "http", host: "fd7a:115c::1", port: 18789 })).toBe(
      "http://[fd7a:115c::1]:18789/dashboard",
    );
  });

  it("keeps the control UI base path", () => {
    expect(normalizeBasePath("infinibot/")).toBe("/infinibot");
    expect(normalizeBasePath("/")).toBe("");
    expect(buildDashboardUrl({ scheme: "https", host: DNS, port: 443, basePath: "/ib/" })).toBe(
      `https://${DNS}/ib/dashboard`,
    );
  });

  it("puts the token in the hash, URL-encoded, replacing any old hash", () => {
    expect(withAccessToken(`https://${DNS}/dashboard#x`, "a b/c")).toBe(
      `https://${DNS}/dashboard#token=a%20b%2Fc`,
    );
  });

  it("knows which bind modes other devices can reach", () => {
    expect(listensOnTailnet("loopback", undefined, "100.1.1.1")).toBe(false);
    expect(listensOnTailnet(undefined, undefined, "100.1.1.1")).toBe(false);
    expect(listensOnTailnet("auto", undefined, "100.1.1.1")).toBe(false);
    expect(listensOnTailnet("lan", undefined, null)).toBe(true);
    expect(listensOnTailnet("tailnet", undefined, "100.1.1.1")).toBe(true);
    expect(listensOnTailnet("tailnet", undefined, null)).toBe(false);
    expect(listensOnTailnet("custom", "100.1.1.1", "100.1.1.1")).toBe(true);
    expect(listensOnTailnet("custom", "192.168.1.5", "100.1.1.1")).toBe(false);
  });
});

describe("status states", () => {
  it("ready: tailscale serve → https MagicDNS link, no secret in it", () => {
    const l = buildDashboardLink(
      input({ status: status({ gatewayMapping: served(), nextStep: "ready" }) }),
    );
    expect(l.state).toBe("ready");
    expect(l.url).toBe(`https://${DNS}/dashboard`);
    expect(l.scheme).toBe("https");
    expect(l.via).toBe("serve");
    expect(l.access).toMatchObject({ mode: "token", canShareAccess: true });
    expect(l.accessUrl).toBeUndefined();
    expect(JSON.stringify(l)).not.toContain("token=");
    expect(l.checks.every((c) => c.ok === true)).toBe(true);
  });

  it("ready on a non-443 serve port keeps the port", () => {
    const l = buildDashboardLink(
      input({ status: status({ gatewayMapping: served(8443), nextStep: "ready" }) }),
    );
    expect(l.url).toBe(`https://${DNS}:8443/dashboard`);
  });

  it("serve + allowTailscale → tailscale identity sign-in", () => {
    const l = buildDashboardLink(
      input({
        status: status({ gatewayMapping: served(), nextStep: "ready" }),
        auth: { mode: "token", hasToken: true, allowTailscale: true },
      }),
    );
    expect(l.access.mode).toBe("tailscale-identity");
  });

  it("password mode never offers a link with access", () => {
    const l = buildDashboardLink(
      input({
        status: status({ gatewayMapping: served(), nextStep: "ready" }),
        auth: { mode: "password", hasToken: false, allowTailscale: false },
      }),
    );
    expect(l.access).toMatchObject({ mode: "password", canShareAccess: false });
  });

  it("no-link: connected but loopback-only → one-click HTTPS", () => {
    const l = buildDashboardLink(input());
    expect(l.state).toBe("no-link");
    expect(l.url).toBeNull();
    expect(l.action).toBe("create-https");
    expect(l.help.length).toBeGreaterThan(0);
    expect(l.checks.find((c) => c.id === "https")?.ok).toBe(false);
  });

  it("http-only: bind lan → http MagicDNS link with 100.x fallback and an insecure warning", () => {
    const l = buildDashboardLink(input({ bind: "lan" }));
    expect(l.state).toBe("http-only");
    expect(l.url).toBe(`http://${DNS}:18789/dashboard`);
    expect(l.via).toBe("magicdns");
    expect(l.ipUrl).toBe("http://100.101.102.103:18789/dashboard");
    expect(l.action).toBe("create-https");
    expect(l.warnings.join(" ")).toMatch(/http/);
  });

  it("http-only without MagicDNS falls back to the tailnet IP", () => {
    const l = buildDashboardLink(
      input({
        bind: "lan",
        status: status({ magicDns: false, dnsName: null, nextStep: "magicdns" }),
      }),
    );
    expect(l.url).toBe("http://100.101.102.103:18789/dashboard");
    expect(l.via).toBe("tailnet-ip");
    expect(l.action).toBeNull();
  });

  it("gateway TLS on a reachable bind is a ready https direct link", () => {
    const l = buildDashboardLink(input({ bind: "tailnet", gatewayTls: true }));
    expect(l.state).toBe("ready");
    expect(l.url).toBe(`https://${DNS}:18789/dashboard`);
    expect(l.warnings).toEqual([]);
  });

  it("no-magicdns when loopback and MagicDNS is off", () => {
    const l = buildDashboardLink(
      input({ status: status({ magicDns: false, dnsName: null, nextStep: "magicdns" }) }),
    );
    expect(l.state).toBe("no-magicdns");
  });

  it.each([
    [
      {
        installed: false,
        running: false,
        backendState: "NotInstalled",
        nextStep: "install" as const,
      },
      "not-installed",
      null,
    ],
    [
      { running: false, backendState: "NotRunning", nextStep: "start" as const },
      "not-running",
      null,
    ],
    [
      { backendState: "NeedsLogin", loggedIn: false, nextStep: "login" as const },
      "logged-out",
      "login",
    ],
    [{ backendState: "Stopped", nextStep: "login" as const }, "logged-out", "login"],
    [{ backendState: "NeedsMachineAuth", nextStep: "approve" as const }, "needs-approval", null],
  ])("blocked state %#", (over, state, action) => {
    const l = buildDashboardLink(input({ bind: "lan", status: status(over) }));
    expect(l.state).toBe(state);
    expect(l.action).toBe(action);
    expect(l.url).toBeNull();
    expect(l.help.length).toBeGreaterThan(0);
    expect(l.checks.find((c) => c.id === "connected")?.ok).toBe(false);
  });

  it("cloud: not applicable", () => {
    const l = buildDashboardLink(input({ cloud: true, status: null }));
    expect(l.applicable).toBe(false);
    expect(l.state).toBe("cloud");
    expect(l.url).toBeNull();
  });
});
