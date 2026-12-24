/**
 * AI-first coverage: for every page / tab / settings section / setting of
 * core InfiniBot and every plugin — is it registered, can an agent navigate
 * there, can an agent change it? Plus a required inventory for the areas the
 * owner named (Infinitrade, Community Manager, Channels, Agents, Backup &
 * Transfer, Settings, Plugins/Marketplace, Schedules, Studio) so a missing
 * registration shows up as a gap instead of silently not being counted.
 *
 * Pure; the gateway (`ui.coverage`) and scripts/ui-targets/ai-first-coverage.ts use it.
 */

import type { UiTarget } from "../ui-targets/types.js";
import type { UiActionSpec } from "./types.js";

export type CoverageRow = {
  area: string;
  id: string;
  title: string;
  kind: string;
  registered: boolean;
  navigable: boolean;
  /** true / false, or "read-only" for places with nothing to set. */
  settable: boolean | "read-only";
  actions: string[];
  required: boolean;
};

export type CoverageReport = {
  areas: Array<{
    area: string;
    total: number;
    registered: number;
    navigable: number;
    settable: number;
    readOnly: number;
    gaps: string[];
  }>;
  totals: {
    rows: number;
    registered: number;
    navigable: number;
    settable: number;
    readOnly: number;
    actions: number;
  };
  rows: CoverageRow[];
};

/** Places with no setting on them (reading / browsing only). */
const READ_ONLY =
  /(^page:(logs|docs|learn|activity|sessions|reviews|reports|dashboard|mesh|instances|nodes|mobile|apikeys\/usage|channels\/inbox)\b)|(^section:setup\/(overview|docker|install)$)|(\/section\/(overview|contributions|health|data)$)|(infinitrade\/(knowledge|calendar|scanner|live|journal|toolkit|research)$)|(copier\/(feed|trades|review|audit|test)$)|(alerts\/(log|audit)$)|(\/topbar\/)/;

/**
 * Required inventory: ids that MUST be registered (area → ids). Places
 * that are not derivable from routes are listed here.
 */
export const REQUIRED_INVENTORY: Record<string, string[]> = {
  "Community Manager": ["page:community", "plugin:community-manager/section/settings"],
  Channels: [
    "page:channels",
    "page:channels/inbox",
    "control:channels/telegram",
    "control:channels/discord",
  ],
  Agents: ["page:agents", "page:agents/edit"],
  "Backup & Transfer": ["page:backup-transfer", "section:transfer/move"],
  Settings: [
    "page:setup",
    "page:setup/config",
    "page:apikeys",
    "page:appearance",
    "page:access",
    "section:setup/remote",
  ],
  "Plugins/Marketplace": ["page:plugins"],
  Schedules: ["page:schedule", "page:schedule/cron", "page:schedule/recurring"],
  Studio: ["page:content-pages", "page:content-intel", "page:product-studio"],
};

export function areaOf(
  t: Pick<UiTarget, "id" | "pluginId" | "route" | "availability">,
): string | null {
  const id = t.id;
  const plugin = t.pluginId ?? t.availability?.plugin;
  if (plugin === "infinitrade" || id.includes("infinitrade")) return "Infinitrade";
  if (plugin === "community-manager" || id === "page:community") return "Community Manager";
  if (
    plugin === "content-studio" ||
    plugin === "monsoon-studio" ||
    /^page:(content-|product-studio)/.test(id)
  )
    return "Studio";
  if (/^(page|control|section):channels\b/.test(id)) return "Channels";
  if (/^(page|section):agents\b/.test(id)) return "Agents";
  if (/^(page:backup-transfer|section:transfer)/.test(id)) return "Backup & Transfer";
  if (/^(page|section):schedule\b/.test(id)) return "Schedules";
  if (id === "page:plugins" || /^plugin:[^/]+(\/section\/[a-z]+)?$/.test(id))
    return "Plugins/Marketplace";
  if (
    /^(page:(setup|apikeys|appearance|access|profiles|mcp|skills|mobile|voice|users)|section:setup\/)/.test(
      id,
    )
  )
    return "Settings";
  if (plugin) return `Plugin: ${plugin}`;
  return "Core (other)";
}

function navigable(t: UiTarget): boolean {
  return Boolean(t.route || t.reveal?.length || t.selectors?.length);
}

export function computeCoverage(
  targets: UiTarget[],
  actions: UiActionSpec[],
  opts: { plugin?: string; includeOther?: boolean } = {},
): CoverageReport {
  const byId = new Map(targets.map((t) => [t.id, t]));
  // `plugin:{id}/section/settings` → /^plugin:[^/?]+\/section\/settings$/
  const toRe = (pattern: string) =>
    new RegExp(
      `^${pattern
        .split("?")[0]!
        .replace(/[.*+^$()|[\]\\]/g, "\\$&")
        .replace(/\\?\{[a-zA-Z]\w*\\?\}/g, "[^/?]+")}$`,
    );
  const matchers = actions
    .filter((a) => !a.read)
    .map((a) => ({
      id: a.id,
      res: [a.target, ...(a.covers ?? [])].filter((x): x is string => Boolean(x)).map(toRe),
    }));
  const actionsFor = (id: string): string[] =>
    matchers.filter((m) => m.res.some((re) => re.test(id))).map((m) => m.id);
  const rows: CoverageRow[] = [];
  const seen = new Set<string>();
  const add = (t: UiTarget | undefined, id: string, area: string, required: boolean) => {
    if (seen.has(id)) return;
    seen.add(id);
    if (!t) {
      rows.push({
        area,
        id,
        title: id,
        kind: "?",
        registered: false,
        navigable: false,
        settable: false,
        actions: [],
        required,
      });
      return;
    }
    // Settable through this place or a control / section under it.
    const own = actionsFor(id);
    const child = targets.filter((x) => x.parent === id).flatMap((x) => actionsFor(x.id));
    const acts = [...new Set([...own, ...child])];
    const ro = READ_ONLY.test(id);
    rows.push({
      area,
      id,
      title: t.title,
      kind: t.kind,
      registered: true,
      navigable: navigable(t),
      settable: acts.length ? true : ro ? "read-only" : false,
      actions: acts,
      required,
    });
  };
  for (const [area, ids] of Object.entries(REQUIRED_INVENTORY))
    for (const id of ids) add(byId.get(id), id, area, true);
  for (const t of targets) {
    if (t.source === "learn" || t.kind === "nav" || t.kind === "setup-check") continue;
    if (
      !["page", "section", "plugin", "modal"].includes(t.kind) &&
      !(t.kind === "control" && t.source === "plugin-manifest")
    )
      continue;
    if (
      /\/section\/(appearance|versions|uninstall|permissions|contributions|health|data)$/.test(t.id)
    )
      continue;
    const area = areaOf(t);
    if (!area) continue;
    if (!opts.includeOther && (area === "Core (other)" || area.startsWith("Plugin: "))) continue;
    if (opts.plugin && (t.pluginId ?? t.availability?.plugin) !== opts.plugin) continue;
    add(t, t.id, area, false);
  }
  const areas = new Map<string, CoverageReport["areas"][number]>();
  for (const r of rows) {
    const a = areas.get(r.area) ?? {
      area: r.area,
      total: 0,
      registered: 0,
      navigable: 0,
      settable: 0,
      readOnly: 0,
      gaps: [],
    };
    a.total++;
    if (r.registered) a.registered++;
    if (r.navigable) a.navigable++;
    if (r.settable === true) a.settable++;
    if (r.settable === "read-only") a.readOnly++;
    if (!r.registered) a.gaps.push(`${r.id}: not registered`);
    else if (!r.navigable) a.gaps.push(`${r.id}: not navigable`);
    else if (r.settable === false) a.gaps.push(`${r.id}: nothing settable by agents`);
    areas.set(r.area, a);
  }
  const list = [...areas.values()];
  return {
    areas: list,
    totals: {
      rows: rows.length,
      registered: rows.filter((r) => r.registered).length,
      navigable: rows.filter((r) => r.navigable).length,
      settable: rows.filter((r) => r.settable === true).length,
      readOnly: rows.filter((r) => r.settable === "read-only").length,
      actions: actions.length,
    },
    rows,
  };
}

/** Markdown table for docs/reference/ai-first-coverage.md. */
export function renderCoverageMarkdown(rep: CoverageReport): string {
  const L: string[] = [
    "# AI-first coverage (generated)",
    "",
    "> `node --import tsx scripts/ui-targets/ai-first-coverage.ts` — every page / tab / setting of the areas below: registered in the UI target registry? navigable by agents (`ui_navigate`)? settable by agents (`ui_do` action whose result shows there)? Read-only places have nothing to set.",
    "",
    `Rows ${rep.totals.rows} · registered ${rep.totals.registered} · navigable ${rep.totals.navigable} · settable ${rep.totals.settable} · read-only ${rep.totals.readOnly} · actions ${rep.totals.actions}`,
    "",
    "| Area | Places | Registered | Navigable | Settable | Read-only | Gaps |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const a of rep.areas)
    L.push(
      `| ${a.area} | ${a.total} | ${a.registered} | ${a.navigable} | ${a.settable} | ${a.readOnly} | ${a.gaps.length} |`,
    );
  for (const a of rep.areas) {
    L.push(
      "",
      `## ${a.area}`,
      "",
      "| Place | Id | Registered | Navigable | Settable | Actions |",
      "| --- | --- | :-: | :-: | :-: | --- |",
    );
    for (const r of rep.rows.filter((x) => x.area === a.area))
      L.push(
        `| ${r.title.replace(/\|/g, "\\|")} | \`${r.id}\` | ${r.registered ? "✓" : "✗"} | ${r.navigable ? "✓" : "✗"} | ${r.settable === true ? "✓" : r.settable === "read-only" ? "—" : "✗"} | ${r.actions.map((x) => `\`${x}\``).join(" ")} |`,
      );
    if (a.gaps.length) L.push("", "Gaps:", ...a.gaps.map((g) => `- ${g}`));
  }
  return `${L.join("\n")}\n`;
}
