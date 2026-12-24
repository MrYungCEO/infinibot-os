import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetScheduleChatStore,
  _setLiveSchedules,
  nextRunState,
  activeRecord,
  applyRecord,
  cadenceFromForm,
  confirmProposal,
  draftIssue,
  formFromCadence,
  getScheduleChatState,
  handleScheduleChatGatewayEvent,
  initialScheduleChatState,
  loadScheduleChat,
  recordsForSession,
  sameChatSession,
  type ScheduleChatRecord,
} from "./store";

const NOW = Date.UTC(2026, 10, 3, 12);

function rec(over: Partial<ScheduleChatRecord> = {}): ScheduleChatRecord {
  return {
    id: "sch_1",
    kind: "proposal",
    action: "create",
    title: "New schedule: Weekly plan",
    note: "",
    ownerTz: "UTC",
    draft: { name: "Weekly plan", enabled: true, cadence: { kind: "cron", expr: "0 9 * * 1" }, target: { kind: "prompt", message: "Plan" } },
    requester: { agentId: "main", sessionKey: "agent:main:main", label: null, channel: "webchat" },
    status: "pending",
    createdAt: NOW,
    expiresAt: NOW + 600_000,
    ...over,
  };
}

describe("schedule chat store (pure)", () => {
  it("applies requested + resolved records and picks the active proposal", () => {
    let s = applyRecord(initialScheduleChatState(), rec());
    s = applyRecord(s, rec({ id: "sch_card", kind: "card", status: "shown", createdAt: NOW + 1 }));
    expect(activeRecord(s, NOW)?.id).toBe("sch_1"); // cards never pop the modal
    s = { ...s, focusId: "sch_1" };
    s = applyRecord(s, rec({ status: "confirmed", result: { jobId: "j1" } }));
    expect(s.focusId).toBeNull();
    expect(activeRecord(s, NOW)).toBeNull();
    expect(s.records.map((r) => r.status)).toEqual(["confirmed", "shown"]);
  });

  it("shows cards for the chat by alias-aware session key, pending proposals always kept", () => {
    const records = [
      rec({ id: "a", kind: "card", status: "shown", createdAt: 1 }),
      rec({ id: "b", kind: "card", status: "shown", createdAt: 2 }),
      rec({ id: "c", kind: "card", status: "shown", createdAt: 3, requester: { agentId: null, sessionKey: "webchat-other", label: null, channel: null } }),
      rec({ id: "d", status: "pending", createdAt: 0 }),
    ];
    const s = { ...initialScheduleChatState(), records };
    expect(recordsForSession(s, "main", 2).map((r) => r.id)).toEqual(["d", "b"]);
    expect(sameChatSession("main", "agent:main:main")).toBe(true);
    expect(sameChatSession("agent:a:x", "agent:b:x")).toBe(false);
  });

  it("round-trips cadence through the modal form", () => {
    expect(formFromCadence({ kind: "cron", expr: "0 9 * * 1" }, "UTC")).toMatchObject({ mode: "weekly", time: "09:00", days: [1] });
    expect(formFromCadence({ kind: "cron", expr: "30 8 * * 1-5", tz: "Asia/Bangkok" }, "UTC")).toMatchObject({ mode: "weekdays", time: "08:30", tz: "Asia/Bangkok" });
    expect(formFromCadence({ kind: "cron", expr: "0 6 15 * *" }, "UTC")).toMatchObject({ mode: "monthly", dom: 15 });
    expect(formFromCadence({ kind: "cron", expr: "*/10 * * * *" }, "UTC")).toMatchObject({ mode: "cron", expr: "*/10 * * * *" });
    expect(formFromCadence({ kind: "every", everyMs: 7_200_000 }, "UTC")).toMatchObject({ mode: "interval", everyMinutes: 120 });

    const base = formFromCadence(undefined, "UTC", NOW);
    expect(cadenceFromForm({ ...base, mode: "weekly", days: [5, 1, 1], time: "17:05" }).cadence).toEqual({ kind: "cron", expr: "5 17 * * 1,5", tz: "UTC" });
    expect(cadenceFromForm({ ...base, mode: "monthly", dom: 1, time: "09:00" }).cadence).toEqual({ kind: "cron", expr: "0 9 1 * *", tz: "UTC" });
    expect(cadenceFromForm({ ...base, mode: "daily", time: "21:30" }).cadence?.kind).toBe("cron");
    expect(cadenceFromForm({ ...base, mode: "interval", everyMinutes: 15 }).cadence).toEqual({ kind: "every", everyMs: 900_000 });
    expect(cadenceFromForm({ ...base, mode: "weekly", days: [] }).error).toMatch(/day/);
    expect(cadenceFromForm({ ...base, mode: "cron", expr: "0 9 *" }).error).toMatch(/5 fields/);
    expect(cadenceFromForm({ ...base, mode: "daily", time: "25:00" }).error).toMatch(/time/);
  });

  it("flags drafts that can't be confirmed", () => {
    const d = rec().draft!;
    expect(draftIssue(d)).toBeNull();
    expect(draftIssue({ ...d, name: " " })).toMatch(/name/);
    expect(draftIssue({ ...d, target: { kind: "workflow", workflowId: "" } })).toMatch(/workflow/);
    expect(draftIssue({ ...d, target: { kind: "prompt", message: "" } })).toMatch(/agent/);
  });
});

describe("schedule chat store (client)", () => {
  beforeEach(() => _resetScheduleChatStore());

  it("reloads every record on hello and follows gateway events", async () => {
    const client = { request: vi.fn(async () => ({ records: [rec(), { junk: true }] })) as never };
    _resetScheduleChatStore({}, client);
    await loadScheduleChat();
    expect(client.request).toHaveBeenCalledWith("schedule_chat.list", { status: "all", limit: 200 });
    expect(getScheduleChatState().records.map((r) => r.id)).toEqual(["sch_1"]);
    expect(handleScheduleChatGatewayEvent("schedule_chat.resolved", { record: rec({ status: "cancelled" }) })).toBe(true);
    expect(getScheduleChatState().records[0]!.status).toBe("cancelled");
    expect(handleScheduleChatGatewayEvent("user_input.requested", {})).toBe(false);
  });

  it("confirm sends the edited draft; an apply error stays in the modal", async () => {
    const client = {
      request: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, error: "cron store locked" })
        .mockResolvedValueOnce({ ok: true, record: rec({ status: "confirmed", result: { jobId: "j1", edited: true } }) }),
    };
    _resetScheduleChatStore({ records: [rec()] }, client);
    const draft = { ...rec().draft!, name: "Edited" };
    expect(await confirmProposal("sch_1", draft)).toBe(false);
    expect(getScheduleChatState().error).toBe("cron store locked");
    expect(await confirmProposal("sch_1", draft)).toBe(true);
    expect(client.request).toHaveBeenLastCalledWith("schedule_chat.confirm", { id: "sch_1", draft });
    expect(getScheduleChatState()).toMatchObject({ busy: false, error: null });
    expect(getScheduleChatState().records[0]!.status).toBe("confirmed");
  });
});

describe("nextRunState (live next run on chat cards)", () => {
  const H = 3_600_000;
  const snap = {
    id: "cron:f974",
    source: "cron",
    sourceId: "f974",
    name: "Daily ATM PAMM card",
    cadence: { kind: "cron", expr: "0 15 * * 1-5" },
    cadenceLabel: "Weekdays at 15:00",
    bucket: "daily",
    tz: "Asia/Bangkok",
    enabled: true,
    nextRunAtMs: NOW - 26 * H, // the stale "Next 1d ago" snapshot
    upcoming: [NOW - 26 * H, NOW - 2 * H, NOW + 22 * H],
    lastRunAtMs: null,
    lastStatus: null,
    owner: "kinglyvault-manager",
    target: "agent",
    actions: [],
  } as unknown as Parameters<typeof nextRunState>[0];

  it("prefers the live entry over the stale snapshot", () => {
    const live = { ...snap, nextRunAtMs: NOW + 22 * H, lastRunAtMs: NOW - 2 * H, lastStatus: "ok" as const };
    const st = nextRunState(snap, { ok: true, loadedAt: NOW, byId: { [snap.id]: live } }, NOW, NOW - 30 * H);
    expect(st.text).toBe("Next in 22h");
    expect(st.isLive).toBe(true);
    expect(st.entry.lastStatus).toBe("ok");
  });

  it("never says 'Next 1d ago' from a snapshot: uses its next future fire", () => {
    const st = nextRunState(snap, { ok: false, loadedAt: 0, byId: {} }, NOW);
    expect(st.text).toBe("Next in 22h");
    expect(st.isLive).toBe(false);
  });

  it("a live next run in the past is reported as missed", () => {
    const live = { ...snap, nextRunAtMs: NOW - 3 * H };
    const st = nextRunState(snap, { ok: true, loadedAt: NOW, byId: { [snap.id]: live } }, NOW);
    expect(st.text).toBe("Missed · due 3h ago");
    expect(st.tone).toBe("danger");
  });

  it("paused / running / deleted", () => {
    const l = (e: object) => ({ ok: true, loadedAt: NOW, byId: { [snap.id]: { ...snap, ...e } } });
    expect(nextRunState(snap, l({ enabled: false }), NOW).text).toBe("Paused");
    expect(nextRunState(snap, l({ lastStatus: "running" }), NOW).text).toBe("Running now");
    expect(nextRunState(snap, { ok: true, loadedAt: NOW, byId: {} }, NOW, NOW - H).text).toBe("No longer scheduled");
    // A list loaded before the card was posted doesn't prove the job is gone.
    expect(nextRunState(snap, { ok: true, loadedAt: NOW - 2 * H, byId: {} }, NOW, NOW - H).gone).toBe(false);
  });

  it("test hook resets", () => {
    _setLiveSchedules({ ok: false, loadedAt: 0, byId: {} });
  });
});
