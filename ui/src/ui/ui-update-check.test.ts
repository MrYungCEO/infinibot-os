import { describe, expect, it } from "vitest";
import { currentEntryFromDocument, entryFromHtml } from "./ui-update-check";

describe("ui-update-check", () => {
  it("reads the entry bundle from index.html", () => {
    expect(entryFromHtml('<script type="module" crossorigin src="./assets/main-DHDGOu_Z.js"></script>')).toBe("main-DHDGOu_Z.js");
    expect(entryFromHtml("<html></html>")).toBeNull();
  });
  it("finds the running entry and its index URL under any base path", () => {
    const doc = {
      querySelectorAll: () => [{ src: "https://host.example/app/assets/vendor-x1.js" }, { src: "https://host.example/app/assets/main-xp9Sw4Uh.js" }],
    } as unknown as Document;
    expect(currentEntryFromDocument(doc)).toEqual({ entry: "main-xp9Sw4Uh.js", index: "https://host.example/app/" });
  });
});
