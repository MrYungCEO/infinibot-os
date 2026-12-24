import { execFileSync } from "node:child_process";

/**
 * How the local Ollama server caches attention keys and values.
 *
 * KV-cache quantization (OLLAMA_KV_CACHE_TYPE=q8_0) halves the memory per
 * context token, so the same GPU holds twice the context. It is a server-wide
 * setting with no API to read it back, so we look where it is set: the Ollama
 * systemd unit (Linux installer), or this process's environment (desktop
 * installs and `ollama serve` started from the same shell).
 *
 * Measured 2026-11-04 on the RTX 5090 (huihui Qwen3.8 27B, flash attention
 * already on by default in Ollama 0.33): f16 KV = 64 KiB/token, q8_0 = 32 KiB.
 */

export type OllamaKvCacheType = "f16" | "q8_0" | "q4_0";

export type OllamaServerEnv = {
  kvCacheType: OllamaKvCacheType;
  /** OLLAMA_FLASH_ATTENTION as set; Ollama 0.33 turns it on by itself ("auto"). */
  flashAttention?: boolean;
  /** Where the answer came from. */
  source: "override" | "systemd" | "process-env" | "default";
};

const CACHE_MS = 60_000;
let cached: { at: number; value: OllamaServerEnv } | null = null;

function normType(v: string | undefined): OllamaKvCacheType | undefined {
  const t = v?.trim().toLowerCase();
  return t === "q8_0" || t === "q4_0" || t === "f16" ? t : undefined;
}

function truthy(v: string | undefined): boolean | undefined {
  if (v === undefined) return undefined;
  return /^(1|true|yes|on)$/i.test(v.trim());
}

/** Parse `systemctl show -p Environment --value` (space separated, maybe quoted). */
export function parseSystemdEnvironment(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /"([^"]*)"|(\S+)/g;
  for (const m of raw.matchAll(re)) {
    const pair = m[1] ?? m[2] ?? "";
    const eq = pair.indexOf("=");
    if (eq > 0) out[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return out;
}

export type DetectDeps = {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  readSystemdEnv?: () => string | null;
};

function readSystemdEnvDefault(): string | null {
  try {
    return execFileSync("systemctl", ["show", "ollama.service", "-p", "Environment", "--value"], {
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

export function detectOllamaServerEnv(deps: DetectDeps = {}): OllamaServerEnv {
  const env = deps.env ?? process.env;
  const override = normType(env.INFINIBOT_OLLAMA_KV_CACHE_TYPE);
  if (override) return { kvCacheType: override, source: "override" };
  if ((deps.platform ?? process.platform) === "linux") {
    const raw = (deps.readSystemdEnv ?? readSystemdEnvDefault)();
    if (raw?.trim()) {
      const unit = parseSystemdEnvironment(raw);
      const type = normType(unit.OLLAMA_KV_CACHE_TYPE);
      if (type || unit.OLLAMA_FLASH_ATTENTION !== undefined) {
        return {
          kvCacheType: type ?? "f16",
          flashAttention: truthy(unit.OLLAMA_FLASH_ATTENTION),
          source: "systemd",
        };
      }
    }
  }
  const procType = normType(env.OLLAMA_KV_CACHE_TYPE);
  if (procType) {
    return {
      kvCacheType: procType,
      flashAttention: truthy(env.OLLAMA_FLASH_ATTENTION),
      source: "process-env",
    };
  }
  return {
    kvCacheType: "f16",
    flashAttention: truthy(env.OLLAMA_FLASH_ATTENTION),
    source: "default",
  };
}

/** Cached for a minute: profiles are resolved on every run and catalog read. */
export function ollamaServerEnv(): OllamaServerEnv {
  const now = Date.now();
  if (cached && now - cached.at < CACHE_MS) return cached.value;
  const value = process.env.VITEST
    ? { kvCacheType: "f16" as const, source: "default" as const }
    : detectOllamaServerEnv();
  cached = { at: now, value };
  return value;
}

export function isKvQuantized(e: Pick<OllamaServerEnv, "kvCacheType">): boolean {
  return e.kvCacheType === "q8_0" || e.kvCacheType === "q4_0";
}

/** Test hook. */
export function resetOllamaServerEnvCache(): void {
  cached = null;
}

/** What the owner runs once to turn KV compression on (shown in the UI and docs). */
export const OLLAMA_KV_DROPIN_PATH = "/etc/systemd/system/ollama.service.d/infinibot.conf";
export const OLLAMA_KV_DROPIN = `[Service]\nEnvironment="OLLAMA_FLASH_ATTENTION=1"\nEnvironment="OLLAMA_KV_CACHE_TYPE=q8_0"\n`;
export const OLLAMA_KV_ENABLE_COMMAND = `sudo mkdir -p /etc/systemd/system/ollama.service.d && printf '[Service]\\nEnvironment="OLLAMA_FLASH_ATTENTION=1"\\nEnvironment="OLLAMA_KV_CACHE_TYPE=q8_0"\\n' | sudo tee ${OLLAMA_KV_DROPIN_PATH} >/dev/null && sudo systemctl daemon-reload && sudo systemctl restart ollama`;
