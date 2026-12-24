/** Deep links + embed URLs for wall screens (pure). */
import { inferBasePathFromPathname } from "../../../navigation";

const ID_RE = /^[\w.:-]{1,120}$/;

/** ?screen=<id> on a URL (deep link /mesh?view=office&screen=<screenId|sourceId>). */
export function readScreenParam(href = typeof location !== "undefined" ? location.href : ""): string | null {
  try {
    const v = new URL(href).searchParams.get("screen");
    return v && ID_RE.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** Deep link for a screen. */
export function screenDeepLink(id: string, base = ""): string {
  return `${base}/mesh?view=office&screen=${encodeURIComponent(id)}`;
}

/** URL with ?screen= set (and view=office) or removed — for history.replaceState. */
export function withScreenParam(href: string, id: string | null): string {
  const u = new URL(href);
  if (id) {
    u.searchParams.set("screen", id);
    if (!u.searchParams.get("view")) u.searchParams.set("view", "office");
  } else u.searchParams.delete("screen");
  return `${u.pathname}${u.search}${u.hash}`;
}

/** Frame URL for a source page (base-path aware, flagged as an office embed). */
export function embedUrl(path: string, pathname = typeof location !== "undefined" ? location.pathname : "/"): string {
  const base = inferBasePathFromPathname(pathname);
  const sep = path.includes("?") ? "&" : "?";
  return `${base}${path}${sep}o3dEmbed=1`;
}
