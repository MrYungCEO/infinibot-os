/**
 * Keeps the self-knowledge honest:
 *   - coverage: a sidebar page, sub-tab, Setup section, plugin, plugin page or
 *     settings panel can't ship without a knowledge entry;
 *   - every route/breadcrumb resolves to a real control-UI route;
 *   - curated entries still match the UI source (labels, anchors, targets);
 *   - the committed snapshot is up to date with the code.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import * as nav from "../../ui/src/ui/navigation.js";
import { FIRST_PARTY_PAGES } from "../../ui/src/ui/plugin-host.js";
import { DETAIL_SECTIONS } from "../../ui/src/ui/views/plugins/model.js";
import { CURATED } from "./curated.js";
import { CORE_KNOWLEDGE } from "./generated/core-knowledge.generated.js";
import { composeKnowledgeBase } from "./runtime.js";
import { isTargetId } from "./targets.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const kb = composeKnowledgeBase({ plugins: null });
const ids = new Set(kb.byId.keys());
const manifests = fs
  .readdirSync(path.join(ROOT, "extensions"))
  .map((d) => path.join(ROOT, "extensions", d, "infinibot.plugin.json"))
  .filter((f) => fs.existsSync(f))
  .map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
const ownedTabs = new Set<string>(
  manifests.flatMap((m) => (m.contributes?.pages ?? []).map((p: { tab: string }) => p.tab)),
);
const gated = new Set(Object.values(FIRST_PARTY_PAGES) as string[]);

describe("knowledge coverage", () => {
  it("snapshot is up to date with the code (run scripts/gen-infinibot-knowledge.ts)", () => {
    const out = execFileSync(
      process.execPath,
      ["--import", "tsx", "scripts/gen-infinibot-knowledge.ts", "--check"],
      {
        cwd: ROOT,
        encoding: "utf8",
        // test/setup.ts points the bundled plugins at an empty dir; the snapshot is built from the
        // real extensions/ tree, so the generator must see that one.
        env: (() => {
          const e = { ...process.env, INFINIBOT_SKIP_CHANNELS: "1" };
          delete e.INFINIBOT_BUNDLED_PLUGINS_DIR;
          return e;
        })(),
      },
    );
    expect(out).toMatch(/up to date/);
  }, 120_000);

  it("every sidebar page has an entry", () => {
    for (const g of nav.TAB_GROUPS) {
      for (const tab of g.tabs) {
        if (gated.has(tab)) continue;
        expect(ids.has(`page:${tab}`), `page:${tab}`).toBe(true);
      }
    }
  });

  it("every host sub-tab and retired route has an entry", () => {
    for (const [host, views] of Object.entries(nav.HOST_SUBVIEWS)) {
      views!.forEach((v, i) => {
        const retired = v.routes ?? (v.tab === host ? [] : [v.tab]);
        // A plugin-gated host (products, ...) only exists where its plugin ships in this build.
        if (gated.has(host) && !ids.has(`page:${host}`) && !ownedTabs.has(host)) return;
        if (i === 0 && !v.hidden) {
          // Default view = the host page (plugin-gated hosts come from manifests).
          expect(ids.has(`page:${host}`), `page:${host}`).toBe(true);
          return;
        }
        const e = kb.byId.get(`page:${host}/${v.id}`);
        expect(e, `page:${host}/${v.id}`).toBeTruthy();
        // A retired route may also be a plugin page of its own (products → Portfolio).
        for (const r of retired) expect(kb.byId.get(`page:${r}`), `alias page:${r}`).toBeTruthy();
        expect(e!.targets).toEqual(expect.arrayContaining(retired.map((r) => `page:${r}`)));
      });
    }
  });

  it("every Setup section has an entry", () => {
    const src = fs.readFileSync(path.join(ROOT, "ui/src/ui/views/setup.ts"), "utf8");
    const sections = [...src.matchAll(/handleSectionChange\((?:'|")([a-z-]+)(?:'|")\)/g)].map(
      (m) => m[1],
    );
    expect(sections.length).toBeGreaterThan(5);
    for (const s of new Set(sections))
      expect(ids.has(`section:setup/${s}`), `section:setup/${s}`).toBe(true);
  });

  it("every plugin, plugin page, settings panel, tool and setup check has an entry", () => {
    for (const m of manifests) {
      expect(ids.has(`plugin:${m.id}`), `plugin:${m.id}`).toBe(true);
      for (const p of m.contributes?.pages ?? [])
        expect(ids.has(`page:${p.tab}`), `page:${p.tab} (${m.id})`).toBe(true);
      for (const s of m.contributes?.settings ?? [])
        expect(ids.has(`plugin:${m.id}/settings/${s.id}`)).toBe(true);
      for (const t of m.contributes?.tools ?? [])
        expect(ids.has(`tool:${typeof t === "string" ? t : t.name}`)).toBe(true);
      for (const c of m.contributes?.setupChecks ?? [])
        expect(ids.has(`check:${c.id}`), c.id).toBe(true);
    }
  });

  it("every plugin-gated tab is owned by a plugin page", () => {
    // Gated tabs of plugins that are not part of this build have no manifest here to own them.
    for (const tab of gated)
      if (ownedTabs.has(tab)) expect(ids.has(`page:${tab}`), `page:${tab}`).toBe(true);
  });

  it("ids are unique, well-formed target ids", () => {
    const seen = new Set<string>();
    for (const e of CORE_KNOWLEDGE.entries) {
      expect(seen.has(e.id), `duplicate ${e.id}`).toBe(false);
      seen.add(e.id);
      expect(isTargetId(e.id) || e.id.startsWith("doc:"), e.id).toBe(true);
      expect(e.targets[0]).toBe(e.id);
    }
  });
});

describe("breadcrumbs resolve to real routes", () => {
  const pluginIds = new Set(manifests.map((m) => m.id));
  const detail = new Set(DETAIL_SECTIONS.map((s) => s.id));
  const sidebarRoots = new Set([
    ...nav.TAB_GROUPS.map((g) => g.label),
    ...CORE_KNOWLEDGE.pluginSections.map((s) => s.title),
    ...Object.values(nav.HIDDEN_TABS),
  ]);

  it("every route resolves (path → tab; ?view → sub-tab; &plugin → installed; &ptab → detail tab)", () => {
    let n = 0;
    for (const e of kb.entries) {
      if (!e.route) continue;
      n++;
      const url = new URL(e.route, "http://x");
      const match = nav.matchRoute(url.pathname);
      expect(match?.tab ?? nav.tabFromPath(url.pathname), `${e.id} ${e.route}`).toBeTruthy();
      const tab = (match?.tab ?? nav.tabFromPath(url.pathname)) as nav.Tab;
      const view = url.searchParams.get("view");
      if (view)
        expect(
          nav.subViewsForHost(tab).some((v) => v.id === view),
          `${e.id} view=${view}`,
        ).toBe(true);
      const plugin = url.searchParams.get("plugin");
      if (plugin) expect(pluginIds.has(plugin), `${e.id} plugin=${plugin}`).toBe(true);
      const ptab = url.searchParams.get("ptab");
      if (ptab) expect(detail.has(ptab as never), `${e.id} ptab=${ptab}`).toBe(true);
    }
    expect(n).toBeGreaterThan(300);
  });

  it("every switch_tab target is a real tab", () => {
    for (const e of kb.entries)
      if (e.tab) expect(e.tab in nav.TAB_PATHS, `${e.id} tab=${e.tab}`).toBe(true);
  });

  it("page breadcrumbs start at a real sidebar group/section and use the sidebar label", () => {
    for (const e of kb.entries.filter((x) => x.kind === "page" || x.kind === "subview")) {
      if (nav.HIDDEN_TABS[e.tab as nav.Tab]) continue;
      expect(sidebarRoots.has(e.breadcrumb[0]), `${e.id}: ${e.breadcrumb.join(" › ")}`).toBe(true);
    }
    for (const g of nav.TAB_GROUPS) {
      for (const tab of g.tabs) {
        if (gated.has(tab)) continue;
        expect(kb.byId.get(`page:${tab}`)!.breadcrumb).toEqual([g.label, nav.navLabelForTab(tab)]);
      }
    }
  });

  it("plugin breadcrumbs match the sidebar's Plugins page and the detail tab labels", () => {
    // Plugins is its own sidebar page (Home › Plugins), not a Setup sub-tab.
    const group = nav.TAB_GROUPS.find((g) => (g.tabs as readonly string[]).includes("plugins"));
    expect(group, "plugins tab in a sidebar group").toBeTruthy();
    expect(nav.subViewsForHost("setup").some((v) => v.id === "plugins")).toBe(false);
    const root = [group!.label, nav.navLabelForTab("plugins")];
    expect(kb.byId.get("page:plugins")!.breadcrumb).toEqual(root);
    for (const e of kb.entries.filter((x) => x.kind === "plugin" || x.kind === "plugin-detail")) {
      expect(e.breadcrumb.slice(0, 2)).toEqual(root);
      expect(new URL(e.route!, "http://x").pathname).toBe(nav.TAB_PATHS.plugins);
      if (e.kind === "plugin-detail") {
        const ptab = new URL(e.route!, "http://x").searchParams.get("ptab");
        expect(e.breadcrumb.at(-1)).toBe(DETAIL_SECTIONS.find((s) => s.id === ptab)!.label);
      }
    }
  });
});

describe("curated knowledge stays true to the UI", () => {
  it("anchors exist, targets exist, quoted labels exist in source", () => {
    for (const c of CURATED) {
      // Curated entries of a plugin that is not part of this build (no manifest, no UI source).
      const owner = c.requiresPlugin ?? c.pluginId;
      if (owner && !manifests.some((m) => m.id === owner)) continue;
      expect(ids.has(c.at), `${c.id} anchor ${c.at}`).toBe(true);
      for (const t of c.targets ?? []) expect(ids.has(t), `${c.id} target ${t}`).toBe(true);
      for (const v of c.verify ?? []) {
        const src = fs.readFileSync(path.join(ROOT, v.file), "utf8");
        for (const label of v.contains)
          expect(src.includes(label), `${c.id}: "${label}" in ${v.file}`).toBe(true);
      }
    }
  });
});
