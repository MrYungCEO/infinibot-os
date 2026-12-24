import { describe, expect, it } from "vitest";
import { upsertContact } from "../contacts.js";
import { openHubDb } from "../db.js";
import { resetEmailRuntime, resolvePublicEmailBase, saveEmailSettings } from "./config.js";
import {
  applyLayout,
  findPrivateUrls,
  isPrivateUrl,
  KV_LOGO_URL,
  previewLayoutHtml,
  textToBodyHtml,
} from "./layout.js";
import { prepareEmail } from "./sender-loop.js";
import { getTemplate, renderEmail, saveTemplate } from "./templates.js";
import type { EmailTransport, SenderConfig } from "./transport.js";

const COPY = `# Finish your checkout

{{first_name|Fam}},

You made it to checkout and then the page died on you.

KinglyVault Starter $7 — all courses unlocked → https://kinglyvault.com/pricing?utm_source=email&utm_medium=email&utm_campaign=cr-1

InfiniBot Cloud Pro $49/mo → https://cloud.infinibotos.com/pricing

If you want $0, run InfiniBot on your own computer: https://infinibotos.com/download

— {{sender_name|InfiniBot}}`;

const sender: SenderConfig = {
  id: "snd_test",
  kind: "smtp-custom",
  label: "test",
  fromName: "InfiniBot",
  fromEmail: "hello@example.com",
} as SenderConfig;
const transport = { supportsHtml: true } as EmailTransport;

describe("InfiniBot premium layout", () => {
  it("renders an email-client-safe dark + gold document from plain text", () => {
    const out = applyLayout("kv-premium", {
      subject: "you left checkout open",
      html: "",
      text: COPY,
    })!;
    const h = out.html;
    expect(h).toMatch(/^<!DOCTYPE html>/);
    expect(h).toContain('role="presentation"');
    expect(h).toContain("max-width:600px");
    expect(h).toContain('bgcolor="#07070a"'); // dark page, attribute fallback
    expect(h).toContain("#d4af37"); // gold
    expect(h).toContain(KV_LOGO_URL);
    expect(KV_LOGO_URL).toMatch(/^https:\/\/infinibotos\.com\//);
    expect(h).toContain("Finish your checkout</h1>");
    // hidden preheader: no leading punctuation from the stripped greeting var, apostrophes intact
    expect(h).toMatch(/mso-hide:all;color:#07070a">You made it to checkout/);
    expect(h).toContain('href="{{unsubscribe_url}}"');
    expect(h).toContain("{{physical_address}}");
    // no external CSS / JS / web fonts
    expect(h).not.toMatch(/<link\b|<script\b|@import|fonts\.googleapis/i);
    // two CTA buttons: first solid gold, second outlined
    expect(h.match(/class="kv-btn"/g)).toHaveLength(2);
    expect(h).toContain("KinglyVault Starter $7 — all courses unlocked&nbsp;&rarr;");
    // the "…computer: URL" sentence stays a paragraph with an inline gold link
    expect(h).toContain(">infinibotos.com/download</a>");
    // variables are preserved for render time
    expect(h).toContain("{{first_name|Fam}}");
    // text part: headline + copy + compliant footer
    expect(out.text.startsWith("Finish your checkout\n\n{{first_name|Fam}},")).toBe(true);
    expect(out.text).toContain("Unsubscribe: {{unsubscribe_url}}");
    expect(out.text).not.toContain("# Finish");
  });

  it("returns null for the plain layout and never re-wraps a full HTML document", () => {
    expect(applyLayout("none", { subject: "s", html: "", text: "hi" })).toBeNull();
    const doc = "<!doctype html><html><body>x</body></html>";
    expect(applyLayout("kv-premium", { subject: "s", html: doc, text: "" })!.html).toBe(doc);
  });

  it("wraps an HTML fragment body", () => {
    const out = applyLayout("kv-premium", {
      subject: "s",
      html: "<p>Hello <b>you</b></p>",
      text: "",
    })!;
    expect(out.html).toContain("<p>Hello <b>you</b></p>");
    expect(out.html).toContain("INFINIBOT");
  });

  it("escapes copy, bullets and links", () => {
    const h = textToBodyHtml("a <script>x</script>\n\n- one\n- two https://a.example.com/x");
    expect(h).toContain("&lt;script&gt;");
    expect(h).toContain("&#9670;");
    expect(h).toContain('href="https://a.example.com/x"');
  });

  it("client preview substitutes variables HTML-escaped", () => {
    const h = previewLayoutHtml(
      "kv-premium",
      { subject: "s", html: "", text: "Hi {{first_name|there}}" },
      {
        first_name: "<Jo>",
        unsubscribe_url: "#u",
      },
    );
    expect(h).toContain("Hi &lt;Jo&gt;");
    expect(h).toContain('href="#u"');
  });
});

describe("template model + render pipeline", () => {
  it("stores layout, derives format and renders vars inside the branded HTML", () => {
    const db = openHubDb(":memory:");
    saveEmailSettings(db, { physicalAddress: "1 Main St, Austin TX", companyName: "Kingly" });
    const { template } = saveTemplate(db, {
      name: "cr1",
      subject: "Hi {{first_name|there}}",
      text: COPY,
      layout: "kv-premium",
    });
    expect(template.layout).toBe("kv-premium");
    expect(template.format).toBe("text");
    expect(getTemplate(db, template.id)!.layout).toBe("kv-premium");
    expect(() => saveTemplate(db, { id: template.id, layout: "neon" })).toThrow(/unknown layout/);

    const c = upsertContact(db, { email: "jane@example.com", name: "Jane <Doe>" })!.contact;
    const r = renderEmail(db, template, c, {
      unsubscribeUrl: "https://pub.example.com/u/t",
      senderName: "InfiniBot",
    });
    expect(r.subject).toBe("Hi Jane");
    expect(r.html).toContain("Jane,");
    expect(r.html).toContain('href="https://pub.example.com/u/t"');
    expect(r.html).toContain("1 Main St, Austin TX");
    expect(r.html).toContain("— InfiniBot");
    expect(r.footerAppended).toBe(false); // layout carries its own footer — no duplicate
    expect(r.html.match(/Unsubscribe<\/a>/g)).toHaveLength(1);
    expect(r.text).toContain("Jane,");
    expect(r.text).toContain("Unsubscribe: https://pub.example.com/u/t");
    expect(r.text).not.toMatch(/<[a-z]/i);
  });

  it("derives a text part from an HTML-only template", () => {
    const db = openHubDb(":memory:");
    const r = renderEmail(
      db,
      {
        subject: "s",
        html: '<p>Hi <a href="https://x.example.com">go</a></p>',
        text: "",
        layout: "kv-premium",
      },
      null,
      { unsubscribeUrl: "https://p.example.com/u" },
    );
    expect(r.text).toContain("go (https://x.example.com)");
  });
});

describe("private URL guard", () => {
  it("classifies hosts", () => {
    for (const u of [
      "https://my-host.tailnet.ts.net:10000/x",
      "http://localhost:18789/u",
      "http://127.0.0.1/",
      "http://100.101.5.6:18789",
      "http://192.168.1.4",
      "http://10.0.0.2",
      "http://172.20.1.1",
      "http://printer.local",
      "http://[::1]:80/",
      "http://intranet/",
    ])
      expect(isPrivateUrl(u), u).toBe(true);
    for (const u of [
      "https://kinglyvault.com/pricing",
      "https://hub.example.test",
      "mailto:a@b.co",
      "https://8.8.8.8",
    ])
      expect(isPrivateUrl(u), u).toBe(false);
    expect(
      findPrivateUrls('<a href="https://a.tail1.ts.net/k?x=1&amp;y=2">x</a> https://ok.com'),
    ).toEqual(["https://a.tail1.ts.net/k?x=1&y=2", "a.tail1.ts.net"]);
  });

  it("refuses to save a private public base URL and ignores an already-stored one", () => {
    const db = openHubDb(":memory:");
    resetEmailRuntime();
    expect(() =>
      saveEmailSettings(db, { publicBaseUrl: "https://box.tailnet.ts.net:10000" }),
    ).toThrow(/private address/);
    // simulate a value stored before the guard existed
    db.prepare("INSERT OR REPLACE INTO hub_meta(key,value) VALUES('email.config',?)").run(
      JSON.stringify({ publicBaseUrl: "https://my-host.tailnet.ts.net:10000" }),
    );
    expect(resolvePublicEmailBase(db)).toBeNull();
    saveEmailSettings(db, { publicBaseUrl: "https://bot.example.com/" });
    expect(resolvePublicEmailBase(db)).toBe("https://bot.example.com");
  });

  it("with no public base: direct links + UTMs, no pixel, mailto unsubscribe, multipart", () => {
    const db = openHubDb(":memory:");
    const { template } = saveTemplate(db, {
      name: "t",
      subject: "s",
      text: COPY.replace("?utm_source=email&utm_medium=email&utm_campaign=cr-1", ""),
      layout: "kv-premium",
    });
    const c = upsertContact(db, { email: "jane@example.com", name: "Jane" })!.contact;
    const p = prepareEmail(db, {
      sendId: "es_1",
      toEmail: "jane@example.com",
      contact: c,
      template,
      sender,
      transport,
      fromName: "InfiniBot",
      trackOpens: true,
      trackClicks: true,
      utmCampaign: "checkout-recovery",
      footer: false,
      baseUrl: "https://my-host.tailnet.ts.net:10000", // private ⇒ ignored
    });
    const all = `${p.msg.html}\n${p.msg.text}\n${JSON.stringify(p.msg.headers)}`;
    expect(findPrivateUrls(all)).toEqual([]);
    expect(all).not.toMatch(/ts\.net|localhost/);
    expect(p.msg.html).toContain(
      "https://kinglyvault.com/pricing?utm_source=email&amp;utm_medium=email&amp;utm_campaign=checkout-recovery",
    );
    expect(p.msg.text).toContain(
      "https://kinglyvault.com/pricing?utm_source=email&utm_medium=email&utm_campaign=checkout-recovery",
    );
    expect(p.msg.html).not.toContain("/t/o/"); // no open pixel
    expect(p.msg.html).toContain('href="mailto:hello@example.com?subject=Unsubscribe"');
    expect(p.msg.headers!["List-Unsubscribe"]).toBe(
      "<mailto:hello@example.com?subject=Unsubscribe>",
    );
    expect(p.msg.headers!["List-Unsubscribe-Post"]).toBeUndefined();
    expect(p.msg.html).toBeTruthy();
    expect(p.msg.text).toBeTruthy();
    expect(p.msg.from.name).toBe("InfiniBot");
  });

  it("with a public base: wraps clicks, adds pixel + one-click unsubscribe, keeps the logo link untracked", () => {
    const db = openHubDb(":memory:");
    const { template } = saveTemplate(db, {
      name: "t",
      subject: "s",
      text: COPY,
      layout: "kv-premium",
    });
    const p = prepareEmail(db, {
      sendId: "es_2",
      toEmail: "jane@example.com",
      contact: null,
      template,
      sender,
      transport,
      trackOpens: true,
      trackClicks: true,
      footer: false,
      baseUrl: "https://bot.example.com",
    });
    expect(p.msg.html).toContain("https://bot.example.com/plugins/business-agency/t/k");
    expect(p.msg.html).toContain("https://bot.example.com/plugins/business-agency/t/o");
    expect(p.msg.html).toContain('href="https://infinibotos.com"'); // data-ib-notrack logo
    expect(p.msg.headers!["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
  });

  it("refuses to send when a template itself contains a private link", () => {
    const db = openHubDb(":memory:");
    expect(() =>
      prepareEmail(db, {
        sendId: "es_3",
        toEmail: "jane@example.com",
        contact: null,
        template: { subject: "s", html: "", text: "Open http://localhost:18789/chat now" },
        sender,
        transport,
        trackOpens: false,
        trackClicks: false,
        footer: false,
        baseUrl: null,
      }),
    ).toThrow(/refusing to send: private URL/);
  });
});
