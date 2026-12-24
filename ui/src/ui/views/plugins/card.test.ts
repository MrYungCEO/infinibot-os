import { describe, expect, it, vi } from "vitest";
import { nothing, type TemplateResult } from "lit";

import { renderCardIcon, renderCardSkeletons, renderPluginCard, type CardSpec } from "./card.js";
import { vaultOffer } from "./cloud-pricing.js";
import { marketPermissionLines, PluginPackages, type MarketEntry, type PackagesHost } from "./packages.js";

/** A Lit template as text: static parts + bound values (handlers dropped). Enough to assert what renders. */
function text(v: unknown): string {
  if (v === nothing || v === null || v === undefined || v === false) return "";
  if (typeof v === "function") return "";
  if (Array.isArray(v)) return v.map(text).join("");
  if (typeof v === "object" && v && "strings" in v && "values" in v) {
    const t = v as TemplateResult;
    // `attr=${v}` (Lit allows unquoted bindings) reads back as attr="v".
    return t.strings.reduce((out, s, i) => {
      if (i >= t.values.length) return out + s;
      const v = text(t.values[i]);
      return out + s + (/[\w-]=$/.test(s) ? `"${v}"` : v);
    }, "");
  }
  return String(v);
}
const squash = (v: unknown) => text(v).replace(/\s+/g, " ");

const spec = (over: Partial<CardSpec> = {}): CardSpec => ({
  id: "flypic",
  kind: "market",
  name: "FlyPic",
  cover: "https://reg.example/cover.svg",
  icon: { src: "https://reg.example/icon.svg", monogram: "FP" },
  onOpen: () => {},
  publisher: "InfiniBot",
  verified: true,
  version: "2026.10.4",
  tagline: "Studio inside InfiniBot",
  ...over,
});

describe("shared plugin card", () => {
  it("marketplace card: same pm-card markup as installed, cover + icon + byline + tagline", () => {
    const out = squash(renderPluginCard(spec({ footActions: "ACTIONS", tags: "TAGS" })));
    expect(out).toContain('class="pm-card');
    expect(out).toContain('data-market-card="flypic"');
    expect(out).not.toContain('data-plugin-card="flypic"');
    expect(out).toContain('<div class="pm-cover"> <img src="https://reg.example/cover.svg"');
    expect(out).toContain('class="pm-icon md has-img"');
    expect(out).toContain('data-market-detail="flypic"');
    expect(out).toContain("InfiniBot<span class=\"pk-verified\"");
    expect(out).toContain("v2026.10.4");
    expect(out).toContain('<p class="pm-desc">Studio inside InfiniBot</p>');
    expect(out).toContain('<div class="pm-tags">TAGS</div>');
    expect(out).toContain('<span class="pm-foot-actions">ACTIONS</span>');
  });

  it("installed card keeps its hooks (data-plugin-card / -row / open-detail)", () => {
    const out = squash(renderPluginCard(spec({ kind: "plugin", verified: false, className: "is-on" })));
    expect(out).toContain('data-plugin-card="flypic"');
    expect(out).toContain('data-plugin-row="flypic"');
    expect(out).toContain('data-open-detail="flypic"');
    expect(out).toContain("is-on");
    expect(out).not.toContain(`data-market-card="flypic"`);
    expect(out).not.toContain("pk-verified");
  });

  it("no tagline → placeholder; monogram tile without an icon", () => {
    expect(squash(renderPluginCard(spec({ tagline: "" })))).toContain("No description.");
    const mono = squash(renderCardIcon({ monogram: "FP", scopeId: "flypic", scopeStyle: "--x:1" }, "xl"));
    expect(mono).toContain('class="pm-icon xl"');
    expect(mono).toContain(">FP</span>");
    expect(mono).toContain('data-plugin-scope="flypic"');
  });

  it("skeletons are card-shaped (both tabs)", () => {
    const out = squash(renderCardSkeletons(3, "Loading the marketplace"));
    expect(out.match(/pm-card pm-skel/g)).toHaveLength(3);
    expect(out).toContain('aria-label="Loading the marketplace"');
  });
});

const entry = (over: Partial<MarketEntry> = {}): MarketEntry => ({
  id: "demo",
  name: "Demo Tool",
  version: "1.2.0",
  publisher: { id: "acme", name: "Acme", verified: true },
  firstParty: false,
  description: "Does **demo** things",
  category: "apps",
  tags: ["voice", "studio", "extra"],
  pricing: { model: "free", priceCents: 0, currency: "USD", purchaseUrl: null },
  priceLabel: "Free",
  sizeBytes: 1000,
  minHostVersion: "2026.6.30",
  homepageUrl: null,
  listing: { cover: "https://reg.example/demo/cover.svg", icon: "https://reg.example/demo/icon.svg", screenshots: [], tagline: "Demo tagline" },
  installed: null,
  compatible: true,
  blocked: null,
  ...over,
});

const flypic = entry({
  id: "flypic",
  name: "FlyPic",
  firstParty: true,
  publisher: { id: "infinibot", name: "InfiniBot", verified: true },
  pricing: { model: "paid", priceCents: 1900, currency: "USD", purchaseUrl: "https://cloud.example/marketplace/flypic?buy=1" },
  priceLabel: "$19.00",
  sha256: "66b7fd39b6cbbe34224c194d9e74ff12da775beb70a9a1541589062cc3141586",
});

function packages(plugins: MarketEntry[], over: Partial<PackagesHost> = {}) {
  const host: PackagesHost = {
    rpc: vi.fn(async () => ({})) as PackagesHost["rpc"],
    update: () => {},
    refresh: async () => {},
    open: vi.fn(),
    plugins: () => [],
    runningSubagents: () => 0,
    countSubagents: () => {},
    ...over,
  };
  const pk = new PluginPackages(host);
  pk.tab = "marketplace";
  pk.market = { registryUrl: "https://reg.example", generatedAt: "", hostVersion: "", plugins };
  return { pk, host };
}

const card = (pk: PluginPackages, id: string) => {
  const all = squash(pk.renderMarketplace());
  const start = all.indexOf(`data-market-card="${id}"`);
  const next = all.indexOf("data-market-card=", start + 10);
  return all.slice(start, next < 0 ? undefined : next);
};

describe("marketplace card states", () => {
  const vault = (e: MarketEntry) => vaultOffer(e, { ceoUrl: "https://pricing.example/pro" });

  it("free: Free chip + Install; installed: Installed state + Open; update: chip + Update to", () => {
    const { pk } = packages([
      entry({ id: "free-one" }),
      entry({ id: "have-it", installed: { version: "1.2.0", origin: "global", package: true, updateAvailable: false } }),
      entry({ id: "old-one", installed: { version: "1.0.0", origin: "global", package: true, updateAvailable: true } }),
    ]);
    const free = card(pk, "free-one");
    expect(free).toContain('<span class="pk-price free" data-price data-plan-tier="free">Free</span>');
    expect(free).toContain('data-market-install="free-one"');
    expect(free).toContain(">Install</button>");
    const have = card(pk, "have-it");
    expect(have).toContain("data-market-installed");
    expect(have).toContain("Installed · v1.2.0");
    expect(have).toContain('data-market-open="have-it"');
    const old = card(pk, "old-one");
    expect(old).toContain('data-update-badge="old-one"');
    expect(old).toContain(">Update to 1.2.0</button>");
  });

  it("third-party seller: Website link and their Buy, never a CEO badge", () => {
    const ext = entry({
      id: "acme-seller",
      distribution: "external",
      homepageUrl: "https://acme.example",
      pricing: { model: "paid", priceCents: 900, currency: "USD", purchaseUrl: "https://acme.example/buy" },
      priceLabel: "$9.00",
    });
    const { pk } = packages([ext], { vault });
    const c = card(pk, "acme-seller");
    expect(c).toContain('href="https://acme.example" target="_blank" rel="noopener noreferrer">Website</a>');
    expect(c).toContain(">Buy · $9.00</button>");
    expect(c).not.toContain("data-vault");
  });

  it("a broken cover falls back to the generated InfiniBot cover, a broken icon to the monogram", () => {
    const { pk } = packages([entry()]);
    pk.broken = new Set(["https://reg.example/demo/cover.svg", "https://reg.example/demo/icon.svg"]);
    const c = card(pk, "demo");
    expect(c).toContain('src="data:image/svg+xml');
    expect(c).toContain('class="pm-icon md"');
    expect(c).toContain(">DT</span>");
  });

  it("loading shows the same card skeletons", () => {
    const { pk } = packages([]);
    pk.market = null;
    pk.marketLoading = true;
    expect(squash(pk.renderMarketplace())).toContain("data-card-skeletons");
  });
});

describe("marketplace detail page", () => {
  const detail = {
    ...flypic,
    description: "## FlyPic\nLong **markdown**.",
    listing: {
      ...flypic.listing,
      screenshots: [
        { src: "https://reg.example/shot-1.webp", caption: "Studio" },
        { src: "https://reg.example/shot-2.webp", caption: "Library" },
      ],
    },
    permissions: { network: ["flypic.ai"], secrets: ["FLYPIC_API_KEY"], fs: ["<stateDir>/plugin-data/flypic"], exec: false, phi: false },
    versions: [{ version: "1.2.0", releasedAt: "2026-10-04T10:31:57.795Z", changelog: "Motion swap." }],
  };

  it("serverless / older gateway: reads the public registry detail instead", async () => {
    const rpc = vi.fn(async () => {
      throw new Error("unknown method: plugins.marketplace.get");
    });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ...detail, priceLabel: undefined }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { pk } = packages([flypic], { rpc: rpc as PackagesHost["rpc"] });
      pk.openDetail("flypic");
      await vi.waitFor(() => expect(pk.detailLoading).toBe(false));
      expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("/api/marketplace/plugins/flypic");
      expect(pk.detailError).toBeNull();
      expect(squash(pk.renderMarketDetail())).toContain("Connects to flypic.ai");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("Escape and the back button leave the detail page", () => {
    const { pk } = packages([flypic]);
    pk.detailId = "flypic";
    pk.detail = { ...flypic };
    expect(pk.handleEscape()).toBe(true);
    expect(pk.detailId).toBeNull();
    pk.detailId = "flypic";
    pk.setTab("installed");
    expect(pk.detailId).toBeNull();
  });
});

describe("listing permissions in plain English", () => {
  it("riskiest first; nothing invented for an empty summary", () => {
    expect(marketPermissionLines(undefined)).toEqual([]);
    expect(marketPermissionLines({ network: [], exec: false })).toEqual([]);
    const lines = marketPermissionLines({ fs: ["/data"], network: ["a.com", "b.com"], exec: true, gated: ["gated:orders"] });
    expect(lines.map((l) => l.key)).toEqual(["exec", "gated", "network", "fs"]);
    expect(lines.find((l) => l.key === "network")?.text).toBe("Connects to a.com and b.com");
    expect(lines[0]?.risk).toBe("high");
  });
});

describe("updates are at the top and obvious", () => {
  const plugin = (over: Record<string, unknown> = {}) =>
    ({
      id: "infinitrade",
      name: "InfiniTrade",
      version: "2026.9.28",
      origin: "bundled",
      source: "",
      enabled: true,
      status: "loaded",
      updateAvailable: "2026.11.7",
      ...over,
    }) as never;
  function rig(plugins: unknown[]) {
    const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const host: PackagesHost = {
      rpc: async <T,>(method: string, params?: Record<string, unknown>) => {
        calls.push({ method, params });
        return { status: "updated", version: "2026.11.7", reloaded: "hot" } as T;
      },
      update: () => undefined,
      refresh: async () => undefined,
      open: () => undefined,
      plugins: () => plugins as never,
      runningSubagents: () => null,
      countSubagents: () => undefined,
    };
    const pk = new PluginPackages(host);
    pk.updates = { checkedAt: "x", registryUrl: null, error: null, available: plugins.length, hotReload: true, autoAll: true };
    return { pk, calls };
  }

  it("card header: version reads 2026.9.28 → 2026.11.7 and an Update button sits next to the name", () => {
    const { pk } = rig([plugin()]);
    const out = squash(renderPluginCard(spec({ kind: "plugin", id: "infinitrade", version: "2026.9.28", updateTo: "2026.11.7", headAction: pk.renderHeadUpdate(plugin()) })));
    expect(out).toContain('data-version-arrow="infinitrade"');
    expect(out).toContain("v2026.9.28 → <b>2026.11.7</b>");
    expect(out).toContain('class="pm-update-line"');
    // In the header, not the footer or the cover.
    const head = out.slice(out.indexOf('class="pm-card-head"'), out.indexOf('class="pm-desc"'));
    expect(head).toContain('data-card-update="infinitrade"');
    expect(head).toContain("Update");
  });

  it("top banner: N updates available, Update all, per-plugin arrow + Update, Keep all toggle", () => {
    const { pk } = rig([plugin(), plugin({ id: "discipline", name: "Discipline", version: "1.0.0", updateAvailable: "1.1.0" })]);
    const out = squash(pk.renderTopBanner());
    expect(out).toContain('data-updates-banner');
    expect(out).toContain("2 updates available");
    expect(out).toContain("Update all (2)");
    expect(out).toContain('data-top-update="infinitrade"');
    expect(out).toContain('<span class="old">2026.9.28</span> → <b class="new">2026.11.7</b>');
    expect(out).toContain("Keep all plugins up to date");
  });

  it("no banner when nothing is out of date", () => {
    const { pk } = rig([]);
    expect(pk.renderTopBanner()).toBe(nothing);
  });

  it("paid plugin under Keep all: asks before auto-updating it", () => {
    const { pk } = rig([plugin({ access: { requires: { purchase: true } }, autoUpdateOwn: null })]);
    const out = squash(pk.renderTopBanner());
    expect(out).toContain("data-ask-paid-auto");
    expect(out).toContain("Keep <b>InfiniTrade</b> (paid) up to date automatically?");
  });

  it("a rolled-back update offers Retry in the card header, the banner and the detail strip", () => {
    const p = plugin({ updateFailure: "register() threw" });
    const { pk } = rig([p]);
    expect(squash(pk.renderHeadUpdate(p))).toContain("Retry");
    expect(squash(pk.renderTopBanner())).toContain("Retry");
    const strip = squash(pk.renderDetailBanner(p));
    expect(strip).toContain('data-detail-update-banner="infinitrade"');
    expect(strip).toContain("Retry update to 2026.11.7");
    expect(strip).toContain("register() threw");
  });

  it("one click from the card header calls plugins.update with the target version", async () => {
    const p = plugin();
    const { pk, calls } = rig([p]);
    await pk.runUpdate(p, "2026.11.7");
    expect(calls.map((c) => c.method)).toEqual(["plugins.update"]);
    expect(calls[0]!.params).toEqual({ id: "infinitrade", version: "2026.11.7" });
    expect(pk.notice?.text).toMatch(/updated to 2026\.11\.7 — it's running the new version now, no restart needed/);
  });
});
