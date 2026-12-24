/**
 * Communities: one install can run several Discord servers, each with its own settings,
 * members, leads, tickets, campaigns and analytics. Each community is its own SQLite file
 * under the plugin data dir (`community.db` for the first, so older installs keep their
 * data untouched; `community-<id>.db` for the rest). The list + the active one live in
 * `communities.json` next to them. Multi-tenant safe: everything is under the tenant's own
 * state dir, nothing is shared between installs.
 */

import fs from "node:fs";
import path from "node:path";

import { DEFAULT_COMMUNITY_ID, TEMPLATE_IDS, type CommunitySummary, type TemplateId } from "./contract.js";

export type CommunityEntry = { id: string; name: string; createdAt: number };
type RegistryFile = { version: 1; active: string; communities: CommunityEntry[] };

export const MAX_COMMUNITIES = 25;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function communityDbFile(dataDir: string, id: string): string {
  return id === DEFAULT_COMMUNITY_ID ? path.join(dataDir, "community.db") : path.join(dataDir, `community-${id}.db`);
}

export function slugCommunityId(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "community";
  let id = base === DEFAULT_COMMUNITY_ID ? `${base}-2` : base;
  for (let i = 2; taken.has(id); i += 1) id = `${base}-${i}`;
  return id;
}

/** The communities.json registry (small, read on every call: cheap and always fresh). */
export class CommunityRegistry {
  private file: string;

  constructor(private dataDir: string) {
    this.file = path.join(dataDir, "communities.json");
  }

  private read(): RegistryFile {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<RegistryFile>;
      const list = (Array.isArray(raw.communities) ? raw.communities : []).filter(
        (c): c is CommunityEntry => !!c && typeof c.id === "string" && ID_RE.test(c.id),
      );
      if (!list.some((c) => c.id === DEFAULT_COMMUNITY_ID)) list.unshift({ id: DEFAULT_COMMUNITY_ID, name: "My community", createdAt: 0 });
      const active = typeof raw.active === "string" && list.some((c) => c.id === raw.active) ? raw.active : DEFAULT_COMMUNITY_ID;
      return { version: 1, active, communities: list };
    } catch {
      return { version: 1, active: DEFAULT_COMMUNITY_ID, communities: [{ id: DEFAULT_COMMUNITY_ID, name: "My community", createdAt: 0 }] };
    }
  }

  private write(r: RegistryFile): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(r, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  list(): CommunityEntry[] {
    return this.read().communities;
  }

  active(): string {
    return this.read().active;
  }

  has(id: string): boolean {
    return this.read().communities.some((c) => c.id === id);
  }

  create(name: string): CommunityEntry {
    const r = this.read();
    if (r.communities.length >= MAX_COMMUNITIES) throw new Error(`At most ${MAX_COMMUNITIES} communities per install.`);
    const clean = name.trim().slice(0, 80) || "New community";
    const entry = { id: slugCommunityId(clean, new Set(r.communities.map((c) => c.id))), name: clean, createdAt: Date.now() };
    r.communities.push(entry);
    this.write(r);
    return entry;
  }

  select(id: string): void {
    const r = this.read();
    if (!r.communities.some((c) => c.id === id)) throw new Error("unknown community");
    r.active = id;
    this.write(r);
  }

  rename(id: string, name: string): CommunityEntry {
    const r = this.read();
    const c = r.communities.find((x) => x.id === id);
    if (!c) throw new Error("unknown community");
    c.name = name.trim().slice(0, 80) || c.name;
    this.write(r);
    return c;
  }

  /** Removes the entry (the caller closes + deletes its DB). The first community can't be removed. */
  remove(id: string): void {
    if (id === DEFAULT_COMMUNITY_ID) throw new Error("The first community can't be deleted: reset it instead.");
    const r = this.read();
    if (!r.communities.some((c) => c.id === id)) throw new Error("unknown community");
    r.communities = r.communities.filter((c) => c.id !== id);
    if (r.active === id) r.active = DEFAULT_COMMUNITY_ID;
    this.write(r);
  }
}

export function summarize(
  entry: CommunityEntry,
  s: { guildId: string | null; guildName: string | null; template?: TemplateId | "custom"; mode: CommunitySummary["mode"] },
  active: boolean,
): CommunitySummary {
  const template = s.template && ((TEMPLATE_IDS as string[]).includes(s.template) || s.template === "custom") ? s.template : "custom";
  return { id: entry.id, name: entry.name, guildId: s.guildId, guildName: s.guildName, template, mode: s.mode, active, createdAt: entry.createdAt };
}
