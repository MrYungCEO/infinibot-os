import { describe, expect, it } from "vitest";
import {
  WorkspaceFsError,
  breadcrumbs,
  guardPath,
  isDeniedPath,
  parentOf,
  slugifyWorkspaceName,
} from "./fs-guard.js";

const deny = (p: string, f: "posix" | "win32") => {
  try {
    guardPath(p, f);
    return null;
  } catch (e) {
    return e instanceof WorkspaceFsError ? e.code : "OTHER";
  }
};

describe("fs.list path guard (posix)", () => {
  it("accepts normal project folders and normalises", () => {
    expect(guardPath("/home/u/Desktop/Development/", "posix")).toBe("/home/u/Desktop/Development");
    expect(guardPath("/home/u//Desktop/./x", "posix")).toBe("/home/u/Desktop/x");
    expect(guardPath("/", "posix")).toBe("/");
  });
  it("rejects secrets dirs", () => {
    for (const p of [
      "/home/u/.ssh",
      "/home/u/.ssh/keys",
      "/home/u/.gnupg",
      "/home/u/.aws/credentials",
      "/home/u/.infinibot/secrets",
      "/home/u/.infinibot/secrets/x",
      "/home/u/.infinibot/federation",
      "/home/u/.config/gcloud",
      "/proc/1",
      "/root/.ssh",
    ]) {
      expect(deny(p, "posix"), p).toBe("DENIED");
    }
    expect(deny("/home/u/.infinibot/workspaces", "posix")).toBeNull();
  });
  it("rejects traversal into secrets after lexical resolution", () => {
    expect(deny("/home/u/Desktop/../.ssh", "posix")).toBe("DENIED");
    expect(deny("/home/u/Desktop/x/../../.infinibot/secrets", "posix")).toBe("DENIED");
    expect(deny("/home/u/.infinibot/workspaces/../vault", "posix")).toBe("DENIED");
  });
  it("rejects relative, NUL and empty paths", () => {
    expect(deny("home/u", "posix")).toBe("BAD_PATH");
    expect(deny("../etc", "posix")).toBe("BAD_PATH");
    expect(deny("/home/u\0/x", "posix")).toBe("BAD_PATH");
    expect(deny("   ", "posix")).toBe("BAD_PATH");
    expect(deny(undefined, "posix")).toBe("BAD_PATH");
  });
});

describe("fs.list path handling (windows)", () => {
  it("accepts drive-letter paths with either slash and normalises", () => {
    expect(guardPath("c:\\Users\\user\\Desktop", "win32")).toBe("C:\\Users\\user\\Desktop");
    expect(guardPath("C:/Users/user/", "win32")).toBe("C:\\Users\\user");
    expect(guardPath("D:", "win32")).toBe("D:\\");
    expect(guardPath("D:\\", "win32")).toBe("D:\\");
  });
  it("rejects UNC, device, relative and posix-style paths", () => {
    expect(deny("\\\\server\\share", "win32")).toBe("DENIED");
    expect(deny("\\\\?\\C:\\x", "win32")).toBe("DENIED");
    expect(deny("//server/share", "win32")).toBe("DENIED");
    expect(deny("Users\\x", "win32")).toBe("BAD_PATH");
    expect(deny("/home/u", "win32")).toBe("BAD_PATH");
  });
  it("rejects secrets (case-insensitive) and traversal", () => {
    expect(deny("C:\\Users\\me\\.ssh", "win32")).toBe("DENIED");
    expect(deny("C:\\Users\\me\\.SSH\\id", "win32")).toBe("DENIED");
    expect(deny("C:\\Users\\me\\.infinibot\\Secrets", "win32")).toBe("DENIED");
    expect(deny("C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Credentials", "win32")).toBe("DENIED");
    expect(deny("C:\\Windows\\System32\\config", "win32")).toBe("DENIED");
    expect(deny("C:\\Users\\me\\Desktop\\..\\.ssh", "win32")).toBe("DENIED");
    expect(deny("C:\\Users\\me\\.infinibot\\workspaces", "win32")).toBeNull();
  });
  it("breadcrumbs and parents use backslashes and stop at the drive", () => {
    expect(breadcrumbs("C:\\Users\\me\\dev", "win32")).toEqual([
      { name: "C:\\", path: "C:\\" },
      { name: "Users", path: "C:\\Users" },
      { name: "me", path: "C:\\Users\\me" },
      { name: "dev", path: "C:\\Users\\me\\dev" },
    ]);
    expect(parentOf("C:\\Users", "win32")).toBe("C:\\");
    expect(parentOf("C:\\", "win32")).toBeNull();
    expect(parentOf("/", "posix")).toBeNull();
    expect(breadcrumbs("/home/u", "posix").map((c) => c.path)).toEqual(["/", "/home", "/home/u"]);
  });
  it("isDeniedPath is flavour aware", () => {
    expect(isDeniedPath("C:\\x\\.aws", "win32")).toBe(true);
    expect(isDeniedPath("/x/.aws", "posix")).toBe(true);
    expect(isDeniedPath("/x/aws", "posix")).toBe(false);
  });
});

describe("slugifyWorkspaceName", () => {
  it("slugifies and validates", () => {
    expect(slugifyWorkspaceName("explorer-test")).toEqual({ ok: true, slug: "explorer-test" });
    expect(slugifyWorkspaceName("My Cool App!")).toEqual({ ok: true, slug: "my-cool-app" });
    expect(slugifyWorkspaceName("Café Étoile")).toEqual({ ok: true, slug: "cafe-etoile" });
    for (const bad of [
      "",
      "   ",
      "a/b",
      "..",
      "a..b",
      "a\\b",
      "!!!",
      "CON",
      "nul.txt",
      "x".repeat(81),
    ]) {
      expect(slugifyWorkspaceName(bad).ok, bad).toBe(false);
    }
  });
});
