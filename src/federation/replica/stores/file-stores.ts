/**
 * File-backed replica adapters.
 *
 *  - FileTreeStore: every regular file under a directory (or a single file),
 *    one record per relative path, whole-file LWW. Used for plugin-data/<id>/
 *    JSON stores, business.json, UI prefs (nav sidebar, ui mode).
 *  - AgentContactsStore: the pinned agent contacts doc
 *    (ui/[users/<scope>/]agent-contacts.json) merged PER CONTACT, with the pin
 *    order as its own record, so a pin on one node and an unpin on another
 *    both survive.
 */

import fs from "node:fs";
import path from "node:path";
import type { ApplyOutcome, ScannedRecord, StoreAdapter } from "../types.js";

function writeAtomic(file: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.replica-${process.pid}-${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data);
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.copyFileSync(tmp, file);
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
}

const DEFAULT_SKIP =
  /(\.(db|sqlite|sqlite3)(-wal|-shm|-journal)?$)|(\.tmp$)|(\.lock$)|(^|\/)(node_modules|\.git|cache|tmp|logs?)(\/|$)|(\.bak(\.\d+)?$)/i;

export interface FileTreeStoreOptions {
  id: string;
  /** Directory root or a single file. */
  root: string;
  /** Skip files larger than this (default 25 MB). */
  maxFileBytes?: number;
  skip?: RegExp;
}

export class FileTreeStore implements StoreAdapter {
  readonly id: string;
  private readonly single: boolean;

  constructor(private readonly opts: FileTreeStoreOptions) {
    this.id = opts.id;
    this.single = /\.[a-z0-9]+$/i.test(path.basename(opts.root)) && !isDir(opts.root);
  }

  available(): boolean {
    return fs.existsSync(this.opts.root);
  }

  private listFiles(): Array<{ rel: string; abs: string; st: fs.Stats }> {
    const out: Array<{ rel: string; abs: string; st: fs.Stats }> = [];
    const max = this.opts.maxFileBytes ?? 25 * 1024 * 1024;
    const skip = this.opts.skip ?? DEFAULT_SKIP;
    if (this.single) {
      try {
        const st = fs.statSync(this.opts.root);
        if (st.isFile() && st.size <= max)
          out.push({ rel: path.basename(this.opts.root), abs: this.opts.root, st });
      } catch {
        /* gone */
      }
      return out;
    }
    const walk = (dir: string, relDir: string) => {
      let ents: fs.Dirent[];
      try {
        ents = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of ents) {
        const rel = relDir ? `${relDir}/${e.name}` : e.name;
        if (skip.test(rel)) continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) walk(abs, rel);
        else if (e.isFile()) {
          try {
            const st = fs.statSync(abs);
            if (st.size <= max) out.push({ rel, abs, st });
          } catch {
            /* raced */
          }
        }
      }
    };
    walk(this.opts.root, "");
    return out;
  }

  fingerprint(): string {
    return this.listFiles()
      .map((f) => `${f.rel}:${f.st.size}:${Math.floor(f.st.mtimeMs)}`)
      .join("|");
  }

  *scan(): Iterable<ScannedRecord> {
    for (const f of this.listFiles()) {
      let data: Buffer;
      try {
        data = fs.readFileSync(f.abs);
      } catch {
        continue;
      }
      yield {
        key: f.rel,
        value: { b64: data.toString("base64") },
        updatedAt: Math.floor(f.st.mtimeMs),
      };
    }
  }

  private absFor(key: string): string | null {
    if (this.single) return this.opts.root;
    const norm = key.replace(/\\/g, "/");
    if (norm.startsWith("/") || norm.split("/").includes("..")) return null;
    return path.join(this.opts.root, ...norm.split("/"));
  }

  read(keys: string[]): Map<string, unknown> {
    const out = new Map<string, unknown>();
    for (const k of keys) {
      const abs = this.absFor(k);
      if (!abs) continue;
      try {
        out.set(k, { b64: fs.readFileSync(abs).toString("base64") });
      } catch {
        /* missing */
      }
    }
    return out;
  }

  apply(changes: Array<{ key: string; value: unknown; deleted: boolean }>): ApplyOutcome {
    const outcome: ApplyOutcome = { applied: [], deferred: [], failed: [] };
    for (const c of changes) {
      const abs = this.absFor(c.key);
      if (!abs) {
        outcome.failed.push({ key: c.key, error: "unsafe path" });
        continue;
      }
      try {
        if (c.deleted) {
          fs.rmSync(abs, { force: true });
        } else {
          const b64 = (c.value as { b64?: string } | null)?.b64;
          if (typeof b64 !== "string") throw new Error("bad file value");
          writeAtomic(abs, Buffer.from(b64, "base64"));
        }
        outcome.applied.push(c.key);
      } catch (err) {
        outcome.failed.push({
          key: c.key,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return outcome;
  }
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

type ContactsDoc = {
  version?: number;
  contacts?: Array<{ agentId: string; pinnedAt?: number; label?: string; [k: string]: unknown }>;
  readAt?: Record<string, number>;
  updatedAt?: number;
  [k: string]: unknown;
};

/**
 * Pinned agent contacts, merged per contact.
 * Keys: "c:<agentId>" → contact object, "order" → [agentIds], "r:<agentId>" → readAt.
 */
export class AgentContactsStore implements StoreAdapter {
  readonly id: string;

  constructor(
    id: string,
    private readonly file: string,
  ) {
    this.id = id;
  }

  available(): boolean {
    return fs.existsSync(this.file);
  }

  fingerprint(): string {
    try {
      const st = fs.statSync(this.file);
      return `${st.size}:${Math.floor(st.mtimeMs)}`;
    } catch {
      return "-";
    }
  }

  private load(): ContactsDoc {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf-8")) as ContactsDoc;
    } catch {
      return { version: 1, contacts: [], readAt: {} };
    }
  }

  private records(doc: ContactsDoc): Map<string, { value: unknown; updatedAt?: number }> {
    const out = new Map<string, { value: unknown; updatedAt?: number }>();
    const contacts = Array.isArray(doc.contacts) ? doc.contacts : [];
    for (const c of contacts) {
      if (!c?.agentId) continue;
      out.set(`c:${c.agentId}`, { value: c, updatedAt: c.pinnedAt });
    }
    out.set("order", { value: contacts.map((c) => c.agentId), updatedAt: doc.updatedAt });
    for (const [agentId, at] of Object.entries(doc.readAt ?? {})) {
      out.set(`r:${agentId}`, { value: at, updatedAt: typeof at === "number" ? at : undefined });
    }
    return out;
  }

  *scan(): Iterable<ScannedRecord> {
    for (const [key, r] of this.records(this.load()))
      yield { key, value: r.value, updatedAt: r.updatedAt };
  }

  read(keys: string[]): Map<string, unknown> {
    const recs = this.records(this.load());
    const out = new Map<string, unknown>();
    for (const k of keys) if (recs.has(k)) out.set(k, recs.get(k)!.value);
    return out;
  }

  apply(changes: Array<{ key: string; value: unknown; deleted: boolean }>): ApplyOutcome {
    const doc = this.load();
    const contacts = new Map<string, NonNullable<ContactsDoc["contacts"]>[number]>();
    for (const c of doc.contacts ?? []) if (c?.agentId) contacts.set(c.agentId, c);
    let order = (doc.contacts ?? []).map((c) => c.agentId);
    const readAt: Record<string, number> = { ...doc.readAt };
    const applied: string[] = [];
    for (const ch of changes) {
      if (ch.key === "order") {
        if (!ch.deleted && Array.isArray(ch.value)) order = (ch.value as unknown[]).map(String);
      } else if (ch.key.startsWith("c:")) {
        const id = ch.key.slice(2);
        if (ch.deleted) contacts.delete(id);
        else if (ch.value && typeof ch.value === "object")
          contacts.set(id, { ...(ch.value as object), agentId: id });
      } else if (ch.key.startsWith("r:")) {
        const id = ch.key.slice(2);
        if (ch.deleted) delete readAt[id];
        else if (typeof ch.value === "number") readAt[id] = ch.value;
      }
      applied.push(ch.key);
    }
    // Materialize: pinned contacts in the replicated order, extras by pin time.
    const seen = new Set<string>();
    const list: NonNullable<ContactsDoc["contacts"]> = [];
    for (const id of order) {
      const c = contacts.get(id);
      if (c && !seen.has(id)) {
        list.push(c);
        seen.add(id);
      }
    }
    const extras = [...contacts.values()]
      .filter((c) => !seen.has(c.agentId))
      .sort((a, b) => (a.pinnedAt ?? 0) - (b.pinnedAt ?? 0));
    list.push(...extras);
    const next: ContactsDoc = {
      ...doc,
      version: doc.version ?? 1,
      contacts: list,
      readAt,
      updatedAt: Date.now(),
    };
    writeAtomic(this.file, `${JSON.stringify(next, null, 2)}\n`);
    return { applied, deferred: [], failed: [] };
  }
}
