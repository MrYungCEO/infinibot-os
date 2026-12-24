import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { Command } from "commander";

import { resolveGatewayPort, resolveSharedDir } from "../../config/paths.js";
import type { DashboardLink } from "../../infra/tailscale-dashboard-link.js";
import { readLiveDashboardLink } from "../../infra/tailscale-dashboard-link-live.js";
import { readInfinibotVersion } from "../../infra/backup.js";
import { resolveBundledPluginsDir } from "../../plugins/bundled-dir.js";
import { COMPONENTS } from "../../transfer/components.js";
import {
  createPairing,
  formatProbeFailure,
  probeCode,
  sendToInstance,
} from "../../transfer/direct.js";
import { exportBundle } from "../../transfer/export.js";
import { buildReceiveUrls, type ReceiveUrls } from "../../transfer/receive-urls.js";
import {
  importBundle,
  isComplete,
  rollbackJournal,
  readImportState,
  recoverIncompleteImports,
  type ChannelMode,
  type ComponentMode,
  type ImportReport,
} from "../../transfer/import.js";
import type { BundleManifest } from "../../transfer/types.js";

type PassOpts = { passphrase?: string; passphraseEnv?: string; passphraseFile?: string };

function readPassphrase(o: PassOpts): string | undefined {
  if (o.passphraseFile) return fs.readFileSync(path.resolve(o.passphraseFile), "utf8").trim();
  if (o.passphraseEnv) {
    const v = process.env[o.passphraseEnv];
    if (!v) throw new Error(`$${o.passphraseEnv} is empty`);
    return v;
  }
  if (o.passphrase) {
    process.stderr.write(
      "note: --passphrase lands in your shell history; prefer --passphrase-env or --passphrase-file\n",
    );
    return o.passphrase;
  }
  return process.env.INFINIBOT_TRANSFER_PASSPHRASE || undefined;
}

function list(v?: string): string[] | undefined {
  return v
    ? v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;
}

function kv<T extends string>(
  v: string | undefined,
  allowed: readonly T[],
): Record<string, T> | undefined {
  if (!v) return undefined;
  const out: Record<string, T> = {};
  for (const pair of v.split(",")) {
    const [k, val] = pair.split("=").map((s) => s.trim());
    if (!k || !val || !allowed.includes(val as T))
      throw new Error(`bad "${pair}" (use id=${allowed.join("|")})`);
    out[k] = val as T;
  }
  return out;
}

function mb(n: number) {
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`;
}

export function formatManifest(m: Omit<BundleManifest, "files"> & { files?: unknown }): string {
  const lines: string[] = [];
  lines.push(
    `InfiniBot ${m.source.infinibotVersion ?? "?"} · ${m.source.instanceKind} · ${m.source.platform}`,
  );
  lines.push("");
  lines.push(
    "Component                                         Class      Files       Size  In bundle",
  );
  for (const c of m.components) {
    const inc =
      c.id === "machine"
        ? "— not copied"
        : c.included
          ? "✓"
          : c.note
            ? `✗ ${c.note}`
            : "✗ not selected";
    lines.push(
      `${c.label.padEnd(50).slice(0, 50)}${c.class.padEnd(11)}${String(c.files).padStart(5)}  ${mb(c.bytes).padStart(9)}  ${inc}`,
    );
  }
  lines.push("");
  lines.push(
    `Plugins: ${m.plugins.map((p) => `${p.id}${p.version ? `@${p.version}` : ""} (${p.origin}${p.paid ? ", paid" : ""}${p.enabled ? "" : ", off"})`).join(", ") || "none"}`,
  );
  lines.push(
    `Channels: ${m.channels.map((c) => `${c.id}${c.enabled ? "" : " (off)"}`).join(", ") || "none"}`,
  );
  if (m.infinitrade.present) {
    lines.push(
      `Infinitrade: ${m.infinitrade.sources} source(s), ${m.infinitrade.routes} route(s), ${m.infinitrade.strategies} strategy file(s), ${m.infinitrade.journalEntries} journal entries, ${m.infinitrade.indicators} indicator(s) — LIVE armed here: ${m.infinitrade.armedOnSource} (always disarmed on the copy)`,
    );
  }
  lines.push(
    `Secrets: ${m.secrets.encrypted ? `${m.secrets.files} file(s) + ${m.secrets.configSecrets} setting(s), encrypted (scrypt + AES-256-GCM)` : `not included — ${m.secrets.skippedReason ?? "no passphrase"}`}`,
  );
  if (m.uncovered.length) lines.push(`Other state carried as-is: ${m.uncovered.join(", ")}`);
  lines.push(`Total: ${m.totals.files} files, ${mb(m.totals.bytes)}`);
  for (const w of m.warnings.slice(0, 10)) lines.push(`! ${w}`);
  return lines.join("\n");
}

export function formatReport(r: ImportReport): string {
  const icon = (s: string) => (s === "ok" ? "✓" : s === "warn" ? "!" : s === "skipped" ? "–" : "✗");
  const lines: string[] = [];
  lines.push(
    `${r.dryRun ? "DRY RUN — nothing written" : r.ok ? "Import complete" : r.rolledBack ? "Import FAILED — rolled back" : "Import blocked"} · ${r.importId}`,
  );
  lines.push("");
  for (const c of r.checks) lines.push(`${icon(c.status)} ${c.label}: ${c.detail}`);
  lines.push("");
  lines.push(
    "Component                                    Mode     Expected Written Same Kept Verified",
  );
  for (const c of r.components) {
    lines.push(
      `${icon(c.status)} ${c.label.padEnd(43).slice(0, 43)}${c.mode.padEnd(9)}${String(c.expected).padStart(8)}${String(c.written).padStart(8)}${String(c.same).padStart(5)}${String(c.keptTarget).padStart(5)}${String(c.verified).padStart(9)}${c.note ? `  ${c.note}` : ""}`,
    );
  }
  if (r.plugins.length) {
    lines.push("");
    for (const p of r.plugins)
      lines.push(
        `${p.check.available ? "✓" : p.origin === "unknown" ? "–" : "✗"} plugin ${p.id}${p.version ? `@${p.version}` : ""}: ${p.origin === "unknown" && !p.check.available ? "data only (no code on the source either)" : p.check.how}${p.installed ? " — downloaded" : ""}${p.error ? ` — ${p.error}` : ""}`,
      );
  }
  for (const c of r.channels) lines.push(`• channel ${c.id}: ${c.mode} — ${c.note}`);
  if (r.infinitrade.present) lines.push(`• Infinitrade: ${r.infinitrade.note}`);
  lines.push(`• Memory: ${r.memory.detail}`);
  if (r.pathRewrites.files) lines.push(`• Paths rewritten in ${r.pathRewrites.files} file(s)`);
  if (r.restartRequired)
    lines.push(
      `\n! ${r.pendingFiles?.length ?? 0} file(s) were in use by the running InfiniBot (${(r.pendingFiles ?? []).slice(0, 3).join(", ")}). Restart InfiniBot to finish the import — the desktop app and the gateway do this on their own.`,
    );
  if (r.error) lines.push(`\n✗ ${r.error}`);
  if (r.rollbackDir && r.ok) lines.push(`\nUndo: infinibot import --rollback ${r.importId}`);
  return lines.join("\n");
}

/** Addresses for a receive code: --url, else FLEET_PUBLIC_URL + Tailscale (same source as the UI) + localhost. */
export async function resolveReceiveUrls(
  o: { explicit?: string[]; tailscale?: boolean },
  deps: {
    readLink?: () => Promise<{ link: DashboardLink }>;
    env?: NodeJS.ProcessEnv;
    port?: number;
  } = {},
): Promise<ReceiveUrls & { why?: string }> {
  const env = deps.env ?? process.env;
  const port = deps.port ?? resolveGatewayPort(undefined, env);
  let link: DashboardLink | null = null;
  let why: string | undefined;
  if (!o.explicit?.length && o.tailscale !== false) {
    try {
      link = (await (deps.readLink ?? (() => readLiveDashboardLink()))()).link;
      if (!link.magicDnsUrl && !link.ipUrl && !link.url) why = link.state;
    } catch (err) {
      why = err instanceof Error ? err.message : String(err);
    }
  } else if (o.tailscale === false) why = "--no-tailscale";
  const res = buildReceiveUrls({
    explicit: o.explicit,
    fleetPublicUrl: env.FLEET_PUBLIC_URL,
    tailscale: link,
    port: link?.gatewayPort || port,
  });
  return { ...res, why };
}

export function registerTransferCommands(program: Command) {
  const passOpts = (c: Command) =>
    c
      .option("--passphrase-env <VAR>", "Read the secrets passphrase from this env var")
      .option("--passphrase-file <file>", "Read the secrets passphrase from a file")
      .option("--passphrase <text>", "Secrets passphrase (lands in shell history)");

  passOpts(
    program
      .command("export")
      .description("Export this instance (or selected components) to a portable .ibbundle")
      .option("-o, --out <path>", "Output .ibbundle path")
      .option(
        "-c, --components <list>",
        "Components or preset (full, essentials, settings-only); comma-separated",
      )
      .option(
        "--dry-run",
        "Report what would be exported (completeness report), write nothing",
        false,
      )
      .option("--hash", "With --dry-run: also hash every file", false)
      .option("--inventory", "Print the component inventory table and exit", false)
      .option("--state-dir <dir>", "Instance state dir (default: this instance)")
      .option("--json", "JSON output", false),
  ).action(async (o) => {
    if (o.inventory) {
      for (const c of COMPONENTS)
        console.log(`${c.id.padEnd(15)} ${c.class.padEnd(9)} ${c.label} — ${c.description}`);
      return;
    }
    const res = await exportBundle({
      stateDir: o.stateDir ? path.resolve(o.stateDir) : resolveSharedDir(),
      homeDir: os.homedir(),
      outPath: o.out,
      components: list(o.components),
      passphrase: readPassphrase(o),
      dryRun: Boolean(o.dryRun),
      hash: Boolean(o.hash),
      infinibotVersion: await readInfinibotVersion(),
      bundledPluginsDir: resolveBundledPluginsDir() ?? null,
      onProgress: o.json
        ? undefined
        : (e) => {
            if (e.done % 500 === 0) process.stderr.write(`\r${e.phase} ${e.done}/${e.total} files`);
          },
    });
    if (!o.json) process.stderr.write("\n");
    const { files: _f, ...summary } = res.manifest;
    if (o.json)
      console.log(
        JSON.stringify(
          { outPath: res.outPath, bytes: res.bytes, dryRun: res.dryRun, manifest: summary },
          null,
          2,
        ),
      );
    else {
      console.log(formatManifest(res.manifest));
      if (res.outPath) console.log(`\nWrote ${res.outPath} (${mb(res.bytes)})`);
    }
  });

  passOpts(
    program
      .command("import [bundle]")
      .description(
        "Import an .ibbundle (or a legacy backup .zip) into this instance — preflight, merge/replace, verify, auto-rollback",
      )
      .option("--dry-run", "Preflight + plan only (completeness report), write nothing", false)
      .option("-c, --components <list>", "Only these components")
      .option("--mode <mode>", "Default per-component mode: auto|merge|replace", "auto")
      .option("--modes <list>", "Per component, e.g. notes=merge,agents=replace")
      .option(
        "--channels <list>",
        "Per channel: telegram=move|copy|skip (default copy = imported switched off)",
      )
      .option("--state-dir <dir>", "Target state dir (default: this instance)")
      .option("--home <dir>", "Target home dir (for workspaces + path rewriting)")
      .option(
        "--allow-running",
        "Allow importing while this instance's gateway runs (restart it afterwards)",
        false,
      )
      .option("--no-plugins-download", "Don't re-download marketplace plugins")
      .option("--rollback <importId>", "Undo a previous import from its journal")
      .option(
        "--resume <importId>",
        "Continue an import a crash/reboot left incomplete (re-reads the same bundle; written files are kept)",
      )
      .option(
        "--recover",
        "Resume-or-roll-back every incomplete import (what the gateway does at boot)",
        false,
      )
      .option("--json", "JSON output", false),
  ).action(async (bundle: string | undefined, o) => {
    const stateDir = o.stateDir ? path.resolve(o.stateDir) : resolveSharedDir();
    if (o.rollback) {
      const r = await rollbackJournal(path.join(stateDir, "transfer", "rollback", o.rollback));
      console.log(
        o.json
          ? JSON.stringify(r)
          : `Rolled back ${o.rollback}: ${r.restored} restored, ${r.removed} removed`,
      );
      return;
    }
    if (o.recover) {
      const res = await recoverIncompleteImports(stateDir, {
        log: (m) => process.stderr.write(`${m}\n`),
        importOverrides: { passphrase: readPassphrase(o) },
      });
      console.log(
        o.json
          ? JSON.stringify(
              res.map(({ report: _r, ...x }) => x),
              null,
              2,
            )
          : res.length
            ? res.map((r) => `${r.importId}: ${r.action} — ${r.detail}`).join("\n")
            : "No incomplete imports.",
      );
      return;
    }
    if (o.resume) {
      const st = await readImportState(path.join(stateDir, "transfer", "rollback", o.resume));
      if (!st) throw new Error(`no journal state for ${o.resume}`);
      const rep = await importBundle({
        bundlePath: bundle ? path.resolve(bundle) : st.bundlePath,
        stateDir,
        homeDir: st.homeDir,
        passphrase: readPassphrase(o),
        ...st.options,
        allowRunning: true,
        resumeImportId: o.resume,
        bundledPluginsDir: resolveBundledPluginsDir() ?? null,
        pluginInstaller: o.pluginsDownload === false ? null : undefined,
      });
      console.log(
        o.json ? JSON.stringify({ ...rep, complete: isComplete(rep) }, null, 2) : formatReport(rep),
      );
      if (!rep.ok) process.exitCode = 1;
      return;
    }
    if (!bundle) throw new Error("bundle path required");
    const rep = await importBundle({
      bundlePath: path.resolve(bundle),
      stateDir,
      homeDir: o.home ? path.resolve(o.home) : os.homedir(),
      passphrase: readPassphrase(o),
      dryRun: Boolean(o.dryRun),
      components: list(o.components),
      defaultMode: o.mode as ComponentMode,
      modes: kv<ComponentMode>(o.modes, ["merge", "replace", "skip", "auto"] as const),
      channels: kv<ChannelMode>(o.channels, ["move", "copy", "skip"] as const),
      allowRunning: Boolean(o.allowRunning),
      bundledPluginsDir: resolveBundledPluginsDir() ?? null,
      pluginInstaller: o.pluginsDownload === false ? null : undefined,
    });
    console.log(
      o.json ? JSON.stringify({ ...rep, complete: isComplete(rep) }, null, 2) : formatReport(rep),
    );
    if (!rep.ok) process.exitCode = 1;
  });

  const transfer = program
    .command("transfer")
    .description("Send this instance straight to another InfiniBot (pairing code)");
  transfer
    .command("receive")
    .description("Make a one-time pairing code on THIS instance (the running gateway receives)")
    .option(
      "--url <url...>",
      "Address(es) the sender can reach this gateway on (Tailscale/LAN/https)",
    )
    .option(
      "--backup-inbox",
      "Long-lived inbox for scheduled backups (stores, never imports)",
      false,
    )
    .option("--ttl <minutes>", "Code lifetime in minutes", "60")
    .option("--state-dir <dir>", "State dir (default: this instance)")
    .option("--no-tailscale", "Don't add this machine's Tailscale addresses to the code")
    .option("--no-lan", "Don't open the transfer port on local-network addresses")
    .option(
      "--port <port>",
      "Port of the dedicated transfer inbox (default 18799, next free if busy)",
    )
    .option(
      "--local",
      "Make the code here without asking the running gateway (no network inbox)",
      false,
    )
    .option("--token <token>", "Gateway token (when the CLI can't find it)")
    .action(async (o) => {
      const purpose = o.backupInbox ? "backup" : "import";
      // Preferred: the running gateway makes the code — it finds the Tailscale /
      // LAN addresses and opens the dedicated inbox listener on them (works
      // even when the gateway itself binds loopback only).
      if (!o.local && !o.stateDir && o.tailscale !== false) {
        try {
          const { callGateway } = await import("../../gateway/call.js");
          const r = await callGateway<{
            code: string;
            pairing: { expiresAt: string };
            addresses: { url: string; label: string }[];
            localAddresses: { url: string }[];
            warnings: string[];
            listener: { port: number | null; hosts: string[] } | null;
            firewall: { note: string; command: string | null } | null;
          }>({
            method: "transfer.pair.create",
            params: {
              manual: o.url ?? [],
              purpose,
              ttlMinutes: Number(o.ttl),
              ...(o.lan === false ? { lan: false } : {}),
              ...(o.port ? { port: Number(o.port) } : {}),
            },
            timeoutMs: 30_000,
            ...(o.token ? { token: String(o.token) } : {}),
          });
          console.log(r.code);
          process.stderr.write(
            `addresses in the code (another computer):\n${
              r.addresses.length
                ? r.addresses.map((a) => `  ${a.url}  (${a.label})`).join("\n")
                : "  none!"
            }\nsame computer only: ${r.localAddresses.map((a) => a.url).join(" ") || "-"}\n`,
          );
          if (r.listener?.port)
            process.stderr.write(
              `transfer inbox listening on ${r.listener.hosts.join(", ")} port ${r.listener.port}\n`,
            );
          for (const w of r.warnings) process.stderr.write(`note: ${w}\n`);
          if (r.firewall?.command)
            process.stderr.write(`firewall: ${r.firewall.note}\n  ${r.firewall.command}\n`);
          process.stderr.write(`expires ${r.pairing.expiresAt}\n`);
          return;
        } catch (err) {
          process.stderr.write(
            `note: couldn't ask the running gateway (${err instanceof Error ? err.message : String(err)}); making the code locally — it can only use addresses the gateway already listens on\n`,
          );
        }
      }
      const res = await resolveReceiveUrls({ explicit: o.url, tailscale: o.tailscale !== false });
      if (res.tailscale.length) process.stderr.write(`Tailscale: ${res.tailscale.join(", ")}\n`);
      if (res.localOnly)
        process.stderr.write(
          `note: only localhost — no Tailscale address for this gateway (${res.why ?? "not on a tailnet"}); start the gateway and run this again, or pass --url with an address another computer can reach\n`,
        );
      const { code, pairing } = createPairing({
        stateDir: o.stateDir ? path.resolve(o.stateDir) : resolveSharedDir(),
        urls: res.urls,
        purpose,
        ttlMinutes: Number(o.ttl),
      });
      console.log(code);
      process.stderr.write(`addresses: ${res.urls.join(" ")}\nexpires ${pairing.expiresAt}\n`);
    });
  transfer
    .command("test <code>")
    .description("Test connection: probe every address in a code from THIS machine (no upload)")
    .option("--state-dir <dir>", "This instance's state dir (to recognise itself)")
    .option("--json", "JSON output", false)
    .action(async (code: string, o) => {
      const s = await probeCode({
        code,
        stateDir: o.stateDir ? path.resolve(o.stateDir) : resolveSharedDir(),
      });
      if (o.json) {
        const { decoded: _d, ...rest } = s;
        console.log(JSON.stringify(rest, null, 2));
      } else if (s.ok) {
        for (const r of s.results)
          console.log(`${r.outcome === "ok" ? "✓" : "·"} ${r.url} — ${r.detail}`);
        console.log(`\nOK — would send to ${s.picked?.url}`);
      } else console.log(formatProbeFailure(s));
      if (!s.ok) process.exitCode = 1;
    });
  passOpts(
    transfer
      .command("send <code>")
      .description("Send this instance to the instance that made <code>")
      .option("-c, --components <list>", "Components or preset")
      .option("--dry-run", "Upload + preflight only on the target", false)
      .option("--mode <mode>", "Target default mode: auto|merge|replace", "auto")
      .option("--channels <list>", "telegram=move|copy|skip …")
      .option("--state-dir <dir>", "Source state dir (default: this instance)")
      .option("--json", "JSON output", false),
  ).action(async (code: string, o) => {
    const res = await sendToInstance({
      code,
      stateDir: o.stateDir ? path.resolve(o.stateDir) : resolveSharedDir(),
      homeDir: os.homedir(),
      components: list(o.components),
      passphrase: readPassphrase(o),
      dryRun: Boolean(o.dryRun),
      defaultMode: o.mode as ComponentMode,
      channels: kv<ChannelMode>(o.channels, ["move", "copy", "skip"] as const),
      log: (m) => process.stderr.write(`${m}\n`),
      onProgress: o.json
        ? undefined
        : (e) => process.stderr.write(`\r${e.phase} ${e.done}/${e.total}      `),
    });
    if (!o.json) process.stderr.write("\n");
    if (o.json) console.log(JSON.stringify(res, null, 2));
    else {
      console.log(
        `Sent ${mb(res.bytes)} to ${res.target}${res.resumedFrom ? ` (resumed at ${mb(res.resumedFrom)})` : ""}`,
      );
      if (res.report) console.log(formatReport(res.report));
      if (res.channelsReleased.length)
        console.log(`Switched off here (moved): ${res.channelsReleased.join(", ")}`);
    }
    if (res.report && !res.report.ok) process.exitCode = 1;
  });
}
