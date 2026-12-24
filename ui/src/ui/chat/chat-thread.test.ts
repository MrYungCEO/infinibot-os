import { describe, expect, it } from "vitest";

import { attachmentsBlockSend, buildThreadTurns, userImageSources } from "./chat-thread.js";

describe("ib-chat-thread image turns", () => {
  it("keeps images on user turns (history shapes from chat.history + Anthropic source blocks)", () => {
    const turns = buildThreadTurns([
      { role: "user", content: [{ type: "text", text: "what is this?" }, { type: "image", data: "AAAA", mimeType: "image/png" }] },
      { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "BBBB" } }] },
      { role: "assistant", content: [{ type: "text", text: "A logo." }] },
    ]);
    expect(turns[0]).toMatchObject({ role: "user", text: "what is this?", images: ["data:image/png;base64,AAAA"] });
    // An image-only message is still a turn.
    expect(turns[1]).toMatchObject({ role: "user", images: ["data:image/jpeg;base64,BBBB"] });
    expect(turns[2]).toMatchObject({ role: "assistant" });
  });

  it("passes data: URLs through and skips empty image blocks", () => {
    expect(userImageSources({ content: [{ type: "image", data: "data:image/png;base64,CC" }, { type: "image" }] })).toEqual([
      "data:image/png;base64,CC",
    ]);
  });

  it("blocks sending while an attachment is still uploading or failed", () => {
    expect(attachmentsBlockSend([{ id: "1", dataUrl: "", mimeType: "image/png", extractionStatus: "uploading" }])).toMatch(/Wait/);
    expect(attachmentsBlockSend([{ id: "1", dataUrl: "", mimeType: "image/png", extractionStatus: "failed" }])).toMatch(/Retry/);
    expect(attachmentsBlockSend([{ id: "1", dataUrl: "x", mimeType: "image/png", extractionStatus: "done" }])).toBeNull();
  });
});
