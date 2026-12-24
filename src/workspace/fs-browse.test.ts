import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkspaceFolder, listDirectory } from "./fs-browse.js";

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wsfs-"));
  fs.mkdirSync(path.join(tmp, "app", ".git"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "app", "package.json"),
    JSON.stringify({ scripts: { dev: "vite" }, devDependencies: { vite: "^5" } }),
  );
  fs.mkdirSync(path.join(tmp, "plain"));
  fs.mkdirSync(path.join(tmp, ".hidden"));
  fs.mkdirSync(path.join(tmp, ".ssh"));
  fs.writeFileSync(path.join(tmp, "notes.txt"), "secret contents");
  fs.symlinkSync(path.join(tmp, ".ssh"), path.join(tmp, "sneaky"));
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("listDirectory", () => {
  it("lists folders with git + framework metadata, hides dotfiles and secrets, no file contents", () => {
    const res = listDirectory(tmp);
    const names = res.entries.map((e) => e.name);
    expect(names).toEqual(["app", "plain"]);
    const app = res.entries[0]!;
    expect(app.isGit).toBe(true);
    expect(app.framework).toBe("Vite");
    expect(app.devScript).toBe("dev");
    expect(JSON.stringify(res)).not.toContain("secret contents");
  });
  it("showHidden reveals dot folders but never secrets dirs; symlink into secrets is dropped", () => {
    const names = listDirectory(tmp, { showHidden: true }).entries.map((e) => e.name);
    expect(names).toContain(".hidden");
    expect(names).not.toContain(".ssh");
    expect(names).not.toContain("sneaky");
  });
  it("filters by query and can include files", () => {
    expect(listDirectory(tmp, { query: "pla" }).entries.map((e) => e.name)).toEqual(["plain"]);
    const withFiles = listDirectory(tmp, { includeFiles: true }).entries;
    expect(withFiles.find((e) => e.name === "notes.txt")?.kind).toBe("file");
  });
  it("refuses secrets, traversal into them, symlink targets, files and missing paths", () => {
    expect(() => listDirectory(path.join(tmp, ".ssh"))).toThrow(/credentials/);
    expect(() => listDirectory(path.join(tmp, "plain", "..", ".ssh"))).toThrow(/credentials/);
    expect(() => listDirectory(path.join(tmp, "sneaky"))).toThrow(/credentials/);
    expect(() => listDirectory(path.join(tmp, "notes.txt"))).toThrow(/not a folder/);
    expect(() => listDirectory(path.join(tmp, "nope"))).toThrow(/does not exist/);
  });
});

describe("createWorkspaceFolder", () => {
  it("creates a folder with git init + initial commit, template, and suffixes collisions", () => {
    const a = createWorkspaceFolder({ name: "Explorer Test", root: tmp, templateId: "html" });
    expect(a.path).toBe(path.join(tmp, "explorer-test"));
    expect(a.git.initialized).toBe(true);
    expect(a.git.commit).toMatch(/^[0-9a-f]{7,}$/);
    expect(fs.existsSync(path.join(a.path, "index.html"))).toBe(true);
    const log = execFileSync("git", ["log", "--oneline"], { cwd: a.path, encoding: "utf8" });
    expect(log).toContain("Initial commit");
    const b = createWorkspaceFolder({ name: "explorer-test", root: tmp });
    expect(b.collided).toBe(true);
    expect(b.slug).toBe("explorer-test-2");
    expect(() =>
      createWorkspaceFolder({ name: "explorer-test", root: tmp, onCollision: "error" }),
    ).toThrow(/already exists/);
    expect(() => createWorkspaceFolder({ name: "../evil", root: tmp })).toThrow(/slashes/);
  });
});
