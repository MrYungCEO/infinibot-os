/**
 * Perception facade: picks the fastest structured source for a window, and
 * falls back to screenshot + vision only when no tree is available.
 *
 *   browser window + CDP endpoint   → cdp   (DOM + ARIA roles, page revisions)
 *   Linux                           → atspi (resident helper, per-window cache)
 *   Windows                         → uia   (resident PowerShell/.NET helper)
 *   otherwise / empty tree          → vision
 *
 * Also turns a snapshot into the compact text the brain reads, ranked so the
 * elements that match the task's words come first (short prompt → fast
 * prefill on Basalt).
 */

import type { DesktopAdapter, WindowRef } from "../control/adapter.js";
import { AtspiBackend } from "./atspi.js";
import type { BrainConfig } from "./brain.js";
import { CdpBackend, isBrowserWindow } from "./cdp.js";
import type { OpElement, OpSnapshot, PerceptionBackend } from "./types.js";
import { UiaBackend } from "./uia.js";
import { VisionBackend } from "./vision.js";

export interface PerceptionDeps {
  adapter: DesktopAdapter;
  brain: () => Promise<BrainConfig>;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Tests inject backends. */
  backends?: Partial<Record<"atspi" | "cdp" | "uia" | "vision", PerceptionBackend>>;
}

export class Perception {
  readonly atspi: PerceptionBackend | null;
  readonly cdp: CdpBackend | PerceptionBackend | null;
  readonly uia: PerceptionBackend | null;
  readonly vision: PerceptionBackend;
  private chosen = new Map<string, PerceptionBackend>();

  constructor(readonly deps: PerceptionDeps) {
    const env = deps.env ?? process.env;
    const platform = deps.platform ?? process.platform;
    const b = deps.backends ?? {};
    this.atspi = b.atspi ?? (platform === "linux" ? AtspiBackend.create(env) : null);
    this.uia = b.uia ?? (platform === "win32" ? UiaBackend.create(env) : null);
    const cdpUrl = env.INFINIBOT_OPERATOR_CDP || "http://127.0.0.1:9222";
    this.cdp = b.cdp ?? new CdpBackend(cdpUrl);
    this.vision = b.vision ?? new VisionBackend(deps.adapter, deps.brain);
  }

  /** Start resident helpers early (act-while-talking pre-warm). */
  async warm(): Promise<void> {
    const w = (x: PerceptionBackend | null) =>
      (x as { warm?: () => Promise<void> } | null)?.warm?.();
    await Promise.allSettled([w(this.atspi), w(this.uia)]);
  }

  async backendFor(w: WindowRef): Promise<PerceptionBackend> {
    const hit = this.chosen.get(w.id);
    if (hit) return hit;
    let b: PerceptionBackend | null = null;
    if (this.cdp && isBrowserWindow(w) && (await this.cdp.covers(w))) b = this.cdp;
    else if (this.uia && (await this.uia.covers(w))) b = this.uia;
    else if (this.atspi && (await this.atspi.covers(w))) b = this.atspi;
    if (b) this.chosen.set(w.id, b);
    // Vision is never sticky: a just-launched app registers its tree a moment later.
    return b ?? this.vision;
  }

  /**
   * Snapshot. An empty / failing AT-SPI or UIA tree falls back to vision for
   * this call only (the tree may fill in a moment later). An empty browser
   * page (about:blank, new tab) is a real answer: no vision.
   */
  async snapshot(
    w: WindowRef,
    opts: { fresh?: boolean } = {},
  ): Promise<{ snap: OpSnapshot; backend: PerceptionBackend }> {
    const b = await this.backendFor(w);
    try {
      const snap = await b.snapshot(w, opts);
      if (snap.elements.length > 0 || b === this.vision || b === this.cdp)
        return { snap, backend: b };
    } catch (e) {
      if (b === this.vision) throw e;
      if (b === this.cdp) this.chosen.delete(w.id);
    }
    return { snap: await this.vision.snapshot(w, opts), backend: this.vision };
  }

  /** After a launch: wait (bounded) until a structured source sees the window. */
  async waitStructured(w: WindowRef, timeoutMs = 2_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      this.chosen.delete(w.id);
      const b = await this.backendFor(w);
      if (b !== this.vision) {
        try {
          if ((await b.snapshot(w, { fresh: true })).elements.length > 0) return true;
        } catch {
          /* not ready */
        }
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  }

  forget(w: WindowRef): void {
    this.chosen.delete(w.id);
  }

  close(): void {
    for (const b of [this.atspi, this.uia, this.cdp, this.vision]) b?.close?.();
  }
}

const STOP = new Set([
  "the",
  "a",
  "an",
  "and",
  "then",
  "in",
  "on",
  "to",
  "of",
  "it",
  "that",
  "this",
  "my",
  "for",
  "from",
  "with",
  "please",
  "click",
  "open",
  "press",
  "button",
  "type",
  "and",
  "save",
]);

export function taskWords(task: string): string[] {
  return task
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1 && !STOP.has(w));
}

/** Keep the most relevant `limit` elements, in screen order. */
export function rankElements(els: OpElement[], task: string, limit = 80): OpElement[] {
  if (els.length <= limit) return els;
  const words = taskWords(task);
  const scored = els.map((e, i) => {
    const n = `${e.name} ${e.value ?? ""}`.toLowerCase();
    let s = 0;
    for (const w of words) if (n.includes(w)) s += 5;
    if (e.st?.includes("f")) s += 4;
    if (e.st?.includes("e") || /text|entry|search|combo/.test(e.role)) s += 3;
    if (/button|link|menu|tab/.test(e.role) && e.name) s += 1;
    if (!e.name && !e.value) s -= 2;
    return { e, i, s };
  });
  return scored
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.e);
}

const q = (s: string) => JSON.stringify(s);

/** One element → `e5 button "Export"` (+ value, flags). */
export function elementLine(e: OpElement): string {
  let s = `${e.id} ${e.role.replace(/\s+/g, "_")} ${q(e.name)}`;
  if (e.value && !e.secret) s += ` =${q(e.value.slice(0, 60))}`;
  if (e.st) s += ` [${e.st}]`;
  return s;
}

/** The compact screen description the brain reads. */
export function describeSnapshot(snap: OpSnapshot, task: string, limit = 80): string {
  const head = snap.window ? `Window: ${snap.window.app} ${q(snap.window.title)}` : "Window: none";
  const url = snap.url ? `\nURL: ${snap.url}` : "";
  const els = rankElements(snap.elements, task, limit);
  const more =
    snap.elements.length > els.length
      ? `\n(${snap.elements.length - els.length} less relevant elements hidden)`
      : "";
  return `${head}${url}\nElements:\n${els.map(elementLine).join("\n")}${more}`;
}
