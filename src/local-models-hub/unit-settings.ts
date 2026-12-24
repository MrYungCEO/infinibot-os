/**
 * Apply saved load settings to a llama.cpp or Strata systemd unit: written as
 * an env drop-in (infinibot-settings.conf) that the serve scripts read, then
 * daemon-reload. The caller restarts the runtime through the manager so the
 * GPU handoff rules still apply.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { basaltEffort, type LocalModelSettings } from "../local-runtimes/model-params.js";

export const DROPIN_NAME = "infinibot-settings.conf";

const STRATA_EFFORT: Record<string, string> = {
  off: "off",
  low: "low",
  medium: "high",
  high: "xhigh",
};

/** Env lines for the unit. Pure: tested without systemd. */
export function unitEnvFor(
  engine: "llamacpp" | "strata" | "basalt",
  s: LocalModelSettings | undefined,
): Record<string, string> {
  const l = s?.load ?? {};
  const env: Record<string, string> = {};
  if (engine === "basalt") {
    // serve-basalt.sh writes these into the run config; request fields still win per call.
    const i = s?.inference ?? {};
    if (l.contextLength) env.BASALT_CONTEXT = String(l.contextLength);
    if (l.kvCacheType) env.BASALT_KV = l.kvCacheType;
    if (l.draftTokens !== undefined) env.BASALT_SPEC = String(l.draftTokens);
    const effort = basaltEffort(i.thinkingLevel === "default" ? undefined : i.thinkingLevel);
    if (effort) env.BASALT_EFFORT = effort;
    if (i.temperature !== undefined) env.BASALT_TEMP = String(i.temperature);
    if (i.topK !== undefined) env.BASALT_TOP_K = String(i.topK);
    if (i.topP !== undefined) env.BASALT_TOP_P = String(i.topP);
    if (i.minP !== undefined) env.BASALT_MIN_P = String(i.minP);
    return env;
  }
  if (engine === "strata") {
    if (l.contextLength) env.STRATA_CONTEXT = String(l.contextLength);
    if (l.kvCacheType) env.STRATA_KV = l.kvCacheType;
    const level = s?.inference?.thinkingLevel;
    if (level && level !== "default") {
      env.STRATA_THINKING = level === "off" ? "off" : "on";
      env.STRATA_EFFORT = STRATA_EFFORT[level];
    }
    return env;
  }
  if (l.contextLength) env.CTX = String(l.contextLength);
  if (l.kvCacheType) {
    env.CTK = l.kvCacheType;
    env.CTV = l.kvCacheType;
  }
  if (l.cpuMoeLayers !== undefined) env.NCMOE = String(l.cpuMoeLayers);
  if (l.draftTokens !== undefined) {
    if (l.draftTokens === 0) env.MTP = "off";
    else env.MTP_N_MAX = String(l.draftTokens);
  }
  // llama-server keeps the last value of a repeated flag, so these override the script's defaults.
  const extra: string[] = [];
  if (l.gpuLayers !== undefined) extra.push("-ngl", String(l.gpuLayers));
  if (l.batchSize) extra.push("-b", String(l.batchSize));
  if (l.ubatchSize) extra.push("-ub", String(l.ubatchSize));
  if (l.flashAttn) extra.push("-fa", l.flashAttn);
  if (l.threads) extra.push("-t", String(l.threads));
  if (extra.length) env.EXTRA_ARGS = extra.join(" ");
  return env;
}

export function dropInBody(env: Record<string, string>): string {
  const lines = [
    "# Written by InfiniBot (Local Models settings). Reset in the app to remove.",
    "[Service]",
  ];
  for (const [k, v] of Object.entries(env)) lines.push(`Environment="${k}=${v.replace(/"/g, "")}"`);
  return `${lines.join("\n")}\n`;
}

export function dropInPath(unit: string, home = os.homedir()): string {
  return path.join(home, ".config", "systemd", "user", `${unit}.d`, DROPIN_NAME);
}

export async function applyUnitEnvSettings(
  exec: (
    cmd: string,
    args: string[],
    opts?: { timeoutMs?: number },
  ) => Promise<{ code: number; stderr: string }>,
  unit: string,
  engine: "llamacpp" | "strata" | "basalt",
  s: LocalModelSettings | undefined,
): Promise<{ changed: boolean; env: Record<string, string> }> {
  const env = unitEnvFor(engine, s);
  const p = dropInPath(unit);
  const before = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
  const body = Object.keys(env).length ? dropInBody(env) : "";
  if (body === before) return { changed: false, env };
  if (body) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(`${p}.tmp`, body);
    fs.renameSync(`${p}.tmp`, p);
  } else {
    fs.rmSync(p, { force: true });
  }
  const r = await exec("systemctl", ["--user", "daemon-reload"], { timeoutMs: 30_000 });
  if (r.code !== 0) throw new Error(`systemctl daemon-reload failed: ${r.stderr.trim()}`);
  return { changed: true, env };
}
