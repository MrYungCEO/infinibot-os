import { describe, expect, it } from "vitest";
import { buildLessonPrompt, lessonContextFrom, lessonHeadline, lessonJetSteps } from "./jet-lesson";

const track = {
  id: "chat-models",
  title: "Chat & models",
  summary: "Pick your AI brain.",
  walkthroughs: [
    {
      id: "providers-and-keys",
      title: "Connect a model provider",
      summary: "See where provider keys live and add one.",
      steps: [
        { id: "open", title: "API keys", body: "Every **provider key** is listed here.", route: "/apikeys", target: '[data-learn-id="apikeys-header"]' },
        { id: "add", title: "Add a key", body: "`+ Add Key` opens a form.", target: ['[data-ib-target="control:apikeys/add"]', "button.add-key"] },
        { id: "buy", title: "Top up credits", body: "Buy credits at the provider.", practice: { mode: "explain" as const, note: "Spends real money" } },
      ],
    },
  ],
};

describe("lessonContextFrom", () => {
  it("captures course, lesson, goal, steps and resumes at the saved step", () => {
    const ctx = lessonContextFrom(track, "providers-and-keys", { status: "in_progress", stepId: "add", completedSteps: ["open"] })!;
    expect(ctx).toMatchObject({
      courseId: "chat-models",
      course: "Chat & models",
      lessonId: "providers-and-keys",
      lesson: "Connect a model provider",
      goal: "See where provider keys live and add one.",
      stepIndex: 1,
      completedStepIds: ["open"],
      status: "in_progress",
    });
    expect(ctx.steps).toHaveLength(3);
  });

  it("starts at the first undone step without a saved step", () => {
    expect(lessonContextFrom(track, "providers-and-keys", { status: "in_progress", stepId: null, completedSteps: ["open", "add"] })!.stepIndex).toBe(2);
    expect(lessonContextFrom(track, "providers-and-keys", undefined)!.stepIndex).toBe(0);
  });

  it("an explicit step index (tour hand-off) wins; unknown lesson → null", () => {
    expect(lessonContextFrom(track, "providers-and-keys", undefined, { stepIndex: 2, source: "tour" })).toMatchObject({ stepIndex: 2, source: "tour" });
    expect(lessonContextFrom(track, "nope", undefined)).toBeNull();
  });
});

describe("buildLessonPrompt (Learn prompt injection)", () => {
  const ctx = lessonContextFrom(track, "providers-and-keys", { status: "in_progress", stepId: "add", completedSteps: ["open"] })!;
  const p = buildLessonPrompt(ctx);

  it("injects the full lesson context", () => {
    expect(p).toContain("Course: Chat & models (chat-models)");
    expect(p).toContain("Lesson: Connect a model provider (providers-and-keys)");
    expect(p).toContain("Goal: See where provider keys live and add one.");
    expect(p).toContain("Current step: 2 of 3 — Add a key");
    expect(p).toContain("Progress: 1 of 3 steps done (in progress)");
  });

  it("marks done / now / todo per step, strips markdown, keeps routes", () => {
    expect(p).toMatch(/1\. \[done\] \[id [\w-]+\] API keys \(page \/apikeys\): Every provider key is listed here\./);
    expect(p).toContain("2. [now] [id add] Add a key: + Add Key opens a form.");
    expect(p).toMatch(/3\. \[todo\] \[id [\w-]+\] Top up credits: .*PRACTICE ONLY — explain, never perform: Spends real money/);
  });

  it("tells the agent to use infinibot_help, ui_navigate and ui_do with approvals", () => {
    expect(p).toContain("infinibot_help");
    expect(p).toContain("ui_navigate");
    expect(p).toMatch(/ui_find \+ ui_do \(normal approvals/);
  });

  it("appends the user's own ask when given", () => {
    expect(buildLessonPrompt(ctx, "  why do I need a key? ")).toMatch(/User: why do I need a key\?$/);
    expect(p).toMatch(/User: Do this lesson with me/);
  });

  it("headline names course, lesson and step", () => {
    expect(lessonHeadline(ctx)).toBe("Chat & models · Connect a model provider — step 2 of 3");
  });
});

describe("lessonJetSteps", () => {
  it("lesson steps that point at UI become fly targets", () => {
    const ctx = lessonContextFrom(track, "providers-and-keys", undefined)!;
    const steps = lessonJetSteps(ctx);
    expect(steps[0]).toMatchObject({ title: "1. API keys", target: 'sel:[data-learn-id="apikeys-header"]', route: "/apikeys" });
    expect(steps[1].target).toBe('sel:[data-ib-target="control:apikeys/add"]||button.add-key');
    expect(steps[2].target).toBeNull();
    const learnId = lessonJetSteps({ ...ctx, steps: [{ id: "x", title: "T", body: "B", target: "learn:chat-topbar" }] });
    expect(learnId[0].target).toBe('sel:[data-learn-id="chat-topbar"]');
    expect(steps[2].text).toContain("Practice only");
  });
});
