import { describe, expect, it } from "vitest";

import {
  SUBAGENT_ANNOUNCE_MARKER,
  announceFindingsLine,
  announceStatusFor,
  buildSubagentAnnounceMarker,
} from "./subagent-announce-marker.js";

const PREFIX = `<!--${SUBAGENT_ANNOUNCE_MARKER} `;

describe("subagent announce marker", () => {
  it("is one HTML comment line whose JSON cannot close the comment early", () => {
    const m = buildSubagentAnnounceMarker({
      runId: "r1",
      title: "Build <b>x</b> --> y",
      status: "verified",
      findings: "a > b",
      runtime: "2m 3s",
    });
    expect(m.startsWith(PREFIX)).toBe(true);
    expect(m.endsWith("-->")).toBe(true);
    expect(m.slice(0, -3)).not.toContain("-->");
    expect(m).not.toContain("\n");
    const payload = JSON.parse(m.slice(PREFIX.length, -3));
    expect(payload).toEqual({
      v: 1,
      runId: "r1",
      title: "Build <b>x</b> --> y",
      status: "verified",
      findings: "a > b",
      runtime: "2m 3s",
    });
  });

  it("omits empty findings and runtime", () => {
    const payload = JSON.parse(
      buildSubagentAnnounceMarker({ title: "t", status: "failed" }).slice(PREFIX.length, -3),
    );
    expect(payload).toEqual({ v: 1, title: "t", status: "failed" });
  });

  it("maps outcome + verification to the four statuses", () => {
    expect(announceStatusFor({ outcome: "ok", verificationState: "verified" })).toBe("verified");
    expect(announceStatusFor({ outcome: "ok", verificationState: "accepted" })).toBe("verified");
    expect(announceStatusFor({ outcome: "ok", verificationState: "pending" })).toBe("unverified");
    expect(announceStatusFor({ outcome: "ok" })).toBe("unverified");
    expect(announceStatusFor({ outcome: "ok", verificationState: "failed" })).toBe("failed");
    expect(announceStatusFor({ outcome: "error" })).toBe("failed");
    expect(announceStatusFor({ outcome: "timeout", verificationState: "verified" })).toBe(
      "timed out",
    );
  });

  it("findings = first real line, plain, capped", () => {
    expect(announceFindingsLine(undefined)).toBeUndefined();
    expect(announceFindingsLine("(no output)")).toBeUndefined();
    expect(announceFindingsLine("\n\n## **Done**: shipped [the fix](http://x)\nmore")).toBe(
      "Done: shipped the fix",
    );
    expect(announceFindingsLine("```\ncode\n```\n---\nReal line")).toBe("Real line");
    const long = announceFindingsLine("x".repeat(400), 50)!;
    expect(long.length).toBe(50);
    expect(long.endsWith("…")).toBe(true);
  });
});
