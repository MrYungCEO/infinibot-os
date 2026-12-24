import { describe, expect, it } from "vitest";
import { appAssetUrl, withAppBase } from "./app-base";

describe("withAppBase", () => {
  it("is the identity at the root", () => {
    expect(withAppBase("/setup?view=coders", "")).toBe("/setup?view=coders");
  });

  it("prefixes app routes, keeping query, hash and nested segments", () => {
    expect(withAppBase("/setup?view=coders", "/app")).toBe("/app/setup?view=coders");
    expect(withAppBase("/oversight#review-1", "/app")).toBe("/app/oversight#review-1");
    expect(withAppBase("/chat/abc", "/app")).toBe("/app/chat/abc");
    expect(withAppBase("/solatrix/discovery", "/app")).toBe("/app/solatrix/discovery");
    expect(withAppBase("/tasks/fix-it--123", "/app")).toBe("/app/tasks/fix-it--123");
  });

  it("leaves server paths, based, relative and absolute URLs alone", () => {
    for (const u of ["/api/health", "/fleet/resolve", "/app/mesh", "/app", "/app?x=1", "mesh", "https://x.dev/mesh", "//x.dev/mesh", "/vad/x.onnx"]) {
      expect(withAppBase(u, "/app")).toBe(u);
    }
    // "/apps" is an app route, not the /app base.
    expect(withAppBase("/apps", "/app")).toBe("/app/apps");
  });

  it("maps / only for history navigation", () => {
    expect(withAppBase("/", "/app")).toBe("/");
    expect(withAppBase("/", "/app", true)).toBe("/app/");
    expect(withAppBase("/?tab=x", "/app", true)).toBe("/app/?tab=x");
  });
});
