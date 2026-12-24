import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createPairing,
  decodeCode,
  encodeCode,
  getInstanceId,
  handleTransferInbox,
  INSTANCE_HEADER,
  probeCode,
  revokePairing,
  sendToInstance,
} from "./direct.js";
import { InboxListenerManager, openInboxListener } from "./inbox-listener.js";
import {
  buildPairingCandidates,
  detectLanAddresses,
  detectTailscale,
  detectTailscaleFromInterfaces,
  isTailscaleIPv4,
  normalizeManualUrl,
  tailscaleCliCandidates,
  tailscaleLocalApiSockets,
} from "./reachability.js";

let root: string;
const servers: http.Server[] = [];
const closers: (() => Promise<void>)[] = [];

function write(file: string, data: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

function instance(home: string) {
  const state = path.join(home, ".infinibot");
  write(
    path.join(state, "infinibot.json"),
    JSON.stringify({
      gateway: { port: 18789 },
      agents: { defaults: { workspace: path.join(home, "infinibot") }, list: [{ id: "main" }] },
    }),
  );
  write(path.join(state, "agents/main/sessions/s1.jsonl"), '{"role":"user","text":"hi"}\n');
  write(path.join(state, "files/blob.bin"), crypto.randomBytes(256 * 1024));
  write(path.join(home, "infinibot/MEMORY.md"), "memory\n");
  return state;
}

const installer = {
  pluginInstaller: {
    check: async () => ({ available: true, how: "bundled" as const }),
    install: async () => ({ ok: true }),
  },
};

/** An instance's gateway inbox route on 127.0.0.1 (random port). */
async function gateway(stateDir: string, homeDir: string): Promise<string> {
  const s = http.createServer((req, res) => {
    void handleTransferInbox(req, res, { stateDir, homeDir, importOverrides: installer }).then(
      (h) => {
        if (!h) {
          res.statusCode = 404;
          res.end();
        }
      },
    );
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  return `http://127.0.0.1:${(s.address() as { port: number }).port}`;
}

/** fetch that maps fake tailnet hosts onto local test servers. */
function routedFetch(map: Record<string, string>): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    let u = String(input instanceof Request ? input.url : input);
    for (const [from, to] of Object.entries(map))
      if (u.startsWith(from)) u = to + u.slice(from.length);
    return fetch(u, init);
  }) as typeof fetch;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ib-reach-test-"));
});
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  for (const s of servers.splice(0)) {
    s.closeAllConnections?.();
    await new Promise((r) => s.close(r));
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe("pairing addresses never lead another machine to itself", () => {
  it("buildPairingCandidates: loopback only in the same-machine list; tailscale IP first", () => {
    const c = buildPairingCandidates({
      tailscale: { ipv4: "100.88.1.2", ipv6: "fd7a:115c:a1e0::12", dnsName: "box.tail1.ts.net" },
      lan: ["192.168.1.20"],
      inboxPort: 18799,
      browserOrigins: ["http://127.0.0.1:18789", "http://localhost:18789"],
      gatewayPort: 18789,
    });
    expect(c.remote.map((x) => x.url)).toEqual([
      "http://100.88.1.2:18799",
      "http://box.tail1.ts.net:18799",
      "http://[fd7a:115c:a1e0::12]:18799",
      "http://192.168.1.20:18799",
    ]);
    expect(c.remote.some((x) => /127\.0\.0\.1|localhost/.test(x.url))).toBe(false);
    expect(c.local.map((x) => x.url)).toEqual(["http://127.0.0.1:18789", "http://localhost:18789"]);
    expect(c.warnings).toEqual([]);
  });

  it("no tailscale + no LAN → warning, nothing remote", () => {
    const c = buildPairingCandidates({ gatewayPort: 18789, inboxPort: null });
    expect(c.remote).toEqual([]);
    expect(c.warnings[0]).toMatch(/No address another computer can reach/);
  });

  it("manual addresses get the inbox port when typed without one", () => {
    expect(normalizeManualUrl("100.1.2.3", 18799)).toBe("http://100.1.2.3:18799");
    expect(normalizeManualUrl("100.1.2.3:18800", 18799)).toBe("http://100.1.2.3:18800");
    expect(normalizeManualUrl("https://box.tail1.ts.net/x", 18799)).toBe(
      "https://box.tail1.ts.net",
    );
  });

  it("legacy codes (127.0.0.1 in the main list) decode it as same-machine only", () => {
    const legacy = `IBT1.${Buffer.from(JSON.stringify({ u: ["http://127.0.0.1:18789"], i: "abc", t: "tok" })).toString("base64url")}`;
    const d = decodeCode(legacy);
    expect(d.urls).toEqual([]);
    expect(d.localUrls).toEqual(["http://127.0.0.1:18789"]);
  });

  it("createPairing puts the instance id + split lists in the code", () => {
    const st = path.join(root, "r/.infinibot");
    const { code } = createPairing({
      stateDir: st,
      urls: ["http://100.88.1.2:18799", "http://127.0.0.1:18789"],
    });
    const d = decodeCode(code);
    expect(d.urls).toEqual(["http://100.88.1.2:18799"]);
    expect(d.localUrls).toEqual(["http://127.0.0.1:18789"]);
    expect(d.instance).toBe(getInstanceId(st));
  });
});

describe("sender probing (self-collision on 127.0.0.1:18789)", () => {
  it("skips its OWN gateway, continues to the receiver's tailnet address and completes the transfer", async () => {
    const sHome = path.join(root, "sender");
    const sState = instance(sHome);
    const rHome = path.join(root, "receiver");
    const rState = path.join(rHome, ".infinibot");
    write(path.join(rState, "infinibot.json"), JSON.stringify({ gateway: { port: 18789 } }));
    // The sender runs its own InfiniBot on "127.0.0.1:18789" (here: a random loopback port).
    const senderGw = await gateway(sState, sHome);
    const receiverInbox = await gateway(rState, rHome);
    // Old-style code from the receiver: localhost FIRST, the tailnet IP second.
    const { pairing } = createPairing({ stateDir: rState, urls: [] });
    const tok = crypto.randomBytes(32).toString("base64url");
    // Re-create with a known token by writing a legacy-format code around the pairing.
    const fresh = createPairing({ stateDir: rState, urls: ["http://100.77.0.9:18799"] });
    const d = decodeCode(fresh.code);
    void pairing;
    void tok;
    const legacy = encodeCode({
      urls: [senderGw, "http://100.77.0.9:18799"],
      id: d.id,
      token: d.token,
    });
    const log: string[] = [];
    const res = await sendToInstance({
      code: legacy,
      stateDir: sState,
      homeDir: sHome,
      components: "essentials",
      fetchImpl: routedFetch({ "http://100.77.0.9:18799": receiverInbox }),
      pollMs: 50,
      log: (m) => log.push(m),
    });
    expect(res.target).toBe("http://100.77.0.9:18799");
    expect(res.report?.ok).toBe(true);
    expect(log.join("\n")).toMatch(new RegExp(`${senderGw} → self`));
    expect(fs.readFileSync(path.join(rHome, "infinibot/MEMORY.md"), "utf8")).toBe("memory\n");
  });

  it("a code that only reaches the sender itself fails with every URL tried + concrete fixes", async () => {
    const sHome = path.join(root, "sender");
    const sState = instance(sHome);
    const rState = path.join(root, "receiver/.infinibot");
    const senderGw = await gateway(sState, sHome);
    const { code } = createPairing({ stateDir: rState, urls: [senderGw] });
    const err = await sendToInstance({ code, stateDir: sState, homeDir: sHome }).catch(
      (e: Error) => e,
    );
    expect(String(err)).toMatch(/can't reach the receiving instance. Tried:/);
    expect(String(err)).toContain(
      `${senderGw} (same computer only) — this is the sending InfiniBot itself`,
    );
    expect(String(err)).toMatch(/only has this-computer \(localhost\) addresses/);
    expect(String(err)).toMatch(/2026\.11\.17/);
  });

  it("probes all addresses in parallel: a black-holed one doesn't delay the working one", async () => {
    const rState = path.join(root, "receiver/.infinibot");
    const inbox = await gateway(rState, path.join(root, "receiver"));
    const socks: net.Socket[] = [];
    const hang = net.createServer((sock) => void socks.push(sock)); // accepts, never answers
    await new Promise<void>((r) => hang.listen(0, "127.0.0.1", () => r()));
    closers.push(() => {
      for (const x of socks) x.destroy();
      return new Promise((r) => hang.close(() => r()));
    });
    const hangUrl = `http://127.0.0.1:${(hang.address() as net.AddressInfo).port}`;
    const { code } = createPairing({
      stateDir: rState,
      urls: ["http://100.70.0.1:1", "http://100.70.0.2:2"],
    });
    const t0 = Date.now();
    const s = await probeCode({
      code,
      selfInstance: "sender-x",
      timeoutMs: 1500,
      fetchImpl: routedFetch({ "http://100.70.0.1:1": hangUrl, "http://100.70.0.2:2": inbox }),
    });
    expect(s.ok).toBe(true);
    expect(s.picked?.url).toBe("http://100.70.0.2:2");
    expect(s.results[0]?.outcome).toBe("timeout");
    expect(Date.now() - t0).toBeLessThan(4000);
  });

  it("classifies wrong instance, refused and expired; a code made on THIS instance is refused up front", async () => {
    const rState = path.join(root, "receiver/.infinibot");
    const other = await gateway(path.join(root, "other/.infinibot"), path.join(root, "other"));
    const free = net.createServer();
    await new Promise<void>((r) => free.listen(0, "127.0.0.1", () => r()));
    const deadPort = (free.address() as net.AddressInfo).port;
    await new Promise((r) => free.close(r));
    const { code } = createPairing({
      stateDir: rState,
      urls: ["http://100.70.0.3:3", "http://100.70.0.4:4"],
    });
    const s = await probeCode({
      code,
      selfInstance: "sender-y",
      fetchImpl: routedFetch({
        "http://100.70.0.3:3": other,
        "http://100.70.0.4:4": `http://127.0.0.1:${deadPort}`,
      }),
    });
    expect(s.ok).toBe(false);
    expect(s.results.map((r) => r.outcome)).toEqual(["wrong-instance", "refused"]);
    expect(s.advice.join(" ")).toMatch(/Nothing is listening/);
    await expect(probeCode({ code, stateDir: rState })).rejects.toThrow(/made on THIS InfiniBot/);

    const exp = createPairing({ stateDir: rState, urls: ["http://100.70.0.5:5"], ttlMinutes: -1 });
    const inbox = await gateway(rState, path.join(root, "receiver"));
    const e = await probeCode({
      code: exp.code,
      selfInstance: "sender-y",
      fetchImpl: routedFetch({ "http://100.70.0.5:5": inbox }),
    });
    expect(e.results[0]?.outcome).toBe("expired");
    expect(e.advice[0]).toMatch(/expired/);
  });
});

describe("Tailscale detection without the tailscale CLI", () => {
  const v4 = (address: string) => ({
    address,
    family: "IPv4",
    internal: false,
    netmask: "",
    mac: "",
    cidr: null,
  });
  const v6 = (address: string) => ({
    address,
    family: "IPv6",
    internal: false,
    netmask: "",
    mac: "",
    cidr: null,
    scopeid: 0,
  });

  it("Linux tailscale0, Windows 'Tailscale' adapter, macOS utun", () => {
    expect(
      detectTailscaleFromInterfaces({
        tailscale0: [v4("100.64.0.1"), v6("fd7a:115c:a1e0::1")],
      } as never),
    ).toEqual({
      ipv4: "100.64.0.1",
      ipv6: "fd7a:115c:a1e0::1",
      iface: "tailscale0",
    });
    expect(
      detectTailscaleFromInterfaces({
        Ethernet: [v4("192.168.1.5")],
        Tailscale: [v4("100.101.7.8")],
      } as never).ipv4,
    ).toBe("100.101.7.8");
    expect(
      detectTailscaleFromInterfaces({
        en0: [v4("10.0.0.4")],
        utun4: [v6("fd7a:115c:a1e0:ab12::3")],
      } as never),
    ).toMatchObject({
      ipv6: "fd7a:115c:a1e0:ab12::3",
      iface: "utun4",
    });
  });

  it("prefers the real tailscale interface over a carrier-NAT 100.x on eth0; ignores non-CGNAT 100.x", () => {
    expect(
      detectTailscaleFromInterfaces({
        eth0: [v4("100.64.0.9")],
        tailscale0: [v4("100.90.1.1")],
      } as never).ipv4,
    ).toBe("100.90.1.1");
    expect(isTailscaleIPv4("100.128.0.1")).toBe(false);
    expect(isTailscaleIPv4("100.63.255.255")).toBe(false);
    expect(
      detectTailscaleFromInterfaces({ lo: [{ ...v4("127.0.0.1"), internal: true }] } as never).ipv4,
    ).toBeNull();
  });

  it("LAN addresses skip docker/veth bridges and the tailscale interface", () => {
    expect(
      detectLanAddresses({
        eth0: [v4("192.168.1.20")],
        docker0: [v4("172.17.0.1")],
        "br-1234": [v4("172.18.0.1")],
        tailscale0: [v4("100.88.1.1")],
        wlan0: [v4("10.0.0.7"), v4("8.8.8.8")],
      } as never),
    ).toEqual(["192.168.1.20", "10.0.0.7"]);
  });

  it("Windows: LocalAPI named pipe, then C:\\Program Files\\Tailscale\\tailscale.exe (mocked)", async () => {
    expect(tailscaleLocalApiSockets("win32")).toEqual([
      "\\\\.\\pipe\\ProtectedPrefix\\LocalService\\tailscale-ipn",
    ]);
    const cands = tailscaleCliCandidates("win32", { ProgramFiles: "D:\\Apps" });
    expect(cands[0]).toBe("D:\\Apps\\Tailscale\\tailscale.exe");
    expect(cands).toContain("C:\\Program Files\\Tailscale\\tailscale.exe");
    expect(tailscaleCliCandidates("darwin")[0]).toBe(
      "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    );

    const pipes: string[] = [];
    const viaPipe = await detectTailscale({
      platform: "win32",
      interfaces: () => ({ Tailscale: [v4("100.101.7.8")] }) as never,
      localApi: async (s) => {
        pipes.push(s);
        return { Self: { DNSName: "owner-pc.tailnet.ts.net.", TailscaleIPs: ["100.101.7.8"] } };
      },
      cli: async () => {
        throw new Error("CLI must not be needed");
      },
    });
    expect(pipes).toEqual(["\\\\.\\pipe\\ProtectedPrefix\\LocalService\\tailscale-ipn"]);
    expect(viaPipe).toMatchObject({ ipv4: "100.101.7.8", dnsName: "owner-pc.tailnet.ts.net" });

    const ran: string[] = [];
    const viaCli = await detectTailscale({
      platform: "win32",
      env: {},
      interfaces: () => ({}) as never,
      localApi: async () => null,
      exists: (p) => p === "C:\\Program Files\\Tailscale\\tailscale.exe",
      cli: async (bin) => {
        ran.push(bin);
        return bin.endsWith("tailscale.exe") && bin.startsWith("C:")
          ? {
              Self: {
                DNSName: "owner-pc.tail1.ts.net.",
                TailscaleIPs: ["100.101.7.8", "fd7a:115c:a1e0::5"],
              },
            }
          : null;
      },
    });
    expect(ran[0]).toBe("C:\\Program Files\\Tailscale\\tailscale.exe");
    expect(viaCli).toMatchObject({
      ipv4: "100.101.7.8",
      ipv6: "fd7a:115c:a1e0::5",
      dnsName: "owner-pc.tail1.ts.net",
    });
  });
});

describe("dedicated inbox listener", () => {
  it("serves ONLY /transfer-inbox/*, answers with its instance id, and closes", async () => {
    const st = path.join(root, "r/.infinibot");
    const h = await openInboxListener({ hosts: ["127.0.0.1"], port: 0, ctx: { stateDir: st } });
    expect(h).not.toBeNull();
    const base = `http://127.0.0.1:${h!.port}`;
    const { code } = createPairing({ stateDir: st, urls: [base] });
    const d = decodeCode(code);
    const ok = await fetch(`${base}/transfer-inbox/${d.id}`, {
      headers: { authorization: `Bearer ${d.token}` },
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get(INSTANCE_HEADER)).toBe(getInstanceId(st));
    for (const p of ["/", "/api/chat/file", "/backup/transfer/download/x.ibbundle", "/dashboard"]) {
      const r = await fetch(`${base}${p}`);
      expect(r.status).toBe(404);
      expect(await r.text()).toMatch(/only serves InfiniBot transfer inboxes/);
    }
    await h!.close();
    await expect(fetch(`${base}/transfer-inbox/${d.id}`)).rejects.toThrow();
  });

  it("auto-picks the next port when the preferred one is busy", async () => {
    const busy = net.createServer();
    await new Promise<void>((r) => busy.listen(0, "127.0.0.1", () => r()));
    closers.push(() => new Promise((r) => busy.close(() => r())));
    const taken = (busy.address() as net.AddressInfo).port;
    const h = await openInboxListener({
      hosts: ["127.0.0.1"],
      port: taken,
      ctx: { stateDir: root },
    });
    closers.push(() => h!.close());
    expect(h!.port).not.toBe(taken);
    expect(h!.port).toBeGreaterThan(0);
  });

  it("manager: opens on the detected tailnet address, re-binds the same port after a restart, closes when no pairing is active", async () => {
    const st = path.join(root, "r/.infinibot");
    const mk = () =>
      new InboxListenerManager({
        stateDir: st,
        ctx: { stateDir: st, homeDir: path.join(root, "r"), importOverrides: installer },
        env: { INFINIBOT_TRANSFER_INBOX_PORT: "0" },
        detect: async () => ({
          ipv4: "127.0.0.1",
          ipv6: null,
          iface: "tailscale0",
          dnsName: null,
          source: ["test"],
        }),
        lanDetect: () => [],
      });
    const m = mk();
    const e = await m.ensure();
    expect(e.hosts).toEqual(["127.0.0.1"]);
    const port = e.port!;
    const { pairing } = createPairing({ stateDir: st, urls: [`http://127.0.0.1:${port}`] });
    expect(await m.closeIfIdle()).toBe(false); // waiting pairing keeps it open
    // "Restart": a new manager re-opens on the remembered port for the active pairing.
    await m.close();
    const m2 = mk();
    const resumed = await m2.resumeIfActive();
    expect(resumed?.port).toBe(port);
    revokePairing(st, pairing.id);
    expect(await m2.closeIfIdle()).toBe(true);
    expect(m2.current()).toBeNull();
    await expect(fetch(`http://127.0.0.1:${port}/transfer-inbox/x`)).rejects.toThrow();
  });

  it("end to end: receiver gateway on loopback + dedicated listener; sender with its own gateway; resume after an interrupted upload", async () => {
    const sHome = path.join(root, "sender");
    const sState = instance(sHome);
    write(path.join(sState, "files/big.bin"), crypto.randomBytes(9 * 1024 * 1024));
    const rHome = path.join(root, "receiver");
    const rState = path.join(rHome, ".infinibot");
    write(path.join(rState, "infinibot.json"), JSON.stringify({ gateway: { port: 18789 } }));
    const senderGw = await gateway(sState, sHome);
    const m = new InboxListenerManager({
      stateDir: rState,
      ctx: { stateDir: rState, homeDir: rHome, importOverrides: installer },
      env: { INFINIBOT_TRANSFER_INBOX_PORT: "0" },
      detect: async () => ({
        ipv4: "127.0.0.1",
        ipv6: null,
        iface: "tailscale0",
        dnsName: null,
        source: ["test"],
      }),
      lanDetect: () => [],
    });
    closers.push(() => m.close());
    const e = await m.ensure();
    // The code: the "tailnet" address of the listener + the sender-colliding localhost.
    const { code } = createPairing({
      stateDir: rState,
      urls: ["http://100.77.0.9:" + e.port, senderGw],
    });
    const fetchImpl = routedFetch({
      [`http://100.77.0.9:${e.port}`]: `http://127.0.0.1:${e.port}`,
    });
    // First attempt dies after one chunk.
    let puts = 0;
    const flaky = (async (u: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "PUT" && ++puts === 2) throw new Error("network dropped");
      return fetchImpl(u, init);
    }) as typeof fetch;
    const first = await sendToInstance({
      code,
      stateDir: sState,
      homeDir: sHome,
      fetchImpl: flaky,
      pollMs: 50,
    }).catch((err: Error) => err);
    // The built-in retry already resumed it; still, a second send resumes from the receiver's offset.
    if (first instanceof Error) {
      const again = await sendToInstance({
        code,
        stateDir: sState,
        homeDir: sHome,
        fetchImpl,
        pollMs: 50,
      });
      expect(again.resumedFrom).toBeGreaterThan(0);
      expect(again.report?.ok).toBe(true);
    } else {
      expect(first.report?.ok).toBe(true);
      expect(first.target).toBe(`http://100.77.0.9:${e.port}`);
    }
    expect(puts).toBeGreaterThan(2);
    expect(fs.readFileSync(path.join(rHome, "infinibot/MEMORY.md"), "utf8")).toBe("memory\n");
    // The sender still fetches the report (across the receiver's restart): open for the grace window…
    expect(await m.closeIfIdle()).toBe(false);
    // …and closed once it is over.
    const pf = path.join(rState, "transfer", "pairings.json");
    const list = JSON.parse(fs.readFileSync(pf, "utf8")) as { finishedAt?: string }[];
    for (const p of list) p.finishedAt = new Date(Date.now() - 16 * 60_000).toISOString();
    fs.writeFileSync(pf, JSON.stringify(list));
    expect(await m.closeIfIdle()).toBe(true);
  }, 60_000);
});
