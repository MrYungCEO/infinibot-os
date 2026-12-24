import { describe, expect, it } from "vitest";

import { parseCompactionStatus } from "./compaction-status";

describe("parseCompactionStatus", () => {
  it("tracks start/end for the active run only", () => {
    expect(parseCompactionStatus({ stream: "compaction", runId: "r1", data: { phase: "start" } }, "r1")).toBe("r1");
    expect(parseCompactionStatus({ stream: "compaction", runId: "r1", data: { phase: "end", willRetry: true } }, "r1")).toBeNull();
    expect(parseCompactionStatus({ stream: "compaction", runId: "other", data: { phase: "start" } }, "r1")).toBeUndefined();
    expect(parseCompactionStatus({ stream: "lifecycle", runId: "r1", data: { phase: "end" } }, "r1")).toBeUndefined();
    expect(parseCompactionStatus({ stream: "compaction", runId: "r1", data: { phase: "start" } }, null)).toBeUndefined();
  });
});
