import { render } from "lit";
import { afterEach, describe, expect, it } from "vitest";

import "./chat-thread";
import { trailingTools } from "./chat-thread";
import { renderMessageGroup } from "./grouped-render";
import { renderLiveActivity } from "./live-activity";
import type { LiveTurn } from "./live-turns";

const call = (id: string, name: string, args: unknown = {}) => ({
  role: "assistant",
  id: `m-${id}`,
  content: [{ type: "toolCall", id, name, arguments: args }],
});
const result = (id: string, text: string, isError = false) => ({
  role: "toolResult",
  id: `r-${id}`,
  toolCallId: id,
  toolName: "x",
  content: [{ type: "text", text }],
  isError,
});
const history = [
  { role: "user", id: "u", content: "go" },
  call("a", "read", { path: "src/one.ts" }),
  result("a", "alpha"),
  call("b", "exec", { command: "pnpm test" }),
  result("b", "boom", true),
  call("c", "read", { path: "src/two.ts" }),
  result("c", "gamma"),
  { role: "assistant", id: "t", content: [{ type: "text", text: "All checked." }] },
];
const frames = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r));
};

async function thread(props: Record<string, unknown>) {
  const el = document.createElement("ib-chat-thread");
  Object.assign(el, props);
  el.style.cssText = "display:flex;height:500px;width:420px";
  document.body.append(el);
  await el.updateComplete;
  return el;
}
const stacks = (root: ParentNode) => [
  ...root.querySelectorAll<HTMLDetailsElement>("[data-testid=tool-stack]"),
];

afterEach(() => document.body.replaceChildren());

describe("tool stack in the chat thread", () => {
  it("draws three calls as one closed line that shows the failure", async () => {
    const el = await thread({ messages: history });
    const [s, ...rest] = stacks(el.shadowRoot!);
    expect(rest).toEqual([]);
    expect(s!.open).toBe(false);
    expect(el.shadowRoot!.querySelectorAll(".wc-tool").length).toBe(0);
    expect(s!.querySelector("summary")!.textContent!.replace(/\s+/g, " ")).toContain("3 tools");
    expect(s!.textContent).toContain("1 failed");
    expect(Math.round(s!.getBoundingClientRect().height)).toBeLessThanOrEqual(46);
  });

  it("opens from the keyboard target, lists the calls, and stays open when history is read again", async () => {
    const el = await thread({ messages: history });
    const root = el.shadowRoot!;
    stacks(root)[0]!.querySelector("summary")!.click();
    await frames();
    expect(root.querySelectorAll(".tstk-list > .wc-tool").length).toBe(3);
    root.querySelector<HTMLElement>(".tstk-list > .wc-tool > summary")!.click();
    await frames();
    expect(root.querySelector(".wc-tool[open]")!.textContent).toContain("alpha");
    expect(stacks(root)[0]!.open).toBe(true);

    el.messages = [...history.map((m) => ({ ...m })), { role: "user", id: "u2", content: "more" }];
    await el.updateComplete;
    await frames();
    expect(stacks(root)[0]!.open).toBe(true);
    expect(root.querySelectorAll(".wc-tool[open]").length).toBe(1);
  });

  it("a running reply is one stack: saved and live calls share it, at one height, open or not", async () => {
    const open = new Set<string>();
    const turn = {
      startedAt: 1,
      text: "",
      tools: [
        { toolCallId: "a", name: "read", startedAt: 1, endedAt: 2 },
        { toolCallId: "b", name: "exec", startedAt: 2 },
      ],
    } as unknown as LiveTurn;
    const el = await thread({ messages: [history[0]], openTools: open });
    const root = el.shadowRoot!;
    const draw = async (messages: unknown[]) => {
      const carried = trailingTools(messages);
      Object.assign(el, {
        messages,
        carried,
        live: renderLiveActivity({
          turn,
          messages,
          carried,
          working: true,
          openIds: open,
          onToggle: (id, on) => (on ? open.add(id) : open.delete(id)),
          now: 9000,
        }),
      });
      await el.updateComplete;
      await frames();
    };
    await draw([history[0]]);
    expect(stacks(root).length).toBe(1);
    expect(stacks(root)[0]!.textContent).toContain("running");
    const h = stacks(root)[0]!.getBoundingClientRect().height;

    await draw(history.slice(0, 3)); // "a" reached history while "b" still runs
    expect(stacks(root).length).toBe(1);
    expect(stacks(root)[0]!.textContent).toContain("2 tools");
    expect(stacks(root)[0]!.getBoundingClientRect().height).toBe(h);

    stacks(root)[0]!.querySelector("summary")!.click();
    await frames();
    expect(open.has("stack:a")).toBe(true);
    Object.assign(el, { messages: history, live: null, carried: [] }); // finished
    await el.updateComplete;
    await frames();
    expect(stacks(root).length).toBe(1);
    expect(stacks(root)[0]!.open).toBe(true);
  });
});

describe("tool stack in the older chat view", () => {
  it("pairs calls with results, keeps pictures out, text in order", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const messages = [
      ...history.slice(1, 7),
      result("pic", "MEDIA:https://example.com/car.png"),
      history[7],
    ].map((message, i) => ({ message, key: `k${i}` }));
    render(
      renderMessageGroup(
        { kind: "group", key: "g", role: "assistant", messages, timestamp: 1, isStreaming: false },
        { showReasoning: false },
      ),
      host,
    );
    await frames();
    expect(stacks(host).length).toBe(1);
    expect(stacks(host)[0]!.querySelectorAll(".chat-tool-card").length).toBe(4);
    expect(stacks(host)[0]!.querySelector("summary")!.textContent).toContain("1 failed");
    const media = [...host.querySelectorAll("ib-chat-rich[mode=media]")];
    expect(media.length).toBeGreaterThan(0);
    expect(media.every((m) => !m.closest("[data-testid=tool-stack]"))).toBe(true);
    const text = host.querySelector(".chat-text")!;
    expect(text.textContent).toContain("All checked.");
    expect(
      stacks(host)[0]!.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
