/**
 * App Builder Library: styles, components, motion and photos for the app that
 * is open in Workspace. Reads the UI Forge Library API (src/workspace/library/
 * service.ts) and writes only into the app's own folder.
 *
 *   workspace.library.status       { directoryId? }         service up? what is in this app?
 *   workspace.library.start                                 start the library service
 *   workspace.library.packs                                 style packs with colours
 *   workspace.library.components   { q?, category?, ... }   search
 *   workspace.library.component    { id }                   one component
 *   workspace.library.presets                               entrance + hover catalogue
 *   workspace.library.preview      { kind, id? }            compiled live preview (component | motion)
 *   workspace.library.media.*                               photo search, scan, use, generate
 *   workspace.library.insert / update / remove / move / theme / motion / undo / rebuild
 */
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "../../config/paths.js";
import { getDirectoryStore } from "../../directories/store.js";
import { getWorkspaceDevServerManager } from "../../workspace/dev-server-manager.js";
import { applyChange, neutralMode, rebuild, undoLast } from "../../workspace/library/apply.js";
import { buildLivePage } from "../../workspace/library/builder.js";
import { COMPONENT_ID_RE, isUsable, sectionSource } from "../../workspace/library/components.js";
import { imageEdits, scanImages } from "../../workspace/library/images.js";
import {
  getGenerateJob,
  importMedia,
  keyStatus,
  licenceName,
  MEDIA_ROLES,
  searchMedia,
  startGenerate,
  type MediaItem,
  type MediaRole,
} from "../../workspace/library/media.js";
import {
  MOTION_ENTRY,
  ENTRANCE_TEXT,
  presetName,
  PREVIEW_ENTRY,
} from "../../workspace/library/pages-source.js";
import {
  brandColours,
  findPack,
  fitBrand,
  listPacks,
  rankPacks,
} from "../../workspace/library/packs.js";
import {
  newId,
  projectCss,
  readHistory,
  readManifest,
  resolveLibraryProject,
  type LibraryProject,
  type SourceEdit,
} from "../../workspace/library/project.js";
import { IMAGE_SECTION } from "../../workspace/library/runtime-source.js";
import {
  libraryGet,
  libraryInstalled,
  libraryOnline,
  LibraryOfflineError,
  startLibrary,
} from "../../workspace/library/service.js";
import type {
  LibraryAnchor,
  LibraryCredit,
  LibraryManifest,
} from "../../workspace/library/types.js";
import { isLocalPeer } from "./federation-files.js";
import type { GatewayRequestHandler, GatewayRequestHandlers } from "./types.js";

export const WORKSPACE_LIBRARY_READ_METHODS = [
  "workspace.library.status",
  "workspace.library.packs",
  "workspace.library.brand",
  "workspace.library.components",
  "workspace.library.presets",
  "workspace.library.media.search",
  "workspace.library.media.images",
  "workspace.library.media.job",
] as const;

export const WORKSPACE_LIBRARY_WRITE_METHODS = [
  "workspace.library.start",
  "workspace.library.preview",
  "workspace.library.insert",
  "workspace.library.move",
  "workspace.library.remove",
  "workspace.library.theme",
  "workspace.library.motion",
  "workspace.library.media.use",
  "workspace.library.media.generate",
  "workspace.library.undo",
  "workspace.library.rebuild",
] as const;

type Params = Record<string, unknown>;
const str = (v: unknown, max = 300): string =>
  typeof v === "string" ? v.trim().slice(0, max) : "";

function projectOf(params: Params) {
  const id = str(params.directoryId);
  if (!id) throw new Error("Open an app first.");
  const entry = getDirectoryStore(resolveStateDir()).get(id);
  if (!entry) throw new Error("This app was not found.");
  if (entry.peerId && !isLocalPeer(entry.peerId))
    throw new Error("This app is on another device. Open App Builder there to use the Library.");
  const root = path.resolve(entry.path);
  if (!fs.existsSync(root)) throw new Error("The app folder does not exist on this machine.");
  const det = getWorkspaceDevServerManager().detect(root, id);
  return resolveLibraryProject(id, det.appPath, det.kind);
}
function writable(params: Params): LibraryProject {
  const check = projectOf(params);
  if (!check.ok) throw new Error(check.reason);
  return check.project;
}

function viewOf(p: LibraryProject, m: LibraryManifest) {
  const history = readHistory(p.directoryId);
  return {
    supported: true,
    kind: p.kind,
    theme: m.theme,
    items: m.items,
    motions: m.motions,
    credits: m.credits.map((c) => ({ ...c, licenceName: licenceName(c.licence) })),
    undo: history[history.length - 1]?.label ?? null,
  };
}

const pageParam = (v: unknown) => {
  const p = str(v, 200).split(/[?#]/)[0] || "/";
  return (
    (p.startsWith("/") ? p : `/${p}`).replace(/index\.html?$/i, "").replace(/(.)\/+$/, "$1") || "/"
  );
};
function anchorParam(v: unknown): LibraryAnchor {
  const a = (v ?? {}) as Params;
  const selector = str(a.selector, 600);
  if ((a.mode === "before" || a.mode === "after") && selector) return { mode: a.mode, selector };
  return { mode: a.mode === "start" ? "start" : "end" };
}
const roleParam = (v: unknown): MediaRole =>
  MEDIA_ROLES.includes(v as MediaRole) ? (v as MediaRole) : "card";
const mediaView = (i: MediaItem) => ({ ...i, licenceName: licenceName(i.licence) });

async function presetIds(): Promise<{ entrance: Set<string>; hover: Set<string> }> {
  const res = await libraryGet<{
    entrance: { presets: Array<{ id: string }> };
    hover: { presets: Array<{ id: string }> } | null;
  }>("/v1/presets");
  return {
    entrance: new Set(res.entrance.presets.map((p) => p.id)),
    hover: new Set((res.hover?.presets ?? []).map((p) => p.id)),
  };
}

const safe =
  (fn: (params: Params) => unknown): GatewayRequestHandler =>
  async ({ params, respond }) => {
    try {
      respond(true, await fn(params as Params));
    } catch (err) {
      respond(false, undefined, {
        code: err instanceof LibraryOfflineError ? err.code : "WORKSPACE_LIBRARY_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

export const workspaceLibraryHandlers: GatewayRequestHandlers = {
  "workspace.library.status": safe(async (params) => {
    const online = await libraryOnline();
    const out: Record<string, unknown> = {
      online,
      installed: libraryInstalled(),
      keys: keyStatus(),
      app: null,
    };
    if (str(params.directoryId)) {
      try {
        const check = projectOf(params);
        out.app = check.ok
          ? viewOf(check.project, readManifest(check.project))
          : { supported: false, reason: check.reason };
      } catch (err) {
        out.app = { supported: false, reason: (err as Error).message };
      }
    }
    return out;
  }),

  "workspace.library.start": safe(async () => {
    await startLibrary();
    return { online: true };
  }),

  "workspace.library.packs": safe(async () => ({ packs: await listPacks() })),

  /** "Match my brand": colours from the app (or from a logo, sent as hex values) and the styles that fit them. */
  "workspace.library.brand": safe(async (params) => {
    const given = Array.isArray(params.colours)
      ? params.colours
          .filter((c): c is string => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c))
          .slice(0, 6)
      : [];
    const css = projectCss(writable(params));
    const colours = given.length ? given : brandColours(css);
    return {
      colours,
      from: given.length ? "logo" : "app",
      matches: rankPacks(await listPacks(), colours, neutralMode(css)).slice(0, 6),
    };
  }),

  "workspace.library.components": safe(async (params) => {
    const category = str(params.category, 40).replace(/[^a-z-]/g, "");
    const q = str(params.q, 120) || (category ? category.replace(/-/g, " ") : "website");
    const res = await libraryGet<{
      results: Array<{
        id: string;
        category: string | null;
        quality: number;
        licenseClass: string;
      }>;
    }>(
      "/v1/components",
      { q, k: 48, category: category || undefined, minQuality: str(params.q) ? 0.6 : 0.72 },
      45_000,
    );
    const license = str(params.license, 20);
    const usable = res.results.filter(
      (r) =>
        (!license ||
          r.licenseClass === license ||
          (license === "free" && r.licenseClass !== "restricted")) &&
        isUsable(r.id),
    );
    // With nothing typed, start with InfiniBot's own finished sections, then the rest.
    const own = (r: { id: string }) =>
      !r.id.startsWith("kit/") ? 2 : /hero|pricing/.test(r.id) ? 0 : 1;
    return { q, results: params.q || category ? usable : usable.sort((a, b) => own(a) - own(b)) };
  }),

  "workspace.library.presets": safe(async () => {
    type Preset = { id: string; name: string; desc: string };
    const res = await libraryGet<{
      entrance: { presets: Preset[] };
      hover: { presets: Preset[] } | null;
    }>("/v1/presets");
    const plain = (p: Preset) => ({
      ...p,
      name: presetName(p.name),
      desc: ENTRANCE_TEXT[p.id] ?? p.desc,
    });
    return {
      entrance: { presets: res.entrance.presets.map(plain) },
      hover: res.hover && { presets: res.hover.presets.map(plain) },
    };
  }),

  "workspace.library.preview": safe(async (params) => {
    let theme = { id: "swiss-minimal", mode: "light", brand: null as string | null };
    if (str(params.directoryId)) {
      const check = projectOf(params);
      if (check.ok) {
        const t = readManifest(check.project).theme;
        theme = t
          ? { id: t.id, mode: t.mode, brand: t.brand ?? null }
          : { ...theme, mode: neutralMode(projectCss(check.project)) };
      }
    }
    if (params.kind === "motion") {
      const key = await buildLivePage({ title: "Motion", entry: MOTION_ENTRY, theme });
      return { url: `/api/workspace/library/live/${key}/index.html` };
    }
    const id = str(params.id);
    const s = sectionSource(id);
    const virtual: Record<string, string> = { "section.tsx": s.code };
    const key = await buildLivePage({
      title: s.record.name,
      entry: PREVIEW_ENTRY.replace("__BLEED__", String(s.bleed)),
      virtual,
      theme,
    });
    return { url: `/api/workspace/library/live/${key}/index.html`, name: s.record.name };
  }),

  "workspace.library.insert": safe(async (params) => {
    const p = writable(params);
    const cid = str(params.component);
    if (!COMPONENT_ID_RE.test(cid)) throw new Error("Unknown component");
    const s = sectionSource(cid);
    const id = newId(cid.split("/")[1]!.slice(0, 24));
    const file = `sections/${id}.tsx`;
    const m = await applyChange(p, {
      label: `Added ${s.record.name}`,
      files: { ...s.vendor, [file]: s.code },
      update: (next) =>
        void next.items.push({
          id,
          kind: "component",
          component: cid,
          name: s.record.name,
          library: s.record.library,
          license: s.record.license,
          licenseClass: s.record.license_class,
          sourceUrl: /^https?:/.test(s.record.source_url ?? "") ? s.record.source_url : null,
          category: s.record.category ?? null,
          page: pageParam(params.page),
          anchor: anchorParam(params.anchor),
          file,
          bleed: s.bleed,
        }),
    });
    return {
      id,
      selector: `[data-ib-item="${id}"]`,
      file: `ib-library/src/${file}`,
      app: viewOf(p, m),
    };
  }),

  "workspace.library.move": safe(async (params) => {
    const p = writable(params);
    const id = str(params.id);
    const m = await applyChange(p, {
      label: "Moved a section",
      update: (next) => {
        const item = next.items.find((i) => i.id === id);
        if (!item) throw new Error("This section is not in the app any more.");
        if (params.anchor) {
          item.anchor = anchorParam(params.anchor);
          return;
        }
        // Up / down among the sections that were added to the same page.
        const same = next.items.filter((i) => i.page === item.page);
        const at = same.indexOf(item);
        const other = same[at + (params.direction === "up" ? -1 : 1)];
        if (!other) return;
        const a = next.items.indexOf(item);
        const b = next.items.indexOf(other);
        [next.items[a], next.items[b]] = [other, item];
        [item.anchor, other.anchor] = [other.anchor, item.anchor];
      },
    });
    return { id, selector: `[data-ib-item="${id}"]`, app: viewOf(p, m) };
  }),

  "workspace.library.remove": safe(async (params) => {
    const p = writable(params);
    const id = str(params.id);
    const now = readManifest(p);
    const item = now.items.find((i) => i.id === id);
    const motion = now.motions.find((i) => i.id === id);
    if (!item && !motion) throw new Error("This is not in the app any more.");
    const m = await applyChange(p, {
      label: item ? `Removed ${item.name}` : "Removed motion",
      update: (next) => {
        next.items = next.items.filter((i) => i.id !== id);
        next.motions = next.motions.filter((i) => i.id !== id);
        if (item?.kind === "image")
          next.credits = next.credits.filter((c) => c.file !== item.component);
      },
    });
    return { app: viewOf(p, m) };
  }),

  "workspace.library.theme": safe(async (params) => {
    const p = writable(params);
    const id = str(params.id);
    if (!id) {
      const m = await applyChange(p, {
        label: "Removed the style",
        update: (next) => void (next.theme = null),
      });
      return { app: viewOf(p, m) };
    }
    const pack = await findPack(id);
    const modes = Object.keys(pack.swatches ?? {}) as Array<"light" | "dark">;
    const wanted =
      params.mode === "light" || params.mode === "dark" ? params.mode : pack.defaultMode;
    const mode = wanted && modes.includes(wanted) ? wanted : (modes[0] ?? "light");
    const raw = str(params.brand, 7);
    const brand = /^#[0-9a-f]{6}$/i.test(raw) ? fitBrand(raw, pack.swatches![mode]!.canvas!) : null;
    const m = await applyChange(p, {
      label: `Applied ${pack.name}`,
      update: (next) => void (next.theme = { id, name: pack.name, mode, brand }),
    });
    return { app: viewOf(p, m) };
  }),

  /** Motion on an added section (itemId) or on any element of the page (selector). Empty ids remove it. */
  "workspace.library.motion": safe(async (params) => {
    const p = writable(params);
    const itemId = str(params.itemId);
    const selector = str(params.selector, 600);
    if (!itemId && !selector) throw new Error("Pick a section first.");
    const ids = await presetIds();
    const entrance = str(params.entrance) || null;
    const hoverId = str(params.hover) || null;
    if (entrance && !ids.entrance.has(entrance)) throw new Error("Unknown entrance");
    if (hoverId && !ids.hover.has(hoverId)) throw new Error("Unknown hover effect");
    const hover = hoverId
      ? { id: hoverId, role: str(params.role, 20).replace(/[^a-z]/g, "") || "card" }
      : null;
    const page = pageParam(params.page);
    const m = await applyChange(p, {
      label: entrance || hover ? "Added motion" : "Removed motion",
      update: (next) => {
        const set = (t: { entrance?: string | null; hover?: typeof hover }) => {
          if ("entrance" in params) t.entrance = entrance;
          if ("hover" in params) t.hover = hover;
        };
        if (itemId) {
          const item = next.items.find((i) => i.id === itemId);
          if (!item) throw new Error("This section is not in the app any more.");
          set(item);
          return;
        }
        let t = next.motions.find((x) => x.selector === selector && x.page === page);
        if (!t) next.motions.push((t = { id: newId("motion"), page, selector }));
        set(t);
        next.motions = next.motions.filter((x) => x.entrance || x.hover);
      },
    });
    return { selector: itemId ? `[data-ib-item="${itemId}"]` : selector, app: viewOf(p, m) };
  }),

  "workspace.library.media.search": safe(async (params) => {
    const q = str(params.q, 120);
    if (!q) throw new Error("Type what the photo should show.");
    const count = typeof params.count === "number" ? Math.max(1, Math.min(12, params.count)) : 9;
    const r = await searchMedia(q, roleParam(params.role), count);
    return { q, checked: r.checked, items: r.items.map(mediaView) };
  }),

  "workspace.library.media.images": safe((params) => {
    const images = scanImages(writable(params));
    return {
      images: images.map(({ start: _s, end: _e, ...i }) => i),
      missing: images.filter((i) => i.missing).length,
    };
  }),

  /**
   * Put photos into the app. Each pick goes into an existing <img> (imageId from
   * media.images) or becomes a new section (anchor).
   */
  "workspace.library.media.use": safe(async (params) => {
    const p = writable(params);
    const picks = (Array.isArray(params.picks) ? params.picks : []).slice(0, 40) as Params[];
    if (!picks.length) throw new Error("Pick a photo first.");
    const credits: LibraryCredit[] = [];
    const images: Array<{ id: string; media: string; alt: string }> = [];
    const files: Record<string, string> = {};
    const items: LibraryManifest["items"] = [];
    for (const k of picks) {
      const { file, credit } = await importMedia(p, str(k.ref, 400));
      credits.push(credit);
      const alt = str(k.alt, 160) || credit.title || "";
      if (str(k.imageId)) {
        images.push({ id: str(k.imageId, 400), media: file, alt });
        continue;
      }
      const id = newId("photo");
      const src = `sections/${id}.tsx`;
      files["photo-section.tsx"] = `// @ts-nocheck\n${IMAGE_SECTION.trim()}\n`;
      files[src] =
        `// @ts-nocheck\n// Change the title and text here, then press "Rebuild" in App Builder > Library.\nimport { PhotoSection } from '../photo-section';\n\nexport default function Section() {\n  return <PhotoSection src={BASE + ${JSON.stringify(`media/${file}`)}} alt=${JSON.stringify(alt).replace(/\\"/g, "&quot;")} title=${JSON.stringify(str(k.title, 120)).replace(/\\"/g, "&quot;")} text="" />;\n}\n`;
      items.push({
        id,
        kind: "image",
        component: file,
        name: credit.title?.slice(0, 60) || "Photo",
        page: pageParam(params.page),
        anchor: anchorParam(params.anchor),
        file: src,
        license: licenceName(credit.licence),
        category: "photo",
      });
    }
    const edits: SourceEdit[] = images.length ? imageEdits(p, images) : [];
    const m = await applyChange(p, {
      label: picks.length === 1 ? "Added a photo" : `Added ${picks.length} photos`,
      files,
      edits,
      update: (next) => {
        next.items.push(...items);
        next.credits = [
          ...next.credits.filter((c) => !credits.some((n) => n.file === c.file)),
          ...credits.filter((c, i) => credits.findIndex((n) => n.file === c.file) === i),
        ];
      },
    });
    const first = items[0];
    return {
      selector: first ? `[data-ib-item="${first.id}"]` : `img[src*="${images[0]!.media}"]`,
      files: [...new Set(edits.map((e) => e.file))],
      app: viewOf(p, m),
    };
  }),

  "workspace.library.media.generate": safe((params) => {
    const prompt = str(params.prompt, 400);
    if (prompt.length < 3) throw new Error("Describe the picture first.");
    return startGenerate(prompt, roleParam(params.role));
  }),

  "workspace.library.media.job": safe((params) => {
    const job = getGenerateJob(str(params.id));
    if (!job) throw new Error("This picture job is gone. Start it again.");
    return { ...job, item: job.item ? mediaView(job.item) : null };
  }),

  "workspace.library.undo": safe(async (params) => {
    const p = writable(params);
    const r = await undoLast(p);
    return { label: r.label, skipped: r.skipped, app: viewOf(p, r.manifest) };
  }),

  "workspace.library.rebuild": safe(async (params) => {
    const p = writable(params);
    return { app: viewOf(p, await rebuild(p)) };
  }),
};
