/**
 * Target-id resolution through the Chrome extension relay, end to end:
 * real relay server + real Playwright connectOverCDP + a fake extension that
 * answers like chrome.debugger does (including refusing
 * Target.attachToBrowserTarget with "Not allowed", as real Chrome does).
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";

import {
  ensureChromeExtensionRelayServer,
  stopChromeExtensionRelayServer,
} from "./extension-relay.js";
import { closePlaywrightBrowserConnection, getPageForTargetId } from "./pw-session.js";

async function getFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const assigned = (s.address() as AddressInfo).port;
      s.close((err) => (err ? reject(err) : resolve(assigned)));
    });
  });
}

type FakeTab = { sessionId: string; targetId: string; url: string; title: string };

/** Minimal chrome.debugger stand-in speaking the relay's extension protocol. */
class FakeExtension {
  readonly tabs = new Map<string, FakeTab>();
  readonly seenMethods: string[] = [];
  private ws!: WebSocket;
  private nextTab = 1;
  constructor(readonly bootId = "boot1") {}

  async connect(port: number) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/extension`);
    await new Promise<void>((resolve, reject) => {
      this.ws.once("open", () => resolve());
      this.ws.once("error", reject);
    });
    this.ws.on("message", (data) => this.onMessage(String(data)));
  }

  close() {
    this.ws.close();
  }

  private send(payload: unknown) {
    this.ws.send(JSON.stringify(payload));
  }

  private event(method: string, params: unknown, sessionId?: string) {
    this.send({ method: "forwardCDPEvent", params: { method, params, sessionId } });
  }

  attach(url: string, title = url, targetId?: string): FakeTab {
    const n = this.nextTab++;
    const tab: FakeTab = {
      sessionId: `cb-${this.bootId}-${n}`,
      targetId: targetId ?? `TARGET${String(n).padStart(4, "0")}`,
      url,
      title,
    };
    this.tabs.set(tab.sessionId, tab);
    this.event("Target.attachedToTarget", {
      sessionId: tab.sessionId,
      targetInfo: {
        targetId: tab.targetId,
        type: "page",
        url,
        title,
        attached: true,
        browserContextId: "CTX-DEFAULT",
      },
      waitingForDebugger: false,
    });
    return tab;
  }

  /** SPA navigation: the URL changes but the relay is NOT told (stale list). */
  pushState(tab: FakeTab, url: string) {
    tab.url = url;
    this.event(
      "Page.navigatedWithinDocument",
      { frameId: tab.targetId, url, navigationType: "historyApi" },
      tab.sessionId,
    );
  }

  private frameTree(tab: FakeTab) {
    return {
      frameTree: {
        frame: {
          id: tab.targetId,
          loaderId: `L-${tab.targetId}`,
          url: tab.url,
          domainAndRegistry: "",
          securityOrigin: new URL(tab.url).origin,
          mimeType: "text/html",
          secureContextType: "Secure",
          crossOriginIsolatedContextType: "NotIsolated",
          gatedAPIFeatures: [],
        },
        childFrames: [],
      },
    };
  }

  private onMessage(text: string) {
    const msg = JSON.parse(text) as {
      id?: number;
      method?: string;
      params?: { method: string; params?: Record<string, unknown>; sessionId?: string };
    };
    if (msg.method === "ping") return this.send({ method: "pong" });
    if (msg.method !== "forwardCDPCommand" || typeof msg.id !== "number" || !msg.params) return;
    const { method, params, sessionId } = msg.params;
    this.seenMethods.push(method);
    const tab = sessionId ? this.tabs.get(sessionId) : undefined;
    const reply = (result: unknown) => this.send({ id: msg.id, result });
    const fail = (error: string) => this.send({ id: msg.id, error });
    switch (method) {
      case "Target.attachToBrowserTarget":
        // What chrome.debugger really answers.
        return fail('{"code":-32000,"message":"Not allowed"}');
      case "Target.createTarget": {
        const created = this.attach(String(params?.url ?? "about:blank"));
        return reply({ targetId: created.targetId });
      }
      case "Page.getFrameTree":
        return tab ? reply(this.frameTree(tab)) : fail("No attached tab");
      case "Target.getTargetInfo":
        return tab
          ? reply({ targetInfo: { targetId: tab.targetId, type: "page", url: tab.url } })
          : fail("No attached tab");
      case "Page.createIsolatedWorld":
        return reply({ executionContextId: 1 });
      default:
        return reply({});
    }
  }
}

describe("getPageForTargetId through the extension relay", () => {
  let cdpUrl = "";
  let ext: FakeExtension | null = null;

  afterEach(async () => {
    await closePlaywrightBrowserConnection().catch(() => {});
    ext?.close();
    ext = null;
    if (cdpUrl) await stopChromeExtensionRelayServer({ cdpUrl }).catch(() => {});
    cdpUrl = "";
  });

  async function setup() {
    const port = await getFreePort();
    cdpUrl = `http://127.0.0.1:${port}`;
    await ensureChromeExtensionRelayServer({ cdpUrl, allowUnpaired: true });
    ext = new FakeExtension();
    await ext.connect(port);
    return ext;
  }

  async function targetIdOf(page: import("playwright-core").Page): Promise<string> {
    const session = await page.context().newCDPSession(page);
    try {
      const info = (await session.send("Target.getTargetInfo")) as {
        targetInfo: { targetId: string };
      };
      return info.targetInfo.targetId;
    } finally {
      await session.detach();
    }
  }

  it("resolves the exact tab among several, including tabs sharing one URL", async () => {
    const fake = await setup();
    const a = fake.attach("https://example.com/");
    const b = fake.attach("http://127.0.0.1:18789/webchat");
    const c = fake.attach("http://127.0.0.1:18789/webchat");
    for (const tab of [c, a, b]) {
      const page = await getPageForTargetId({ cdpUrl, targetId: tab.targetId });
      expect(await targetIdOf(page)).toBe(tab.targetId);
    }
    // The relay served attachToBrowserTarget itself; Chrome never saw it.
    expect(fake.seenMethods).not.toContain("Target.attachToBrowserTarget");
  }, 30_000);

  it("finds a tab that was attached after Playwright connected", async () => {
    const fake = await setup();
    const first = fake.attach("https://example.com/one");
    fake.attach("https://example.com/two");
    await getPageForTargetId({ cdpUrl, targetId: first.targetId });
    const late = fake.attach("https://example.com/late");
    const page = await getPageForTargetId({ cdpUrl, targetId: late.targetId });
    expect(await targetIdOf(page)).toBe(late.targetId);
  }, 30_000);

  it("still resolves after the URL changed (SPA navigation, stale relay list)", async () => {
    const fake = await setup();
    const app = fake.attach("https://app.example.com/cms?path=/");
    fake.attach("https://example.com/other");
    const before = await getPageForTargetId({ cdpUrl, targetId: app.targetId });
    fake.pushState(app, "https://app.example.com/cms?path=/flows&field=modified");
    await expect.poll(() => before.url()).toContain("/flows");
    const relayList = (await fetch(`${cdpUrl}/json/list`).then((r) => r.json())) as Array<{
      id: string;
      url: string;
    }>;
    // The relay's URL is stale on purpose: URL matching would miss.
    expect(relayList.find((t) => t.id === app.targetId)?.url).toBe(
      "https://app.example.com/cms?path=/",
    );
    const after = await getPageForTargetId({ cdpUrl, targetId: app.targetId });
    expect(after).toBe(before);
  }, 30_000);

  it("CDP session aliases never tear down the page's own session", async () => {
    const fake = await setup();
    const tab = fake.attach("https://example.com/");
    fake.attach("https://example.com/b");
    const page = await getPageForTargetId({ cdpUrl, targetId: tab.targetId });
    // Several open/detach cycles on the same page (each used to collide with
    // the page session id and drop it from Playwright's routing table).
    for (let i = 0; i < 3; i++) expect(await targetIdOf(page)).toBe(tab.targetId);
    expect(page.isClosed()).toBe(false);
    const again = await getPageForTargetId({ cdpUrl, targetId: tab.targetId });
    expect(again).toBe(page);
  }, 30_000);

  it("survives an extension restart that re-announces the same tabs under new sessions", async () => {
    const fake = await setup();
    const a = fake.attach("https://example.com/a");
    const b = fake.attach("https://example.com/b");
    const before = await getPageForTargetId({ cdpUrl, targetId: b.targetId });
    expect(await targetIdOf(before)).toBe(b.targetId);
    // Service worker dies (socket closes) and a new one re-attaches every tab
    // with fresh session ids. This used to crash Playwright with
    // "Duplicate target" because the relay's detach event never reached the
    // browser session.
    fake.close();
    // The relay's detach now reaches Playwright's browser session: the old
    // page really closes (before the fix it lingered and crashed later).
    await expect.poll(() => before.isClosed(), { timeout: 5_000 }).toBe(true);
    const port = Number(new URL(cdpUrl).port);
    const reborn = new FakeExtension("boot2");
    await reborn.connect(port);
    ext = reborn;
    reborn.attach(a.url, a.url, a.targetId);
    reborn.attach(b.url, b.url, b.targetId);
    const after = await getPageForTargetId({ cdpUrl, targetId: b.targetId });
    expect(await targetIdOf(after)).toBe(b.targetId);
    expect(after.isClosed()).toBe(false);
  }, 30_000);

  it("fails fast with a clear error for a tab that is not attached", async () => {
    const fake = await setup();
    fake.attach("https://example.com/a");
    fake.attach("https://example.com/b");
    const started = Date.now();
    await expect(getPageForTargetId({ cdpUrl, targetId: "NOPE" })).rejects.toThrow(
      /tab not found: NOPE/,
    );
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 30_000);
});
