import { afterEach, describe, expect, it } from "vitest";
import { __resetOverlayCardsForTest, activityCard, cardForTool } from "./overlay-cards.js";

describe("activity cards from agent tool events", () => {
  afterEach(() => __resetOverlayCardsForTest());

  it("maps InfiniBot data tools to card kinds", () => {
    expect(cardForTool("kanban", { action: "create_task" })).toMatchObject({
      kind: "tasks",
      action: "adding to tasks",
    });
    expect(cardForTool("kanban", { action: "list_projects" })).toMatchObject({
      kind: "projects",
      action: "looking at projects",
    });
    expect(cardForTool("client_contacts", { action: "update", query: "acme" })).toMatchObject({
      kind: "clients",
      query: "acme",
      action: "updating clients",
    });
    expect(cardForTool("mcp", {})).toMatchObject({ kind: "apps" });
    expect(cardForTool("notes", { action: "delete" })).toMatchObject({
      kind: "notes",
      action: "removing from notes",
    });
    expect(cardForTool("web_search", {})).toBeNull();
    expect(cardForTool("memory_search", {})).toBeNull();
  });

  it("only tool starts, throttled per run + kind, with the agent from the session", () => {
    const evt = {
      runId: "r1",
      stream: "tool",
      sessionKey: "agent:pm:contact",
      data: { phase: "start", name: "kanban", args: { action: "list_tasks" } },
    } as const;
    const c = activityCard(evt, 1000);
    expect(c).toMatchObject({ kind: "tasks", agent: "pm", id: "act-r1-tasks" });
    expect(activityCard(evt, 1500)).toBeNull();
    expect(activityCard(evt, 2600)).not.toBeNull();
    expect(activityCard({ ...evt, data: { ...evt.data, phase: "result" } }, 9000)).toBeNull();
    expect(activityCard({ ...evt, stream: "assistant" }, 9000)).toBeNull();
    expect(
      activityCard({ ...evt, data: { phase: "start", name: "overlay_cards" } }, 9000),
    ).toBeNull();
  });
});
