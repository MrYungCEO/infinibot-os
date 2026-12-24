/**
 * Path guard for the workspace file explorer (`workspace.fs.*`).
 *
 * The explorer lists folder NAMES only (never file contents), on this device or,
 * through the federation proxy, on a satellite. This module is pure (no I/O) so
 * the same rules are unit-tested for both POSIX and Windows paths:
 *   - NUL bytes and UNC / device paths are rejected,
 *   - `..` is resolved lexically BEFORE the secrets check, so
 *     `/home/u/Desktop/../.ssh` is refused exactly like `/home/u/.ssh`,
 *   - secrets / credential / system-pseudo directories are never listed or opened.
 */
import nodePath from "node:path";

export type PathFlavor = "posix" | "win32";

export class WorkspaceFsError extends Error {
  constructor(
    public readonly code:
      | "BAD_PATH"
      | "DENIED"
      | "NOT_FOUND"
      | "NOT_A_DIRECTORY"
      | "EXISTS"
      | "BAD_NAME"
      | "UNSUPPORTED",
    message: string,
  ) {
    super(message);
    this.name = "WorkspaceFsError";
  }
}

export function pathApi(flavor: PathFlavor): typeof nodePath.posix {
  return flavor === "win32" ? nodePath.win32 : nodePath.posix;
}

export function hostFlavor(): PathFlavor {
  return process.platform === "win32" ? "win32" : "posix";
}

/** Directory names that hold credentials/keys wherever they appear in a path. */
const SECRET_SEGMENTS = new Set([
  ".ssh",
  ".gnupg",
  ".aws",
  ".kube",
  ".azure",
  ".password-store",
  ".pki",
  ".netrc",
  ".git-credentials",
]);

/** `<parent>/<child>` pairs that are secret stores (compared lowercase). */
const SECRET_PAIRS: Array<[string, string]> = [
  [".infinibot", "secrets"],
  [".infinibot", "federation"],
  [".infinibot", "vault"],
  [".infinibot", "credentials"],
  [".infinibot", "identity"],
  [".infinibot", "auth"],
  [".config", "gcloud"],
  [".config", "gh"],
  [".config", "op"],
  [".config", "google-chrome"],
  [".config", "chromium"],
  [".config", "BraveSoftware"],
  [".mozilla", "firefox"],
  ["microsoft", "credentials"],
  ["microsoft", "protect"],
  ["microsoft", "vault"],
];

/** Absolute POSIX prefixes that are pseudo / system-secret trees. */
const POSIX_DENY_PREFIXES = ["/proc", "/sys", "/dev", "/etc/ssh", "/etc/ssl/private", "/root/.ssh"];
/** Windows prefixes (compared lowercase, forward-slash normalised). */
const WIN_DENY_PREFIXES = ["c:/windows/system32/config", "c:/windows/system32/drivers/etc"];

function segmentsOf(p: string, flavor: PathFlavor): string[] {
  const norm = flavor === "win32" ? p.replace(/\\/g, "/") : p;
  return norm.split("/").filter(Boolean);
}

/** True when `abs` (already normalised absolute path) lies in/under a secrets location. */
export function isDeniedPath(abs: string, flavor: PathFlavor = hostFlavor()): boolean {
  const segs = segmentsOf(abs, flavor).map((s) => s.toLowerCase());
  for (let i = 0; i < segs.length; i++) {
    if (SECRET_SEGMENTS.has(segs[i]!)) return true;
    const next = segs[i + 1];
    if (next !== undefined) {
      for (const [a, b] of SECRET_PAIRS) {
        if (segs[i] === a.toLowerCase() && next === b.toLowerCase()) return true;
      }
    }
  }
  const joined = "/" + segs.join("/");
  if (flavor === "posix") {
    for (const prefix of POSIX_DENY_PREFIXES) {
      if (joined === prefix || joined.startsWith(prefix + "/")) return true;
    }
  } else {
    // Windows paths are case-insensitive; compare as c:/windows/...
    const win = segs.join("/");
    for (const prefix of WIN_DENY_PREFIXES) {
      if (win === prefix || win.startsWith(prefix + "/")) return true;
    }
  }
  return false;
}

/** Looks like a Windows absolute path (drive letter) regardless of the host OS. */
export function looksLikeWindowsPath(raw: string): boolean {
  return /^[a-zA-Z]:([\\/]|$)/.test(raw) || raw.startsWith("\\\\") || raw.startsWith("//");
}

/**
 * Normalise an untrusted path string into an absolute path, or throw.
 * Empty input is rejected here; callers handle "no path" (roots / drives) first.
 */
export function guardPath(raw: unknown, flavor: PathFlavor = hostFlavor()): string {
  if (typeof raw !== "string") throw new WorkspaceFsError("BAD_PATH", "path must be a string");
  const trimmed = raw.trim();
  if (!trimmed) throw new WorkspaceFsError("BAD_PATH", "path is required");
  if (trimmed.includes("\0")) throw new WorkspaceFsError("BAD_PATH", "path contains a NUL byte");
  if (trimmed.length > 4096) throw new WorkspaceFsError("BAD_PATH", "path is too long");
  if (flavor === "win32") {
    // UNC, \\?\ device paths and \\.\ are not browsable from the explorer.
    if (trimmed.startsWith("\\\\") || trimmed.startsWith("//")) {
      throw new WorkspaceFsError("DENIED", "Network (UNC) and device paths are not browsable");
    }
    if (!/^[a-zA-Z]:([\\/]|$)/.test(trimmed)) {
      throw new WorkspaceFsError("BAD_PATH", "Use an absolute path such as C:\\Users\\you");
    }
  } else if (!trimmed.startsWith("/")) {
    throw new WorkspaceFsError("BAD_PATH", "Use an absolute path such as /home/you");
  }
  const api = pathApi(flavor);
  let abs = api.normalize(
    flavor === "win32" && /^[a-zA-Z]:$/.test(trimmed) ? trimmed + "\\" : trimmed,
  );
  // normalize collapses `..` lexically; strip a trailing separator except at the root.
  const root = api.parse(abs).root;
  if (abs.length > root.length && (abs.endsWith("/") || abs.endsWith("\\"))) abs = abs.slice(0, -1);
  if (flavor === "win32" && /^[a-z]:/.test(abs)) abs = abs[0]!.toUpperCase() + abs.slice(1);
  if (isDeniedPath(abs, flavor)) {
    throw new WorkspaceFsError("DENIED", "That folder holds credentials and is not browsable");
  }
  return abs;
}

/** Parent of an absolute path, or null at a filesystem / drive root. */
export function parentOf(abs: string, flavor: PathFlavor = hostFlavor()): string | null {
  const api = pathApi(flavor);
  const dir = api.dirname(abs);
  if (dir === abs) return null;
  return dir;
}

export type Crumb = { name: string; path: string };

/** Breadcrumb trail from the root down to `abs` (Windows: `C:\` then each folder). */
export function breadcrumbs(abs: string, flavor: PathFlavor = hostFlavor()): Crumb[] {
  const api = pathApi(flavor);
  const { root } = api.parse(abs);
  const crumbs: Crumb[] = [{ name: root || "/", path: root || "/" }];
  const rest = abs.slice(root.length);
  let acc = root;
  for (const seg of rest.split(flavor === "win32" ? /[\\/]/ : "/").filter(Boolean)) {
    acc = api.join(acc, seg);
    crumbs.push({ name: seg, path: acc });
  }
  return crumbs;
}

const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export type SlugResult = { ok: true; slug: string } | { ok: false; reason: string };

/** Validate + slugify a new-workspace name. Works the same on every OS. */
export function slugifyWorkspaceName(raw: unknown): SlugResult {
  if (typeof raw !== "string") return { ok: false, reason: "Name is required" };
  const name = raw.trim();
  if (!name) return { ok: false, reason: "Name is required" };
  if (name.length > 80) return { ok: false, reason: "Name is too long (80 characters max)" };
  if (/[\\/]|\.\./.test(name)) {
    return { ok: false, reason: "Name cannot contain slashes or '..'" };
  }
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .replace(/-{2,}/g, "-");
  if (!slug) return { ok: false, reason: "Use letters or numbers in the name" };
  if (WIN_RESERVED.test(slug.split(".")[0]!)) {
    return { ok: false, reason: `"${slug}" is a reserved name on Windows` };
  }
  return { ok: true, slug };
}
