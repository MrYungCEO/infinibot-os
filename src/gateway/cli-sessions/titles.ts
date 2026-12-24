/**
 * Readable titles for the CLI sessions picker (`cli.resume.*`).
 *
 * - The CLI's own title (Claude Code ai-title / custom-title, Codex thread
 *   name, OpenCode title …) is kept when it reads like a title.
 * - A title that is just the whole first prompt, an id or a date becomes a
 *   3-6 word summary of the first prompt (shared/session-title.ts).
 * - The user's rename (`cli.resume.rename`) wins; renames are stored by the
 *   gateway in `<state>/cli-resume-index/titles.json`, never in the CLI's files.
 */
import fs from "node:fs";
import path from "node:path";

import { displayCliTitle, type TitledRow } from "../../shared/cli-session-title.js";

export { displayCliTitle, type TitledRow };

export class CliTitleStore {
  private cache: Record<string, string> | null = null;

  constructor(private readonly file: string | null) {}

  private load(): Record<string, string> {
    if (this.cache) return this.cache;
    let data: Record<string, string> = {};
    if (this.file) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.file, "utf-8")) as unknown;
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
          for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
            if (typeof v === "string" && v.trim()) data[k] = v;
          }
        }
      } catch {
        data = {};
      }
    }
    this.cache = data;
    return data;
  }

  get(backend: string, id: string): string | undefined {
    return this.load()[`${backend}:${id}`];
  }

  /** Set (or with an empty title, clear) a rename. */
  set(backend: string, id: string, title: string): void {
    const data = { ...this.load() };
    const k = `${backend}:${id}`;
    const t = title.replace(/\s+/g, " ").trim().slice(0, 120);
    if (t) data[k] = t;
    else delete data[k];
    this.cache = data;
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
    fs.renameSync(tmp, this.file);
  }

  /** Copy of `row` with its display title (and `renamed` when the user named it). */
  apply<T extends TitledRow>(row: T): T & { renamed?: boolean } {
    const renamed = this.get(row.backend, row.id);
    return { ...row, title: displayCliTitle(row, renamed), ...(renamed ? { renamed: true } : {}) };
  }
}
