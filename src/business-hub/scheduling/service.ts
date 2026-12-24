/**
 * Scheduler service glue: live deps (overridable for side instances / tests),
 * the background tick, the public relay status and agent actions that route
 * through the approval registry.
 */

import type { HubDb } from "../db.js";
import { mockCalendarBackend } from "./calendars.js";
import {
  book,
  bookingRoot,
  cancel,
  liveSchedulerDeps,
  remindersTick,
  reschedule,
  type SchedulerDeps,
} from "./engine.js";
import { syncBusy } from "./calendars.js";
import { getAppointment, getEventType, getSettings, listEventTypes } from "./store.js";
import { formatInZone } from "./tz.js";
import { httpTransport, relayHealthProbe, relayTick } from "./relay/worker.js";
import { getMeta, setMeta } from "../db.js";
import { aiQualifyTick } from "./ai-qualify.js";

type DepsFactory = (db: HubDb) => Promise<SchedulerDeps>;

let factory: DepsFactory | null = null;

/**
 * INFINIBOT_SCHEDULER_MOCK_CALENDAR=1 swaps the Google backend for the in-memory
 * mock and notifications for a log — used by side instances and the
 * end-to-end proof so nothing ever reaches a real calendar or person.
 */
function mockFromEnv(): DepsFactory | null {
  if (process.env.INFINIBOT_SCHEDULER_MOCK_CALENDAR !== "1") return null;
  const cal = mockCalendarBackend();
  return async (db) => ({
    db,
    calendar: cal.backend,
    notify: {
      async email(i) {
        console.log(`[scheduler:mock-email] ${i.subject}`);
        return true;
      },
      async owner(t) {
        console.log(`[scheduler:mock-telegram] ${t.split("\n")[0]}`);
        return true;
      },
    },
  });
}

export function setSchedulerDepsFactory(f: DepsFactory | null): void {
  factory = f;
}

export async function schedulerDeps(db: HubDb): Promise<SchedulerDeps> {
  return (factory ?? mockFromEnv() ?? liveSchedulerDeps)(db);
}

// ── background tick ─────────────────────────────────────────────────────────

let lastBusySync = 0;
let lastRelay = 0;
let lastHealthProbe = 0;
let running = false;

const HEALTH_PROBE_INTERVAL_MS = 5 * 60_000;
const RETRY_DELAY_MS = Number(process.env.INFINIBOT_SCHED_RETRY_MS ?? 3000);
// (relayHealthProbe re-signs on every call, so the retry gets a fresh nonce.)
const HEALTH_META_KEY = "sched.relay.health";

type HealthState = "up" | "down" | "unknown";

function readHealthState(db: HubDb): HealthState {
  const v = getMeta(db, HEALTH_META_KEY);
  return v === "up" || v === "down" ? v : "unknown";
}

async function probeRelayHealth(deps: SchedulerDeps, url: string, now: number): Promise<void> {
  const { ensureRelayKeys } = await import("./relay/worker.js");
  const keys = await ensureRelayKeys(deps.db);
  let h = await relayHealthProbe(httpTransport(url), keys, now);
  // One automatic retry: a brief network blip (host-wide "fetch failed") must
  // not flip the relay to "down" and alert the owner.
  if (!(h.ok && h.reachable && h.online)) {
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    h = await relayHealthProbe(httpTransport(url), keys, Date.now());
  }
  const next: HealthState = h.ok && h.reachable && h.online ? "up" : "down";
  const prev = readHealthState(deps.db);
  setMeta(deps.db, HEALTH_META_KEY, next);
  // Alert the owner only on a real state transition (no spam on every tick).
  if (next !== prev) {
    if (next === "down") {
      await deps.notify
        .owner(
          `⚠️ Booking relay unreachable: ${url}${h.detail ? `\n${h.detail}` : ""}\nNew booking requests are still queueing on the relay and will process when it returns.`,
        )
        .catch(() => false);
    } else if (next === "up" && prev === "down") {
      await deps.notify.owner(`✅ Booking relay is back online: ${url}`).catch(() => false);
    }
  }
}

/** One scheduler pass: refresh busy caches, send due reminders, relay publish/pull. */
export async function schedulerTick(db: HubDb, now = Date.now()): Promise<Record<string, unknown>> {
  if (running) return { skipped: "busy" };
  if (!listEventTypes(db).length) return { skipped: "no event types" };
  running = true;
  try {
    const deps = await schedulerDeps(db);
    const out: Record<string, unknown> = {};
    if (now - lastBusySync > 5 * 60_000) {
      out.busy = await syncBusy(db, deps.calendar, { now });
      lastBusySync = now;
    }
    out.reminders = await remindersTick(deps);
    // AI qualification recovery (leads left "pending" by a restart). Isolated:
    // a model / DB problem here can never break the tick or the gateway.
    out.aiRetried = await aiQualifyTick(db, (t) => deps.notify.owner(t), now).catch(() => 0);
    const s = getSettings(db);
    if (s.relay.enabled && s.relay.url) {
      // Synthetic health probe — catches a relay that answers but stopped
      // publishing, and alerts the owner on up↔down transitions.
      if (now - lastHealthProbe >= HEALTH_PROBE_INTERVAL_MS) {
        lastHealthProbe = now;
        await probeRelayHealth(deps, s.relay.url, now).catch(() => undefined);
      }
      if (now - lastRelay >= s.relay.pollSeconds * 1000) {
        lastRelay = now;
        out.relay = await relayTick(deps, httpTransport(s.relay.url)).catch((e) => ({
          error: String(e),
        }));
      }
    }
    return out;
  } finally {
    running = false;
  }
}

export function resetSchedulerTick() {
  lastBusySync = 0;
  lastRelay = 0;
  lastHealthProbe = 0;
  running = false;
}

// ── agent actions (approval-gated) ──────────────────────────────────────────

export type AgentAction =
  | {
      action: "book";
      eventType: string;
      startsAt: number;
      name: string;
      email: string;
      phone?: string;
      timezone?: string;
      notes?: string;
      allowOutsideHours?: boolean;
    }
  | { action: "move"; appointmentId: string; startsAt: number; allowOutsideHours?: boolean }
  | { action: "cancel"; appointmentId: string; reason?: string };

function describeAction(db: HubDb, a: AgentAction): { title: string; summary: string } {
  if (a.action === "book") {
    const et = getEventType(db, a.eventType);
    return {
      title: `Book ${et?.name ?? a.eventType} with ${a.name}`,
      summary: `${formatInZone(a.startsAt, "UTC")} UTC · ${a.email}. Sends the invitee a confirmation + calendar invite.`,
    };
  }
  const appt = getAppointment(db, a.appointmentId);
  const who = appt ? `${appt.name} <${appt.email}>` : a.appointmentId;
  if (a.action === "move")
    return {
      title: `Move appointment with ${appt?.name ?? "invitee"}`,
      summary: `${appt ? formatInZone(appt.startsAt, "UTC") : "?"} → ${formatInZone(a.startsAt, "UTC")} UTC · ${who}. Notifies the invitee.`,
    };
  return {
    title: `Cancel appointment with ${appt?.name ?? "invitee"}`,
    summary: `${appt ? formatInZone(appt.startsAt, "UTC") : "?"} UTC · ${who}${a.reason ? ` · reason: ${a.reason}` : ""}. Notifies the invitee.`,
  };
}

export async function executeAgentAction(deps: SchedulerDeps, a: AgentAction) {
  if (a.action === "book") return book(deps, { ...a, eventType: a.eventType, source: "agent" });
  if (a.action === "move")
    return reschedule(deps, a.appointmentId, {
      startsAt: a.startsAt,
      by: "agent",
      allowOutsideHours: a.allowOutsideHours,
    });
  return cancel(deps, a.appointmentId, { reason: a.reason ?? null, by: "agent" });
}

/**
 * Agents never message invitees directly: the change is queued as an approval
 * (Approvals inbox / Telegram) and runs only when the owner approves.
 */
export async function requestAgentAction(
  db: HubDb,
  a: AgentAction,
  requester: { agentId?: string | null; sessionKey?: string | null } = {},
): Promise<{ status: "approval_required"; approvalId: string; title: string; summary: string }> {
  const reg = await import("../../autonomy/approval-registry.js");
  const d = describeAction(db, a);
  const rec = reg.createApprovalRequest({
    source: "custom",
    title: d.title,
    summary: d.summary,
    details: JSON.stringify(a, null, 2),
    risk: "medium",
    options: ["approve", "deny"],
    timeoutMs: 24 * 3600_000,
    requester: {
      label: "Scheduler",
      agentId: requester.agentId ?? null,
      sessionKey: requester.sessionKey ?? null,
    },
    sourceRef: { kind: "scheduler-action", action: a.action },
    onResolve: (r: { status: string }) => {
      if (r.status !== "approved") return;
      void (async () => {
        const deps = await schedulerDeps(db);
        await executeAgentAction(deps, a);
      })().catch((err) =>
        console.warn(
          `[scheduler] approved ${a.action} failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    },
  } as Parameters<typeof reg.createApprovalRequest>[0]);
  return { status: "approval_required", approvalId: rec.id, ...d };
}

export function publicLinks(db: HubDb) {
  const root = bookingRoot(db);
  return {
    root,
    eventTypes: listEventTypes(db, { activeOnly: true }).map((et) => ({
      slug: et.slug,
      url: root ? `${root}?e=${encodeURIComponent(et.slug)}` : null,
      embed: root
        ? `<iframe src="${root}?e=${encodeURIComponent(et.slug)}&embed=1" style="width:100%;min-height:720px;border:0" loading="lazy" title="Book ${et.name.replace(/"/g, "&quot;")}"></iframe>`
        : null,
    })),
  };
}
