/**
 * Replica adapter for the shared parts of infinibot.json: the agents roster
 * and the plugin entries (enabled flag + plugin config). Everything else in
 * the config (gateway bind/auth, federation role, channels, env) stays
 * node-local.
 *
 * Keys: "agent:<id>" → agents.list entry, "agents:order" → [ids],
 *       "plugin:<id>" → plugins.entries[id].
 *
 * Writes go through the node's own config validator, so a satellite on an
 * older schema rejects (and defers) an entry it cannot represent instead of
 * ending up with a config it cannot boot. Plugin entries wait until the plugin
 * is installed locally.
 */

import type { ApplyOutcome, ScannedRecord, StoreAdapter } from "../types.js";

type Cfg = Record<string, unknown> & {
  agents?: { list?: Array<Record<string, unknown> & { id?: string }> } & Record<string, unknown>;
  plugins?: { entries?: Record<string, unknown> } & Record<string, unknown>;
};

export interface ConfigStoreDeps {
  read(): Cfg | null;
  /** Validation issues ("path: message"); [] when valid. Only issues NEW vs the current file block a write. */
  validate(cfg: Cfg): string[];
  write(cfg: Cfg): void;
  /** Is this plugin installed (bundled or user) on this node? */
  pluginAvailable(id: string): boolean;
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export class ConfigStore implements StoreAdapter {
  readonly id = "config";

  constructor(private readonly deps: ConfigStoreDeps) {}

  available(): boolean {
    return this.deps.read() !== null;
  }

  fingerprint(): string {
    const cfg = this.deps.read();
    if (!cfg) return "-";
    const s = JSON.stringify([cfg.agents?.list ?? [], cfg.plugins?.entries ?? {}]);
    return `${s.length.toString(36)}:${simpleHash(s)}`;
  }

  private records(cfg: Cfg): Map<string, unknown> {
    const out = new Map<string, unknown>();
    const list = Array.isArray(cfg.agents?.list) ? cfg.agents!.list! : [];
    for (const a of list) if (a && typeof a.id === "string") out.set(`agent:${a.id}`, a);
    out.set(
      "agents:order",
      list.filter((a) => typeof a?.id === "string").map((a) => a.id),
    );
    for (const [id, entry] of Object.entries(cfg.plugins?.entries ?? {}))
      out.set(`plugin:${id}`, entry);
    return out;
  }

  *scan(): Iterable<ScannedRecord> {
    const cfg = this.deps.read();
    if (!cfg) return;
    for (const [key, value] of this.records(cfg)) yield { key, value };
  }

  read(keys: string[]): Map<string, unknown> {
    const cfg = this.deps.read();
    const out = new Map<string, unknown>();
    if (!cfg) return out;
    const recs = this.records(cfg);
    for (const k of keys) if (recs.has(k)) out.set(k, recs.get(k));
    return out;
  }

  private mutate(cfg: Cfg, c: { key: string; value: unknown; deleted: boolean }): void {
    if (c.key === "agents:order") {
      if (c.deleted || !Array.isArray(c.value)) return;
      const list = cfg.agents?.list ?? [];
      const pos = new Map((c.value as string[]).map((id, i) => [id, i]));
      list.sort((a, b) => (pos.get(String(a.id)) ?? 1e9) - (pos.get(String(b.id)) ?? 1e9));
      return;
    }
    if (c.key.startsWith("agent:")) {
      const id = c.key.slice(6);
      cfg.agents = cfg.agents ?? {};
      const list = (cfg.agents.list = Array.isArray(cfg.agents.list) ? cfg.agents.list : []);
      const idx = list.findIndex((a) => a?.id === id);
      if (c.deleted) {
        if (idx >= 0) list.splice(idx, 1);
      } else if (c.value && typeof c.value === "object") {
        const entry = { ...(c.value as Record<string, unknown>), id };
        if (idx >= 0) list[idx] = entry;
        else list.push(entry);
      }
      return;
    }
    if (c.key.startsWith("plugin:")) {
      const id = c.key.slice(7);
      cfg.plugins = cfg.plugins ?? {};
      const entries = (cfg.plugins.entries = cfg.plugins.entries ?? {});
      if (c.deleted) delete entries[id];
      else entries[id] = c.value;
    }
  }

  apply(changes: Array<{ key: string; value: unknown; deleted: boolean }>): ApplyOutcome {
    const outcome: ApplyOutcome = { applied: [], deferred: [], failed: [] };
    const base = this.deps.read();
    if (!base) {
      for (const c of changes) outcome.deferred.push({ key: c.key, reason: "no config" });
      return outcome;
    }
    const ready: typeof changes = [];
    for (const c of changes) {
      if (c.key.startsWith("plugin:") && !c.deleted && !this.deps.pluginAvailable(c.key.slice(7))) {
        outcome.deferred.push({ key: c.key, reason: "plugin not installed yet" });
      } else ready.push(c);
    }
    if (!ready.length) return outcome;
    const baseIssues = new Set(this.deps.validate(base));
    const newIssues = (cfg: Cfg) => this.deps.validate(cfg).filter((i) => !baseIssues.has(i));
    // Fast path: everything at once.
    const all = clone(base);
    for (const c of ready) this.mutate(all, c);
    if (newIssues(all).length === 0) {
      this.deps.write(all);
      outcome.applied.push(...ready.map((c) => c.key));
      return outcome;
    }
    // Slow path: one by one, keeping what validates.
    let cur = clone(base);
    for (const c of ready) {
      const next = clone(cur);
      this.mutate(next, c);
      const issues = newIssues(next);
      if (issues.length)
        outcome.failed.push({
          key: c.key,
          error: `invalid on this node: ${issues.join("; ").slice(0, 200)}`,
        });
      else {
        cur = next;
        outcome.applied.push(c.key);
      }
    }
    if (outcome.applied.length) this.deps.write(cur);
    return outcome;
  }
}

function simpleHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
