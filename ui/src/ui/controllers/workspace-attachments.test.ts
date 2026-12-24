import { describe, expect, it, vi } from "vitest";

import {
  createInitialWorkspaceState,
  dataUrlToFile,
  pendingTurnLanded,
  sendAgentMessage,
} from "./workspace.js";
import type { ChatAttachment } from "../ui-types.js";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const image: ChatAttachment = {
  id: "a1",
  dataUrl: `data:image/png;base64,${PNG}`,
  mimeType: "image/png",
  fileName: "shot.png",
  size: 70,
  filePath: "chat-uploads/2026-12-16/abcd-shot.png",
  extractionStatus: "done",
};

function host() {
  const workspace = createInitialWorkspaceState();
  workspace.selectedId = null;
  workspace.agentSessionKey = "agent:coder:workspace-fixture";
  const request = vi.fn(async (method: string) => (method === "workspace.version.list" ? { versions: [] } : {}));
  return { workspace, request, state: { workspaceState: workspace, requestUpdate() {} } as never };
}

describe("workspace chat attachments", () => {
  it("sends image attachments on chat.send so the model sees them", async () => {
    const { workspace, request, state } = host();
    workspace.agentInput = "What colour is the button?";
    await sendAgentMessage(state, { request } as never, [image]);
    const send = request.mock.calls.find(([m]) => m === "chat.send") as unknown as [string, Record<string, unknown>];
    expect(send[1]).toMatchObject({
      sessionKey: "agent:coder:workspace-fixture",
      message: "What colour is the button?",
      attachments: [
        { type: "image", mimeType: "image/png", content: PNG, fileName: "shot.png", filePath: "chat-uploads/2026-12-16/abcd-shot.png" },
      ],
    });
    expect(workspace.agentPendingImages).toEqual([image.dataUrl]);
  });

  it("an image with no typed text still sends (with a short prompt)", async () => {
    const { workspace, request, state } = host();
    workspace.agentInput = "";
    await sendAgentMessage(state, { request } as never, [image]);
    const send = request.mock.calls.find(([m]) => m === "chat.send") as unknown as [string, Record<string, unknown>];
    expect(send[1].message).toBe("Look at the attached image.");
    expect((send[1].attachments as unknown[]).length).toBe(1);
  });

  it("nothing to send → no request", async () => {
    const { workspace, request, state } = host();
    workspace.agentInput = "  ";
    await sendAgentMessage(state, { request } as never, []);
    expect(request).not.toHaveBeenCalled();
  });

  it("the optimistic image-only turn clears once a user image lands in history", () => {
    const sentAt = 1_000_000;
    expect(pendingTurnLanded("", sentAt, [{ role: "user", content: [{ type: "text", text: "old" }], timestamp: sentAt - 60_000 }])).toBe(false);
    expect(
      pendingTurnLanded("", sentAt, [{ role: "user", content: [{ type: "text", text: "x" }, { type: "image", data: PNG, mimeType: "image/png" }], timestamp: sentAt + 10 }]),
    ).toBe(true);
    expect(pendingTurnLanded("Fix the hero", sentAt, [{ role: "user", content: [{ type: "text", text: "Fix the hero" }] }])).toBe(true);
  });

  it("turns the preview snapshot data URL into a PNG File for upload", async () => {
    const file = dataUrlToFile(`data:image/png;base64,${PNG}`, "preview.png")!;
    expect(file.name).toBe("preview.png");
    expect(file.type).toBe("image/png");
    expect(new Uint8Array(await file.arrayBuffer()).slice(1, 4)).toEqual(new Uint8Array([0x50, 0x4e, 0x47]));
    expect(dataUrlToFile("not a data url", "x.png")).toBeNull();
  });
});
