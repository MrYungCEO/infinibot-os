import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { mergeCliCharacters, normalizeBackend, resolveCliCharacter } from "./cli-characters.js";
import { OfficeStore, OfficeStoreError } from "./store.js";

describe("cli characters — merge", () => {
  it("merges per field; null clears a field; null entry removes the profile", () => {
    let c = mergeCliCharacters(undefined, {
      backends: { codex: { outfit: "hoodie", glowColor: "#33ff66" } },
    });
    c = mergeCliCharacters(c, { backends: { codex: { bodyColor: "#112233" } } });
    expect(c.backends.codex).toEqual({
      outfit: "hoodie",
      glowColor: "#33ff66",
      bodyColor: "#112233",
    });
    c = mergeCliCharacters(c, { backends: { codex: { glowColor: null } } });
    expect(c.backends.codex).toEqual({ outfit: "hoodie", bodyColor: "#112233" });
    c = mergeCliCharacters(c, { backends: { codex: null } });
    expect(c.backends.codex).toBeUndefined();
  });

  it("accepts loose backend names and rejects unknown ones", () => {
    expect(normalizeBackend("Claude Code")).toBe("claude-code");
    expect(normalizeBackend("codex_coder")).toBe("codex");
    const c = mergeCliCharacters(undefined, { backends: { claude: { sprite: "claude" } } });
    expect(c.backends["claude-code"]).toEqual({ sprite: "claude" });
    expect(() =>
      mergeCliCharacters(undefined, { backends: { cobol: { sprite: "claude" } } }),
    ).toThrow(/unknown CLI backend/);
  });

  it("caps runs to the newest entries", () => {
    let c = mergeCliCharacters(undefined, {});
    for (let i = 0; i < 205; i++)
      c = mergeCliCharacters(c, { runs: { [`run-${i}`]: { displayName: `R${i}` } } });
    expect(Object.keys(c.runs)).toHaveLength(200);
    expect(c.runs["run-0"]).toBeUndefined();
    expect(c.runs["run-204"]).toEqual({ displayName: "R204" });
  });
});

describe("cli characters — resolution precedence", () => {
  const chars = mergeCliCharacters(undefined, {
    backends: {
      codex: { outfit: "hoodie", bodyColor: "#111111", glowColor: "#00ff00", displayName: "Codex" },
    },
    pinned: { main: { displayName: "Boss", outfit: "suit" } },
    labels: {
      "Office*": { bodyColor: "#222222" },
      "Office3D*": { bodyColor: "#333333", accessory: "cap" },
    },
    runs: { r1: { displayName: "Neo", bodyColor: "#444444" } },
  });

  it("run > label (most specific) > pinned > backend", () => {
    const r = resolveCliCharacter(chars, {
      backend: "codex",
      label: "Office3D engine",
      runId: "r1",
      agentId: "main",
    });
    expect(r).toMatchObject({
      outfit: "hoodie",
      glowColor: "#00ff00",
      accessory: "cap",
      bodyColor: "#444444",
      displayName: "Neo",
    });
    expect(r.sources).toEqual(["backend:codex", "label:Office*", "label:Office3D*", "run:r1"]);
    const noRun = resolveCliCharacter(chars, { backend: "codex", label: "Office3D engine" });
    expect(noRun.bodyColor).toBe("#333333");
    expect(resolveCliCharacter(chars, { backend: "codex", label: "Office tidy" }).bodyColor).toBe(
      "#222222",
    );
  });

  it("pinned profile styles the pinned agent itself, not CLI runs it spawned", () => {
    expect(resolveCliCharacter(chars, { agentId: "main" })).toMatchObject({
      displayName: "Boss",
      outfit: "suit",
    });
    expect(resolveCliCharacter(chars, { agentId: "main", backend: "codex" }).displayName).toBe(
      "Codex",
    );
    expect(
      resolveCliCharacter(chars, { agentId: "main", backend: "codex", pinned: true }).displayName,
    ).toBe("Boss");
  });

  it("nothing configured → empty profile (renderer default)", () => {
    expect(resolveCliCharacter(chars, { backend: "gemini", label: "x" })).toEqual({ sources: [] });
  });
});

describe("cli characters — persistence", () => {
  let dir: string;
  let store: OfficeStore;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-chars-"));
    store = new OfficeStore(dir);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("round-trips through mesh-customization.json and keeps other fields", () => {
    store.patchMesh({ themeId: "matrix", agentImages: { main: "/office-assets/a.png" } });
    store.patchMesh({
      cliCharacters: { backends: { opencode: { sprite: "opencode", tagColor: "#ff00aa" } } },
    });
    const reloaded = new OfficeStore(dir).getMesh();
    expect(reloaded.themeId).toBe("matrix");
    expect(reloaded.agentImages.main).toBe("/office-assets/a.png");
    expect(reloaded.cliCharacters?.backends.opencode).toEqual({
      sprite: "opencode",
      tagColor: "#ff00aa",
    });
    store.patchMesh({ cliCharacters: { reset: true } });
    expect(new OfficeStore(dir).getMesh().cliCharacters).toBeUndefined();
  });

  it("a corrupt characters block never blanks the rest of the customization", () => {
    store.patchMesh({ themeId: "gold" });
    const file = path.join(dir, "office", "mesh-customization.json");
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    raw.cliCharacters = { backends: { codex: { bodyColor: "not-a-colour" } } };
    fs.writeFileSync(file, JSON.stringify(raw));
    const m = new OfficeStore(dir).getMesh();
    expect(m.themeId).toBe("gold");
    expect(m.cliCharacters).toBeUndefined();
  });

  it("rejects an unknown backend with a store error", () => {
    expect(() =>
      store.patchMesh({ cliCharacters: { backends: { cobol: { sprite: "claude" } } } }),
    ).toThrow(OfficeStoreError);
  });
});
