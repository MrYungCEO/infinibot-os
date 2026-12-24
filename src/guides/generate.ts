/**
 * Generated guides — so EVERY plugin with a setup surface has a walkthrough
 * even before someone writes one by hand:
 *
 *   plugin:<id>/setup      v2 plugins: card → On/off → Settings → main page
 *                          (+ its setup checks); v1 plugins with a config
 *                          schema: plugin detail → settings
 *   channel:<id>           channel plugins: Channels → the channel's card
 *   learn:<track>/<tour>   every Learn walkthrough (core + plugin), steps =
 *                          the walkthrough's anchored steps and copy
 *
 * Pure: inputs are plain data (static manifests in tests / the dump, the live
 * plugin registry at runtime).
 */

import type { GuideDef, GuideStep } from "./types.js";

export type PluginGuideInput = {
  id: string;
  name?: string;
  description?: string;
  tagline?: string;
  manifestVersion?: number;
  /** v2 contributes (pages, settings, setupChecks, learn…). */
  contributes?: Record<string, unknown>;
  channels?: string[];
  providers?: string[];
  /** Has a non-empty config schema (settings the user can set). */
  hasConfig?: boolean;
  /** Setting field names → description (shown in the settings step). */
  settingsFields?: Array<{ key: string; label?: string; description?: string; secret?: boolean }>;
};

export type LearnTrackGuideInput = {
  id: string;
  title: string;
  summary?: string;
  pluginId?: string;
  walkthroughs: Array<{
    id: string;
    title: string;
    steps: Array<{
      id: string;
      title: string;
      body: string;
      route?: string;
      target?: string | string[];
    }>;
  }>;
};

export type TargetLite = {
  id: string;
  kind: string;
  pluginId?: string;
  source?: string;
  route?: string;
};

/** Plugins with a surface a person sets up (coverage rule). */
export function pluginNeedsGuide(p: PluginGuideInput): boolean {
  if ((p.channels?.length ?? 0) > 0) return true;
  if ((p.providers?.length ?? 0) > 0) return true;
  if (p.hasConfig) return true;
  const c = p.contributes ?? {};
  if (p.manifestVersion === 2) {
    return Boolean(
      (Array.isArray(c.pages) && c.pages.length) ||
      c.settings ||
      (Array.isArray(c.setupChecks) && c.setupChecks.length) ||
      c.learn,
    );
  }
  return false;
}

function plain(md: string, max = 420): string {
  const t = md.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function settingsText(p: PluginGuideInput): string {
  const f = (p.settingsFields ?? []).slice(0, 6);
  if (!f.length)
    return `Settings for ${p.name ?? p.id}. Fill in what you use; each field explains itself.`;
  const lines = f.map(
    (x) =>
      `**${x.label ?? x.key}**${x.secret ? " (secret — stored encrypted)" : ""}${x.description ? `: ${plain(x.description, 120)}` : ""}`,
  );
  return `Settings for ${p.name ?? p.id}:\n${lines.map((l) => `• ${l}`).join("\n")}`;
}

/** v2 plugin: card → On/off → Settings → main page (+ setup checks). */
export function generatePluginSetupGuide(
  p: PluginGuideInput,
  targets: ReadonlyArray<TargetLite>,
): GuideDef | null {
  const name = p.name ?? p.id;
  const ids = new Set(targets.map((t) => t.id));
  const steps: GuideStep[] = [];
  if (p.manifestVersion === 2) {
    if (ids.has(`plugin:${p.id}`))
      steps.push({
        id: "card",
        title: name,
        target: `plugin:${p.id}`,
        text: `${name}${p.tagline || p.description ? ` — ${plain(p.tagline || p.description || "", 200)}` : ""}.`,
      });
    if (ids.has(`plugin:${p.id}/enable`))
      steps.push({
        id: "enable",
        title: `Turn ${name} on`,
        target: `plugin:${p.id}/enable`,
        text: `Switch ${name} **On**. It loads in a few seconds.`,
        check: { kind: "state", probe: { kind: "plugin-enabled", plugin: p.id } },
      });
    const permissions = (p.contributes as { permissions?: unknown } | undefined)?.permissions;
    if (permissions && ids.has(`plugin:${p.id}/section/permissions`))
      steps.push({
        id: "permissions",
        title: "Permissions",
        target: `plugin:${p.id}/section/permissions`,
        text: `What ${name} may do. Sensitive permissions stay off until you switch them on.`,
        optional: true,
      });
    if ((p.contributes?.settings || p.hasConfig) && ids.has(`plugin:${p.id}/section/settings`))
      steps.push({
        id: "settings",
        title: "Settings",
        target: `plugin:${p.id}/section/settings`,
        text: settingsText(p),
        optional: true,
      });
    for (const t of targets
      .filter((t) => t.kind === "setup-check" && t.pluginId === p.id)
      .slice(0, 3))
      steps.push({
        id: `check-${t.id.split(":").pop()}`,
        title: "Finish setup",
        target: t.id,
        text: `${name} needs this before it's ready.`,
      });
    const page = targets.find(
      (t) => t.kind === "page" && t.pluginId === p.id && t.source === "plugin-manifest",
    );
    if (page)
      steps.push({
        id: "open",
        title: `Open ${name}`,
        target: page.id,
        text: `This is ${name}'s main page.`,
        ...(page.route ? { check: { kind: "route" as const, route: page.route } } : {}),
      });
  } else {
    steps.push({
      id: "detail",
      title: name,
      route: `/plugins?plugin=${encodeURIComponent(p.id)}`,
      selector: `[data-plugin-detail="${p.id}"]`,
      text: `${name}${p.description ? ` — ${plain(p.description, 200)}` : ""}.`,
    });
    if (p.hasConfig)
      steps.push({
        id: "settings",
        title: "Settings",
        route: `/plugins?plugin=${encodeURIComponent(p.id)}&ptab=settings`,
        selector: `[data-plugin-detail="${p.id}"] section[data-section="settings"]`,
        text: settingsText(p),
        optional: true,
      });
  }
  if (!steps.length) return null;
  return {
    id: `plugin:${p.id}/setup`,
    title: `Set up ${name}`,
    summary: `Turn on ${name}, review its settings and open it.`,
    pluginId: p.id,
    keywords: [
      name,
      `set up ${name}`,
      `enable ${name}`,
      `turn on ${name}`,
      `${name} settings`,
      p.id,
    ],
    ...(p.manifestVersion === 2
      ? {
          prerequisites: [],
          completion: { kind: "plugin-enabled" as const, plugin: p.id },
        }
      : {}),
    steps,
    source: "generated",
    order: 100,
  };
}

/** Channel plugin: Channels → its card (curated channel guides win by id). */
export function generateChannelGuide(
  channel: string,
  name: string,
  targets: ReadonlyArray<TargetLite>,
  pluginId?: string,
): GuideDef {
  const card = `control:channels/${channel}`;
  const hasCard = targets.some((t) => t.id === card);
  return {
    id: `channel:${channel}`,
    title: `Connect ${name}`,
    summary: `Open Channels, find the ${name} card and fill in its connection details.`,
    keywords: [name, `connect ${name}`, `set up ${name}`, `${name} channel`],
    covers: pluginId ? [pluginId] : [],
    steps: [
      {
        id: "channels",
        title: "Channels",
        target: "page:channels",
        text: "Every messaging app your agents can talk through.",
        check: { kind: "route", route: "/channels" },
      },
      hasCard
        ? {
            id: "card",
            title: name,
            target: card,
            text: `The ${name} card: connect, configure and probe it here.`,
            check: { kind: "state", probe: { kind: "channel-configured", channel } },
          }
        : {
            id: "card",
            title: name,
            route: "/channels",
            selector: `.channel-card[data-channel-id="${channel}"]`,
            text: `The ${name} card: connect, configure and probe it here.`,
            check: { kind: "state", probe: { kind: "channel-configured", channel } },
          },
    ],
    completion: { kind: "channel-configured", channel },
    source: "generated",
    order: 110,
  };
}

/** Every Learn walkthrough → a guide (same anchors + copy as Learn). */
export function generateLearnGuides(tracks: ReadonlyArray<LearnTrackGuideInput>): GuideDef[] {
  const out: GuideDef[] = [];
  for (const track of tracks) {
    for (const wt of track.walkthroughs ?? []) {
      let route: string | undefined;
      const steps: GuideStep[] = [];
      for (const s of wt.steps ?? []) {
        if (s.route) route = s.route;
        const list = (Array.isArray(s.target) ? s.target : s.target ? [s.target] : []).filter(
          (x): x is string => typeof x === "string" && x.length > 0,
        );
        const learn = list.find((x) => x.startsWith("learn:"));
        const sel = list.find((x) => !x.startsWith("learn:"));
        const step: GuideStep = {
          id: s.id,
          title: s.title,
          text: plain(s.body, 520),
          ...(learn ? { target: learn } : route ? { route } : {}),
          ...(sel ? { selector: sel } : {}),
        };
        if (!step.target && !step.route && !step.selector) continue;
        if (!step.target && !step.route && route) step.route = route;
        steps.push(step);
      }
      if (!steps.length) continue;
      out.push({
        id: `learn:${track.id}/${wt.id}`,
        title: `${track.title}: ${wt.title}`,
        summary: track.summary ? plain(track.summary, 220) : `${wt.title} — a guided tour.`,
        ...(track.pluginId ? { pluginId: track.pluginId } : {}),
        keywords: [track.title, wt.title, `${wt.title} tour`],
        steps,
        source: "learn",
        order: 200,
      });
    }
  }
  return out;
}
