import { describe, expect, it } from "vitest";
import { cleanUserText, isChatSessionKey } from "./chat-sessions";
import { extractText } from "./message-extract";
import {
  inWorkspace,
  isWorkspaceChatKey,
  newWorkspaceChatKey,
  workspaceKeyPrefix,
  workspaceRoleFromKey,
  workspaceScopeId,
  workspaceThreadTitle,
  wrapWorkspaceContext,
} from "./workspace-chat";

const ROLES = [
  { id: "store", name: "Store" },
  { id: "store-manager", name: "Store manager" },
  { id: "cmo", name: "Content director" },
];
const CLIENT = "9f161fc0-00f5-441f-9998-10d7c9a925b0";

describe("workspace chat keys", () => {
  it("mints a webchat key scoped to the workspace and role", () => {
    const key = newWorkspaceChatKey("main", CLIENT, "store-manager", 1_700_000_000_000, 0.5);
    expect(key.startsWith(`agent:main:webchat-osb-${workspaceScopeId(CLIENT)}-store-manager-`)).toBe(true);
    // Still a normal chat thread for every InfiniBot chat surface (history, nav status, sessions.list prefix).
    expect(isChatSessionKey(key, false)).toBe(true);
    expect(isWorkspaceChatKey(key)).toBe(true);
    expect(inWorkspace(key, CLIENT)).toBe(true);
    expect(inWorkspace(key, "another-client")).toBe(false);
    expect(workspaceKeyPrefix(CLIENT)).toBe(`webchat-osb-${workspaceScopeId(CLIENT)}-`);
  });
  it("reads the role back, longest id first (ids contain '-')", () => {
    const key = newWorkspaceChatKey("main", CLIENT, "store-manager");
    expect(workspaceRoleFromKey(key, CLIENT, ROLES)).toBe("store-manager");
    expect(workspaceRoleFromKey(newWorkspaceChatKey("main", CLIENT, "store"), CLIENT, ROLES)).toBe("store");
    expect(workspaceRoleFromKey("agent:main:webchat-abc123", CLIENT, ROLES)).toBeNull();
  });
  it("normal webchat keys are not workspace keys", () => {
    expect(isWorkspaceChatKey("agent:main:webchat-mx0abc12")).toBe(false);
    expect(isWorkspaceChatKey(null)).toBe(false);
  });
});

describe("workspace context envelope", () => {
  const wire = wrapWorkspaceContext("Workspace: Acme Store\nCatalog: 12 products", "How is the store today?");
  it("wraps the first message for the agent", () => {
    expect(wire.startsWith("[Workspace context]\nWorkspace: Acme Store")).toBe(true);
    expect(wire.endsWith("[Message]\nHow is the store today?")).toBe(true);
    expect(wrapWorkspaceContext("  ", "hi")).toBe("hi");
  });
  it("bubbles and titles show only what was typed (also with newlines collapsed)", () => {
    expect(extractText({ role: "user", content: [{ type: "text", text: wire }] })).toBe("How is the store today?");
    expect(extractText({ role: "user", content: wire.replace(/\s+/g, " ") })).toBe("How is the store today?");
    expect(cleanUserText(wire.replace(/\s+/g, " "))).toBe("How is the store today?");
    // A title cut inside the envelope is unusable, not shown.
    expect(cleanUserText("[Workspace context] Workspace: Acme Store Catalog: 12")).toBe("");
  });
  it("titles a thread from the typed text", () => {
    expect(workspaceThreadTitle("How is the store today?")).toBe("How is the store today?");
    const long = workspaceThreadTitle("Which sizes should we restock first, and why? Keep it short and specific please.");
    expect(long.length).toBeLessThanOrEqual(49);
    expect(long.endsWith("…")).toBe(true);
  });
});
