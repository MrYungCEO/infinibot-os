import { describe, expect, it } from "vitest";
import { resolveWorkspaceCapability, workspacePreviewSrc } from "./workspace-capability";

describe("resolveWorkspaceCapability", () => {
  it("Workspace is available everywhere — Cloud, SaaS gateway page, browser, desktop", () => {
    for (const env of [
      { cloudBuild: true, saasMode: true, hasNativePicker: false, gatewayBase: "https://t-1.fly.dev" },
      { cloudBuild: false, saasMode: true, hasNativePicker: false, gatewayBase: "" },
      { cloudBuild: false, saasMode: false, hasNativePicker: false, gatewayBase: "" },
      { cloudBuild: false, saasMode: false, hasNativePicker: true, gatewayBase: "" },
    ]) {
      expect(resolveWorkspaceCapability(env).available).toBe(true);
    }
  });

  it("Cloud: folders live on the cloud machine, previews are ticketed cross-site", () => {
    expect(
      resolveWorkspaceCapability({ cloudBuild: true, saasMode: true, hasNativePicker: false, gatewayBase: "https://t-1.fly.dev" }),
    ).toEqual({ available: true, surface: "cloud", folders: "cloud-machine", preview: "ticketed" });
  });

  it("plain browser on self-host: gateway folder browser, same-origin preview", () => {
    expect(
      resolveWorkspaceCapability({ cloudBuild: false, saasMode: false, hasNativePicker: false, gatewayBase: "" }),
    ).toEqual({ available: true, surface: "self-host", folders: "gateway-browser", preview: "same-origin" });
  });

  it("desktop app: native folder picker", () => {
    expect(
      resolveWorkspaceCapability({ cloudBuild: false, saasMode: false, hasNativePicker: true, gatewayBase: "" }).folders,
    ).toBe("native-picker");
  });
});

describe("workspacePreviewSrc", () => {
  it("same-origin: unchanged", () => {
    expect(workspacePreviewSrc("/api/workspace/preview/d1/index.html", { gatewayBase: "", ticket: null })).toBe(
      "/api/workspace/preview/d1/index.html",
    );
  });

  it("Cloud: absolute on the tenant gateway with the ticket mount", () => {
    expect(
      workspacePreviewSrc("/api/workspace/dev/d1/?_n=3", { gatewayBase: "https://t-1.fly.dev/", ticket: "abc.def" }),
    ).toBe("https://t-1.fly.dev/~wt/abc.def/api/workspace/dev/d1/?_n=3");
  });

  it("Cloud: waits (null) for the ticket instead of loading an unauthenticated frame", () => {
    expect(workspacePreviewSrc("/api/workspace/preview/d1/a.html", { gatewayBase: "https://t-1.fly.dev", ticket: null })).toBeNull();
  });

  it("user-set dev URLs and empty previews pass through", () => {
    expect(workspacePreviewSrc("http://localhost:5173/", { gatewayBase: "https://t.fly.dev", ticket: "x" })).toBe(
      "http://localhost:5173/",
    );
    expect(workspacePreviewSrc(null, { gatewayBase: "https://t.fly.dev", ticket: "x" })).toBeNull();
  });
});
