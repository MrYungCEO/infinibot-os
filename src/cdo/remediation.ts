/**
 * Safe auto-remediation for CDO monitors. Only a fixed set of templated
 * actions exists (no free-form shell): POST a hook, restore the last good
 * Netlify deploy, restart a Fly app's machines, restart a systemd user unit,
 * or wake the CDO agent with the incident evidence. Each returns what it did;
 * the monitor engine re-checks afterwards and decides whether it worked.
 */

import { execFile } from "node:child_process";

import type { FetchLike } from "./checks.js";
import { resolveNetlifyToken } from "./checks.js";
import type { CdoIncident, CdoMonitor, CdoRemediation } from "./types.js";

export type RemediationResult = { ok: boolean; detail: string };

export type RemediationDeps = {
  fetch?: FetchLike;
  netlifyToken?: () => string | null;
  run?: (cmd: string, args: string[], timeoutMs: number) => Promise<{ code: number; out: string }>;
  wakeAgent?: (message: string) => Promise<{ ok: boolean; detail: string }>;
};

function defaultRun(
  cmd: string,
  args: string[],
  timeoutMs: number,
): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const code =
        err && typeof (err as { code?: unknown }).code === "number"
          ? ((err as { code: number }).code as number)
          : err
            ? 1
            : 0;
      resolve({ code, out: `${stdout ?? ""}${stderr ?? ""}`.trim().slice(-1500) });
    });
  });
}

export function describeRemediation(r: CdoRemediation): string {
  switch (r.kind) {
    case "http_hook":
      return `${r.method ?? "POST"} ${r.label ?? new URL(r.url).host} hook`;
    case "netlify_rollback":
      return `roll Netlify site ${r.siteId} back to the last good deploy`;
    case "fly_restart":
      return `restart Fly app ${r.app}`;
    case "systemd_restart":
      return `restart ${r.unit}`;
    case "agent":
      return "wake the CDO agent to investigate and fix";
  }
}

export async function runRemediation(
  r: CdoRemediation,
  ctx: { monitor: CdoMonitor; incident: CdoIncident; evidenceText: string },
  deps: RemediationDeps = {},
): Promise<RemediationResult> {
  const run = deps.run ?? defaultRun;
  try {
    switch (r.kind) {
      case "http_hook": {
        const res = await (deps.fetch ?? fetch)(r.url, {
          method: r.method ?? "POST",
          signal: AbortSignal.timeout(20_000),
        });
        return { ok: res.ok, detail: `${r.method ?? "POST"} hook → HTTP ${res.status}` };
      }
      case "netlify_rollback": {
        const good = ctx.monitor.lastGoodDeployId;
        if (!good) return { ok: false, detail: "no known-good deploy recorded yet" };
        if (good === ctx.monitor.currentDeployId) {
          return { ok: false, detail: `the live deploy ${good} is already the last good one` };
        }
        const token = (deps.netlifyToken ?? resolveNetlifyToken)();
        if (!token) return { ok: false, detail: "no Netlify token" };
        const res = await (deps.fetch ?? fetch)(
          `https://api.netlify.com/api/v1/sites/${encodeURIComponent(r.siteId)}/deploys/${encodeURIComponent(good)}/restore`,
          {
            method: "POST",
            headers: { authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(30_000),
          },
        );
        return {
          ok: res.ok,
          detail: res.ok
            ? `restored Netlify deploy ${good} (was ${ctx.monitor.currentDeployId ?? "?"})`
            : `Netlify restore → HTTP ${res.status}`,
        };
      }
      case "fly_restart": {
        const out = await run("flyctl", ["apps", "restart", r.app], 120_000);
        return {
          ok: out.code === 0,
          detail: `flyctl apps restart ${r.app} → exit ${out.code}${out.out ? `: ${out.out.slice(-300)}` : ""}`,
        };
      }
      case "systemd_restart": {
        const out = await run("systemctl", ["--user", "restart", r.unit], 60_000);
        return {
          ok: out.code === 0,
          detail: `systemctl --user restart ${r.unit} → exit ${out.code}${out.out ? `: ${out.out.slice(-300)}` : ""}`,
        };
      }
      case "agent": {
        if (!deps.wakeAgent) return { ok: false, detail: "agent wake unavailable" };
        const msg =
          `[CDO incident ${ctx.incident.id}] Monitor "${ctx.monitor.name}" (${ctx.monitor.url}) is ` +
          `${ctx.incident.severity.toUpperCase()}${ctx.monitor.test ? " — TEST monitor (simulated failure; diagnose and report only, do not change production)" : ""}.\n\n` +
          `${ctx.evidenceText}\n\n` +
          "Investigate now: find the cause (hosting status, latest deploy, DNS/TLS, logs), fix it with the " +
          "safest reversible action, re-check with `cdo` action monitor.check, and record what you did on the " +
          "incident (`cdo` action incident.note). Escalate to the owner only for a human-only step.";
        return await deps.wakeAgent(msg);
      }
    }
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}
