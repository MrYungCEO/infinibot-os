/**
 * CDO daily brief: what was done + verified, what is monitored (uptime,
 * latency, TLS), and open risks. Plain text that reads well in Telegram.
 */

import { sendCdoAlert } from "./notify.js";
import { loadCdoState, mutateCdoState, newId } from "./store.js";
import type { CdoBrief, CdoMonitor, CdoState } from "./types.js";

const DAY = 86_400_000;

export function uptimePct(m: CdoMonitor, since: number): number | null {
  const rows = m.history.filter((h) => h.at >= since);
  if (rows.length === 0) return null;
  return Math.round((rows.filter((h) => h.ok).length / rows.length) * 1000) / 10;
}

function avgLatency(m: CdoMonitor, since: number): number | null {
  const rows = m.history.filter((h) => h.at >= since && typeof h.latencyMs === "number");
  if (!rows.length) return null;
  return Math.round(rows.reduce((a, h) => a + (h.latencyMs ?? 0), 0) / rows.length);
}

export function buildBrief(state: CdoState = loadCdoState(), now = Date.now()): string {
  const since = now - DAY;
  const lines: string[] = [];
  const day = new Date(now).toISOString().slice(0, 10);
  lines.push(`📋 CDO daily brief — ${day}`);

  const done = state.requests.filter(
    (r) =>
      (r.status === "done" || r.status === "monitoring") && (r.closedAt ?? r.updatedAt) >= since,
  );
  lines.push("");
  lines.push(`✅ Done + verified (24 h): ${done.length}`);
  for (const r of done.slice(0, 12)) {
    const proof = r.evidence.filter((e) => e.ok).at(-1);
    lines.push(
      `• ${r.title} — ${r.criteria.length}/${r.criteria.length} criteria proven${proof ? ` (last proof: ${proof.summary.slice(0, 90)})` : ""}`,
    );
  }

  const monitors = state.monitors.filter((m) => m.enabled && !m.test);
  lines.push("");
  lines.push(`📡 Monitored: ${monitors.length}`);
  for (const m of monitors) {
    const up = uptimePct(m, since);
    const lat = avgLatency(m, since);
    const days = m.sslExpiresAt ? Math.floor((m.sslExpiresAt - now) / DAY) : null;
    lines.push(
      `• ${m.name} — ${m.state.toUpperCase()} · uptime ${up === null ? "n/a" : `${up}%`} · avg ${lat === null ? "n/a" : `${lat} ms`}` +
        `${days !== null ? ` · TLS ${days} d` : ""}`,
    );
  }

  const risks: string[] = [];
  for (const m of monitors) {
    if (m.state === "down" || m.state === "degraded") {
      risks.push(
        `${m.name} is ${m.state.toUpperCase()}: ${(m.lastResult?.reasons ?? []).join("; ")}`,
      );
    }
    if (m.sslExpiresAt && m.sslExpiresAt - now < m.sslWarnDays * DAY) {
      risks.push(
        `${m.name} TLS certificate expires in ${Math.floor((m.sslExpiresAt - now) / DAY)} day(s)`,
      );
    }
  }
  const incidents24 = state.incidents.filter((i) => !i.test && i.openedAt >= since);
  for (const i of incidents24) {
    risks.push(
      `Incident ${i.monitorName}: ${i.severity}${i.resolvedAt ? `, resolved in ${Math.max(1, Math.round((i.resolvedAt - i.openedAt) / 60_000))} min` : ", STILL OPEN"}`,
    );
  }
  for (const r of state.requests) {
    if (r.status === "blocked") {
      const q = r.blockers.find((b) => !b.answeredAt)?.question;
      risks.push(`Blocked: ${r.title}${q ? ` — waiting on you: ${q}` : ""}`);
    } else if (r.status === "failed") {
      risks.push(`Failed: ${r.title}`);
    } else if (r.escalatedAt && r.escalatedAt >= since) {
      risks.push(`Escalated: ${r.title}`);
    }
  }
  lines.push("");
  lines.push(`⚠️ Open risks: ${risks.length}`);
  for (const x of risks.slice(0, 15)) lines.push(`• ${x}`);

  const open = state.requests.filter((r) =>
    ["accepted", "in_progress", "verifying"].includes(r.status),
  );
  lines.push("");
  lines.push(`🔧 In progress: ${open.length}`);
  for (const r of open.slice(0, 10)) {
    const met = r.criteria.filter((c) => c.met).length;
    lines.push(`• ${r.title} — ${r.status} (${met}/${r.criteria.length} proven)`);
  }
  return lines.join("\n");
}

export async function sendDailyBrief(opts: { send?: boolean } = {}): Promise<CdoBrief> {
  const markdown = buildBrief();
  let sent = false;
  let sendError: string | undefined;
  if (opts.send !== false) {
    const res = await sendCdoAlert({
      text: markdown,
      title: "CDO daily brief",
      severity: "info",
      inApp: true,
    });
    sent = res.ok;
    sendError = res.error;
  }
  const brief: CdoBrief = {
    id: newId("brief"),
    at: Date.now(),
    markdown,
    sent,
    ...(sendError ? { sendError } : {}),
  };
  mutateCdoState((s) => s.briefs.push(brief));
  return brief;
}

/** Local calendar day key (owner's machine timezone). */
export function localDayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
