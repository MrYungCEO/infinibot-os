import { describe, expect, it } from "vitest";

import { resolveReceiveUrls } from "../cli/program/register.transfer.js";
import type { DashboardLink } from "../infra/tailscale-dashboard-link.js";
import { decodeCode, encodeCode } from "./direct.js";
import { buildReceiveUrls } from "./receive-urls.js";

const served = {
  magicDnsUrl: "https://box.tailnet.ts.net/dashboard",
  ipUrl: null,
  url: "https://box.tailnet.ts.net/dashboard",
};
const direct = {
  magicDnsUrl: "http://box.tailnet.ts.net:18990/dashboard",
  ipUrl: "http://100.64.0.1:18990/dashboard",
  url: "http://box.tailnet.ts.net:18990/dashboard",
};

describe("buildReceiveUrls (transfer receive pairing addresses)", () => {
  it("tailscale serve: https MagicDNS origin first, localhost last", () => {
    const r = buildReceiveUrls({ tailscale: served, port: 18789 });
    expect(r.urls).toEqual(["https://box.tailnet.ts.net", "http://127.0.0.1:18789"]);
    expect(r.tailscale).toEqual(["https://box.tailnet.ts.net"]);
    expect(r.localOnly).toBe(false);
  });

  it("gateway bound on the tailnet: MagicDNS http + 100.x ip, deduped, paths stripped", () => {
    const r = buildReceiveUrls({ tailscale: direct, port: 18990 });
    expect(r.urls).toEqual([
      "http://box.tailnet.ts.net:18990",
      "http://100.64.0.1:18990",
      "http://127.0.0.1:18990",
    ]);
    expect(r.tailscale).toHaveLength(2);
  });

  it("FLEET_PUBLIC_URL goes first; no tailscale → still not local-only", () => {
    const r = buildReceiveUrls({
      fleetPublicUrl: "https://t1.infinibot.cloud/",
      tailscale: null,
      port: 18789,
    });
    expect(r.urls).toEqual(["https://t1.infinibot.cloud", "http://127.0.0.1:18789"]);
    expect(r.localOnly).toBe(false);
  });

  it("nothing reachable → localhost only, flagged", () => {
    const r = buildReceiveUrls({
      tailscale: { magicDnsUrl: null, ipUrl: null, url: null },
      port: 18789,
    });
    expect(r).toEqual({ urls: ["http://127.0.0.1:18789"], tailscale: [], localOnly: true });
  });

  it("--url overrides the automatic list (FLEET_PUBLIC_URL kept as before)", () => {
    const r = buildReceiveUrls({
      explicit: ["http://192.168.1.5:18789"],
      fleetPublicUrl: "https://t1.infinibot.cloud",
      tailscale: served,
      port: 18789,
    });
    expect(r.urls).toEqual(["https://t1.infinibot.cloud", "http://192.168.1.5:18789"]);
    expect(() => buildReceiveUrls({ explicit: ["not a url"], port: 1 })).toThrow(/bad --url/);
  });

  it("the addresses survive the pairing code round-trip", () => {
    const { urls } = buildReceiveUrls({ tailscale: direct, port: 18990 });
    const code = encodeCode({ urls, id: "abc", token: "t" });
    // localhost is never offered to another machine: it moves to the same-machine list.
    const d = decodeCode(code);
    expect(d.urls).toEqual(urls.filter((u) => !u.includes("127.0.0.1")));
    expect(d.localUrls).toEqual(["http://127.0.0.1:18990"]);
  });
});

describe("resolveReceiveUrls (CLI)", () => {
  const link = (l: Partial<DashboardLink>) => async () => ({
    link: { state: "ready", gatewayPort: 18990, ...l } as DashboardLink,
  });

  it("uses the same live Tailscale link the UI uses", async () => {
    const r = await resolveReceiveUrls({}, { readLink: link(direct), env: {}, port: 18789 });
    expect(r.urls[0]).toBe("http://box.tailnet.ts.net:18990");
    expect(r.urls).toContain("http://100.64.0.1:18990");
    expect(r.urls.at(-1)).toBe("http://127.0.0.1:18990");
  });

  it("tailscale unreadable → localhost + reason, never throws", async () => {
    const r = await resolveReceiveUrls(
      {},
      {
        readLink: async () => {
          throw new Error("tailscale not installed");
        },
        env: {},
        port: 18789,
      },
    );
    expect(r).toMatchObject({
      urls: ["http://127.0.0.1:18789"],
      localOnly: true,
      why: "tailscale not installed",
    });
  });

  it("--no-tailscale and --url skip the Tailscale read", async () => {
    let read = 0;
    const readLink = async () => {
      read += 1;
      return { link: direct as DashboardLink };
    };
    await resolveReceiveUrls({ tailscale: false }, { readLink, env: {}, port: 1 });
    await resolveReceiveUrls({ explicit: ["https://x.example"] }, { readLink, env: {}, port: 1 });
    expect(read).toBe(0);
  });
});
