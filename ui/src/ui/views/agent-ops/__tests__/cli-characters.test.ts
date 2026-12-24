import { describe, expect, it } from "vitest";
import {
  CharacterResolver,
  characterLayers,
  emptyCliCharacters,
  globToRegExp,
  matchesLabelPattern,
  mergeCliCharacters,
  normalizeCliCharacters,
  normalizeProfile,
  resolveCliCharacter,
} from "../cli-characters";
import { diffCustomization, emptyCustomization, mergeCustomization, normalizeCustomization } from "../mesh-customization";
import { suggestLabelPattern } from "../mesh-character-editor";
import { bindOfficeAgents } from "../../office3d/agent-binding";

const chars = mergeCliCharacters(emptyCliCharacters(), {
  backends: {
    codex: { outfit: "hoodie", glowColor: "#33ff66", bodyColor: "#111111", displayName: "Codex" },
    "claude-code": { sprite: "claude", tagColor: "#d97745" },
  },
  pinned: { main: { displayName: "Boss", accessory: "watch" } },
  labels: { "Office*": { bodyColor: "#222222" }, "Office3D*": { bodyColor: "#333333", accessory: "cap" } },
  runs: { "run-1": { displayName: "Neo", bodyColor: "#444444" } },
});

describe("resolver precedence: run > label > pinned > backend > default", () => {
  it("merges every level field by field", () => {
    const r = resolveCliCharacter(chars, { runId: "run-1", label: "Office3D engine", agentId: "main", coderBackend: "codex" });
    expect(r).toMatchObject({ displayName: "Neo", bodyColor: "#444444", accessory: "cap", outfit: "hoodie", glowColor: "#33ff66" });
    expect(r.sources).toEqual(["backend:codex", "label:Office*", "label:Office3D*", "run:run-1"]);
    expect(r.sig).toContain("bodyColor=#444444");
  });

  it("more specific label beats less specific; run beats label", () => {
    expect(resolveCliCharacter(chars, { label: "Office3D engine", coderBackend: "codex" }).bodyColor).toBe("#333333");
    expect(resolveCliCharacter(chars, { label: "Office tidy", coderBackend: "codex" }).bodyColor).toBe("#222222");
    expect(resolveCliCharacter(chars, { label: "Docs", coderBackend: "codex" }).bodyColor).toBe("#111111");
  });

  it("run override also matches by sessionKey", () => {
    const c = mergeCliCharacters(chars, { runs: { "agent:main:subagent:x": { displayName: "Trinity" } } });
    expect(resolveCliCharacter(c, { sessionKey: "agent:main:subagent:x", coderBackend: "codex" }).displayName).toBe("Trinity");
  });

  it("pinned profile applies to the pinned agent, not to CLI runs it spawned (unless pinned)", () => {
    expect(resolveCliCharacter(chars, { agentId: "main" }).displayName).toBe("Boss");
    expect(resolveCliCharacter(chars, { agentId: "main", coderBackend: "codex" }).displayName).toBe("Codex");
    expect(resolveCliCharacter(chars, { agentId: "main", coderBackend: "codex", pinned: true }).displayName).toBe("Boss");
  });

  it("isBuild without a backend counts as Claude Code; nothing configured = default", () => {
    expect(resolveCliCharacter(chars, { isBuild: true }).sprite).toBe("claude");
    const r = resolveCliCharacter(chars, { coderBackend: "gemini" });
    expect(r.sig).toBe("");
    expect(r.backend).toBe("gemini");
    expect(characterLayers(chars, { coderBackend: "gemini" })).toEqual([]);
  });
});

describe("label globs", () => {
  it("* / ? wildcards, case-insensitive, no wildcard = prefix", () => {
    expect(matchesLabelPattern("Office3D*", "office3d engine")).toBe(true);
    expect(matchesLabelPattern("*review*", "PR review pass")).toBe(true);
    expect(matchesLabelPattern("fix-??", "fix-12")).toBe(true);
    expect(matchesLabelPattern("fix-??", "fix-123")).toBe(false);
    expect(matchesLabelPattern("Mesh", "Mesh characters")).toBe(true);
    expect(matchesLabelPattern("a.b", "axb")).toBe(false);
    expect(globToRegExp("x(y)*").test("x(y)z")).toBe(true);
  });
  it("suggests a pattern from a label", () => {
    expect(suggestLabelPattern("Office3D engine fix")).toBe("Office3D*");
    expect(suggestLabelPattern("")).toBe("");
  });
});

describe("normalisation + patches", () => {
  it("drops invalid fields and unsafe urls", () => {
    expect(normalizeProfile({ bodyColor: "red", outfit: "tuxedo", imageUrl: "javascript:alert(1)", badge: "yes" })).toBeNull();
    expect(normalizeProfile({ bodyColor: "#ABC", imageUrl: "/office-assets/a.png", badge: false })).toEqual({ bodyColor: "#abc", imageUrl: "/office-assets/a.png", badge: false });
    expect(normalizeCliCharacters({ backends: { claude: { sprite: "claude" }, cobol: { sprite: "codex" } } }).backends).toEqual({ "claude-code": { sprite: "claude" } });
  });
  it("null clears a field, null entry removes, reset wipes", () => {
    let c = mergeCliCharacters(chars, { backends: { codex: { glowColor: null } } });
    expect(c.backends.codex?.glowColor).toBeUndefined();
    expect(c.backends.codex?.outfit).toBe("hoodie");
    c = mergeCliCharacters(c, { labels: { "Office*": null } });
    expect(Object.keys(c.labels)).toEqual(["Office3D*"]);
    expect(mergeCliCharacters(c, { reset: true })).toEqual(emptyCliCharacters());
  });
  it("rides inside MeshMapCustomization: merge, normalise, diff", () => {
    const base = emptyCustomization();
    const next = mergeCustomization(base, { cliCharacters: { backends: { opencode: { sprite: "opencode" } } } }, 5);
    expect(next.cliCharacters?.backends.opencode).toEqual({ sprite: "opencode" });
    expect(diffCustomization(base, next).characters).toBe(true);
    expect(diffCustomization(next, normalizeCustomization(JSON.parse(JSON.stringify(next)))).characters).toBe(false);
    const cleared = mergeCustomization(next, { cliCharacters: { backends: { opencode: null } } });
    expect(cleared.cliCharacters).toBeUndefined();
  });
});

describe("CharacterResolver cache", () => {
  it("memoises per subject and bumps version only on change", () => {
    const r = new CharacterResolver();
    expect(r.set(chars)).toBe(true);
    const v = r.version;
    expect(r.set(JSON.parse(JSON.stringify(chars)))).toBe(false);
    expect(r.version).toBe(v);
    const s = { runId: "run-1", coderBackend: "codex" };
    expect(r.resolve(s)).toBe(r.resolve({ ...s }));
    r.set(mergeCliCharacters(chars, { runs: { "run-1": { displayName: "Morpheus" } } }));
    expect(r.version).toBe(v + 1);
    expect(r.resolve(s).displayName).toBe("Morpheus");
  });
});

describe("3D office contractors wear the configured character", () => {
  it("applies run/label/backend look to CLI contractors", () => {
    const out = bindOfficeAgents({
      rows: [{ id: "main", name: "Main" }],
      runs: [{ sessionKey: "agent:x:subagent:1", agentId: "x", label: "Office3D engine", status: "running", runId: "r9", isBuild: true, coderBackend: "codex" }],
      characters: chars,
      now: 1,
    });
    const c = out.find((o) => o.contractor)!;
    expect(c.name).toBe("Codex");
    expect(c.skin).toMatchObject({ outfit: "hoodie", bodyColor: "#333333", accessory: "cap", displayName: "Codex" });
  });
});
