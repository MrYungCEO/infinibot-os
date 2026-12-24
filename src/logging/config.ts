import { createRequire } from "node:module";
import fs from "node:fs";

import json5 from "json5";

import { resolveConfigPath } from "../config/paths.js";
import type { InfinibotConfig } from "../config/types.js";

type LoggingConfig = InfinibotConfig["logging"];

const requireConfig = createRequire(import.meta.url);

/**
 * The `logging` section of infinibot.json, cached by file stamp.
 *
 * Every log line resolves the logger + console settings. This used to
 * readFileSync + JSON5-parse the whole (~94 KB) config on EVERY line, and —
 * when the file has no `logging` key, which is the default — then ALSO call
 * the full loadConfig() (zod + plugin validation). Measured on the live host:
 * ~7 ms per line warm, ~1 s for a cold getLogger()+logWarn(). That burned the
 * gateway event loop under load (2026-11-04 Telegram outage). It was also an
 * unbounded recursion: loadConfig() warns → console capture → getLogger() →
 * loadConfig() → … → "RangeError: Maximum call stack size exceeded".
 *
 * Now: one statSync per call; the file is re-read only when its mtime/size
 * changes; the loadConfig() fallback runs only for configs that use
 * `$include` (where `logging` may live in another file), at most once per
 * stamp, and never re-entrantly.
 */
type Stamp = { path: string; mtimeMs: number; size: number };
let cache: { stamp: Stamp | null; value: LoggingConfig | undefined } | null = null;
let resolving = false;

function statStamp(configPath: string): Stamp | null {
  try {
    const st = fs.statSync(configPath);
    return { path: configPath, mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

function sameStamp(a: Stamp | null, b: Stamp | null) {
  if (!a || !b) return a === b;
  return a.path === b.path && a.mtimeMs === b.mtimeMs && a.size === b.size;
}

function pickLogging(parsed: unknown): LoggingConfig | undefined {
  const logging = (parsed as Record<string, unknown> | null)?.logging;
  if (!logging || typeof logging !== "object" || Array.isArray(logging)) return undefined;
  return logging as LoggingConfig;
}

function readFresh(configPath: string): LoggingConfig | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, "utf-8");
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = json5.parse(raw);
  } catch {
    return undefined;
  }
  const direct = pickLogging(parsed);
  if (direct || !raw.includes("$include")) return direct;
  // `$include`d configs may carry `logging` elsewhere: resolve via the real
  // loader, guarded so its own warnings can't recurse back in here.
  if (resolving) return undefined;
  resolving = true;
  try {
    const loaded = requireConfig("../config/config.js") as {
      loadConfig?: () => InfinibotConfig;
    };
    return loaded.loadConfig?.().logging;
  } catch {
    return undefined;
  } finally {
    resolving = false;
  }
}

export function readLoggingConfig(): LoggingConfig | undefined {
  const configPath = resolveConfigPath();
  const stamp = statStamp(configPath);
  if (cache && sameStamp(cache.stamp, stamp)) return cache.value;
  const value = stamp ? readFresh(configPath) : undefined;
  cache = { stamp, value };
  return value;
}

/** True while readLoggingConfig() is inside its loadConfig() fallback. */
export function isResolvingLoggingConfig(): boolean {
  return resolving;
}

/** Test hook. */
export function resetLoggingConfigCacheForTest(): void {
  cache = null;
  resolving = false;
}
