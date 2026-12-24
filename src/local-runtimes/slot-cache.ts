import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SlotStateHooks } from "./request-queue.js";

/**
 * llama-server slot state (KV cache) save / restore / erase — the per-session
 * isolation behind the request queue. Needs the server started with
 * `--slot-save-path <dir>`; files are written by the server into that dir, so
 * the gateway (same machine) can see which sessions have saved state.
 *
 *   POST /slots/{id}?action=save    {"filename": "ib-<hash>.bin"}
 *   POST /slots/{id}?action=restore {"filename": "ib-<hash>.bin"}
 *   POST /slots/{id}?action=erase
 */

export type SlotFetch = (
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}>;

export type SlotCacheEvent = {
  at: number;
  runtimeId: string;
  action: "save" | "restore" | "erase";
  slotId: number;
  owner?: string;
  ms: number;
  ok: boolean;
  tokens?: number;
  bytes?: number;
  error?: string;
};

export type SlotCacheOptions = {
  /** runtimeId → { server root (no /v1), save dir } or null when not enabled. */
  resolve: (runtimeId: string) => { root: string; saveDir: string } | null;
  fetch?: SlotFetch;
  now?: () => number;
  /** Keep at most this many saved files per dir (oldest pruned). Default 48. */
  maxFiles?: number;
  /** Optional: a file-exists check (tests). Default fs in saveDir. */
  exists?: (saveDir: string, filename: string) => boolean;
  onEvent?: (e: SlotCacheEvent) => void;
  timeoutMs?: number;
};

export function slotFileName(owner: string): string {
  return `ib-${createHash("sha256").update(owner).digest("hex").slice(0, 20)}.bin`;
}

/** Server root from an OpenAI-style base URL ("http://h:8093/v1" → "http://h:8093"). */
export function llamaServerRoot(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
}

export class LlamaSlotCache {
  private readonly fetchFn: SlotFetch;
  private readonly now: () => number;
  readonly events: SlotCacheEvent[] = [];

  constructor(private readonly opts: SlotCacheOptions) {
    this.fetchFn = opts.fetch ?? (globalThis.fetch as unknown as SlotFetch);
    this.now = opts.now ?? Date.now;
  }

  enabled(runtimeId: string): boolean {
    return this.opts.resolve(runtimeId) !== null;
  }

  private record(e: SlotCacheEvent): void {
    this.events.push(e);
    if (this.events.length > 200) this.events.shift();
    try {
      this.opts.onEvent?.(e);
    } catch {
      // ignore
    }
  }

  private async call(
    runtimeId: string,
    slotId: number,
    action: "save" | "restore" | "erase",
    owner?: string,
  ): Promise<SlotCacheEvent> {
    const r = this.opts.resolve(runtimeId);
    const t0 = this.now();
    if (!r) {
      return {
        at: t0,
        runtimeId,
        action,
        slotId,
        owner,
        ms: 0,
        ok: false,
        error: "slot cache disabled",
      };
    }
    const filename = owner ? slotFileName(owner) : undefined;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.opts.timeoutMs ?? 120_000);
    let ev: SlotCacheEvent;
    try {
      const res = await this.fetchFn(`${r.root}/slots/${slotId}?action=${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(filename && action !== "erase" ? { filename } : {}),
        signal: ctl.signal,
      });
      const ms = this.now() - t0;
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        ev = {
          at: t0,
          runtimeId,
          action,
          slotId,
          owner,
          ms,
          ok: false,
          error: `HTTP ${res.status} ${text.slice(0, 200)}`,
        };
      } else {
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        const tokens = Number(body.n_saved ?? body.n_restored ?? body.n_erased ?? NaN);
        const bytes = Number(body.n_written ?? body.n_read ?? NaN);
        const timings = body.timings as Record<string, unknown> | undefined;
        const serverMs = Number(timings?.save_ms ?? timings?.restore_ms ?? NaN);
        ev = {
          at: t0,
          runtimeId,
          action,
          slotId,
          owner,
          ms: Number.isFinite(serverMs) ? Math.round(serverMs) : ms,
          ok: true,
          ...(Number.isFinite(tokens) ? { tokens } : {}),
          ...(Number.isFinite(bytes) ? { bytes } : {}),
        };
      }
    } catch (err) {
      ev = {
        at: t0,
        runtimeId,
        action,
        slotId,
        owner,
        ms: this.now() - t0,
        ok: false,
        error: String(err),
      };
    } finally {
      clearTimeout(timer);
    }
    this.record(ev);
    return ev;
  }

  /** Tokens the server holds in `slotId` (GET /slots), or null when unknown. */
  async slotTokens(runtimeId: string, slotId: number): Promise<number | null> {
    const r = this.opts.resolve(runtimeId);
    if (!r) return null;
    try {
      const res = await this.fetchFn(`${r.root}/slots`, { method: "GET" });
      if (!res.ok) return null;
      const list = (await res.json()) as Array<{
        id?: number;
        n_prompt_tokens?: number;
        n_past?: number;
      }>;
      const s = Array.isArray(list) ? list.find((x) => x.id === slotId) : undefined;
      if (!s) return null;
      const n = Number(s.n_prompt_tokens ?? s.n_past ?? NaN);
      return Number.isFinite(n) ? n : null;
    } catch {
      return null;
    }
  }

  hasSaved(runtimeId: string, owner: string): boolean {
    const r = this.opts.resolve(runtimeId);
    if (!r) return false;
    const exists =
      this.opts.exists ?? ((dir: string, f: string) => fs.existsSync(path.join(dir, f)));
    return exists(r.saveDir, slotFileName(owner));
  }

  save(runtimeId: string, slotId: number, owner: string): Promise<SlotCacheEvent> {
    return this.call(runtimeId, slotId, "save", owner).then((e) => {
      if (e.ok) this.prune(runtimeId);
      return e;
    });
  }

  restore(runtimeId: string, slotId: number, owner: string): Promise<SlotCacheEvent> {
    return this.call(runtimeId, slotId, "restore", owner);
  }

  erase(runtimeId: string, slotId: number): Promise<SlotCacheEvent> {
    return this.call(runtimeId, slotId, "erase");
  }

  /** Remove the oldest saved files beyond maxFiles. */
  prune(runtimeId: string): void {
    const r = this.opts.resolve(runtimeId);
    if (!r || this.opts.exists) return;
    try {
      const files = fs
        .readdirSync(r.saveDir)
        .filter((f) => /^ib-[0-9a-f]+\.bin$/.test(f))
        .map((f) => ({ f, t: fs.statSync(path.join(r.saveDir, f)).mtimeMs }))
        .sort((a, b) => b.t - a.t);
      for (const { f } of files.slice(this.opts.maxFiles ?? 48)) {
        fs.rmSync(path.join(r.saveDir, f), { force: true });
      }
    } catch {
      // best effort
    }
  }

  /**
   * Hooks for LocalRequestQueue: before a slot changes owner, save the
   * previous owner's KV state, then restore the new owner's (or erase the slot
   * so nothing bleeds across sessions).
   */
  hooks(): SlotStateHooks {
    return {
      prepare: async ({ runtimeId, slotId, owner, previous }) => {
        if (!this.enabled(runtimeId)) return;
        const t0 = this.now();
        let saved = false;
        if (previous && !previous.startsWith("anon:")) {
          // A restarted server has an empty slot: saving it would overwrite
          // the previous owner's good file with nothing.
          const held = await this.slotTokens(runtimeId, slotId);
          if (held === null || held > 0) saved = (await this.save(runtimeId, slotId, previous)).ok;
        }
        let restored = false;
        if (!owner.startsWith("anon:") && this.hasSaved(runtimeId, owner)) {
          restored = (await this.restore(runtimeId, slotId, owner)).ok;
        }
        if (!restored && previous) await this.erase(runtimeId, slotId);
        return { saved, restored, ms: this.now() - t0 };
      },
      save: async ({ runtimeId, slotId, owner }) => {
        if (!this.enabled(runtimeId) || owner.startsWith("anon:")) return;
        const held = await this.slotTokens(runtimeId, slotId);
        if (held === 0) return;
        await this.save(runtimeId, slotId, owner);
      },
    };
  }
}
