import { describe, expect, it, vi } from "vitest";

vi.mock("../plugin-host.js", () => ({ PLUGIN_HOST_EVENT: "infinibot-plugin-host", isTabAvailable: () => true }));

import { getAgentVoiceSlot, registerAgentVoiceSlot, renderAgentVoiceSlot } from "./agents-voice-slot";

/** Flatten a lit TemplateResult (strings + values) to text for assertions. */
function text(t: unknown): string {
  if (t == null) return "";
  if (typeof t !== "object") return String(t);
  const r = t as { strings?: readonly string[]; values?: unknown[] };
  if (!r.strings) return "";
  return r.strings.map((s, i) => s + (i < (r.values?.length ?? 0) ? text(r.values![i]) : "")).join("");
}

const ctx = (agentId: string) => ({
  agentId,
  agentName: agentId,
  agentType: "native" as const,
  state: {} as never,
  client: {} as never,
  requestUpdate: () => {},
});

describe("agents voice slot (built in, no plugin)", () => {
  it("every roster agent gets a voice card with a call button — no Robovoice", () => {
    const out = text(getAgentVoiceSlot()(ctx("cmo")));
    expect(out).toContain("agent-voice-slot");
    expect(out).toContain("agent-voice-call");
    expect(out).toContain("Setup › Voice");
    expect(out).toContain("voice-persona-panel");
    expect(out).not.toMatch(/robovoice/i);
  });

  it("points virtual CLI nodes at the Voice page CLI route", () => {
    const out = text(renderAgentVoiceSlot("cli:claude"));
    expect(out).toContain("agent-voice-slot-cli");
  });

  it("a registered provider replaces the built-in renderer until unregistered", () => {
    const off = registerAgentVoiceSlot(() => null);
    expect(getAgentVoiceSlot()(ctx("main"))).toBeNull();
    off();
    expect(text(getAgentVoiceSlot()(ctx("main")))).toContain("agent-voice-call");
  });
});
