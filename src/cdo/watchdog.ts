/**
 * CDO watchdog — "nothing silently dies".
 *
 * Every pass looks at each open request:
 *   - linked runs: a VERIFIED run is recorded as evidence; a run that ended
 *     failed / stalled / unverified / blocked / needs_input, timed out, died
 *     with a 403, or is still "running" long past its deadline is handled
 *     once — the CDO agent is woken with the run's reasons to resume or
 *     respawn it (bounded by settings.maxAutoResumes), then escalated.
 *   - stall: no progress for settings.stallAfterMin and nothing running →
 *     the CDO is woken to continue (same budget).
 *   - blockers: a question the owner has not answered gets a Telegram
 *     reminder every settings.blockerRemindAfterMin (max 3), then escalates.
 */

import { isFailState, readRunState, wakeCdoAgent } from "./bridges.js";
import { mirrorRequestToKanban, recordEvidence } from "./ledger.js";
import { sendCdoAlert } from "./notify.js";
import { getSettings, listRequests, updateRequest, updateSettings } from "./store.js";
import type { CdoRequest } from "./types.js";

export type WatchdogAction = { requestId: string; kind: string; detail: string };

const MAX_BLOCKER_REMINDERS = 3;

function is403(reasons: string[]): boolean {
  return reasons.some((r) => /\b403\b|forbidden|cloudflare/i.test(r));
}

async function escalate(r: CdoRequest, why: string, actions: WatchdogAction[]): Promise<void> {
  if (r.escalatedAt && Date.now() - r.escalatedAt < 6 * 3_600_000) return;
  const text =
    `🆘 CDO needs you: "${r.title}"\n${why}\n\n` +
    `Status: ${r.status} · ${r.autoResumes} automatic resume(s) used.\n` +
    `Request ${r.id}${r.kanbanTaskId ? ` · kanban ${r.kanbanTaskId}` : ""}`;
  const sent = await sendCdoAlert({
    text,
    title: `CDO needs you: ${r.title}`,
    severity: "critical",
  });
  updateRequest(r.id, (x) => (x.escalatedAt = Date.now()), {
    logText: `escalated to owner (${sent.ok ? "sent" : `send failed: ${sent.error}`}): ${why}`,
  });
  actions.push({ requestId: r.id, kind: "escalate", detail: why });
}

async function resumeOrEscalate(
  r: CdoRequest,
  why: string,
  message: string,
  actions: WatchdogAction[],
): Promise<void> {
  const settings = getSettings();
  if (r.autoResumes >= settings.maxAutoResumes) {
    await escalate(r, `${why}\nAutomatic resumes are used up.`, actions);
    return;
  }
  const res = await wakeCdoAgent(settings.agentId, message);
  updateRequest(r.id, (x) => (x.autoResumes += 1), {
    progress: true,
    logText: `watchdog resume #${r.autoResumes + 1}: ${why} → ${res.detail}`,
  });
  actions.push({ requestId: r.id, kind: "resume", detail: `${why} → ${res.detail}` });
  if (!res.ok)
    await escalate(r, `${why}\nThe CDO agent could not be woken: ${res.detail}`, actions);
}

export async function runWatchdogPass(now = Date.now()): Promise<WatchdogAction[]> {
  const actions: WatchdogAction[] = [];
  const settings = getSettings();
  for (const r0 of listRequests({ open: true })) {
    let r = r0;
    let anyRunning = false;

    // 0. Kanban mirror that has not landed yet (background, bounded).
    if (
      !r.kanbanTaskId &&
      (r.kanbanMirrorAttempts ?? 0) < 6 &&
      now - (r.kanbanMirrorAt ?? 0) >= 10 * 60_000
    ) {
      void mirrorRequestToKanban(r.id);
      actions.push({ requestId: r.id, kind: "kanban-retry", detail: "mirroring to kanban" });
    }

    // 1. Linked runs.
    for (const link of r.runs) {
      const st = readRunState(link.runId);
      if (!st) continue;
      const stateKey = st.overdue ? "overdue" : st.state;
      updateRequest(r.id, (x) => {
        const l = x.runs.find((y) => y.runId === link.runId);
        if (l) {
          l.lastState = stateKey;
          l.lastCheckedAt = now;
        }
      });
      if (!st.terminal && !st.overdue) {
        anyRunning = true;
        continue;
      }
      if (link.handledState === stateKey) continue;
      updateRequest(r.id, (x) => {
        const l = x.runs.find((y) => y.runId === link.runId);
        if (l) l.handledState = stateKey;
      });
      if (st.ok) {
        await recordEvidence(r.id, {
          kind: "run",
          summary: `run ${link.label ?? link.runId} ended ${st.state.toUpperCase()}`,
          ref: link.runId,
        });
        actions.push({ requestId: r.id, kind: "run-verified", detail: link.runId });
        continue;
      }
      if (st.overdue || isFailState(st.state) || st.terminal) {
        const auth = is403(st.reasons);
        const why =
          `Run ${link.label ?? link.runId} for "${r.title}" ${st.overdue ? "is still running long past its deadline (hung / spawn timeout)" : `ended ${st.state.toUpperCase()}`}` +
          `${auth ? " — looks like a 403/auth die-off" : ""}` +
          `${st.reasons.length ? `\nReasons: ${st.reasons.slice(0, 4).join(" | ")}` : ""}`;
        const msg =
          `[CDO watchdog] ${why}\n\nRequest ${r.id}: ${r.title}\nOpen criteria: ${
            r.criteria
              .filter((c) => !c.met)
              .map((c) => `${c.id} "${c.text}"`)
              .join("; ") || "none"
          }\n\n` +
          `Resume it now: ${auth ? "respawn on a different coder backend (the 403 is an auth/proxy problem, not the task)" : "respawn the run with respawnOfRunId (or finish the work yourself)"}, ` +
          "link the new run (cdo request.link_run), verify the criteria with real evidence, then update the request. " +
          "If a human-only step blocks you, ask once (ask_user / request_secret) and record it with cdo request.block.";
        await resumeOrEscalate(r, why, msg, actions);
      }
    }

    // 2. Stall (nothing running, no progress for too long).
    r = listRequests().find((x) => x.id === r.id) ?? r;
    const openBlockers = r.blockers.filter((b) => !b.answeredAt);
    if (!anyRunning && openBlockers.length === 0 && r.status !== "blocked") {
      const idleMin = Math.round((now - r.lastProgressAt) / 60_000);
      if (idleMin >= settings.stallAfterMin) {
        const why = `"${r.title}" has had no progress for ${idleMin} min and nothing is running.`;
        const msg =
          `[CDO watchdog] ${why}\n\nRequest ${r.id} (status ${r.status}). Unproven criteria: ${
            r.criteria
              .filter((c) => !c.met)
              .map((c) => `${c.id} "${c.text}"`)
              .join("; ") || "none — verify and close it"
          }.\n` +
          "Continue the work now (or delegate it), attach evidence per criterion, and update the status. " +
          "If you are blocked on the owner, record it with cdo request.block instead of waiting silently.";
        await resumeOrEscalate(r, why, msg, actions);
      }
    }

    // 3. Unanswered blockers.
    for (const b of openBlockers) {
      const since = b.remindedAt ?? b.askedAt;
      if (now - since < settings.blockerRemindAfterMin * 60_000) continue;
      if (b.reminders >= MAX_BLOCKER_REMINDERS) {
        await escalate(r, `Still waiting on you: ${b.question}`, actions);
        continue;
      }
      const sent = await sendCdoAlert({
        title: `CDO is waiting on you: ${r.title}`,
        text: `⏳ The CDO is waiting on you for "${r.title}":\n\n${b.question}\n\nAnswer in the CDO chat (or the request it opened) and the work continues automatically.`,
        severity: "warn",
      });
      updateRequest(
        r.id,
        (x) => {
          const bb = x.blockers.find((y) => y.id === b.id);
          if (bb) {
            bb.remindedAt = now;
            bb.reminders += 1;
          }
        },
        {
          logText: `blocker reminder #${b.reminders + 1} (${sent.ok ? "sent" : `failed: ${sent.error}`})`,
        },
      );
      actions.push({ requestId: r.id, kind: "blocker-reminder", detail: b.question });
    }
  }
  updateSettings({ lastWatchdogAt: now });
  return actions;
}
