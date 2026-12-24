import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { cliChatAttachmentNote, materializeCliChatAttachments } from "./cli-chat-attachments.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "ib-cli-att-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("CLI-mode chat attachments", () => {
  it("writes base64 uploads as files and lists them for the CLI", async () => {
    const files = await materializeCliChatAttachments(
      [
        {
          mimeType: "image/png",
          fileName: "shot.png",
          content: Buffer.from("PNG").toString("base64"),
        },
        { mimeType: "text/plain", content: Buffer.from("hello").toString("base64") },
      ],
      { runId: "run-1", filesRoot: root },
    );
    expect(files).toHaveLength(2);
    expect(await fs.readFile(files[0]!.path, "utf8")).toBe("PNG");
    expect(files[0]!.path.startsWith(path.join(root, "chat-uploads", "run-1"))).toBe(true);
    expect(files[1]!.name).toBe("attachment-2.plain");
    const note = cliChatAttachmentNote(files);
    expect(note).toContain(files[0]!.path);
    expect(note).toMatch(/Read them from disk/);
  });

  it("uses Files-root uploads in place and refuses paths outside the root", async () => {
    await fs.mkdir(path.join(root, "docs"), { recursive: true });
    await fs.writeFile(path.join(root, "docs", "spec.pdf"), "x");
    const files = await materializeCliChatAttachments(
      [
        { mimeType: "application/pdf", fileName: "spec.pdf", filePath: "docs/spec.pdf" },
        { mimeType: "text/plain", filePath: "../../etc/passwd" },
        {
          mimeType: "text/plain",
          fileName: "../../evil.sh",
          content: Buffer.from("x").toString("base64"),
        },
      ],
      { runId: "r2", filesRoot: root },
    );
    expect(files[0]!.path).toBe(path.join(root, "docs", "spec.pdf"));
    // traversal filePath skipped; traversal fileName sanitised into the run dir
    expect(files).toHaveLength(2);
    expect(files[1]!.path.startsWith(path.join(root, "chat-uploads", "r2"))).toBe(true);
  });

  it("is a no-op without attachments", async () => {
    expect(await materializeCliChatAttachments(undefined, { runId: "r", filesRoot: root })).toEqual(
      [],
    );
    expect(cliChatAttachmentNote([])).toBe("");
  });
});
