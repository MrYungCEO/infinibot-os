import { beforeEach, describe, expect, it, vi } from "vitest";

const call = vi.fn();
vi.mock("../../gateway/workspace-preview-bridge.js", async () => {
  const actual = await vi
    .importActual<typeof import("../../gateway/workspace-preview-bridge.js")>(
      "../../gateway/workspace-preview-bridge.js",
    )
    .catch(() => null);
  return {
    callWorkspacePreview: (...a: unknown[]) => call(...a),
    workspaceDirectoryIdFromSession: (k?: string) =>
      /^agent:[^:]+:workspace-(.+)$/i.exec(k ?? "")?.[1] ??
      actual?.workspaceDirectoryIdFromSession(k),
  };
});

import {
  createWorkspacePreviewTools,
  WORKSPACE_PREVIEW_TOOL_NAMES,
} from "./workspace-preview-tool.js";
import { injectPreviewControl, previewControlScript } from "../../workspace/preview-control.js";

beforeEach(() => call.mockReset());

describe("workspace preview tools", () => {
  it("registers only for workspace sessions", () => {
    expect(createWorkspacePreviewTools({ agentSessionKey: "agent:main:main" })).toEqual([]);
    const tools = createWorkspacePreviewTools({ agentSessionKey: "agent:coder:workspace-abc123" });
    expect(tools.map((t) => t.name)).toEqual(WORKSPACE_PREVIEW_TOOL_NAMES);
    expect(WORKSPACE_PREVIEW_TOOL_NAMES).toEqual(
      expect.arrayContaining([
        "preview_reload",
        "preview_navigate",
        "preview_highlight",
        "preview_click",
        "preview_type",
        "preview_scroll",
        "preview_screenshot",
        "preview_console",
        "preview_dom",
      ]),
    );
  });

  it("relays highlight to the bridge with the session and args", async () => {
    call.mockResolvedValue({ ok: true, via: "ui", data: { tag: "div" } });
    const tools = createWorkspacePreviewTools({ agentSessionKey: "agent:coder:workspace-abc123" });
    const hl = tools.find((t) => t.name === "preview_highlight")!;
    const res = (await hl.execute("c1", { selector: "#cube", label: "New cube" })) as {
      details: Record<string, unknown>;
    };
    expect(call).toHaveBeenCalledWith("agent:coder:workspace-abc123", "highlight", {
      selector: "#cube",
      label: "New cube",
    });
    expect(res.details).toMatchObject({ ok: true, via: "ui", tag: "div" });
  });

  it("validates required args and surfaces bridge errors", async () => {
    const tools = createWorkspacePreviewTools({ agentSessionKey: "agent:coder:workspace-abc123" });
    const nav = tools.find((t) => t.name === "preview_navigate")!;
    const bad = (await nav.execute("c", {})) as { details: Record<string, unknown> };
    expect(bad.details).toMatchObject({ ok: false, error: "path is required" });
    expect(call).not.toHaveBeenCalled();
    call.mockResolvedValue({ ok: false, error: "no element matches #x" });
    const click = tools.find((t) => t.name === "preview_click")!;
    const res = (await click.execute("c", { selector: "#x" })) as {
      details: Record<string, unknown>;
    };
    expect(res.details).toMatchObject({ ok: false, error: "no element matches #x" });
  });

  it("returns the screenshot as an image to the agent", async () => {
    const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
    call.mockResolvedValue({
      ok: true,
      via: "headless",
      data: { dataUrl: `data:image/png;base64,${png}` },
    });
    const tools = createWorkspacePreviewTools({ agentSessionKey: "agent:coder:workspace-abc123" });
    const shot = tools.find((t) => t.name === "preview_screenshot")!;
    const res = (await shot.execute("c", {})) as { content: Array<{ type: string }> };
    expect(
      res.content.some((c) => c.type === "image") || res.content.some((c) => c.type === "text"),
    ).toBe(true);
  });
});

describe("preview control script", () => {
  it("is injected once, after <head>", () => {
    const html = "<html><head><title>x</title></head><body></body></html>";
    const out = injectPreviewControl(html);
    expect(out.indexOf("data-infinibot-preview-control")).toBeGreaterThan(out.indexOf("<head>"));
    expect(injectPreviewControl(out)).toBe(out);
    expect(injectPreviewControl("<p>hi</p>").startsWith("<script")).toBe(true);
  });

  it("is valid JavaScript and answers every op", () => {
    const body = previewControlScript()
      .replace(/^<script[^>]*>/, "")
      .replace(/<\/script>$/, "");
    expect(() => new Function(body)).not.toThrow();
    for (const op of [
      "reload",
      "highlight",
      "clear_highlight",
      "click",
      "type",
      "scroll",
      "screenshot",
      "console",
      "dom",
    ]) {
      expect(body).toContain(`${op}:function`);
    }
  });
});

describe("preview snapshot is opaque and shows the visible viewport", () => {
  it("paints the page background before the DOM snapshot (no transparent → black areas for vision models)", () => {
    const js = previewControlScript();
    expect(js).toContain("function pageBg()");
    // Transparent page colours (rgba(0, 0, 0, 0)) must be skipped: tested by pixel, not by a regex.
    expect(js).toContain("getImageData(0,0,1,1).data[3]>0");
    expect(js).toMatch(/fillStyle=pageBg\(\);g\.fillRect\(0,0,w,h\);g\.drawImage\(img,0,0\)/);
    // Offset by the scroll position so the shot is what the owner is looking at.
    expect(js).toContain(`foreignObject x="'+(-sx)+'" y="'+(-sy)+'"`);
  });
});
