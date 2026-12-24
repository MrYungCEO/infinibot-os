/**
 * CDO monitor engine: one check → state update → incident lifecycle.
 *
 *   up ──(failThreshold consecutive failures)──▶ incident OPEN + alert
 *        each later failing check runs the next remediation in the ladder
 *        (bounded by maxRemediations, ≥2 min apart) and asks for a re-check
 *        30 s later; ladder exhausted → one ESCALATION alert ("needs you").
 *   incident open ──(a passing check)──▶ RESOLVED + recovery alert (what fixed it).
 *
 * TLS expiry warnings alert once per bucket (warn window, 7, 3, 1 days) rather
 * than opening incidents. Every alert carries the evidence: status, latency,
 * failing pages, TLS days left, deploy id, error rate and the check time.
 */

import { runMonitorCheck, withTimeout, type CheckDeps } from "./checks.js";
import { resolveAlertChatId as resolveAlertChannel } from "../infra/alert-channels.js";
import { sendCdoAlert } from "./notify.js";
import { describeRemediation, runRemediation, type RemediationDeps } from "./remediation.js";
import { getIncident, getMonitor, loadCdoState, mutateCdoState, newId } from "./store.js";
import type { CdoCheckResult, CdoIncident, CdoMonitor } from "./types.js";

export type EngineDeps = CheckDeps &
  RemediationDeps & {
    alert?: typeof sendCdoAlert;
  };

const REMEDIATION_SPACING_MS = 2 * 60_000;
const RECHECK_AFTER_REMEDIATION_MS = 30_000;

function fmtTime(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 19) + "Z";
}

export function formatEvidence(m: CdoMonitor, r: CdoCheckResult): string {
  const lines: string[] = [];
  const main = r.main;
  lines.push(
    `• ${m.url} → ${main.status ? `HTTP ${main.status}` : (main.error ?? "no response")}` +
      `${typeof main.latencyMs === "number" ? ` in ${main.latencyMs} ms` : ""}`,
  );
  for (const p of r.pages) {
    lines.push(
      `• ${p.url} → ${p.status ? `HTTP ${p.status}` : (p.error ?? "no response")}` +
        `${typeof p.latencyMs === "number" ? ` in ${p.latencyMs} ms` : ""}${p.ok ? "" : " ✗"}`,
    );
  }
  if (r.ssl) {
    lines.push(
      `• TLS: ${typeof r.ssl.daysLeft === "number" ? `${r.ssl.daysLeft} days left` : "unknown"}` +
        `${r.ssl.issuer ? ` (${r.ssl.issuer})` : ""}${r.ssl.error ? ` — ${r.ssl.error}` : ""}`,
    );
  }
  if (r.deploy) {
    lines.push(
      `• Deploy: ${r.deploy.id ?? "?"}${r.deploy.state ? ` (${r.deploy.state})` : ""}${r.deploy.error ? ` — ${r.deploy.error}` : ""}`,
    );
  }
  lines.push(`• Error rate (1 h): ${r.errorRatePct}%`);
  if (r.reasons.length) lines.push(`• Why: ${r.reasons.join("; ")}`);
  lines.push(`• Checked: ${fmtTime(r.at)}`);
  return lines.join("\n");
}

/** Degraded only because the certificate is in its warning window. */
function sslOnlyDegraded(r: CdoCheckResult): boolean {
  return (
    r.state === "degraded" &&
    r.reasons.length > 0 &&
    r.reasons.every((x) => x.startsWith("TLS certificate expires in"))
  );
}

function sslBucket(daysLeft: number, warnDays: number): number | null {
  if (daysLeft > warnDays) return null;
  for (const b of [1, 3, 7]) if (daysLeft <= b) return b;
  return warnDays;
}

export type CheckOutcome = {
  monitor: CdoMonitor;
  result: CdoCheckResult;
  incident?: CdoIncident;
  events: string[];
};

export async function checkMonitorNow(id: string, deps: EngineDeps = {}): Promise<CheckOutcome> {
  const before = getMonitor(id);
  if (!before) throw new Error(`unknown monitor ${id}`);
  const result = await runMonitorCheck(before, deps);
  const rawAlert = deps.alert ?? sendCdoAlert;
  // Monitor alerts (site down / TLS / recovered) → "InfiniBot: Reliability" channel when mapped,
  // unless the monitor names its own chat. Briefs and "CDO needs you" stay in the owner DM.
  const alert: typeof sendCdoAlert = (p) =>
    withTimeout(
      rawAlert({ ...p, chatId: p.chatId || resolveAlertChannel("reliability") || undefined }),
      45_000,
      () => ({
        ok: false,
        error: "alert send gave no answer in 45 s",
      }),
    );
  const events: string[] = [];
  const label = before.test ? "🧪 TEST " : "";

  // 1. Record the check + derive whether this pass counts as a failure.
  //    TLS warnings never do; a high rolling error rate (flapping site) only
  //    does while no incident is open and none closed in the last hour, so a
  //    recovered outage does not keep itself open (or reopen) on its own history.
  const errorRateOnly =
    result.state === "degraded" &&
    result.reasons.length > 0 &&
    result.reasons.every(
      (x) => x.startsWith("error rate ") || x.startsWith("TLS certificate expires in"),
    );
  const recentIncident = loadCdoState().incidents.some(
    (i) => i.monitorId === id && (!i.resolvedAt || i.resolvedAt >= result.at - 3_600_000),
  );
  const failing =
    result.state === "down" ||
    (result.state === "degraded" && !sslOnlyDegraded(result) && !(errorRateOnly && recentIncident));
  const snapshot = mutateCdoState((s) => {
    const m = s.monitors.find((x) => x.id === id);
    if (!m) throw new Error(`monitor ${id} was removed`);
    m.lastCheckAt = result.at;
    m.lastResult = result;
    m.nextCheckAt = undefined;
    m.history.push({
      at: result.at,
      ok: result.ok,
      state: result.state,
      ...(result.main.status ? { status: result.main.status } : {}),
      ...(typeof result.main.latencyMs === "number" ? { latencyMs: result.main.latencyMs } : {}),
    });
    if (result.ssl?.validTo) m.sslExpiresAt = result.ssl.validTo;
    if (result.deploy?.id) {
      m.currentDeployId = result.deploy.id;
      if (!failing && result.deploy.state === "ready") m.lastGoodDeployId = result.deploy.id;
    }
    if (failing) {
      m.consecutiveFailures += 1;
    } else {
      m.consecutiveFailures = 0;
      m.lastOkAt = result.at;
    }
    m.state = result.state;
    return structuredClone(m);
  });

  const evidenceText = formatEvidence(snapshot, result);

  // 2. TLS expiry warnings (bucketed, no incident).
  const daysLeft = result.ssl?.daysLeft;
  if (typeof daysLeft === "number" && daysLeft >= 0) {
    const bucket = sslBucket(daysLeft, snapshot.sslWarnDays);
    if (bucket !== null && snapshot.sslAlertedForDays !== bucket) {
      const sent = await alert({
        title: `${label}TLS certificate expiring: ${snapshot.name}`,
        text: `${label}⚠️ TLS certificate for ${snapshot.name} expires in ${daysLeft} day(s).\n\n${evidenceText}\n\nThe CDO will renew or chase the host before it lapses.`,
        chatId: snapshot.alertChatId,
        severity: "warn",
      });
      events.push(`ssl-warning sent=${sent.ok}`);
      mutateCdoState((s) => {
        const m = s.monitors.find((x) => x.id === id);
        if (m) m.sslAlertedForDays = bucket;
      });
    } else if (bucket === null && snapshot.sslAlertedForDays !== undefined) {
      mutateCdoState((s) => {
        const m = s.monitors.find((x) => x.id === id);
        if (m) m.sslAlertedForDays = undefined; // renewed
      });
    }
  }

  // 3. Incident lifecycle.
  let incident: CdoIncident | undefined = snapshot.openIncidentId
    ? structuredClone(getIncident(snapshot.openIncidentId))
    : undefined;

  if (!failing) {
    if (incident && !incident.resolvedAt) {
      const minutes = Math.max(1, Math.round((result.at - incident.openedAt) / 60_000));
      const fixedBy = incident.remediations.filter((x) => x.ok).at(-1);
      const text =
        `${label}✅ RECOVERED: ${snapshot.name} is back up after ${minutes} min.\n` +
        `${fixedBy ? `Fixed by: ${fixedBy.detail}\n` : ""}\n${evidenceText}\n\nIncident ${incident.id}`;
      const sent = await alert({
        title: `${label}Recovered: ${snapshot.name}`,
        text,
        chatId: snapshot.alertChatId,
        severity: "info",
      });
      incident = mutateCdoState((s) => {
        const inc = s.incidents.find((x) => x.id === incident!.id)!;
        inc.resolvedAt = result.at;
        inc.events.push({ at: result.at, text: `resolved after ${minutes} min` });
        inc.alerts.push({
          at: Date.now(),
          ok: sent.ok,
          ...(sent.chatId ? { chatId: sent.chatId } : {}),
          ...(sent.error ? { error: sent.error } : {}),
          text,
        });
        const m = s.monitors.find((x) => x.id === id);
        if (m) m.openIncidentId = undefined;
        return structuredClone(inc);
      });
      events.push(`resolved sent=${sent.ok}`);
    }
    return { monitor: getMonitor(id)!, result, incident, events };
  }

  if (!incident && snapshot.consecutiveFailures >= snapshot.failThreshold) {
    const severity = result.state === "down" ? "down" : "degraded";
    const text =
      `${label}🚨 ${severity === "down" ? "DOWN" : "DEGRADED"}: ${snapshot.name}\n` +
      `${snapshot.consecutiveFailures} failed checks in a row.\n\n${evidenceText}\n\n` +
      `${snapshot.remediation.length && snapshot.maxRemediations > 0 ? `Auto-fix next: ${describeRemediation(snapshot.remediation[0]!)}.` : "No auto-fix configured — the CDO is on it."}`;
    const sent = await alert({
      title: `${label}${severity === "down" ? "Down" : "Degraded"}: ${snapshot.name}`,
      text,
      chatId: snapshot.alertChatId,
      severity: severity === "down" ? "critical" : "warn",
    });
    incident = mutateCdoState((s) => {
      const inc: CdoIncident = {
        id: newId("inc"),
        monitorId: id,
        monitorName: snapshot.name,
        url: snapshot.url,
        ...(snapshot.test ? { test: true } : {}),
        openedAt: result.at,
        severity,
        reasons: result.reasons,
        remediations: [],
        alerts: [
          {
            at: Date.now(),
            ok: sent.ok,
            ...(sent.chatId ? { chatId: sent.chatId } : {}),
            ...(sent.error ? { error: sent.error } : {}),
            text,
          },
        ],
        events: [{ at: result.at, text: `opened: ${result.reasons.join("; ")}` }],
      };
      s.incidents.push(inc);
      const m = s.monitors.find((x) => x.id === id);
      if (m) m.openIncidentId = inc.id;
      return structuredClone(inc);
    });
    events.push(`incident-opened ${incident.id} sent=${sent.ok}`);
  }

  if (!incident || incident.resolvedAt) return { monitor: getMonitor(id)!, result, events };

  // 4. Remediation ladder (one step per failing check, spaced, bounded).
  const done = incident.remediations.length;
  const lastAt = incident.remediations.at(-1)?.at ?? 0;
  const ladder = snapshot.remediation;
  if (
    done < Math.min(snapshot.maxRemediations, ladder.length) &&
    Date.now() - lastAt >= REMEDIATION_SPACING_MS
  ) {
    const step = ladder[done]!;
    const res = await withTimeout(
      runRemediation(step, { monitor: snapshot, incident, evidenceText }, deps),
      150_000,
      () => ({ ok: false, detail: `${step.kind}: no answer within 150 s` }),
    );
    incident = mutateCdoState((s) => {
      const inc = s.incidents.find((x) => x.id === incident!.id)!;
      inc.remediations.push({ at: Date.now(), kind: step.kind, ok: res.ok, detail: res.detail });
      inc.events.push({ at: Date.now(), text: `remediation ${step.kind}: ${res.detail}` });
      const m = s.monitors.find((x) => x.id === id);
      if (m) m.nextCheckAt = Date.now() + RECHECK_AFTER_REMEDIATION_MS;
      return structuredClone(inc);
    });
    events.push(`remediation ${step.kind} ok=${res.ok}`);
  } else if (
    !incident.escalated &&
    done >= Math.min(snapshot.maxRemediations, ladder.length) &&
    Date.now() - lastAt >= REMEDIATION_SPACING_MS
  ) {
    const tried = incident.remediations.map((x) => `${x.kind}: ${x.detail}`).join("\n• ");
    const text =
      `${label}🆘 STILL ${incident.severity.toUpperCase()}: ${snapshot.name} — auto-fix did not bring it back.\n\n` +
      `${evidenceText}\n\nTried:\n• ${tried || "nothing (no safe action configured)"}\n\n` +
      "The CDO keeps checking and will post the moment it recovers. A human step may be needed (hosting login, DNS, billing).";
    const sent = await alert({
      title: `${label}Needs attention: ${snapshot.name}`,
      text,
      chatId: snapshot.alertChatId,
      severity: "critical",
    });
    incident = mutateCdoState((s) => {
      const inc = s.incidents.find((x) => x.id === incident!.id)!;
      inc.escalated = true;
      inc.alerts.push({
        at: Date.now(),
        ok: sent.ok,
        ...(sent.chatId ? { chatId: sent.chatId } : {}),
        ...(sent.error ? { error: sent.error } : {}),
        text,
      });
      inc.events.push({ at: Date.now(), text: "escalated to the owner" });
      return structuredClone(inc);
    });
    events.push(`escalated sent=${sent.ok}`);
  }
  return { monitor: getMonitor(id)!, result, incident, events };
}

/** Monitors whose next check is due. */
export function dueMonitors(monitors: CdoMonitor[], now: number): CdoMonitor[] {
  return monitors.filter((m) => {
    if (!m.enabled) return false;
    if (m.nextCheckAt && m.nextCheckAt <= now) return true;
    if (!m.lastCheckAt) return true;
    return now - m.lastCheckAt >= m.intervalSec * 1000;
  });
}
