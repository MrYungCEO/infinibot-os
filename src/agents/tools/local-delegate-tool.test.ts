import { describe, expect, it } from "vitest";
import {
  createLocalDelegateTool,
  localDelegateDepth,
  LOCAL_DELEGATE_MAX_DEPTH,
} from "./local-delegate-tool.js";

describe("local_delegate", () => {
  it("reads depth from the child session key", () => {
    expect(localDelegateDepth("agent:main:main")).toBe(0);
    expect(localDelegateDepth("agent:main:ld1-0a1b2c3d")).toBe(1);
    expect(localDelegateDepth("agent:main:ld2-ffffffff")).toBe(2);
  });

  it("refuses beyond the depth limit and outside a local run", async () => {
    const deep = createLocalDelegateTool({
      agentSessionKey: `agent:main:ld${LOCAL_DELEGATE_MAX_DEPTH}-00000000`,
    });
    const r1 = (await deep.execute(
      "t",
      { children: [{ goal: "x" }] },
      undefined as never,
      undefined as never,
    )) as {
      details?: { error?: string };
    };
    expect(JSON.stringify(r1)).toMatch(/depth limit/);
    const top = createLocalDelegateTool({ agentSessionKey: "agent:main:main" });
    const r2 = await top.execute(
      "t",
      { children: [{ goal: "x" }] },
      undefined as never,
      undefined as never,
    );
    expect(JSON.stringify(r2)).toMatch(/only inside a local-model run/);
  });
});
