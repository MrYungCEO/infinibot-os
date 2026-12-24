/**
 * Windows perception: UI Automation through ONE resident PowerShell helper
 * (scripts/desktop-operator/uia-helper.ps1, compiled C# inside, DPI aware v2).
 * Same JSON-lines protocol and element shape as the AT-SPI helper, but bounds
 * are already global PHYSICAL px (the DesktopAdapter's Windows coordinate space).
 */

import type { WindowRef } from "../control/adapter.js";
import { helperScript } from "./atspi.js";
import { JsonLineWorker } from "./json-worker.js";
import type { ElementAction, OpElement, OpSnapshot, PerceptionBackend } from "./types.js";

interface RawUiaSnap {
  window: { wid: string; name: string; pid: number; rect?: number[] } | null;
  elements: Array<{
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
  }>;
  rev: number;
  truncated: boolean;
}

export function uiaToSnapshot(raw: RawUiaSnap, w: WindowRef, ms: number): OpSnapshot {
  return {
    source: "uia",
    window: raw.window
      ? {
          id: raw.window.wid,
          title: raw.window.name,
          app: w.app,
          pid: raw.window.pid,
          ...(raw.window.rect && raw.window.rect.length === 4
            ? {
                rect: {
                  x: raw.window.rect[0],
                  y: raw.window.rect[1],
                  width: raw.window.rect[2],
                  height: raw.window.rect[3],
                },
              }
            : {}),
        }
      : null,
    elements: raw.elements.map((e) => ({
      id: e.id,
      role: e.role,
      name: e.name,
      rect: { x: e.x, y: e.y, width: e.w, height: e.h },
      ...(e.st ? { st: e.st } : {}),
      ...(e.value ? { value: e.value } : {}),
      ...(e.secret ? { secret: true } : {}),
    })),
    rev: raw.rev,
    truncated: raw.truncated,
    ms,
  };
}

export class UiaBackend implements PerceptionBackend {
  readonly source = "uia" as const;

  constructor(private readonly worker: JsonLineWorker) {}

  static create(env: NodeJS.ProcessEnv = process.env): UiaBackend {
    const ps = env.INFINIBOT_OPERATOR_POWERSHELL || "powershell.exe";
    return new UiaBackend(
      new JsonLineWorker(
        JsonLineWorker.spawner(
          ps,
          [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            helperScript("uia-helper.ps1"),
          ],
          env,
        ),
        "UIA",
        15_000,
      ),
    );
  }

  warm(): Promise<void> {
    return this.worker.warm();
  }

  async covers(w: WindowRef): Promise<boolean> {
    return /^\d+$/.test(w.id);
  }

  async snapshot(w: WindowRef, opts: { maxNodes?: number } = {}): Promise<OpSnapshot> {
    const t0 = Date.now();
    const raw = (await this.worker.call(
      "snapshot",
      {
        hwnd: Number(w.id),
        ...(w.pid ? { pid: w.pid } : {}),
        ...(opts.maxNodes ? { maxNodes: opts.maxNodes } : {}),
      },
      6_000,
    )) as unknown as RawUiaSnap;
    return uiaToSnapshot(raw, w, Date.now() - t0);
  }

  async act(_w: WindowRef, el: OpElement, action: ElementAction, text?: string) {
    if (el.secret && (action === "set_text" || action === "insert_text"))
      throw new Error("refusing to type into a password field");
    const r = await this.worker.call(
      "act",
      { el: el.id, action, ...(text !== undefined ? { text } : {}) },
      4_000,
    );
    return { done: r.done === true, via: String(r.via ?? "uia") };
  }

  async waitChange(_w: WindowRef, sinceRev: number, timeoutMs: number) {
    const r = await this.worker.call("wait_change", { sinceRev, timeoutMs }, timeoutMs + 1_500);
    return { changed: r.changed === true, rev: Number(r.rev ?? sinceRev) };
  }

  close(): void {
    this.worker.kill();
  }
}
