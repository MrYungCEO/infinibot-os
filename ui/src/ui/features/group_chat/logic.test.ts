import { describe, expect, it } from "vitest";
import {
  applyChatEvent,
  applyMention,
  filterMessages,
  findTurnReply,
  initials,
  loadViewState,
  mentionQueryAt,
  mergeHistory,
  mergeMessages,
  noReplyStatus,
  saveViewState,
  settingsSummary,
  shortModel,
  slashSuggestions,
  suggestMembers,
  supportsComposerParity,
  toApiAttachments,
  toDisplayMessages,
  type LiveTurn,
} from "./logic";

const members = [
  { id: "main", name: "Infini" },
  { id: "coder", name: "Coder" },
  { id: "qa", name: "Quality" },
];

describe("group chat display messages", () => {
  const raw = [
    { role: "user", content: [{ type: "text", text: "hi all" }], timestamp: 1, groupChat: { messageId: "u1", kind: "user" } },
    {
      role: "assistant",
      content: [{ type: "text", text: "hello" }],
      timestamp: 2,
      groupChat: { messageId: "a1", kind: "agent", agentId: "coder", agentName: "Coder" },
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "Workflow started" }],
      timestamp: 3,
      groupChat: { messageId: "s1", kind: "status", workflowRunId: "run-1", workflowId: "wf" },
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "step out" }],
      timestamp: 4,
      groupChat: { messageId: "a2", kind: "agent", agentId: "qa", workflowRunId: "run-1", workflowId: "wf" },
    },
    { role: "assistant", content: [{ type: "text", text: "   " }], timestamp: 5 },
    { role: "toolResult", content: "x", timestamp: 6 },
  ];

  it("maps attribution and drops empty / non-chat rows", () => {
    const d = toDisplayMessages(raw);
    expect(d.map((m) => [m.id, m.kind, m.agentId ?? null])).toEqual([
      ["u1", "user", null],
      ["a1", "agent", "coder"],
      ["s1", "status", null],
      ["a2", "agent", "qa"],
    ]);
  });

  it("filters by workflow run and merges live messages without duplicates", () => {
    const d = toDisplayMessages(raw);
    expect(filterMessages(d, { runId: "run-1" }).map((m) => m.id)).toEqual(["s1", "a2"]);
    expect(filterMessages(d, { workflowId: "wf" }).map((m) => m.id)).toEqual(["s1", "a2"]);
    expect(filterMessages(d, null)).toBe(d);
    const merged = mergeMessages(d, toDisplayMessages([raw[0], { ...raw[1], groupChat: { messageId: "a9", kind: "agent", agentId: "main" } }]));
    expect(merged.map((m) => m.id)).toEqual(["u1", "a1", "s1", "a2", "a9"]);
    expect(mergeMessages(d, [])).toBe(d);
  });
});

describe("group chat transcript hold (no disappearing messages)", () => {
  it("keeps an empty-text turn with activity and reads it as passed", () => {
    const activity = [{ tool: "exec", summary: "ls", ok: true }];
    const unverified = [{ kind: "push", claim: "Pushed.", reason: "no push ran" }];
    const d = toDisplayMessages([
      { role: "assistant", content: [{ type: "text", text: "" }], timestamp: 10, groupChat: { messageId: "p1", kind: "agent", agentId: "coder", agentName: "Coder", activity } },
      { role: "assistant", content: [], timestamp: 11, groupChat: { messageId: "p2", kind: "agent", agentId: "qa", unverified } },
      { role: "assistant", content: [{ type: "text", text: "done" }], timestamp: 12, groupChat: { messageId: "p3", kind: "agent", agentId: "qa", activity } },
    ]);
    expect(d.map((m) => [m.id, m.text])).toEqual([
      ["p1", "Coder passed"],
      ["p2", "qa passed"],
      ["p3", "done"],
    ]);
    expect(d[0].activity).toEqual(activity);
    expect(d[1].unverified).toEqual(unverified);
  });

  it("two different same-millisecond messages without messageId both survive merge", () => {
    const a = toDisplayMessages([{ role: "assistant", content: "first", timestamp: 500, groupChat: { kind: "agent", agentId: "coder" } }]);
    const b = toDisplayMessages([{ role: "assistant", content: "second", timestamp: 500, groupChat: { kind: "agent", agentId: "coder" } }]);
    expect(a[0].id).not.toBe(b[0].id);
    const merged = mergeMessages(mergeMessages([], a), b);
    expect(merged.map((m) => m.text)).toEqual(["first", "second"]);
    // Same pair delivered as one history page keeps both too.
    const both = toDisplayMessages([
      { role: "user", content: "x", timestamp: 7 },
      { role: "user", content: "y", timestamp: 7 },
    ]);
    expect(new Set(both.map((m) => m.id)).size).toBe(2);
    expect(mergeHistory([], both).map((m) => m.text)).toEqual(["x", "y"]);
  });

  it("merging the same messageId twice does not duplicate (optimistic send + event + history)", () => {
    const local = { id: "u7", kind: "user" as const, text: "hello", ts: 1000, images: [], panels: [] };
    const event = toDisplayMessages([{ role: "user", content: "hello", timestamp: 990, groupChat: { messageId: "u7", kind: "user" } }]);
    const once = mergeMessages([local], event);
    expect(once.map((m) => m.id)).toEqual(["u7"]);
    expect(mergeMessages(once, event)).toBe(once);
    const synced = mergeHistory(once, [...event, ...event]);
    expect(synced.map((m) => m.id)).toEqual(["u7"]);
    expect(synced[0].ts).toBe(990);
    expect(mergeMessages([], [...event, ...event]).map((m) => m.id)).toEqual(["u7"]);
  });

  it("history merge never drops rows already shown and adds missed rows in time order", () => {
    const shown = [
      { id: "u1", kind: "user" as const, text: "q", ts: 1, images: [], panels: [] },
      { id: "local-only", kind: "status" as const, text: "No reply recorded", ts: 9, images: [], panels: [] },
    ];
    const history = toDisplayMessages([
      { role: "user", content: "q", timestamp: 1, groupChat: { messageId: "u1", kind: "user" } },
      { role: "assistant", content: "missed reply", timestamp: 5, groupChat: { messageId: "a1", kind: "agent", agentId: "coder" } },
    ]);
    expect(mergeHistory(shown, history).map((m) => m.id)).toEqual(["u1", "a1", "local-only"]);
    expect(mergeHistory(shown, []).map((m) => m.id)).toEqual(["u1", "local-only"]);
    const same = mergeHistory(history, history);
    expect(same).toBe(history);
  });

  it("finds a turn's reply only from that agent at/after the turn start; no-reply line is visible", () => {
    const msgs = toDisplayMessages([
      { role: "assistant", content: "old", timestamp: 100, groupChat: { messageId: "o", kind: "agent", agentId: "coder" } },
      { role: "assistant", content: "other agent", timestamp: 300, groupChat: { messageId: "x", kind: "agent", agentId: "qa" } },
    ]);
    expect(findTurnReply(msgs, { agentId: "coder", startedAt: 200 })).toBeNull();
    expect(findTurnReply(msgs, { agentId: "coder", startedAt: 200, knownIds: new Set(["o", "x"]) })).toBeNull();
    const withReply = mergeMessages(msgs, toDisplayMessages([{ role: "assistant", content: "new", timestamp: 250, groupChat: { messageId: "n", kind: "agent", agentId: "coder" } }]));
    expect(findTurnReply(withReply, { agentId: "coder", startedAt: 200 })?.id).toBe("n");
    // Server clock behind the client: a new row from before startedAt still counts when it was not on screen at start.
    expect(findTurnReply(msgs, { agentId: "coder", startedAt: 150, knownIds: new Set(["x"]) })?.id).toBe("o");
    const line = noReplyStatus({ runId: "r1", agentId: "coder" }, "Coder", 400);
    expect(line).toMatchObject({ id: "noreply:r1", kind: "status", agentId: "coder" });
    expect(line.text).toContain("No reply recorded");
  });
});

describe("@mention autocomplete", () => {
  it("detects the partial mention at the caret", () => {
    expect(mentionQueryAt("hey @co", 7)).toEqual({ start: 4, query: "co" });
    expect(mentionQueryAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionQueryAt("mail a@co", 9)).toBeNull();
    expect(mentionQueryAt("hey @coder done", 15)).toBeNull();
  });

  it("suggests members by id or name prefix, plus @all", () => {
    expect(suggestMembers(members, "q").map((m) => m.id)).toEqual(["qa"]);
    expect(suggestMembers(members, "inf").map((m) => m.id)).toEqual(["main"]);
    expect(suggestMembers(members, "").map((m) => m.id)).toEqual(["main", "coder", "qa", "all"]);
    expect(suggestMembers(members, "zz")).toEqual([]);
  });

  it("replaces the partial with @id and moves the caret", () => {
    expect(applyMention("hey @co please", 4, 7, "coder")).toEqual({ text: "hey @coder please", caret: 11 });
  });
});

describe("live turns + misc", () => {
  it("streams delta text into the matching turn only", () => {
    const turns = new Map<string, LiveTurn>([["r1", { runId: "r1", agentId: "coder", memberKey: "agent:coder:gcmember-x", text: "" }]]);
    const same = applyChatEvent(turns, { runId: "other", state: "delta", message: { content: [{ type: "text", text: "x" }] } });
    expect(same).toBe(turns);
    const wrongSession = applyChatEvent(turns, { runId: "r1", sessionKey: "agent:main:webchat-1", state: "delta", message: { content: "x" } });
    expect(wrongSession).toBe(turns);
    const next = applyChatEvent(turns, {
      runId: "r1",
      sessionKey: "agent:coder:gcmember-x",
      state: "delta",
      message: { role: "assistant", content: [{ type: "text", text: "Hello wor" }] },
    });
    expect(next.get("r1")?.text).toBe("Hello wor");
    expect(turns.get("r1")?.text).toBe("");
  });

  it("initials and view-state round trip", () => {
    expect(initials("Head of Dev")).toBe("HO");
    expect(initials("coder")).toBe("CO");
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(loadViewState("k", s)).toEqual({ draft: "", scrollTop: null, runFilter: null, tab: "chat" });
    saveViewState("k", { draft: "half typed", scrollTop: 420, runFilter: "run-1", tab: "workflows" }, s);
    expect(loadViewState("k", s)).toEqual({ draft: "half typed", scrollTop: 420, runFilter: "run-1", tab: "workflows" });
    store.set("infinibot.groupchat.view.bad", "{not json");
    expect(loadViewState("bad", s).draft).toBe("");
  });
});

describe("group chat composer parity (images, panels, commands, settings)", () => {
  it("keeps image-only user messages and panel-only agent messages; exposes model + panels", () => {
    const panel = { v: 1, panelId: "p1", kind: "agents", query: {}, title: "Agents", display: "inline", summary: "", count: 1, empty: false, error: null, link: { tab: "agents", label: "Agents" }, refreshMs: 0, ts: 1 };
    const msgs = toDisplayMessages([
      { role: "user", content: [{ type: "text", text: "" }, { type: "image", data: "AAAA", mimeType: "image/png" }], timestamp: 1, groupChat: { messageId: "u1", kind: "user" } },
      { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "BBBB" } }], timestamp: 2, groupChat: { messageId: "u2", kind: "user" } },
      { role: "assistant", content: [{ type: "text", text: "" }], timestamp: 3, groupChat: { messageId: "a1", kind: "agent", agentId: "main", panels: [panel], model: "mock/fast" } },
      { role: "assistant", content: [{ type: "text", text: "" }], timestamp: 4, groupChat: { messageId: "a2", kind: "agent", agentId: "qa" } },
    ]);
    expect(msgs.map((m) => m.id)).toEqual(["u1", "u2", "a1"]);
    expect(msgs[0].images).toEqual(["data:image/png;base64,AAAA"]);
    expect(msgs[1].images).toEqual(["data:image/jpeg;base64,BBBB"]);
    expect(msgs[2].panels.map((p) => p.panelId)).toEqual(["p1"]);
    expect(msgs[2].model).toBe("mock/fast");
  });

  it("slash suggestions only while typing a bare /word", () => {
    expect(slashSuggestions("/").map((c) => c.name)).toEqual(["model", "think", "mode", "stop", "help"]);
    expect(slashSuggestions("/mo").map((c) => c.name)).toEqual(["model", "mode"]);
    expect(slashSuggestions("/model x")).toEqual([]);
    expect(slashSuggestions("hi /mo")).toEqual([]);
  });

  it("attachments use the chat.send wire shape; settings summary", () => {
    expect(toApiAttachments([
      { id: "1", dataUrl: "data:image/png;base64,QUJD", mimeType: "image/png" },
      { id: "2", dataUrl: "bogus", mimeType: "x" },
      {
        id: "3",
        dataUrl: "data:application/pdf;base64,JVBERg==",
        mimeType: "application/pdf",
        fileName: "brief.pdf",
        ocrId: "ocr_pdf",
        filePath: "chat-uploads/brief.pdf",
      },
      {
        id: "4",
        dataUrl: "data:video/mp4;base64,AAAA",
        mimeType: "video/mp4",
        fileName: "clip.mp4",
        ocrId: "ocr_video",
      },
    ])).toEqual([
      { type: "image", mimeType: "image/png", content: "QUJD" },
      {
        type: "document",
        mimeType: "application/pdf",
        fileName: "brief.pdf",
        ocrId: "ocr_pdf",
        filePath: "chat-uploads/brief.pdf",
      },
      { type: "video", mimeType: "video/mp4", fileName: "clip.mp4", ocrId: "ocr_video" },
    ]);
    expect(settingsSummary({ settings: {}, memberSettings: {} })).toBe("Agent defaults");
    expect(settingsSummary({ settings: { model: "openrouter/deepseek/v4", thinkingLevel: "high" }, memberSettings: { qa: { model: "x/y" } } })).toBe(
      "v4 · High thinking · 1 override",
    );
    expect(shortModel("mock/mock-fast")).toBe("mock-fast");
  });
});

describe("composer parity gating", () => {
  it("only gateways that return `settings` from groupchat.get get the new controls", () => {
    expect(supportsComposerParity(null)).toBe(false);
    expect(supportsComposerParity({} as never)).toBe(false);
    expect(supportsComposerParity({ settings: {} })).toBe(true);
  });
});
