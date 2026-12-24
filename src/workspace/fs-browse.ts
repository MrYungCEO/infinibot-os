/**
 * Workspace file explorer backend: list folders, quick places, the default
 * workspaces root, and "new workspace" creation (mkdir + template + git init +
 * initial commit). Runs on whichever device owns the filesystem — the master
 * handles it directly, a satellite handles it when the master proxies the RPC.
 *
 * Read-only apart from `createWorkspaceFolder`; never returns file contents.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveStateDir } from "../config/paths.js";
import {
  WorkspaceFsError,
  breadcrumbs,
  guardPath,
  hostFlavor,
  isDeniedPath,
  parentOf,
  pathApi,
  slugifyWorkspaceName,
  type Crumb,
  type PathFlavor,
} from "./fs-guard.js";
import { scaffoldWorkspaceTemplate, type WorkspaceTemplateId } from "./templates.js";

const MAX_ENTRIES = 1500;
const MAX_META_READS = 80;
const MAX_PKG_BYTES = 128 * 1024;

export type FsEntry = {
  name: string;
  path: string;
  kind: "dir" | "file";
  hidden: boolean;
  mtime: number | null;
  size: number | null;
  isGit?: boolean;
  framework?: string | null;
  devScript?: string | null;
  symlink?: boolean;
};

export type FsListing = {
  path: string;
  parent: string | null;
  crumbs: Crumb[];
  entries: FsEntry[];
  truncated: boolean;
  isGit: boolean;
  framework: string | null;
  devScript: string | null;
  platform: NodeJS.Platform;
  sep: string;
  home: string;
  workspacesRoot: string;
  hostname: string;
};

export type FsPlace = {
  id: string;
  label: string;
  path: string;
  kind: "home" | "workspaces" | "place" | "drive" | "root";
};

// ── settings ───────────────────────────────────────────────────────────

function settingsFile(): string {
  return path.join(resolveStateDir(), "workspace-settings.json");
}

type WorkspaceSettings = { workspacesRoot?: string };

function readSettings(): WorkspaceSettings {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(), "utf8")) as WorkspaceSettings;
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

/** Default workspaces folder: `<home>/.infinibot/workspaces` (`%USERPROFILE%\.infinibot\workspaces` on Windows). */
export function defaultWorkspacesRoot(): string {
  return path.join(os.homedir(), ".infinibot", "workspaces");
}

export function getWorkspacesRoot(): string {
  const configured = readSettings().workspacesRoot;
  if (configured && typeof configured === "string") {
    try {
      return guardPath(configured);
    } catch {
      /* fall through to the default */
    }
  }
  return defaultWorkspacesRoot();
}

export function setWorkspacesRoot(raw: unknown): { workspacesRoot: string; isDefault: boolean } {
  if (raw === null || raw === undefined || (typeof raw === "string" && !raw.trim())) {
    const next = readSettings();
    delete next.workspacesRoot;
    writeSettings(next);
    return { workspacesRoot: defaultWorkspacesRoot(), isDefault: true };
  }
  const abs = guardPath(raw);
  fs.mkdirSync(abs, { recursive: true });
  if (!fs.statSync(abs).isDirectory()) {
    throw new WorkspaceFsError("NOT_A_DIRECTORY", "That path is not a folder");
  }
  writeSettings({ ...readSettings(), workspacesRoot: abs });
  return { workspacesRoot: abs, isDefault: abs === defaultWorkspacesRoot() };
}

function writeSettings(value: WorkspaceSettings) {
  const file = settingsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", "utf8");
}

// ── helpers ────────────────────────────────────────────────────────────

type PkgInfo = { framework: string | null; devScript: string | null };

const FRAMEWORK_DEPS: Array<[string, string]> = [
  ["next", "Next.js"],
  ["@sveltejs/kit", "SvelteKit"],
  ["astro", "Astro"],
  ["nuxt", "Nuxt"],
  ["@remix-run/dev", "Remix"],
  ["gatsby", "Gatsby"],
  ["expo", "Expo"],
  ["react-scripts", "Create React App"],
  ["vite", "Vite"],
  ["vue", "Vue"],
  ["react", "React"],
  ["express", "Node server"],
];

function readPkgInfo(dir: string): PkgInfo | null {
  const file = path.join(dir, "package.json");
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_PKG_BYTES) return { framework: null, devScript: null };
    const pkg = JSON.parse(fs.readFileSync(file, "utf8")) as {
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    const hit = FRAMEWORK_DEPS.find(([dep]) => dep in deps);
    const scripts = pkg.scripts ?? {};
    const devScript = scripts.dev ? "dev" : scripts.start ? "start" : null;
    return { framework: hit ? hit[1] : "Node", devScript };
  } catch {
    return null;
  }
}

function isGitDir(dir: string): boolean {
  try {
    fs.statSync(path.join(dir, ".git"));
    return true;
  } catch {
    return false;
  }
}

function winDrives(): string[] {
  const out: string[] = [];
  for (let c = 65; c <= 90; c++) {
    const root = `${String.fromCharCode(c)}:\\`;
    try {
      if (fs.existsSync(root)) out.push(root);
    } catch {
      /* drive unavailable */
    }
  }
  return out;
}

/** Quick places: home, the workspaces root, common dev folders, and drives / mounts. */
export function listPlaces(): FsPlace[] {
  const home = os.homedir();
  const places: FsPlace[] = [];
  const add = (p: FsPlace) => {
    if (!places.some((x) => x.path === p.path)) places.push(p);
  };
  const wsRoot = getWorkspacesRoot();
  add({ id: "workspaces", label: "InfiniBot workspaces", path: wsRoot, kind: "workspaces" });
  add({ id: "home", label: "Home", path: home, kind: "home" });
  for (const name of [
    "Desktop",
    "Documents",
    "Development",
    "Projects",
    "dev",
    "code",
    "src",
    "Downloads",
  ]) {
    const p = path.join(home, name);
    try {
      if (fs.statSync(p).isDirectory())
        add({ id: `place:${name}`, label: name, path: p, kind: "place" });
    } catch {
      /* not present */
    }
    const nested = path.join(home, "Desktop", name);
    if (name !== "Desktop") {
      try {
        if (fs.statSync(nested).isDirectory())
          add({
            id: `place:Desktop/${name}`,
            label: `Desktop / ${name}`,
            path: nested,
            kind: "place",
          });
      } catch {
        /* not present */
      }
    }
  }
  if (process.platform === "win32") {
    for (const d of winDrives()) add({ id: `drive:${d}`, label: d, path: d, kind: "drive" });
  } else {
    add({ id: "root", label: "/", path: "/", kind: "root" });
    for (const mount of ["/mnt", "/media", "/Volumes"]) {
      try {
        for (const e of fs.readdirSync(mount, { withFileTypes: true })) {
          if (e.isDirectory() && !e.name.startsWith(".")) {
            add({
              id: `mount:${mount}/${e.name}`,
              label: `${mount}/${e.name}`,
              path: path.join(mount, e.name),
              kind: "drive",
            });
          }
        }
      } catch {
        /* no mounts here */
      }
    }
  }
  return places.filter((p) => !isDeniedPath(p.path, hostFlavor()));
}

export type ListOptions = { showHidden?: boolean; query?: string; includeFiles?: boolean };

/** List one folder. Names, kinds, mtime and cheap project metadata only. */
export function listDirectory(rawPath: unknown, opts: ListOptions = {}): FsListing {
  const flavor = hostFlavor();
  const abs = guardPath(rawPath, flavor);
  let real: string;
  try {
    real = fs.realpathSync(abs);
  } catch {
    throw new WorkspaceFsError("NOT_FOUND", "That folder does not exist");
  }
  // A symlink must not smuggle the explorer into a secrets directory.
  if (isDeniedPath(real, flavor)) {
    throw new WorkspaceFsError("DENIED", "That folder holds credentials and is not browsable");
  }
  let st: fs.Stats;
  try {
    st = fs.statSync(real);
  } catch {
    throw new WorkspaceFsError("NOT_FOUND", "That folder does not exist");
  }
  if (!st.isDirectory()) throw new WorkspaceFsError("NOT_A_DIRECTORY", "That path is not a folder");
  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(abs, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") {
      throw new WorkspaceFsError("DENIED", "Permission denied for that folder");
    }
    throw new WorkspaceFsError("NOT_FOUND", (err as Error).message);
  }
  const query = (opts.query ?? "").trim().toLowerCase();
  const api = pathApi(flavor);
  const entries: FsEntry[] = [];
  let truncated = false;
  let metaReads = 0;
  for (const d of dirents) {
    const hidden = d.name.startsWith(".");
    if (hidden && !opts.showHidden) continue;
    if (query && !d.name.toLowerCase().includes(query)) continue;
    const full = api.join(abs, d.name);
    if (isDeniedPath(full, flavor)) continue;
    let kind: "dir" | "file" | null = d.isDirectory() ? "dir" : d.isFile() ? "file" : null;
    const symlink = d.isSymbolicLink();
    let mtime: number | null = null;
    let size: number | null = null;
    if (symlink || kind === null) {
      try {
        if (isDeniedPath(fs.realpathSync(full), flavor)) continue;
        const s = fs.statSync(full);
        kind = s.isDirectory() ? "dir" : s.isFile() ? "file" : null;
      } catch {
        continue; // dangling link
      }
    }
    if (kind === null) continue;
    if (kind === "file" && !opts.includeFiles) continue;
    if (entries.length >= MAX_ENTRIES) {
      truncated = true;
      break;
    }
    try {
      const s = fs.statSync(full);
      mtime = Math.round(s.mtimeMs);
      if (kind === "file") size = s.size;
    } catch {
      /* unreadable metadata is fine */
    }
    const entry: FsEntry = {
      name: d.name,
      path: full,
      kind,
      hidden,
      mtime,
      size,
      ...(symlink ? { symlink: true } : {}),
    };
    if (kind === "dir" && metaReads < MAX_META_READS) {
      metaReads++;
      entry.isGit = isGitDir(full);
      const pkg = readPkgInfo(full);
      if (pkg) {
        entry.framework = pkg.framework;
        entry.devScript = pkg.devScript;
      }
    }
    entries.push(entry);
  }
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
  const here = readPkgInfo(abs);
  return {
    path: abs,
    parent: parentOf(abs, flavor),
    crumbs: breadcrumbs(abs, flavor),
    entries,
    truncated,
    isGit: isGitDir(abs),
    framework: here?.framework ?? null,
    devScript: here?.devScript ?? null,
    platform: process.platform,
    sep: path.sep,
    home: os.homedir(),
    workspacesRoot: getWorkspacesRoot(),
    hostname: os.hostname(),
  };
}

/** Windows drive list shown when the explorer is asked for the "computer" level. */
export function listComputer(): FsListing {
  const flavor: PathFlavor = hostFlavor();
  const drives = process.platform === "win32" ? winDrives() : ["/"];
  return {
    path: "",
    parent: null,
    crumbs: [],
    entries: drives.map((d) => ({
      name: d,
      path: d,
      kind: "dir" as const,
      hidden: false,
      mtime: null,
      size: null,
    })),
    truncated: false,
    isGit: false,
    framework: null,
    devScript: null,
    platform: process.platform,
    sep: flavor === "win32" ? "\\" : "/",
    home: os.homedir(),
    workspacesRoot: getWorkspacesRoot(),
    hostname: os.hostname(),
  };
}

// ── create ─────────────────────────────────────────────────────────────

function git(cwd: string, args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=InfiniBot", "-c", "user.email=workspace@infinibot.local", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 },
  ).trim();
}

export type CreateWorkspaceResult = {
  path: string;
  name: string;
  slug: string;
  collided: boolean;
  root: string;
  template: string | null;
  git: { initialized: boolean; commit: string | null; branch: string | null; error?: string };
};

export type CreateWorkspaceOptions = {
  name: unknown;
  templateId?: string | null;
  /** Override the workspaces root (still guarded). Defaults to the configured root. */
  root?: string;
  onCollision?: "suffix" | "error";
};

/** Create `<root>/<slug>`, optionally scaffold a template, `git init` and commit. */
export function createWorkspaceFolder(opts: CreateWorkspaceOptions): CreateWorkspaceResult {
  const slugged = slugifyWorkspaceName(opts.name);
  if (!slugged.ok) throw new WorkspaceFsError("BAD_NAME", slugged.reason);
  const root = opts.root ? guardPath(opts.root) : getWorkspacesRoot();
  fs.mkdirSync(root, { recursive: true });
  let slug = slugged.slug;
  let target = path.join(root, slug);
  let collided = false;
  if (fs.existsSync(target)) {
    if (opts.onCollision === "error") {
      throw new WorkspaceFsError("EXISTS", `A folder named "${slug}" already exists`);
    }
    collided = true;
    for (let i = 2; i < 1000; i++) {
      const candidate = `${slugged.slug}-${i}`;
      if (!fs.existsSync(path.join(root, candidate))) {
        slug = candidate;
        target = path.join(root, candidate);
        break;
      }
    }
    if (target === path.join(root, slugged.slug)) {
      throw new WorkspaceFsError("EXISTS", "Could not find a free folder name");
    }
  }
  if (isDeniedPath(target, hostFlavor())) {
    throw new WorkspaceFsError("DENIED", "That location is not allowed for workspaces");
  }
  fs.mkdirSync(target, { recursive: false });
  const template =
    opts.templateId && opts.templateId !== "none" ? (opts.templateId as WorkspaceTemplateId) : null;
  if (template) scaffoldWorkspaceTemplate(target, template, false);
  const gitInfo: CreateWorkspaceResult["git"] = { initialized: false, commit: null, branch: null };
  try {
    try {
      git(target, ["init", "-b", "main"]);
    } catch {
      git(target, ["init"]);
    }
    const ignore = path.join(target, ".gitignore");
    if (!fs.existsSync(ignore)) {
      fs.writeFileSync(ignore, "node_modules/\ndist/\n.env\n.env.*\n.DS_Store\n.next/\n", "utf8");
    }
    git(target, ["add", "-A"]);
    git(target, ["commit", "-m", "Initial commit", "--allow-empty"]);
    gitInfo.initialized = true;
    gitInfo.commit = git(target, ["rev-parse", "--short", "HEAD"]);
    gitInfo.branch = git(target, ["branch", "--show-current"]) || null;
  } catch (err) {
    gitInfo.error = err instanceof Error ? err.message.split("\n")[0] : String(err);
  }
  return { path: target, name: slugged.slug, slug, collided, root, template, git: gitInfo };
}
