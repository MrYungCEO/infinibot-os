/** Pure helpers for the App Builder live-activity + preview bridge (node-testable). */

const CHANGE_TOOLS = new Set(["write", "edit", "apply_patch", "multiedit", "str_replace", "str_replace_editor", "create"]);

/** The project file an agent tool call changed, or null when it did not write a file. */
export function fileChangeFromTool(name: string, args: unknown): string | null {
  if (!CHANGE_TOOLS.has(String(name).toLowerCase())) return null;
  let a: Record<string, unknown> = {};
  if (args && typeof args === "object") a = args as Record<string, unknown>;
  else if (typeof args === "string") {
    try {
      a = JSON.parse(args) as Record<string, unknown>;
    } catch {
      a = {};
    }
  }
  const p = a.path ?? a.file_path ?? a.file ?? a.filePath ?? a.filename;
  return typeof p === "string" && p.trim() ? p : "file";
}

/** Frameworks whose dev server hot-reloads on its own; the rest need an iframe reload. */
const HMR_KINDS = new Set(["vite", "next", "react-scripts", "astro", "sveltekit", "nuxt", "remix", "gatsby", "expo-web"]);

export function previewNeedsReload(server: { status?: string } | null | undefined, kind: string | null | undefined): boolean {
  if (server?.status === "ready" && kind && HMR_KINDS.has(kind)) return false;
  return true;
}

export function isPathInside(file: string, root: string): boolean {
  const f = file.replace(/\\/g, "/");
  const r = root.replace(/\\/g, "/").replace(/\/+$/, "");
  return f === r || f.startsWith(`${r}/`) || !f.startsWith("/");
}

export function shortFile(file: string, root?: string): string {
  const f = file.replace(/\\/g, "/");
  const r = (root ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (r && f.startsWith(`${r}/`)) return f.slice(r.length + 1);
  return f.split("/").slice(-2).join("/");
}

/** Trailing-edge debounce keyed by nothing; returns schedule + cancel. */
export function createDebouncer(ms: number, run: (latest: string[]) => void) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const pending: string[] = [];
  return {
    push(file: string) {
      pending.push(file);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const batch = pending.splice(0);
        run(batch);
      }, ms);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending.length = 0;
    },
  };
}
