/**
 * Last-resort perception: a screenshot of the window + vision grounding, ONLY
 * when no accessibility tree / CDP page is available (games, canvas apps,
 * Electron apps with a11y off). The local brain (Basalt Qwen4, image input)
 * lists the visible controls with pixel boxes; those become the same compact
 * element list, so the loop above does not care where elements came from.
 * Acting is pointer-only (act() throws → the executor clicks the centre).
 */

import fs from "node:fs";

import type { DesktopAdapter, Rect, WindowRef } from "../control/adapter.js";
import { completeText, type BrainConfig } from "./brain.js";
import type { OpElement, OpSnapshot, PerceptionBackend } from "./types.js";

/** Width / height from a PNG header. */
export function pngSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24 || buf.readUInt32BE(12) !== 0x49484452) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

export const VISION_PROMPT =
  "List every visible clickable or editable control in this window screenshot. " +
  'One JSON object per line: {"role":"button|link|textbox|menuitem|tab|checkbox|icon","name":"visible text or icon meaning","x":left,"y":top,"w":width,"h":height} ' +
  "in image pixels. At most 60 lines. No prose.";

/** Model lines → elements in global coordinates. */
export function visionLinesToElements(
  text: string,
  region: Rect,
  imgW: number,
  imgH: number,
): OpElement[] {
  const sx = region.width / Math.max(1, imgW);
  const sy = region.height / Math.max(1, imgH);
  const out: OpElement[] = [];
  for (const line of text.split("\n")) {
    const s = line.trim().replace(/,\s*$/, "");
    if (!s.startsWith("{")) continue;
    try {
      const o = JSON.parse(s) as {
        role?: string;
        name?: string;
        x?: number;
        y?: number;
        w?: number;
        h?: number;
      };
      if ([o.x, o.y, o.w, o.h].some((v) => typeof v !== "number" || !Number.isFinite(v))) continue;
      out.push({
        id: `v${out.length + 1}`,
        role: String(o.role ?? "control"),
        name: String(o.name ?? "").slice(0, 80),
        rect: {
          x: Math.round(region.x + o.x! * sx),
          y: Math.round(region.y + o.y! * sy),
          width: Math.max(4, Math.round(o.w! * sx)),
          height: Math.max(4, Math.round(o.h! * sy)),
        },
      });
    } catch {
      /* skip junk */
    }
  }
  return out;
}

export class VisionBackend implements PerceptionBackend {
  readonly source = "vision" as const;
  private rev = 0;

  constructor(
    private readonly adapter: DesktopAdapter,
    private readonly brain: () => Promise<BrainConfig>,
  ) {}

  async covers(w: WindowRef): Promise<boolean> {
    return !!w.rect && this.adapter.capabilities.has("screenshot");
  }

  async snapshot(w: WindowRef): Promise<OpSnapshot> {
    const t0 = Date.now();
    const region = w.rect ?? (await this.adapter.windowRect(w));
    if (!region) throw new Error("window has no rect to capture");
    const shot = await this.adapter.screenshot({ region });
    const buf = fs.readFileSync(shot.path);
    try {
      fs.unlinkSync(shot.path);
    } catch {
      /* temp */
    }
    const size = pngSize(buf) ?? { width: region.width, height: region.height };
    const text = await completeText(await this.brain(), [
      {
        role: "user",
        content: [
          {
            type: "image_url",
            image_url: { url: `data:image/png;base64,${buf.toString("base64")}` },
          },
          { type: "text", text: VISION_PROMPT },
        ],
      },
    ]);
    this.rev++;
    return {
      source: "vision",
      window: {
        id: w.id,
        title: w.title,
        app: w.app,
        ...(w.pid ? { pid: w.pid } : {}),
        rect: region,
      },
      elements: visionLinesToElements(text, region, size.width, size.height),
      rev: this.rev,
      truncated: false,
      ms: Date.now() - t0,
    };
  }

  async act(): Promise<{ done: boolean; via: string }> {
    throw new Error("vision elements are pointer-only");
  }

  async waitChange(_w: WindowRef, sinceRev: number, timeoutMs: number) {
    await new Promise((r) => setTimeout(r, Math.min(timeoutMs, 250)));
    return { changed: true, rev: sinceRev + 1 };
  }
}
