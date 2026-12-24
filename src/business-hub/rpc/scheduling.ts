/** Business Hub RPCs for the scheduler (event types, availability, appointments, calendars, relay). */

import { getHubDb } from "../db.js";
import { refreshGoogleConfigured, syncBusy } from "../scheduling/calendars.js";
import {
  availableSlots,
  book,
  bookingRoot,
  cancel,
  confirm,
  decline,
  inviteIcs,
  links,
  reschedule,
  SchedulingError,
  setOutcome,
} from "../scheduling/engine.js";
import {
  buildSnapshot,
  ensureRelayKeys,
  getRelayKeys,
  httpTransport,
  relayTick,
} from "../scheduling/relay/worker.js";
import {
  publicLinks,
  requestAgentAction,
  schedulerDeps,
  type AgentAction,
} from "../scheduling/service.js";
import {
  defaultSchedule,
  deleteCalendar,
  deleteEventType,
  deleteLead,
  getAppointment,
  getEventType,
  getLead,
  getSettings,
  listAppointments,
  listCalendars,
  listEventTypes,
  listLeads,
  listSchedules,
  redactCalendar,
  saveCalendar,
  saveEventType,
  saveLead,
  saveSchedule,
  saveSettings,
} from "../scheduling/store.js";
import type { EventType, Qualification, Schedule, SchedulerSettings } from "../scheduling/types.js";
import { askAi, runAiQualification } from "../scheduling/ai-qualify.js";
import {
  cleanAiConfig,
  cleanRules,
  finalGrade,
  ruleLabel,
  ruleMatches,
  scoreRules,
} from "../scheduling/qualify.js";
import { defineHubHandlers, HubError, optBool, optNum, optStr, reqStr } from "./helpers.js";

export const SCHEDULING_METHOD_SCOPES: Record<string, "read" | "write" | "admin"> = {
  "hub.scheduling.overview": "read",
  "hub.scheduling.eventTypes.list": "read",
  "hub.scheduling.eventTypes.save": "write",
  "hub.scheduling.eventTypes.delete": "write",
  "hub.scheduling.schedules.list": "read",
  "hub.scheduling.schedules.save": "write",
  "hub.scheduling.slots": "read",
  "hub.scheduling.appointments.list": "read",
  "hub.scheduling.appointments.get": "read",
  "hub.scheduling.appointments.book": "write",
  "hub.scheduling.appointments.confirm": "write",
  "hub.scheduling.appointments.decline": "write",
  "hub.scheduling.appointments.reschedule": "write",
  "hub.scheduling.appointments.cancel": "write",
  "hub.scheduling.appointments.outcome": "write",
  "hub.scheduling.agent.request": "write",
  "hub.scheduling.calendars.list": "read",
  "hub.scheduling.calendars.save": "write",
  "hub.scheduling.calendars.delete": "write",
  "hub.scheduling.calendars.sync": "write",
  "hub.scheduling.settings.get": "read",
  "hub.scheduling.settings.save": "write",
  "hub.scheduling.relay.setup": "admin",
  "hub.scheduling.relay.sync": "write",
  "hub.scheduling.leads.list": "read",
  "hub.scheduling.leads.get": "read",
  "hub.scheduling.leads.delete": "write",
  "hub.scheduling.leads.export": "read",
  "hub.scheduling.leads.requalify": "write",
  "hub.scheduling.qualify.test": "read",
};

function rec(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

async function run<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof SchedulingError)
      throw new HubError(
        err.message,
        err.code === "NOT_FOUND"
          ? "NOT_FOUND"
          : err.code === "UNAVAILABLE"
            ? "UNAVAILABLE"
            : "INVALID_REQUEST",
      );
    throw err;
  }
}

function relayStatus(db = getHubDb()) {
  const s = getSettings(db);
  const keys = getRelayKeys(db);
  return {
    enabled: s.relay.enabled,
    url: s.relay.url,
    configured: Boolean(keys && s.relay.url),
    fingerprint: keys?.fingerprint ?? null,
    lastPullAt: s.relay.lastPullAt,
    lastPublishAt: s.relay.lastPublishAt,
    lastError: s.relay.lastError,
    pollSeconds: s.relay.pollSeconds,
  };
}

/** What the owner still has to connect, in plain words. */
function checklist(db = getHubDb(), googleConnected: boolean) {
  const s = getSettings(db);
  const cals = listCalendars(db);
  return [
    {
      id: "event_type",
      done: listEventTypes(db, { activeOnly: true }).length > 0,
      label: "Create an event type (what people can book)",
    },
    {
      id: "calendar",
      done: cals.some((c) => c.checkConflicts && !c.lastError),
      label: googleConnected
        ? "Add your Google calendar for conflict checks"
        : "Connect Google Calendar on the Schedule page (or add an ICS feed) for conflict checks",
    },
    {
      id: "public_url",
      done: Boolean(bookingRoot(db)),
      label: "Publish a public booking link (relay site or your public URL)",
    },
    {
      id: "email",
      done: Boolean(s.emailSender),
      label: "Pick an email sender for invitee confirmations + reminders",
    },
    {
      id: "owner_email",
      done: Boolean(s.ownerEmail),
      label: "Set your organizer email (shown in calendar invites)",
    },
  ];
}

export const schedulingHubHandlers = defineHubHandlers({
  "hub.scheduling.overview": async (_p, { db }) => {
    const googleConnected = await refreshGoogleConfigured();
    const now = Date.now();
    const upcoming = listAppointments(db, {
      from: now - 2 * 3600_000,
      to: now + 60 * 86_400_000,
      limit: 200,
    });
    return {
      settings: getSettings(db),
      eventTypes: listEventTypes(db),
      schedules: listSchedules(db).length ? listSchedules(db) : [defaultSchedule(db)],
      calendars: listCalendars(db).map(redactCalendar),
      appointments: upcoming,
      pending: upcoming.filter((a) => a.status === "pending").length,
      googleConnected,
      relay: relayStatus(db),
      links: publicLinks(db),
      checklist: checklist(db, googleConnected),
      leads: {
        total: listLeads(db, { limit: 1000 }).length,
        qualified: listLeads(db, { status: "qualified", limit: 1000 }).length,
        partial: listLeads(db, { status: "partial", limit: 1000 }).length,
        recent: listLeads(db, { limit: 8 }),
      },
    };
  },
  "hub.scheduling.eventTypes.list": (_p, { db }) => ({ eventTypes: listEventTypes(db) }),
  "hub.scheduling.eventTypes.save": (p, { db }) =>
    run(() => ({ eventType: saveEventType(db, rec(p.eventType ?? p) as Partial<EventType>) })),
  "hub.scheduling.eventTypes.delete": (p, { db }) =>
    run(() => deleteEventType(db, reqStr(p, "id"))),
  "hub.scheduling.schedules.list": (_p, { db }) => ({
    schedules: listSchedules(db).length ? listSchedules(db) : [defaultSchedule(db)],
  }),
  "hub.scheduling.schedules.save": (p, { db }) =>
    run(() => ({ schedule: saveSchedule(db, rec(p.schedule ?? p) as Partial<Schedule>) })),
  "hub.scheduling.slots": async (p, { db }) => {
    const deps = await schedulerDeps(db);
    return run(() => {
      const r = availableSlots(deps, reqStr(p, "eventType"), {
        from: optNum(p, "from"),
        to: optNum(p, "to"),
        max: optNum(p, "max") ?? 200,
      });
      return { eventType: r.eventType.slug, timezone: r.timezone, slots: r.slots };
    });
  },
  "hub.scheduling.appointments.list": (p, { db }) => ({
    appointments: listAppointments(db, {
      from: optNum(p, "from"),
      to: optNum(p, "to"),
      status: optStr(p, "status"),
      eventTypeId: optStr(p, "eventTypeId"),
      limit: optNum(p, "limit"),
    }),
  }),
  "hub.scheduling.appointments.get": (p, { db }) => {
    const a = getAppointment(db, reqStr(p, "id"));
    if (!a) throw new HubError("appointment not found", "NOT_FOUND");
    const et = getEventType(db, a.eventTypeId);
    return {
      appointment: a,
      eventType: et,
      manageUrl: et ? links(db, a, et).manageUrl : null,
      ics: optBool(p, "withIcs") ? inviteIcs(db, a) : undefined,
    };
  },
  "hub.scheduling.appointments.book": async (p, { db }) => {
    const deps = await schedulerDeps(db);
    return run(async () => {
      const r = await book(deps, {
        eventType: reqStr(p, "eventType"),
        startsAt: Number(p.startsAt),
        name: reqStr(p, "name"),
        email: reqStr(p, "email"),
        phone: optStr(p, "phone") ?? null,
        timezone: optStr(p, "timezone") ?? null,
        answers: rec(p.answers),
        notes: optStr(p, "notes") ?? null,
        hostId: optStr(p, "hostId") ?? null,
        allowOutsideHours: optBool(p, "allowOutsideHours") === true,
        silent: optBool(p, "notifyInvitee") === false,
        source: "admin",
      });
      return { appointment: r.appointment, manageUrl: r.manageUrl };
    });
  },
  "hub.scheduling.appointments.confirm": async (p, { db }) => {
    const deps = await schedulerDeps(db);
    return run(async () => ({ appointment: await confirm(deps, reqStr(p, "id")) }));
  },
  "hub.scheduling.appointments.decline": async (p, { db }) => {
    const deps = await schedulerDeps(db);
    return run(async () => ({
      appointment: await decline(deps, reqStr(p, "id"), optStr(p, "reason")),
    }));
  },
  "hub.scheduling.appointments.reschedule": async (p, { db }) => {
    const deps = await schedulerDeps(db);
    return run(async () => ({
      appointment: await reschedule(deps, reqStr(p, "id"), {
        startsAt: Number(p.startsAt),
        by: "owner",
        allowOutsideHours: optBool(p, "allowOutsideHours") === true,
      }),
    }));
  },
  "hub.scheduling.appointments.cancel": async (p, { db }) => {
    const deps = await schedulerDeps(db);
    return run(async () => ({
      appointment: await cancel(deps, reqStr(p, "id"), {
        reason: optStr(p, "reason") ?? null,
        by: "owner",
      }),
    }));
  },
  "hub.scheduling.appointments.outcome": (p, { db }) =>
    run(() => {
      const status = reqStr(p, "status");
      if (status !== "no_show" && status !== "completed")
        throw new HubError("status must be no_show or completed");
      return { appointment: setOutcome(db, reqStr(p, "id"), status) };
    }),
  "hub.scheduling.agent.request": async (p, { db }) => {
    const action = reqStr(p, "action");
    let a: AgentAction;
    if (action === "book")
      a = {
        action,
        eventType: reqStr(p, "eventType"),
        startsAt: Number(p.startsAt),
        name: reqStr(p, "name"),
        email: reqStr(p, "email"),
        phone: optStr(p, "phone"),
        timezone: optStr(p, "timezone"),
        notes: optStr(p, "notes"),
        allowOutsideHours: optBool(p, "allowOutsideHours") === true,
      };
    else if (action === "move")
      a = {
        action,
        appointmentId: reqStr(p, "appointmentId"),
        startsAt: Number(p.startsAt),
        allowOutsideHours: optBool(p, "allowOutsideHours") === true,
      };
    else if (action === "cancel")
      a = { action, appointmentId: reqStr(p, "appointmentId"), reason: optStr(p, "reason") };
    else throw new HubError("action must be book, move or cancel");
    if ((a.action === "book" || a.action === "move") && !Number.isFinite(a.startsAt))
      throw new HubError("startsAt (epoch ms) required");
    if (a.action !== "book" && !getAppointment(db, a.appointmentId))
      throw new HubError("appointment not found", "NOT_FOUND");
    if (a.action === "book" && !getEventType(db, a.eventType))
      throw new HubError("event type not found", "NOT_FOUND");
    return requestAgentAction(db, a, {
      agentId: optStr(p, "agentId"),
      sessionKey: optStr(p, "sessionKey"),
    });
  },
  "hub.scheduling.calendars.list": async (_p, { db }) => ({
    calendars: listCalendars(db).map(redactCalendar),
    googleConnected: await refreshGoogleConfigured(),
  }),
  "hub.scheduling.calendars.save": (p, { db }) =>
    run(() => ({ calendar: redactCalendar(saveCalendar(db, rec(p.calendar ?? p))) })),
  "hub.scheduling.calendars.delete": (p, { db }) => ({
    deleted: deleteCalendar(db, reqStr(p, "id")),
  }),
  "hub.scheduling.calendars.sync": async (_p, { db }) => {
    const deps = await schedulerDeps(db);
    await refreshGoogleConfigured();
    return {
      results: await syncBusy(db, deps.calendar),
      calendars: listCalendars(db).map(redactCalendar),
    };
  },
  "hub.scheduling.settings.get": (_p, { db }) => ({
    settings: getSettings(db),
    relay: relayStatus(db),
  }),
  "hub.scheduling.settings.save": (p, { db }) =>
    run(() => {
      const patch = rec(p.settings ?? p) as Partial<SchedulerSettings>;
      // Relay keys / state are not writable through settings.
      // Only keys the caller actually sent: a partial patch must not wipe the URL.
      if (patch.relay) {
        const r = patch.relay;
        patch.relay = Object.fromEntries(
          (["enabled", "url", "pollSeconds"] as const)
            .filter((k) => r[k] !== undefined)
            .map((k) => [k, r[k]]),
        ) as SchedulerSettings["relay"];
      }
      return { settings: saveSettings(db, patch) };
    }),
  "hub.scheduling.relay.setup": async (p, { db }) =>
    run(async () => {
      const keys = await ensureRelayKeys(db, { rotate: optBool(p, "rotate") === true });
      const url = optStr(p, "url");
      const s = saveSettings(db, {
        relay: {
          ...getSettings(db).relay,
          ...(url !== undefined ? { url } : {}),
          enabled: optBool(p, "enabled") ?? getSettings(db).relay.enabled,
        },
        ...(url && optBool(p, "useAsPublicUrl") !== false ? { publicBaseUrl: url } : {}),
      });
      return {
        relay: relayStatus(db),
        settings: s,
        // Paste these into the relay site's environment (Netlify → Site settings → Environment variables).
        env: {
          RELAY_SECRET: keys.secret,
          RELAY_ENC_KEY_FP: keys.fingerprint,
          ...(s.relay.url ? { RELAY_ALLOWED_ORIGINS: "" } : {}),
        },
      };
    }),
  "hub.scheduling.relay.sync": async (_p, { db }) => {
    const s = getSettings(db);
    const deps = await schedulerDeps(db);
    if (!s.relay.url) {
      const keys = await ensureRelayKeys(db);
      return {
        preview: buildSnapshot(deps, keys),
        note: "No relay URL set — showing what would be published.",
      };
    }
    return run(async () => ({
      result: await relayTick(deps, httpTransport(s.relay.url!), { forcePublish: true }),
      relay: relayStatus(db),
    }));
  },
  "hub.scheduling.leads.list": (p, { db }) => ({
    leads: listLeads(db, {
      eventTypeId: optStr(p, "eventTypeId") ?? undefined,
      status: optStr(p, "status") ?? undefined,
      limit: optNum(p, "limit"),
      from: optNum(p, "from"),
      to: optNum(p, "to"),
    }),
  }),
  "hub.scheduling.leads.get": (p, { db }) => {
    const lead = getLead(db, reqStr(p, "id"));
    if (!lead) throw new HubError("lead not found", "NOT_FOUND");
    return { lead, eventType: getEventType(db, lead.eventTypeId) };
  },
  "hub.scheduling.leads.delete": (p, { db }) => ({ deleted: deleteLead(db, reqStr(p, "id")) }),
  /** Re-run AI qualification for one lead now (owner button). */
  "hub.scheduling.leads.requalify": async (p, { db }) => {
    const lead = getLead(db, reqStr(p, "id"));
    if (!lead) throw new HubError("lead not found", "NOT_FOUND");
    const et = getEventType(db, lead.eventTypeId);
    if (!et?.intake?.ai?.enabled || et.intake.ai.mode === "rules")
      throw new HubError("turn on AI qualification for this event type first", "INVALID_REQUEST");
    // Reset attempts so a manual re-run always gets a fresh try.
    saveLead(db, { id: lead.id, ai: lead.ai ? { ...lead.ai, attempts: 0 } : null });
    const deps = await schedulerDeps(db);
    const out = await runAiQualification(db, lead.id, (t) => deps.notify.owner(t));
    return { lead: out };
  },
  /**
   * "Test this rule": evaluate unsaved rules (+ optional AI) against sample
   * answers. Nothing is stored. `rules` / `qualification` / `ai` default to the
   * saved event type's config when an eventTypeId is given.
   */
  "hub.scheduling.qualify.test": async (p, { db }) => {
    const et = optStr(p, "eventTypeId") ? getEventType(db, optStr(p, "eventTypeId")!) : null;
    const qIn = (p.qualification ?? null) as Record<string, unknown> | null;
    const saved = et?.intake?.qualification ?? null;
    let rules;
    try {
      rules = cleanRules(p.rules ?? qIn?.rules ?? saved?.rules ?? []);
    } catch (err) {
      throw new HubError(err instanceof Error ? err.message : String(err), "INVALID_REQUEST");
    }
    const num = (v: unknown, d: number | null) =>
      v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) ? d : Number(v);
    const qualification: Qualification = {
      rules,
      qualifyThreshold: num(qIn?.qualifyThreshold, saved?.qualifyThreshold ?? 0) ?? 0,
      disqualifyThreshold: num(qIn?.disqualifyThreshold, saved?.disqualifyThreshold ?? null),
      hotThreshold: num(qIn?.hotThreshold, saved?.hotThreshold ?? null),
      warmThreshold: num(qIn?.warmThreshold, saved?.warmThreshold ?? null),
    };
    const rawAnswers = (p.answers ?? {}) as Record<string, unknown>;
    const answers: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawAnswers).slice(0, 60))
      answers[String(k).slice(0, 80)] = (Array.isArray(v) ? v.join(",") : String(v ?? "")).slice(
        0,
        2000,
      );
    const email = optStr(p, "email") ?? "";
    const input = { answers, email };
    const perRule = rules.map((r, i) => ({
      label: ruleLabel(r, i),
      matched: ruleMatches(r, input),
      points: r.points,
      disqualify: Boolean(r.disqualify),
    }));
    const result = scoreRules(qualification, input);
    const ai = cleanAiConfig(p.ai, et?.intake?.ai ?? null);
    let aiResult: Record<string, unknown> | null = null;
    if (optBool(p, "runAi") && ai?.enabled && ai.mode !== "rules") {
      const fakeEt: EventType =
        et ??
        ({
          name: optStr(p, "eventName") ?? "Meeting",
          questions: Object.keys(answers).map((id) => ({ id, label: id, type: "text" })),
        } as unknown as EventType);
      try {
        const v = await askAi(fakeEt, ai, {
          name: optStr(p, "name") ?? "Test Visitor",
          email,
          phone: null,
          answers,
        });
        aiResult = { status: "done", ...v };
      } catch (err) {
        aiResult = { status: "error", error: err instanceof Error ? err.message : String(err) };
      }
    }
    const fin = finalGrade(
      result,
      ai,
      aiResult?.status === "done" ? (aiResult.score as number) : null,
    );
    return { rules: perRule, result, ai: aiResult, final: fin };
  },
  "hub.scheduling.leads.export": (p, { db }) => {
    const leads = listLeads(db, {
      eventTypeId: optStr(p, "eventTypeId") ?? undefined,
      status: optStr(p, "status") ?? undefined,
      limit: 1000,
    });
    const ets = new Map(listEventTypes(db).map((e) => [e.id, e]));
    const header = [
      "id",
      "createdAt",
      "event_type",
      "status",
      "score",
      "name",
      "email",
      "phone",
      "tags",
      "disqualified_reason",
      "grade",
      "final_score",
      "ai_score",
      "ai_reasoning",
      "ai_next_step",
      "answers",
    ];
    const rows = leads.map((l) => {
      const et = ets.get(l.eventTypeId);
      const answers = Object.entries(l.answers)
        .map(([k, v]) => {
          const q = et?.questions.find((x) => x.id === k);
          return `${q?.label ?? k}: ${v}`;
        })
        .join(" | ");
      return [
        l.id,
        new Date(l.createdAt).toISOString(),
        et?.name ?? l.eventTypeId,
        l.status,
        String(l.score),
        l.name,
        l.email,
        l.phone ?? "",
        l.tags.join(";"),
        l.disqualifiedReason ?? "",
        l.grade ?? "",
        l.finalScore == null ? "" : String(l.finalScore),
        l.ai?.score == null ? "" : String(l.ai.score),
        l.ai?.reasoning ?? l.ai?.error ?? "",
        l.ai?.nextStep ?? "",
        answers.replace(/"/g, '""'),
      ];
    });
    const csv = [header, ...rows]
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    return { csv, count: leads.length };
  },
});
