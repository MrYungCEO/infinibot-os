/**
 * "Move my InfiniBot to another PC" — receiver connectivity that doesn't
 * depend on the user (a sender can time out on every address
 * when Windows Firewall blocks the inbox port on the Tailscale adapter,
 * which Windows puts in the PUBLIC profile).
 *
 * Every receive code offers, in order:
 *   1. the inbox listener on the Tailscale / LAN address (direct, fastest).
 *      On Windows the inbound rule is checked and — when missing, wrong or
 *      overridden by a BLOCK rule for InfiniBot's own program (Windows creates
 *      one when its "allow access?" prompt is dismissed, and block rules win
 *      over allow rules: why the user's manual 18799 rule did nothing) —
 *      repaired with ONE elevation (UAC) prompt;
 *   2. `tailscale serve` (https://<pc>.ts.net:<port>): tailscaled terminates it,
 *      so Windows Firewall never sees an inbound connection;
 *   3. the end-to-end encrypted relay (src/transfer/relay.ts) — always works
 *      when both PCs are online.
 * The sender tries them all at once and uses the first in that order.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { isPairingReachable } from "../transfer/inbox-listener.js";
import { loadPairings, type Pairing } from "../transfer/direct.js";
import { tailscaleCliCandidates } from "../transfer/reachability.js";
import {
  RELAY_PATH,
  RelayReceiver,
  relayBaseUrl,
  newRelayId,
  type RelayInfo,
} from "../transfer/relay.js";

export const FIREWALL_RULE = "InfiniBot transfer inbox";
export const SERVE_HTTPS_PORT = 18798;

function run(
  file: string,
  args: string[],
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const code = err ? ((err as { code?: number }).code ?? 1) : 0;
        resolve({
          code: typeof code === "number" ? code : 1,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
        });
      },
    );
  });
}

// ── Windows Firewall ────────────────────────────────────────────────────────

export type FirewallState = {
  platform: NodeJS.Platform;
  /** ok = our allow rule is right and nothing of ours is blocked. */
  status:
    | "ok"
    | "missing"
    | "blocked"
    | "repairing"
    | "declined"
    | "failed"
    | "not-needed"
    | "unknown";
  port: number | null;
  rule: { exists: boolean; port: string | null; enabled: boolean; profiles: string | null } | null;
  /** Inbound BLOCK rules for InfiniBot's program (they override any allow rule). */
  blockRules: string[];
  detail: string;
  checkedAt: string;
};

/** Programs whose inbound block rules hurt us: the gateway's own executable. */
export function firewallPrograms(env: NodeJS.ProcessEnv = process.env): string[] {
  const out = new Set<string>([process.execPath]);
  if (env.INFINIBOT_DESKTOP_EXE) out.add(env.INFINIBOT_DESKTOP_EXE);
  return [...out].filter((p) => /\.exe$/i.test(p));
}

const psq = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Read-only check (no admin needed). */
export function firewallCheckScript(port: number, programs: string[]): string {
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    `$r = Get-NetFirewallRule -DisplayName ${psq(FIREWALL_RULE)} | Select-Object -First 1`,
    "$rule = $null",
    "if ($r) { $pf = $r | Get-NetFirewallPortFilter; $rule = @{ exists=$true; enabled=[string]$r.Enabled; action=[string]$r.Action; profiles=[string]$r.Profile; port=[string]$pf.LocalPort } }",
    "$blocks = @()",
    `foreach ($p in @(${programs.map(psq).join(",")})) { Get-NetFirewallApplicationFilter -Program $p | Get-NetFirewallRule | Where-Object { [string]$_.Direction -eq 'Inbound' -and [string]$_.Action -eq 'Block' -and [string]$_.Enabled -eq 'True' } | ForEach-Object { $blocks += [string]$_.DisplayName } }`,
    "@{ rule=$rule; blocks=$blocks } | ConvertTo-Json -Compress -Depth 4",
  ].join("\n");
}

/** Runs elevated: (re)create the allow rule and switch off block rules for our program. */
export function firewallRepairScript(port: number, programs: string[], resultFile: string): string {
  return [
    "$ErrorActionPreference='Stop'",
    "$out = @{ ok=$false; unblocked=@() }",
    "try {",
    `  Get-NetFirewallRule -DisplayName ${psq(FIREWALL_RULE)} -ErrorAction SilentlyContinue | Remove-NetFirewallRule`,
    `  New-NetFirewallRule -DisplayName ${psq(FIREWALL_RULE)} -Description 'Lets another of your PCs send its InfiniBot here (Backup & Transfer). Only your tailnet and local network.' -Direction Inbound -Protocol TCP -LocalPort ${port} -RemoteAddress 100.64.0.0/10,fd7a:115c:a1e0::/48,LocalSubnet -Action Allow -Profile Any | Out-Null`,
    `  foreach ($p in @(${programs.map(psq).join(",")})) { Get-NetFirewallApplicationFilter -Program $p -ErrorAction SilentlyContinue | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { [string]$_.Direction -eq 'Inbound' -and [string]$_.Action -eq 'Block' -and [string]$_.Enabled -eq 'True' } | ForEach-Object { Disable-NetFirewallRule -Name $_.Name; $out.unblocked += [string]$_.DisplayName } }`,
    "  $out.ok = $true",
    "} catch { $out.error = $_.Exception.Message }",
    `$out | ConvertTo-Json -Compress | Set-Content -Path ${psq(resultFile)} -Encoding UTF8`,
  ].join("\n");
}

export function encodePs(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

export function parseFirewallCheck(
  json: string,
  port: number,
): Omit<FirewallState, "platform" | "checkedAt"> {
  let j: {
    rule?: {
      exists?: boolean;
      enabled?: string;
      action?: string;
      profiles?: string;
      port?: string;
    } | null;
    blocks?: string[] | string;
  } = {};
  try {
    j = JSON.parse(json.trim() || "{}");
  } catch {
    return {
      status: "unknown",
      port,
      rule: null,
      blockRules: [],
      detail: "couldn't read the firewall rules",
    };
  }
  const blocks = Array.isArray(j.blocks)
    ? j.blocks
    : typeof j.blocks === "string" && j.blocks
      ? [j.blocks]
      : [];
  const r = j.rule;
  const rule = r
    ? {
        exists: true,
        port: r.port ?? null,
        enabled: String(r.enabled) === "True",
        profiles: r.profiles ?? null,
      }
    : { exists: false, port: null, enabled: false, profiles: null };
  const ruleOk =
    rule.exists &&
    rule.enabled &&
    String(r?.action) === "Allow" &&
    (rule.port ?? "").split(/[,\s]+/).includes(String(port)) &&
    /Any|Public/i.test(rule.profiles ?? "");
  if (blocks.length)
    return {
      status: "blocked",
      port,
      rule,
      blockRules: blocks,
      detail: `Windows Firewall has a rule that blocks InfiniBot (${blocks.join(", ")}); it beats any allow rule.`,
    };
  if (!ruleOk)
    return {
      status: "missing",
      port,
      rule,
      blockRules: [],
      detail: rule.exists
        ? `The "${FIREWALL_RULE}" rule doesn't cover port ${port} on every network type (Tailscale counts as a Public network).`
        : `No firewall rule lets the other PC in on port ${port} yet.`,
    };
  return {
    status: "ok",
    port,
    rule,
    blockRules: [],
    detail: `Port ${port} is open for your tailnet and home network.`,
  };
}

let fwState: FirewallState | null = null;
let fwRepair: Promise<FirewallState> | null = null;

export function firewallState(): FirewallState | null {
  return fwState;
}

export async function checkWindowsFirewall(port: number): Promise<FirewallState> {
  const base = { platform: process.platform, checkedAt: new Date().toISOString() };
  if (process.platform !== "win32") {
    fwState = {
      ...base,
      status: "not-needed",
      port,
      rule: null,
      blockRules: [],
      detail: "only Windows needs a firewall rule",
    };
    return fwState;
  }
  const r = await run(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      encodePs(firewallCheckScript(port, firewallPrograms())),
    ],
    30_000,
  );
  fwState = { ...base, ...parseFirewallCheck(r.stdout, port) };
  return fwState;
}

/** One UAC prompt; resolves after the user answered (or 3 min). */
export function repairWindowsFirewall(port: number): Promise<FirewallState> {
  if (fwRepair) return fwRepair;
  fwRepair = (async () => {
    if (process.platform !== "win32") return checkWindowsFirewall(port);
    const resultFile = path.join(os.tmpdir(), `ib-fw-${process.pid}-${Date.now()}.json`);
    const inner = encodePs(firewallRepairScript(port, firewallPrograms(), resultFile));
    fwState = {
      platform: process.platform,
      status: "repairing",
      port,
      rule: fwState?.rule ?? null,
      blockRules: fwState?.blockRules ?? [],
      detail: "Windows is asking for permission to open the transfer port — click Yes.",
      checkedAt: new Date().toISOString(),
    };
    const outer = `try { $p = Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${inner}'; exit 0 } catch { exit 1223 }`;
    const res = await run(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", outer],
      180_000,
    );
    let result: { ok?: boolean; error?: string; unblocked?: string[] } = {};
    try {
      result = JSON.parse(fs.readFileSync(resultFile, "utf8").replace(/^﻿/, ""));
    } catch {
      // declined / not written
    }
    fs.rmSync(resultFile, { force: true });
    const after = await checkWindowsFirewall(port);
    if (after.status === "ok") {
      after.detail = `Opened port ${port} for your other PCs${result.unblocked?.length ? ` and switched off ${result.unblocked.length} rule(s) that blocked InfiniBot` : ""}.`;
      return after;
    }
    fwState = {
      ...after,
      status: res.code === 1223 && !result.ok ? "declined" : "failed",
      detail:
        res.code === 1223 && !result.ok
          ? "The Windows permission prompt was declined — the transfer uses the secure Tailscale link or the encrypted relay instead."
          : `Couldn't change the firewall (${result.error ?? after.detail}) — the transfer uses the secure Tailscale link or the encrypted relay instead.`,
    };
    return fwState;
  })().finally(() => {
    fwRepair = null;
  });
  return fwRepair;
}

/** Check, and repair only when needed (one prompt). */
export async function ensureWindowsFirewall(
  port: number,
  opts: { repair?: boolean } = {},
): Promise<FirewallState> {
  const s = await checkWindowsFirewall(port);
  if (s.status === "missing" || s.status === "blocked")
    return opts.repair === false ? s : repairWindowsFirewall(port);
  return s;
}

// ── tailscale serve ─────────────────────────────────────────────────────────

export type ServeState = {
  status: "off" | "on" | "unavailable" | "failed";
  url: string | null;
  detail: string;
};

let serveState: ServeState = { status: "off", url: null, detail: "" };
let serveOwned = false;

export function tailscaleServeState(): ServeState {
  return serveState;
}

async function tailscaleCli(): Promise<string | null> {
  for (const c of tailscaleCliCandidates()) {
    if (c.includes(path.sep) && !fs.existsSync(c)) continue;
    const r = await run(c, ["version"], 5000);
    if (r.code === 0) return c;
  }
  return null;
}

/** https://<this pc>.ts.net:<port> → http://127.0.0.1:<inbox port>, through tailscaled. */
export async function ensureTailscaleServe(params: {
  localPort: number;
  dnsName: string | null;
  httpsPort?: number;
}): Promise<ServeState> {
  const httpsPort = params.httpsPort ?? SERVE_HTTPS_PORT;
  if (process.env.INFINIBOT_TRANSFER_SERVE === "0") {
    serveState = { status: "off", url: null, detail: "disabled (INFINIBOT_TRANSFER_SERVE=0)" };
    return serveState;
  }
  if (!params.dnsName) {
    serveState = { status: "unavailable", url: null, detail: "no Tailscale name on this PC" };
    return serveState;
  }
  const cli = await tailscaleCli();
  if (!cli) {
    serveState = {
      status: "unavailable",
      url: null,
      detail: "the tailscale command isn't available",
    };
    return serveState;
  }
  const target = `http://127.0.0.1:${params.localPort}`;
  const st = await run(cli, ["serve", "status", "--json"], 8000);
  try {
    const j = JSON.parse(st.stdout || "{}") as {
      Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
    };
    for (const [hostPort, web] of Object.entries(j.Web ?? {})) {
      if (!hostPort.endsWith(`:${httpsPort}`)) continue;
      const proxy = web.Handlers?.["/"]?.Proxy ?? "";
      if (proxy.replace(/\/$/, "") === target) {
        serveState = {
          status: "on",
          url: `https://${params.dnsName}:${httpsPort}`,
          detail: "already on",
        };
        return serveState;
      }
      // Someone else's serve config on this port: leave it alone.
      serveState = {
        status: "unavailable",
        url: null,
        detail: `port ${httpsPort} is already used by another tailscale serve`,
      };
      return serveState;
    }
  } catch {
    // older CLI: try anyway
  }
  const r = await run(cli, ["serve", "--bg", "--yes", `--https=${httpsPort}`, target], 20_000);
  if (r.code !== 0) {
    const msg = `${r.stderr} ${r.stdout}`.trim().split("\n").slice(0, 3).join(" ");
    serveState = {
      status: "failed",
      url: null,
      detail: /not enabled|enable.*https|login\.tailscale\.com/i.test(msg)
        ? "HTTPS isn't enabled on this tailnet"
        : /access denied|permission|operator/i.test(msg)
          ? "tailscale serve needs permission on this PC"
          : msg || `tailscale serve failed (${r.code})`,
    };
    return serveState;
  }
  serveOwned = true;
  serveState = {
    status: "on",
    url: `https://${params.dnsName}:${httpsPort}`,
    detail: "secure Tailscale link on",
  };
  return serveState;
}

export async function stopTailscaleServe(httpsPort = SERVE_HTTPS_PORT): Promise<void> {
  if (!serveOwned) return;
  const cli = await tailscaleCli();
  if (cli) await run(cli, ["serve", `--https=${httpsPort}`, "off"], 10_000);
  serveOwned = false;
  serveState = { status: "off", url: null, detail: "" };
}

// ── relay ───────────────────────────────────────────────────────────────────

const receivers = new Map<string, RelayReceiver>();

/** A relay mailbox id for a new code; pinned to the relay Machine when it has several. */
export async function newRelayInfo(fetchImpl: typeof fetch = fetch): Promise<RelayInfo | null> {
  const base = relayBaseUrl();
  if (!base) return null;
  let machine: string | undefined;
  try {
    const r = await fetchImpl(`${base}${RELAY_PATH}/hello`, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    machine = ((await r.json()) as { machine?: string }).machine || undefined;
  } catch {
    return null; // relay unreachable from here: the code just doesn't offer it
  }
  return { base, rid: newRelayId(machine) };
}

export function relayStatus(pairingId: string) {
  return receivers.get(pairingId)?.status ?? null;
}

export function startRelayReceiver(params: {
  stateDir: string;
  pairing: Pairing;
  localBase: () => string | null;
  log?: (m: string) => void;
}): RelayReceiver | null {
  const p = params.pairing;
  if (!p.relay || !p.secretKey) return null;
  const hit = receivers.get(p.id);
  if (hit) return hit;
  const ttl = Math.max(60, Math.round((Date.parse(p.expiresAt) - Date.now()) / 1000) + 6 * 3600);
  const rx = new RelayReceiver({
    relay: p.relay,
    k: p.secretKey,
    localBase: params.localBase,
    active: () => {
      const cur = loadPairings(params.stateDir).find((x) => x.id === p.id);
      return Boolean(cur && isPairingReachable(cur));
    },
    ttlSec: Math.min(ttl, 24 * 3600),
    log: params.log,
  });
  receivers.set(p.id, rx);
  rx.start();
  // Forget it once the loop ends (pairing done / revoked).
  const watch = setInterval(() => {
    if (rx.status.state === "off") {
      receivers.delete(p.id);
      clearInterval(watch);
    }
  }, 30_000);
  watch.unref?.();
  return rx;
}

export async function stopRelayReceiver(pairingId: string): Promise<void> {
  const rx = receivers.get(pairingId);
  receivers.delete(pairingId);
  await rx?.stop();
}

/** Gateway boot: active codes keep their relay mailbox. */
export function resumeRelayReceivers(
  stateDir: string,
  localBase: () => string | null,
  log?: (m: string) => void,
) {
  for (const p of loadPairings(stateDir))
    if (p.relay && p.secretKey && isPairingReachable(p))
      startRelayReceiver({ stateDir, pairing: p, localBase, log });
}
