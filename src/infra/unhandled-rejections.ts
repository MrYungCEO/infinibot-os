import process from "node:process";

import { formatUncaughtError } from "./errors.js";

type UnhandledRejectionHandler = (reason: unknown) => boolean;

const handlers = new Set<UnhandledRejectionHandler>();

/**
 * Checks if an error is an AbortError.
 * These are typically intentional cancellations (e.g., during shutdown) and shouldn't crash.
 */
export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String(err.name) : "";
  // AbortError => manual abort; TimeoutError => AbortSignal.timeout() elapsed.
  // Both are benign cancellations from fire-and-forget background fetches
  // (notion sync, telegram, ollama health, etc.) and must never crash the gateway.
  if (name === "AbortError" || name === "TimeoutError") return true;
  // Undici surfaces these as message strings on plain errors too.
  const message = "message" in err && typeof err.message === "string" ? err.message : "";
  if (message === "This operation was aborted") return true;
  if (message === "The operation was aborted due to timeout") return true;
  if (/aborted due to timeout/i.test(message)) return true;
  return false;
}

// Network error codes that indicate transient failures (shouldn't crash the gateway)
const TRANSIENT_NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ENOTFOUND",
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "ECONNABORTED",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

function getErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function getErrorCause(err: unknown): unknown {
  if (!err || typeof err !== "object") return undefined;
  return (err as { cause?: unknown }).cause;
}

/**
 * Checks if an error is a transient network error that shouldn't crash the gateway.
 * These are typically temporary connectivity issues that will resolve on their own.
 */
export function isTransientNetworkError(err: unknown): boolean {
  if (!err) return false;

  // Check the error itself
  const code = getErrorCode(err);
  if (code && TRANSIENT_NETWORK_CODES.has(code)) return true;

  // "fetch failed" TypeError from undici (Node's native fetch)
  if (err instanceof TypeError && err.message === "fetch failed") {
    const cause = getErrorCause(err);
    // The cause often contains the actual network error
    if (cause) return isTransientNetworkError(cause);
    // Even without a cause, "fetch failed" is typically a network issue
    return true;
  }

  // Check the cause chain recursively
  const cause = getErrorCause(err);
  if (cause && cause !== err) {
    return isTransientNetworkError(cause);
  }

  // AggregateError may wrap multiple causes
  if (err instanceof AggregateError && err.errors?.length) {
    return err.errors.some((e) => isTransientNetworkError(e));
  }

  return false;
}

export function registerUnhandledRejectionHandler(handler: UnhandledRejectionHandler): () => void {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

export function isUnhandledRejectionHandled(reason: unknown): boolean {
  for (const handler of handlers) {
    try {
      if (handler(reason)) return true;
    } catch (err) {
      console.error(
        "[infinibot] Unhandled rejection handler failed:",
        err instanceof Error ? (err.stack ?? err.message) : err,
      );
    }
  }
  return false;
}

/**
 * A full disk (ENOSPC / EDQUOT) is never a reason to exit: on a hosted tenant a
 * crash on a full volume used to boot-loop (every boot writes logs + state and
 * died again), so the workspace could not even wake. The failed write is lost
 * (writers use tmp + rename, so the previous file is intact); the process stays
 * up and the storage guard frees space at once (src/saas/storage/guard.ts).
 */
export function isDiskFullError(err: unknown): boolean {
  let e: unknown = err;
  for (let i = 0; i < 4 && e; i++) {
    const code = (e as { code?: unknown }).code;
    if (code === "ENOSPC" || code === "EDQUOT") return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

function onDiskFull(err: unknown): void {
  console.error("[infinibot] Disk full (non-fatal):", formatUncaughtError(err));
  void import("../open-core/hosted-compat/storage/guard.js")
    .then((m) => m.storageGuard()?.emergency("ENOSPC"))
    .catch(() => {});
}

export function installUnhandledRejectionHandler(): void {
  process.on("unhandledRejection", (reason, _promise) => {
    if (isUnhandledRejectionHandled(reason)) return;

    if (isDiskFullError(reason)) {
      onDiskFull(reason);
      return;
    }

    // AbortError is typically an intentional cancellation (e.g., during shutdown)
    // Log it but don't crash - these are expected during graceful shutdown
    if (isAbortError(reason)) {
      console.warn("[infinibot] Suppressed AbortError:", formatUncaughtError(reason));
      return;
    }

    // Transient network errors (fetch failed, connection reset, etc.) shouldn't crash
    // These are temporary connectivity issues that will resolve on their own
    if (isTransientNetworkError(reason)) {
      console.error("[infinibot] Network error (non-fatal):", formatUncaughtError(reason));
      return;
    }

    console.error("[infinibot] Unhandled promise rejection:", formatUncaughtError(reason));
    process.exit(1);
  });
}

/**
 * Installs a resilient `uncaughtException` handler that mirrors the rejection
 * handler's classification. A long-running gateway must survive benign async
 * throws that escape as uncaught exceptions — chiefly `AbortSignal.timeout()`
 * TimeoutErrors and transient network failures from fire-and-forget background
 * work (notion/telegram/ollama polling). Previously any uncaught exception hit
 * `process.exit(1)`, which turned a single background fetch timeout into a
 * full gateway crash loop. Genuinely fatal errors still exit(1).
 */
/**
 * Library throws from a timer that belongs to an already-closed connection.
 * @buape/carbon's Discord heartbeat keeps firing for a socket it already
 * replaced and throws "Attempted to reconnect zombie connection after
 * disconnecting first" — the live connection is a different object and is
 * unaffected, but the throw used to exit the whole gateway (crashes on
 * 2026-11-13 01:08 and 02:51, both after event-loop stalls delayed the
 * heartbeat). Matching is by exact message so real errors still exit.
 */
const STALE_TIMER_LIBRARY_ERRORS = [
  "Attempted to reconnect zombie connection after disconnecting first",
];

export function isStaleTimerLibraryError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return STALE_TIMER_LIBRARY_ERRORS.some((m) => message.startsWith(m));
}

export function installUncaughtExceptionHandler(): void {
  process.on("uncaughtException", (error) => {
    if (isStaleTimerLibraryError(error)) {
      console.warn(
        "[infinibot] Stale library timer error (non-fatal):",
        formatUncaughtError(error),
      );
      return;
    }
    if (isDiskFullError(error)) {
      onDiskFull(error);
      return;
    }
    if (isAbortError(error)) {
      console.warn("[infinibot] Suppressed uncaught AbortError:", formatUncaughtError(error));
      return;
    }

    if (isTransientNetworkError(error)) {
      console.error("[infinibot] Uncaught network error (non-fatal):", formatUncaughtError(error));
      return;
    }

    console.error("[infinibot] Uncaught exception:", formatUncaughtError(error));
    process.exit(1);
  });
}
