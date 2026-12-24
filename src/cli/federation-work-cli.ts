/**
 * `infinibot federation pair | doctor | caps | work …` (2026-12-06).
 * Thin wrappers over the federation-work gateway RPCs.
 */

import type { Command } from "commander";
import { callGateway } from "../gateway/call.js";
import { defaultRuntime } from "../runtime.js";

async function call<T>(method: string, params: unknown = {}, timeoutMs = 60_000): Promise<T> {
  return callGateway<T>({ method, params, timeoutMs });
}

const ICON: Record<string, string> = {
  ready: "✔",
  installed: "◐",
  configured: "◑",
  missing: "✖",
  error: "!",
  ok: "✔",
  warn: "▲",
  fail: "✖",
};

export async function fetchInviteForCode(
  master: string,
  code: string,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const base = (/^https?:\/\//.test(master) ? master : `http://${master}`).replace(/\/+$/, "");
  const res = await fetchFn(`${base}/federation-pair/${encodeURIComponent(code)}`, {
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    invite?: string;
    reason?: string;
  };
  if (!res.ok || !body.ok || !body.invite) {
    const why = body.reason ?? `HTTP ${res.status}`;
    throw new Error(
      why === "rate-limited" || why === "locked"
        ? "too many attempts — wait a minute and try again"
        : why === "expired" || why === "used"
          ? `code ${why} — make a new one on the master (infinibot federation pair)`
          : `code not accepted (${why})`,
    );
  }
  return body.invite;
}

export function registerFederationWorkCli(federation: Command): void {
  federation
    .command("pair")
    .description("Make a short one-time pairing code (+ QR) to add a device (master)")
    .option("--label <name>", "Name for the new device", "new device")
    .option("--ttl <minutes>", "Code lifetime in minutes (2-60)", "10")
    .option("--json", "Output JSON", false)
    .action(async (opts: { label: string; ttl: string; json?: boolean }) => {
      const r = await call<{
        code: string;
        expiresAt: number;
        commands: {
          installAndJoin: string;
          join: string;
          perUrl: { type: string; command: string }[];
        };
        qrText: string;
        reachable: boolean;
        bind: string;
      }>("federation.pair.create", { label: opts.label, ttlMin: Number(opts.ttl) });
      if (opts.json) return defaultRuntime.log(JSON.stringify(r, null, 2));
      defaultRuntime.log(
        `Pairing code: ${r.code}   (one use, expires ${new Date(r.expiresAt).toLocaleTimeString()})`,
      );
      if (!r.reachable)
        defaultRuntime.log(
          `⚠ gateway.bind=${r.bind}: other devices cannot reach this master. Set gateway.bind to tailnet or lan.`,
        );
      defaultRuntime.log("\nOn the new device run:\n");
      defaultRuntime.log(`  ${r.commands.installAndJoin}\n`);
      if (r.commands.perUrl.length > 1) {
        defaultRuntime.log("Other networks:");
        for (const u of r.commands.perUrl) defaultRuntime.log(`  [${u.type}] ${u.command}`);
      }
      try {
        const qr = (await import("qrcode-terminal")).default as {
          generate(t: string, o: { small: boolean }, cb: (s: string) => void): void;
        };
        qr.generate(r.qrText, { small: true }, (s) =>
          defaultRuntime.log(`\n${s}\nQR opens: ${r.qrText}`),
        );
      } catch {
        /* QR optional */
      }
    });

  federation
    .command("doctor")
    .description(
      "Check this device's federation health (link, version skew, disk, git, capabilities)",
    )
    .option("--json", "Output JSON", false)
    .action(async (opts: { json?: boolean }) => {
      const r = await call<{
        role: string;
        device: string;
        ok: boolean;
        checks: { id: string; status: string; detail: string; fix?: string }[];
      }>("federation.doctor", {}, 90_000);
      if (opts.json) return defaultRuntime.log(JSON.stringify(r, null, 2));
      defaultRuntime.log(`${r.device} — ${r.role} — ${r.ok ? "healthy" : "needs attention"}`);
      for (const c of r.checks)
        defaultRuntime.log(
          `  ${ICON[c.status] ?? "?"} ${c.id}: ${c.detail}${c.fix ? `\n      fix: ${c.fix}` : ""}`,
        );
      if (!r.ok) defaultRuntime.exit(1);
    });

  federation
    .command("caps")
    .description("Show verified capabilities of every device (probe + registry)")
    .option("--refresh", "Re-probe all online devices now", false)
    .option("--json", "Output JSON", false)
    .action(async (opts: { refresh?: boolean; json?: boolean }) => {
      const r = await call<{
        rows: {
          nodeName: string;
          online: boolean;
          stale: boolean;
          runningTasks: number;
          report: {
            entries: { id: string; status: string; detail?: string; setup?: { summary: string } }[];
          } | null;
        }[];
      }>("federation.capabilities.registry", { refresh: !!opts.refresh }, 120_000);
      if (opts.json) return defaultRuntime.log(JSON.stringify(r, null, 2));
      for (const row of r.rows) {
        defaultRuntime.log(
          `\n${row.nodeName}  ${row.online ? "online" : "OFFLINE"}${row.stale ? " (stale)" : ""}  tasks:${row.runningTasks}`,
        );
        for (const e of row.report?.entries ?? []) {
          defaultRuntime.log(
            `  ${ICON[e.status] ?? "?"} ${e.id.padEnd(18)} ${e.status.padEnd(10)} ${e.status === "ready" ? (e.detail ?? "") : (e.setup?.summary ?? e.detail ?? "")}`,
          );
        }
        if (!row.report) defaultRuntime.log("  (not probed yet)");
      }
    });

  federation
    .command("offload")
    .description(
      "Show or set coder auto-offload: off | when-busy (default: satellites take coder runs while this machine is busy) | prefer-satellite",
    )
    .option("--mode <mode>", "off | when-busy | prefer-satellite")
    .option("--busy-load <n>", "when-busy: 1-min load per core threshold (default 0.75)")
    .option("--busy-mem-mb <n>", "when-busy: free RAM threshold in MB (default 4096)")
    .option("--busy-coders <n>", "when-busy: running local coders threshold (default 4)")
    .option("--auto-approve <bool>", "satellite CLIs run tools without prompts (true|false)")
    .option("--json", "Output JSON", false)
    .action(
      async (opts: {
        mode?: string;
        busyLoad?: string;
        busyMemMb?: string;
        busyCoders?: string;
        autoApprove?: string;
        json?: boolean;
      }) => {
        const patch: Record<string, unknown> = {};
        if (opts.mode) patch.mode = opts.mode;
        if (opts.busyLoad) patch.busyLoadPerCore = Number(opts.busyLoad);
        if (opts.busyMemMb) patch.busyMinFreeMemMB = Number(opts.busyMemMb);
        if (opts.busyCoders) patch.busyLocalCoders = Number(opts.busyCoders);
        if (opts.autoApprove) patch.autoApprove = /^(1|true|yes|on)$/i.test(opts.autoApprove);
        type Out = {
          settings: Record<string, unknown> & { mode: string };
          load: {
            loadPerCore: number;
            freeMemMB: number;
            activeCoders: number;
            busy: boolean;
            reasons: string[];
          };
          satellites: { nodeName: string; online: boolean; coders: string[] }[];
        };
        const r = Object.keys(patch).length
          ? await call<Out>("federation.offload.set", patch)
          : await call<Out>("federation.offload.get");
        if (opts.json) return defaultRuntime.log(JSON.stringify(r, null, 2));
        defaultRuntime.log(`coder offload: ${r.settings.mode}`);
        defaultRuntime.log(
          `  thresholds: load/core ≥ ${String(r.settings.busyLoadPerCore)}, free RAM < ${String(r.settings.busyMinFreeMemMB)} MB, local coders ≥ ${String(r.settings.busyLocalCoders)}; satellite auto-approve ${String(r.settings.autoApprove)}`,
        );
        defaultRuntime.log(
          `  this machine: load/core ${r.load.loadPerCore}, free ${r.load.freeMemMB} MB, coders ${r.load.activeCoders} → ${r.load.busy ? `BUSY (${r.load.reasons.join(", ")})` : "not busy"}`,
        );
        if (!r.satellites.length) defaultRuntime.log("  satellites: none connected");
        for (const sat of r.satellites)
          defaultRuntime.log(
            `  ${sat.online ? "●" : "○"} ${sat.nodeName}  ${sat.coders.length ? sat.coders.join(" ") : "(no coder CLI verified yet)"}`,
          );
      },
    );

  const work = federation
    .command("work")
    .description("Run repo tasks across devices (git branch per device, checkpoints, failover)");
  work
    .command("submit")
    .description("Queue a task: runs on the best capable device in its own branch + worktree")
    .requiredOption("--repo <url>", "Shared git remote every device can reach")
    .requiredOption("--base <sha>", "Base commit sha (recorded; work branches start here)")
    .option("--title <text>", "Title", "federation task")
    .option("--target <branch>", "Branch to merge back into", "main")
    .option("--requires <ids>", "Comma list, e.g. video.h3,gpu.nvidia", "")
    .option("--coder <backend>", "Run a coder CLI: claude|codex|opencode|gemini")
    .option("--prompt <text>", "Prompt for --coder")
    .option("--cmd <cmd>", "Run a command instead (args after --)")
    .option("--pin <node>", "Only run on this device")
    .option("--json", "Output JSON", false)
    .argument("[args...]")
    .action(
      async (
        args: string[],
        o: {
          repo: string;
          base: string;
          title: string;
          target: string;
          requires: string;
          coder?: string;
          prompt?: string;
          cmd?: string;
          pin?: string;
          json?: boolean;
        },
      ) => {
        const run = o.coder
          ? { kind: "coder", backend: o.coder, prompt: o.prompt ?? o.title }
          : { kind: "command", cmd: o.cmd ?? "true", args };
        const r = await call<{ task: { id: string; state: string } }>("federation.work.submit", {
          title: o.title,
          repo: { remoteUrl: o.repo },
          baseSha: o.base,
          targetBranch: o.target,
          requires: o.requires
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          run,
          pinNode: o.pin,
        });
        defaultRuntime.log(
          o.json ? JSON.stringify(r, null, 2) : `queued ${r.task.id} (${r.task.state})`,
        );
      },
    );
  work
    .command("list")
    .option("--json", "Output JSON", false)
    .action(async (o: { json?: boolean }) => {
      const r = await call<{
        tasks: {
          id: string;
          state: string;
          spec: { title: string };
          attempts: { nodeName: string; branch: string; outcome?: string; checkpoints: number }[];
          queueReason?: string;
          merge?: { state: string };
        }[];
      }>("federation.work.list");
      if (o.json) return defaultRuntime.log(JSON.stringify(r, null, 2));
      for (const t of r.tasks) {
        const a = t.attempts.at(-1);
        defaultRuntime.log(
          `${t.id}  ${t.state.padEnd(9)} ${t.spec.title}  ${a ? `${a.nodeName} ${a.branch} cp:${a.checkpoints}` : ""}${t.merge ? ` merge:${t.merge.state}` : ""}${t.queueReason ? `\n   waiting: ${t.queueReason}` : ""}`,
        );
      }
    });
  work
    .command("merge <id>")
    .description(
      "Verified merge-back of a finished task (conflicts are reported, never auto-resolved)",
    )
    .option("--into <branch>", "Override target branch")
    .option("--no-push", "Merge locally on the master clone only")
    .action(async (id: string, o: { into?: string; push?: boolean }) => {
      const r = await call<{
        merge: {
          state: string;
          sha?: string;
          conflicts?: { branch: string; files: string[] }[];
          error?: string;
        };
      }>("federation.work.merge", { id, into: o.into, push: o.push !== false }, 180_000);
      defaultRuntime.log(JSON.stringify(r.merge, null, 2));
      if (r.merge.state !== "merged") defaultRuntime.exit(1);
    });
}
