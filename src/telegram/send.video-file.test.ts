import { expect, it, vi } from "vitest";

const { sendVideo, files } = vi.hoisted(() => ({ sendVideo: vi.fn(), files: [] as unknown[] }));
vi.mock("grammy", () => ({
  Bot: class {
    api = { sendVideo };
  },
  InputFile: class {
    constructor(src: unknown, name: string) {
      files.push([src, name]);
    }
  },
}));

import { sendMessageTelegram } from "./send.js";

it("streams a local video from its path with its real shape", async () => {
  sendVideo.mockResolvedValue({ message_id: 7, chat: { id: 1 } });
  const r = await sendMessageTelegram("1", "<b>Title</b>", {
    token: "t",
    textMode: "html",
    videoFile: { path: "/x/reel.mp4", width: 1080, height: 1920, durationSec: 30 },
  });
  expect(r.messageId).toBe("7");
  // The path itself, not its bytes: a big file is never read into memory.
  expect(files).toEqual([["/x/reel.mp4", "reel.mp4"]]);
  expect(sendVideo.mock.calls[0]![2]).toMatchObject({
    caption: "<b>Title</b>",
    supports_streaming: true,
    width: 1080,
    height: 1920,
    duration: 30,
  });
});
