import fs from "node:fs";

import type { Browser, BrowserContext } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  AgentBrowserSession,
  normalizeKey,
  normalizeRef,
  normalizeUrl,
  parseSnapshotRefs,
  truncateSnapshot,
} from "./actions.js";

describe("agent browser helpers", () => {
  it("normalizes the ref spellings models produce", () => {
    expect(normalizeRef("e12")).toBe("e12");
    expect(normalizeRef("[ref=e12]")).toBe("e12");
    expect(normalizeRef("ref=E7")).toBe("e7");
    expect(normalizeRef("@e3")).toBe("e3");
    expect(normalizeRef("f1e3")).toBe("f1e3");
    expect(normalizeRef("Sign in")).toBeNull();
    expect(normalizeRef(undefined)).toBeNull();
  });

  it("parses role/name/nth for every ref in an AI snapshot", () => {
    const refs = parseSnapshotRefs(
      [
        "- generic [active] [ref=e1]:",
        '  - button "Save" [ref=e2]',
        '  - button "Save" [ref=e3]',
        '  - textbox "Email \\"work\\"" [ref=e4]',
        "  - iframe [ref=e5]:",
        '    - button "Approve" [ref=f1e3]',
      ].join("\n"),
    );
    expect(refs.get("e2")).toEqual({ role: "button", name: "Save", nth: 0 });
    expect(refs.get("e3")).toEqual({ role: "button", name: "Save", nth: 1 });
    expect(refs.get("e4")?.name).toBe('Email "work"');
    expect(refs.get("f1e3")).toEqual({ role: "button", name: "Approve", nth: 0 });
  });

  it("keeps the head and the tail of a long snapshot", () => {
    const long = Array.from({ length: 400 }, (_, i) => `- paragraph: line ${i}`).join("\n");
    const out = truncateSnapshot(long, 2000);
    expect(out.length).toBeLessThan(2200);
    expect(out).toContain("line 0");
    expect(out).toContain("line 399");
    expect(out).toMatch(/lines omitted/);
  });

  it("adds a scheme to bare urls and keys get friendly aliases", () => {
    expect(normalizeUrl("example.com")).toBe("https://example.com");
    expect(normalizeUrl("localhost:3000/x")).toBe("http://localhost:3000/x");
    expect(normalizeUrl("127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(normalizeUrl("http://a.b")).toBe("http://a.b");
    expect(() => normalizeUrl("")).toThrow(/needs "url"/);
    expect(normalizeKey("enter")).toBe("Enter");
    expect(normalizeKey("esc")).toBe("Escape");
    expect(normalizeKey("Control+A")).toBe("Control+A");
  });
});

const CHROME = [
  "/opt/google/chrome/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
].find((p) => fs.existsSync(p));

describe.skipIf(!CHROME || process.env.INFINIBOT_SKIP_BROWSER_E2E === "1")(
  "agent browser actions against real Chrome",
  () => {
    let browser: Browser;
    let context: BrowserContext;
    let site: {
      url: string;
      events: Array<{ kind: string; body?: Record<string, string> }>;
      close: () => Promise<void>;
    };
    const activity: Array<{ url: string; action: string }> = [];
    let session: AgentBrowserSession;

    beforeAll(async () => {
      const { chromium } = await import("playwright-core");
      // @ts-expect-error -- plain .mjs test fixture
      const mod = await import("../../../scripts/e2e/browser-agent/test-site.mjs");
      site = await mod.startTestSite(0);
      browser = await chromium.launch({ executablePath: CHROME, headless: true });
      context = await browser.newContext();
      session = new AgentBrowserSession(
        { getContext: async () => context, onActivity: (a) => activity.push(a) },
        "test-session",
      );
    }, 60_000);

    afterAll(async () => {
      await browser?.close();
      await site?.close();
    });

    const has = (kind: string) => site.events.some((e) => e.kind === kind);

    it("opens a page and returns a snapshot with refs", async () => {
      const r = await session.run({ action: "open", url: `${site.url}/article` });
      expect(r.ok).toBe(true);
      expect(r.text).toContain("amber falcon 42");
      expect(r.text).toMatch(/\[tab 1\/1\]/);
      expect(activity.at(-1)?.url).toContain("/article");
    }, 30_000);

    it("clicks a link by visible text and waits for the new page", async () => {
      await session.run({ action: "open", url: site.url });
      const r = await session.run({ action: "click", text: "Pricing" });
      expect(r.ok, r.text).toBe(true);
      expect(r.text).toContain("$37 per month");
      expect(has("pricing_view")).toBe(true);
    }, 30_000);

    it("fills and submits a form by ref (type, select, check)", async () => {
      const open = await session.run({ action: "open", url: `${site.url}/contact` });
      const ref = (label: string) => new RegExp(`${label}" \\[ref=(e\\d+)\\]`).exec(open.text)?.[1];
      expect(
        (await session.run({ action: "type", ref: ref("Full name"), text: "Ada Lovelace" })).ok,
      ).toBe(true);
      expect(
        (
          await session.run({
            action: "type",
            ref: `[ref=${ref("Email")}]`,
            value: "ada@example.com",
          })
        ).ok,
      ).toBe(true);
      expect(
        (await session.run({ action: "select", ref: ref("Topic"), value: "Billing" })).ok,
      ).toBe(true);
      expect(
        (await session.run({ action: "check", ref: ref("Subscribe to the newsletter") })).ok,
      ).toBe(true);
      const sent = await session.run({ action: "click", ref: ref("Send message") });
      expect(sent.text).toContain("your message was sent");
      const ev = site.events.filter((e) => e.kind === "contact_submit").at(-1);
      expect(ev?.body).toMatchObject({
        name: "Ada Lovelace",
        email: "ada@example.com",
        topic: "Billing",
        subscribe: "yes",
      });
    }, 40_000);

    it("re-resolves a stale ref by role and name after the page reloads", async () => {
      const open = await session.run({ action: "open", url: `${site.url}/pricing` });
      const homeRef = /link "Home" \[ref=(e\d+)\]/.exec(open.text)?.[1];
      expect(homeRef).toBeTruthy();
      await session.run({ action: "reload" });
      // reload took a fresh snapshot; force staleness by navigating without one
      await session.run({ action: "open", url: `${site.url}/pricing` });
      const r = await session.run({ action: "click", ref: homeRef });
      expect(r.ok, r.text).toBe(true);
      expect(r.text).toContain("Acme Test Site");
    }, 30_000);

    it("tells the model clearly when a ref no longer exists, with a fresh snapshot", async () => {
      await session.run({ action: "open", url: `${site.url}/article` });
      const r = await session.run({ action: "click", ref: "e999" });
      expect(r.ok).toBe(false);
      expect(r.text).toMatch(/Error: Element e999 is not on the page/);
      expect(r.text).toContain("Fresh snapshot");
    }, 30_000);

    it("clicks inside an iframe and inside shadow DOM", async () => {
      const frame = await session.run({ action: "open", url: `${site.url}/frame` });
      const approve = /button "Approve" \[ref=(f\d+e\d+)\]/.exec(frame.text)?.[1];
      expect(approve).toBeTruthy();
      expect((await session.run({ action: "click", ref: approve })).ok).toBe(true);
      await expect.poll(() => has("hit_frame")).toBe(true);

      await session.run({ action: "open", url: `${site.url}/shadow` });
      expect((await session.run({ action: "click", text: "Activate" })).ok).toBe(true);
      await expect.poll(() => has("hit_shadow")).toBe(true);
    }, 30_000);

    it("waits for late content: click by text waits for the button to appear", async () => {
      await session.run({ action: "open", url: `${site.url}/slow` });
      const r = await session.run({ action: "click", text: "Confirm order" });
      expect(r.ok, r.text).toBe(true);
      await expect.poll(() => has("hit_slow")).toBe(true);
    }, 30_000);

    it("scrolls to the bottom and reports what became visible", async () => {
      await session.run({ action: "open", url: `${site.url}/long` });
      const r = await session.run({ action: "scroll", direction: "bottom" });
      expect(r.text).toMatch(/bottom of the page/);
      expect(r.text).toContain("ZEBRA-7781");
      expect(has("hit_scrolled")).toBe(true);
    }, 30_000);

    it("resizes to an exact device viewport", async () => {
      await session.run({ action: "open", url: `${site.url}/article` });
      const resized = await session.run({ action: "resize", value: "390x844" });
      expect(resized.ok, resized.text).toBe(true);
      expect(resized.text).toContain("Viewport resized to 390x844");
      const measured = await session.run({
        action: "evaluate",
        code: "return { width: window.innerWidth, height: window.innerHeight }",
      });
      expect(measured.text).toContain('"width": 390');
      expect(measured.text).toContain('"height": 844');
    }, 30_000);

    it("follows a link that opens a new tab, then switches back", async () => {
      const open = await session.run({ action: "open", url: `${site.url}/tabs` });
      const before = (await session.run({ action: "tabs" })).details.tabCount as number;
      const r = await session.run({ action: "click", text: "token page" });
      expect(r.text).toMatch(/NEW TAB/);
      expect(r.text).toContain("TK-5530");
      const back = await session.run({ action: "tab", index: before });
      expect(back.text).toContain("Submit token");
      const field = /textbox "Token" \[ref=(e\d+)\]/.exec(back.text)?.[1];
      expect(open.ok && field).toBeTruthy();
      await session.run({ action: "type", ref: field, text: "TK-5530", submit: true });
      await expect
        .poll(() =>
          site.events.some((e) => e.kind === "token_submit" && e.body?.token === "TK-5530"),
        )
        .toBe(true);
    }, 40_000);

    it("takes a screenshot", async () => {
      await session.run({ action: "open", url: `${site.url}/visual` });
      const r = await session.run({ action: "screenshot" });
      expect(r.ok).toBe(true);
      expect(r.image?.subarray(1, 4).toString()).toBe("PNG");
    }, 30_000);

    it("keeps each session on its own tab", async () => {
      const other = new AgentBrowserSession({ getContext: async () => context }, "other-session");
      await other.run({ action: "new_tab", url: `${site.url}/pricing` });
      await session.run({ action: "open", url: `${site.url}/article` });
      const mine = await session.run({ action: "snapshot" });
      const theirs = await other.run({ action: "snapshot" });
      expect(mine.text).toContain("amber falcon");
      expect(theirs.text).toContain("$37");
    }, 30_000);

    it("explains unknown actions and missing params", async () => {
      expect((await session.run({ action: "fly" })).text).toMatch(/Unknown browser action "fly"/);
      expect((await session.run({ action: "type", ref: "e1" })).text).toMatch(/type needs "text"/);
    });
  },
);

describe.skipIf(!CHROME || process.env.INFINIBOT_SKIP_BROWSER_E2E === "1")("new-tab guard", () => {
  it("refuses to open a tab when beforeNewTab throws (hosted session cap)", async () => {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ executablePath: CHROME, headless: true });
    try {
      const context = await browser.newContext();
      const s = new AgentBrowserSession(
        {
          getContext: async () => context,
          beforeNewTab: async () => {
            throw new Error(
              "Browser session limit reached: your plan allows 1 open browser tab at a time.",
            );
          },
        },
        "capped",
      );
      const r = await s.run({ action: "open", url: "about:blank" });
      expect(r.ok).toBe(false);
      expect(r.text).toMatch(/session limit reached/);
      expect(context.pages()).toHaveLength(0);
    } finally {
      await browser.close();
    }
  }, 30_000);
});
