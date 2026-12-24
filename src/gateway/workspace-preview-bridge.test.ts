import { describe, expect, it } from "vitest";

import {
  shouldFallBackToHeadless,
  workspaceDirectoryIdFromSession,
} from "./workspace-preview-bridge.js";

describe("workspace preview bridge headless fallback", () => {
  it("read ops fall back on ANY UI failure so the agent still gets an image", () => {
    for (const err of [
      "view not registered: workspace_preview. Available: nav, chat",
      "the preview pane is not showing a page yet",
      "snapshot failed",
      "the App Builder page is showing a different project",
      "",
    ]) {
      expect(shouldFallBackToHeadless("screenshot", err)).toBe(true);
      expect(shouldFallBackToHeadless("console", err)).toBe(true);
      expect(shouldFallBackToHeadless("dom", err)).toBe(true);
    }
  });

  it("interactive ops fall back only when no Workspace tab could take them", () => {
    expect(shouldFallBackToHeadless("click", "view not registered: workspace_preview")).toBe(true);
    expect(shouldFallBackToHeadless("highlight", "ui-control: no UI client connected.")).toBe(true);
    expect(shouldFallBackToHeadless("click", "no element matches #x")).toBe(false);
  });

  it("only workspace sessions map to a directory", () => {
    expect(workspaceDirectoryIdFromSession("agent:coder:workspace-abc")).toBe("abc");
    expect(workspaceDirectoryIdFromSession("agent:main:main")).toBeUndefined();
  });
});
