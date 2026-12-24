// Stream E fixture: Plugins / Purchases / onboarding / setup with a stub gateway. Not shipped.
import { html, render } from "lit";
const q = new URLSearchParams(location.search);
const view = q.get("view") ?? "plugins";
const plan = q.get("plan") ?? "free";
const cover = "/infinibot-logo.png";
const locked = (id: string, name: string, tag: string) => ({
  id, name, enabled: false, status: "disabled", source: "bundled", origin: "bundled", kind: "app", category: "apps", version: "2026.11.20",
  description: tag, listing: { tagline: tag, cover: null, icon: null, screenshots: [] },
  access: plan === "pro"
    ? { status: "unlocked", loadable: true, requires: { purchase: true }, price: null, source: "plan:pro" }
    : { status: "locked-purchase", loadable: false, reason: "Included in Pro.", requires: { purchase: true }, price: { priceCents: 1900, currency: "USD", label: "$19" } },
});
const free = (id: string, name: string, tag: string, on = true) => ({
  id, name, enabled: on, loaded: on, status: on ? "loaded" : "disabled", source: "bundled", origin: "bundled", kind: "app", category: "productivity", version: "2026.11.20",
  description: tag, listing: { tagline: tag, cover: null, icon: null, screenshots: [] }, access: { status: "free", loadable: true, requires: { purchase: false }, price: null },
});
const plugins = [locked("flypic", "FlyPic", "AI images and video from one prompt."), locked("robovoice", "Robovoice", "Voice agents that answer your phone."),
  locked("infinitrade", "Infinitrade", "Trade copier and AI analyst."), free("discipline", "Discipline", "Daily habits and streaks."), free("notes-lite", "Notes", "Quick notes for your agents.", false)];
const market = plugins.map((p) => ({
  id: p.id, name: p.name, version: "2026.11.20", publisher: { id: "infinibot", name: "InfiniBot", verified: true }, firstParty: true, description: p.description,
  category: "apps", tags: ["ai"], pricing: { model: p.access.requires.purchase ? "paid" : "free", priceCents: p.access.requires.purchase ? 1900 : 0, currency: "USD", purchaseUrl: "https://kinglyvault.com/infinibot/plugins/" + p.id, includedPlans: p.access.requires.purchase ? ["pro"] : [] },
  priceLabel: p.access.requires.purchase ? "$19.00" : "Free", entitled: plan === "pro", sizeBytes: 1200000, minHostVersion: "2026.6.30", homepageUrl: null,
  listing: { cover, icon: null, screenshots: [], tagline: p.description }, installed: null, compatible: true, blocked: null, distribution: "hosted",
}));
const answers: Record<string, unknown> = {
  "plugins.list": { plugins, updates: { checkedAt: null, registryUrl: null, error: null, available: 0 } },
  "plugins.catalog": { v: 1, plugins: plugins.map((p) => ({ id: p.id, badges: [], recommended: null, adds: { pages: [], agents: [], tools: 0, panels: 0 }, access: p.access })), recommended: [], profile: { source: "none", useCases: [] }, kinglyVault: { webUrl: "https://kinglyvault.com" } },
  "plugins.entitlements.status": { linked: false, state: "none", account: null, items: [], expiresAt: null, graceEndsAt: null, verifiedAt: null, lastRefreshAt: null, lastError: null, canRefresh: false, ownerGrant: null, kinglyVault: { webUrl: "https://kinglyvault.com" } },
  "plugins.account.status": { entitlements: { plan, plugins: plan === "pro" ? "all" : [] }, state: plan === "free" ? "none" : "valid", graceEndsAt: null, signedIn: plan !== "free" },
  "plugins.marketplace.list": { plugins: market, registryUrl: "https://reg.example", fetchedAt: new Date().toISOString(), error: null },
  "plugins.marketplace.get": { plugin: { ...market[0], description: "## FlyPic\nMake images and video.", permissions: { network: ["flypic.ai"], secrets: [], fs: [], exec: false, phi: false }, versions: [] } },
  "onboarding.profile.get": { profile: null },
  "plugins.get": { plugin: plugins[0], pluginApiVersion: "1", contributions: [], permissions: [], importers: [], config: { hasSchema: false, secretKeys: [] }, appearance: null, versions: { current: "2026.11.20", source: "bundled", updateAvailable: null, updateCheck: "ok", rollbackAvailable: false }, data: { dir: "~/.infinibot/plugin-data/flypic", exists: false, bytes: 0, files: 0 }, restartNotes: { enable: "", config: "", uninstall: "", live: "" } },
};
const calls: string[] = [];
const client = {
  connected: true,
  supports: (m: string) => !/^kvconnect\.|^plugins\.kv\./.test(m),
  subscribe: () => () => {},
  request: async (m: string) => {
    calls.push(m);
    if (m in answers) return answers[m];
    throw new Error("unknown method " + m);
  },
};
(document.getElementById("app") as unknown as { client: unknown }).client = client;
(window as unknown as { __calls: string[] }).__calls = calls;
const root = document.getElementById("root")!;
const dbg = document.getElementById("dbg")!;
async function main() {
  if (view === "plugins" || view === "purchases" || view === "market" || view === "detail" || view === "store-detail") {
    if (view === "purchases") history.replaceState(null, "", location.pathname + location.search + "&store=purchases");
    if (view === "market" || view === "store-detail") history.replaceState(null, "", location.pathname + location.search + "&store=marketplace");
    await import("../src/ui/views/plugins/index.ts");
    render(html`<plugins-view></plugins-view>`, root);
    const el = root.querySelector("plugins-view") as unknown as { updateComplete: Promise<unknown>; select?: (id: string) => Promise<void> } & HTMLElement;
    await new Promise((r) => setTimeout(r, 900));
    if (view === "detail") await (el as unknown as { select: (id: string) => Promise<void> }).select("flypic");
    if (view === "store-detail") (el as unknown as { pk: { openDetail: (id: string) => void } }).pk.openDetail("flypic");
  } else if (view === "onboarding-recommend" || view === "onboarding-plan") {
    await import("../src/ui/views/onboarding-flow.ts");
    render(html`<ib-onboarding-flow .client=${client}></ib-onboarding-flow>`, root);
    const el = root.querySelector("ib-onboarding-flow") as unknown as { step: string; requestUpdate: () => void; go?: (s: string) => void };
    await new Promise((r) => setTimeout(r, 500));
    (el as unknown as { go: (s: string) => void }).go(view === "onboarding-plan" ? "planpick" : "recommend");
  } else if (view === "setup-plan") {
    await import("../src/ui/components/plan-card.ts");
    render(html`<div style="padding:32px;max-width:820px"><h2 style="margin:0 0 6px">Setup › Your plan</h2><p style="color:#a8a29e;margin:0 0 16px">What your plan unlocks on this InfiniBot.</p><ib-plan-card from="setup-plan"></ib-plan-card></div>`, root);
  } else if (view === "cloud-onboarding") {
    const { renderSaasOnboarding } = await import("../src/ui/views/saas-onboarding.ts");
    const status = { saasMode: true, required: true, providers: [{ id: "anthropic", label: "Anthropic", configured: true, kind: "chat" }], cliBrain: true, assistant: { name: "Nova", avatar: null }, stepData: { progress: { at: q.get("at") ?? "plan" } } };
    const draw = () => render(renderSaasOnboarding({ client: client as never, status: status as never, email: "member@example.com", requestUpdate: draw, onDone: () => {} }), root);
    draw();
  }
  await new Promise((r) => setTimeout(r, 1500));
  const all = document.body.innerText + " " + [...document.querySelectorAll("*")].map((e) => (e.shadowRoot ? e.shadowRoot.textContent : "")).join(" ");
  const linkish = /Connect your account|Link your|KinglyVault|Kingly Vault|Get your plugin files|Sign in to your InfiniBot account/i.test(all);
  dbg.textContent = `view=${view} plan=${plan} linkingUI=${linkish ? "FOUND" : "none"} kvRpc=${calls.filter((c) => /kv/i.test(c)).length}`;
  (window as unknown as { __ready: boolean }).__ready = true;
}
main().catch((e) => { dbg.textContent = "ERR " + e; (window as unknown as { __ready: boolean }).__ready = true; });
