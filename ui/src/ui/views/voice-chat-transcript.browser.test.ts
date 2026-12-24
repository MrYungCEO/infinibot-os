/**
 * Voice page transcript = Chat page turns (browser suite).
 *   PLAYWRIGHT_CHROMIUM_PATH=/opt/google/chrome/chrome pnpm -C ui vitest run --config vitest.browser.config.ts src/ui/views/voice-chat-transcript.browser.test.ts
 */
import { afterEach, describe, expect, it } from "vitest";

import { buildVoiceChatTurns } from "./voice-robovoice/voice-chat-model";
import "./voice-robovoice/voice-chat-transcript";
import type { VoiceChatTranscript } from "./voice-robovoice/voice-chat-transcript";
import { webchatStyles } from "./webchat-styles";

afterEach(() => {
  document.body.innerHTML = "";
});

const t0 = Date.UTC(2026, 10, 28, 15, 0);
const LINES = [
  { id: "u1", who: "you" as const, text: "What's on my calendar?", final: true, at: t0 },
  { id: "a1", who: "agent" as const, text: "You have **two** meetings:\n\n- Standup\n- `1:1` with Sam", final: true, at: t0 + 5000 },
];

async function mount(turns: ReturnType<typeof buildVoiceChatTurns>) {
  const el = document.createElement("voice-chat-transcript") as VoiceChatTranscript;
  el.turns = turns;
  el.agentName = "Ash";
  document.body.append(el);
  await el.updateComplete;
  return el;
}

describe("<voice-chat-transcript>", () => {
  it("adopts the Chat page stylesheet and renders Chat page turns with markdown", async () => {
    const el = await mount(buildVoiceChatTurns({ transcript: LINES, phase: "ended", agentState: null, tool: null, muted: false }));
    const root = el.shadowRoot!;
    expect(root.adoptedStyleSheets).toContain(webchatStyles.styleSheet);
    expect(root.querySelector(".wc-col > .wc-user > .wc-bubble")?.textContent).toBe("What's on my calendar?");
    const reply = root.querySelector(".wc-col > .wc-asst")!;
    expect(reply.querySelector(".wc-asst-head .wc-asst-name")?.textContent).toBe("Ash");
    expect(reply.querySelector(".wc-asst-head [data-route-badge='voice']")).not.toBeNull();
    expect(reply.querySelector(".wc-md strong")?.textContent).toBe("two");
    expect(reply.querySelectorAll(".wc-md li")).toHaveLength(2);
    // Chat page bubble look (styles/webchat-styles.ts .wc-bubble: pill radius, pre-wrap).
    const bubble = getComputedStyle(root.querySelector(".wc-bubble")!);
    expect(bubble.whiteSpace).toBe("pre-wrap");
    expect(parseFloat(bubble.borderTopLeftRadius)).toBeGreaterThanOrEqual(14);
  });

  it("streaming caret, Thinking row, tool chips, interim speech and Listening status", async () => {
    const el = await mount(
      buildVoiceChatTurns({ transcript: [LINES[0], { ...LINES[1], final: false }], phase: "active", agentState: "speaking", tool: { used: true, names: ["web_search"] }, muted: false }),
    );
    const root = el.shadowRoot!;
    expect(root.querySelector(".wc-asst .wc-caret")).not.toBeNull();
    expect(root.querySelector(".wc-voice-tools .wc-voice-tool")?.textContent).toContain("web_search");

    el.turns = buildVoiceChatTurns({ transcript: [LINES[0]], phase: "active", agentState: "thinking", tool: null, muted: false });
    await el.updateComplete;
    expect(root.querySelector(".wc-asst .wc-thinking .wc-typing")).not.toBeNull();

    el.turns = buildVoiceChatTurns({ transcript: [LINES[1], { ...LINES[0], id: "u2", final: false, at: t0 + 9000 }], phase: "active", agentState: "listening", tool: null, muted: false });
    await el.updateComplete;
    expect(root.querySelector('[data-testid="voice-chat-interim"] .wc-bubble')?.textContent).toBe("What's on my calendar?");

    el.turns = buildVoiceChatTurns({ transcript: LINES, phase: "active", agentState: "listening", tool: null, muted: false });
    await el.updateComplete;
    expect(root.querySelector('[data-testid="voice-chat-listening"] .wc-thinking-label')?.textContent).toBe("Listening…");
  });
});
