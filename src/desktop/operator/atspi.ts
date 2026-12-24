/**
 * Linux perception: the AT-SPI accessibility tree through ONE resident Python
 * helper (scripts/desktop-operator/atspi-helper.py). The helper caches the
 * tree per window and drops the cache on AT-SPI events, so a repeat snapshot
 * with no change costs ~0 ms and "did my click do anything" is an event wait,
 * not a screenshot.
 *
 * Wayland has no global coordinates: AT-SPI WINDOW-relative extents plus the
 * compositor's window origin (DesktopAdapter.listWindows rect) give global
 * bounds. GTK4 client-side shadows are removed using the frame size.
 */

import fs from "node:fs";
import path from "node:path";
import url from "node:url";

import type { Rect, WindowRef } from "../control/adapter.js";
import { JsonLineWorker } from "./json-worker.js";
import type { ElementAction, OpElement, OpSnapshot, PerceptionBackend } from "./types.js";

export function helperScript(name: string): string {
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "..", "..", "..", "scripts", "desktop-operator", name),
    path.resolve(here, "..", "..", "..", "..", "scripts", "desktop-operator", name),
    path.resolve(here, "..", "scripts", "desktop-operator", name),
    path.resolve(process.cwd(), "scripts", "desktop-operator", name),
  ];
  return candidates.find((c) => fs.existsSync(c)) ?? candidates[candidates.length - 1];
}

export interface RawEl {
  id: string;
  role: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  st?: string;
  value?: string;
  secret?: boolean;
}

export interface RawSnap {
  window: { wid: string; name: string; pid: number; app: string; frame?: number[] | null } | null;
  rev: number;
  elements: RawEl[];
  truncated: boolean;
  ms?: number;
  cached?: boolean;
}

/** Offset that maps WINDOW-relative AT-SPI coords onto the compositor rect (CSD shadow trim). */
export function frameOffset(
  frame: number[] | null | undefined,
  rect: Rect | undefined,
): { dx: number; dy: number } {
  if (!rect) return { dx: 0, dy: 0 };
  if (!frame || frame.length < 4) return { dx: rect.x, dy: rect.y };
  const [, , fw, fh] = frame;
  const sx = fw > rect.width ? Math.round((fw - rect.width) / 2) : 0;
  const sy = fh > rect.height ? Math.round((fh - rect.height) / 2) : 0;
  return { dx: rect.x - sx, dy: rect.y - sy };
}

/**
 * GTK4 reports a widget's AT-SPI origin at its centred child's origin (a
 * button's extents start where its label starts). When the next node (DFS
 * order = first child) has the same origin and name but is smaller, pull the
 * parent back by half the size difference so the ring sits on the real widget.
 */
export function fixCentredChildOrigin(els: RawSnap["elements"]): RawSnap["elements"] {
  return els.map((e, i) => {
    const c = els[i + 1];
    if (
      !c ||
      c.x !== e.x ||
      c.y !== e.y ||
      c.name !== e.name ||
      !e.name ||
      c.w >= e.w ||
      c.h > e.h ||
      c.role !== "label"
    )
      return e;
    return { ...e, x: e.x - Math.round((e.w - c.w) / 2), y: e.y - Math.round((e.h - c.h) / 2) };
  });
}

export function rawToSnapshot(raw: RawSnap, w: WindowRef, ms: number): OpSnapshot {
  const { dx, dy } = frameOffset(raw.window?.frame, w.rect);
  const elements: OpElement[] = fixCentredChildOrigin(raw.elements).map((e) => ({
    id: e.id,
    role: e.role,
    name: e.name,
    rect: { x: e.x + dx, y: e.y + dy, width: e.w, height: e.h },
    ...(e.st ? { st: e.st } : {}),
    ...(e.value ? { value: e.value } : {}),
    ...(e.secret || e.role === "password text" ? { secret: true } : {}),
  }));
  return {
    source: "atspi",
    window: raw.window
      ? {
          id: raw.window.wid,
          title: raw.window.name,
          app: raw.window.app,
          pid: raw.window.pid,
          ...(w.rect ? { rect: w.rect } : {}),
        }
      : null,
    elements,
    rev: raw.rev,
    truncated: raw.truncated,
    ms,
    ...(raw.cached ? { cached: true } : {}),
  };
}

export class AtspiBackend implements PerceptionBackend {
  readonly source = "atspi" as const;
  private wids = new Map<string, string>();

  constructor(private readonly worker: JsonLineWorker) {}

  static create(env: NodeJS.ProcessEnv = process.env): AtspiBackend {
    const py = env.INFINIBOT_OPERATOR_PYTHON || "python3";
    return new AtspiBackend(
      new JsonLineWorker(
        JsonLineWorker.spawner(py, [helperScript("atspi-helper.py")], env),
        "AT-SPI",
      ),
    );
  }

  warm(): Promise<void> {
    return this.worker.warm();
  }

  private sel(w: WindowRef): Record<string, unknown> {
    const wid = this.wids.get(w.id);
    return {
      ...(wid ? { wid } : {}),
      ...(w.pid ? { pid: w.pid } : {}),
      ...(w.title ? { title: w.title.slice(0, 60) } : {}),
    };
  }

  async covers(w: WindowRef): Promise<boolean> {
    if (!w.pid) return false;
    try {
      const r = (await this.worker.call("apps", {}, 2_000)) as {
        apps?: Array<{ pid: number; windows: unknown[] }>;
      };
      return !!r.apps?.some((a) => a.pid === w.pid && a.windows.length > 0);
    } catch {
      return false;
    }
  }

  async snapshot(
    w: WindowRef,
    opts: { fresh?: boolean; maxNodes?: number } = {},
  ): Promise<OpSnapshot> {
    const t0 = Date.now();
    let raw = (await this.worker.call(
      "snapshot",
      {
        ...this.sel(w),
        ...(opts.fresh ? { fresh: true } : {}),
        ...(opts.maxNodes ? { maxNodes: opts.maxNodes } : {}),
      },
      4_000,
    )) as unknown as RawSnap;
    if (!raw.window && w.title) {
      // Title changed (e.g. "Untitled" → "notes.txt"): match by pid only.
      raw = (await this.worker.call("snapshot", { pid: w.pid }, 4_000)) as unknown as RawSnap;
    }
    if (raw.window) this.wids.set(w.id, raw.window.wid);
    return rawToSnapshot(raw, w, Date.now() - t0);
  }

  async act(w: WindowRef, el: OpElement, action: ElementAction, text?: string) {
    if (el.secret && (action === "set_text" || action === "insert_text"))
      throw new Error("refusing to type into a password field");
    const r = await this.worker.call(
      "act",
      { el: el.id, action, ...(text !== undefined ? { text } : {}) },
      3_000,
    );
    return { done: r.done === true, via: String(r.via ?? "atspi") };
  }

  async waitChange(w: WindowRef, sinceRev: number, timeoutMs: number) {
    const wid = this.wids.get(w.id);
    const r = await this.worker.call(
      "wait_change",
      { ...(wid ? { wid } : {}), sinceRev, timeoutMs },
      timeoutMs + 1_000,
    );
    return { changed: r.changed === true, rev: Number(r.rev ?? sinceRev) };
  }

  close(): void {
    this.worker.kill();
  }
}
