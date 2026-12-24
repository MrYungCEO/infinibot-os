import { describe, expect, it, vi } from "vitest";
import type { ApprovalRecord } from "../autonomy/approval-registry.js";
import {
  approvalNotification,
  approvalResolvedMessage,
  handleApprovalPushEvent,
} from "./push-approvals.js";

const rec = (over: Partial<ApprovalRecord> = {}): ApprovalRecord =>
  ({
    id: "apv_1",
    source: "tool",
    requester: { agentId: "main", sessionKey: null, runId: null, label: null },
    title: "Send invoice",
    summary: "Email the invoice to ACME",
    details: "",
    risk: "high",
    options: ["approve", "deny"],
    createdAt: 1,
    expiresAt: 2,
    status: "pending",
    ...over,
  }) as unknown as ApprovalRecord;

describe("approval push", () => {
  it("deep-links to approvals/<id> with an input_required category", () => {
    const n = approvalNotification(rec());
    expect(n).toMatchObject({
      category: "agent.input_required",
      severity: "error",
      deepLink: "infinibot://approvals/apv_1",
      sourceId: "apv_1",
      body: "Email the invoice to ACME",
    });
    expect(approvalNotification(rec({ risk: "low" })).severity).toBe("warn");
  });

  it("pushes only live requests; a resolution sends the data-only clear", async () => {
    const emit = vi.fn(async () => "id");
    const cleared = vi.fn(async () => {});
    await handleApprovalPushEvent({ type: "requested", record: rec() }, emit, cleared);
    await handleApprovalPushEvent(
      { type: "resolved", record: rec({ status: "approved" } as never) },
      emit,
      cleared,
    );
    await handleApprovalPushEvent(
      { type: "requested", record: rec({ status: "denied" } as never) },
      emit,
      cleared,
    );
    expect(emit).toHaveBeenCalledTimes(1);
    expect(cleared).toHaveBeenCalledTimes(1);
  });

  it("the resolved message is data-only and says who decided", () => {
    const m = approvalResolvedMessage(
      rec({
        status: "approved",
        decidedBy: "@boss",
        decidedVia: "telegram",
        decidedAt: 0,
      } as never),
      "ExponentPushToken[x]",
    );
    expect(m.title).toBeUndefined();
    expect(m.body).toBeUndefined();
    expect(m._contentAvailable).toBe(true);
    expect(m.data).toMatchObject({
      type: "approval.resolved",
      approvalId: "apv_1",
      decidedVia: "telegram",
    });
    expect(String(m.data?.outcome)).toContain("Already approved by @boss via Telegram");
  });
});
