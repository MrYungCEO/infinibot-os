import { describe, expect, it } from "vitest";
import {
  clampLocalPayload,
  clampLocalReasoningEffort,
  isLlamaCppLikeEndpoint,
  wrapStreamFnLocalClamp,
} from "./local-thinking.js";

describe("local llama.cpp reasoning clamp", () => {
  it("maps template-unsupported levels to supported ones", () => {
    expect(clampLocalReasoningEffort("minimal")).toBe("low");
    expect(clampLocalReasoningEffort("medium")).toBe("high");
    expect(clampLocalReasoningEffort("high")).toBe("high");
    expect(clampLocalReasoningEffort("xhigh")).toBe("xhigh");
    expect(clampLocalReasoningEffort("off")).toBe("off");
  });

  it("recognises llama.cpp-like providers, not Ollama", () => {
    expect(isLlamaCppLikeEndpoint("llamacpp-qwen4-dealign", "http://127.0.0.1:8093/v1")).toBe(true);
    expect(isLlamaCppLikeEndpoint("strata-qwen4")).toBe(true);
    expect(isLlamaCppLikeEndpoint("vllm")).toBe(true);
    expect(isLlamaCppLikeEndpoint("ollama", "http://127.0.0.1:11434/v1")).toBe(false);
    expect(isLlamaCppLikeEndpoint("openai")).toBe(false);
  });

  it("clamps the outgoing payload through the wrapped streamFn", () => {
    const seen: unknown[] = [];
    const base = ((_m: unknown, _c: unknown, o: { onPayload?: (p: unknown) => void }) => {
      const payload = { reasoning_effort: "minimal", messages: [] };
      o.onPayload?.(payload);
      seen.push(payload);
      return {} as never;
    }) as never;
    const wrapped = wrapStreamFnLocalClamp({
      streamFn: base,
      provider: "llamacpp-qwen4",
      local: true,
    })!;
    wrapped({} as never, {} as never, {});
    expect((seen[0] as { reasoning_effort: string }).reasoning_effort).toBe("low");
    expect(
      wrapStreamFnLocalClamp({ streamFn: base, provider: "openai", local: false }),
    ).toBeUndefined();
    const p = { reasoning_effort: "medium" };
    clampLocalPayload(p);
    expect(p.reasoning_effort).toBe("high");
  });
});
