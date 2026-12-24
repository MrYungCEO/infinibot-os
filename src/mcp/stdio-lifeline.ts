/**
 * Lifeline for the stdio MCP bridge (`dist/cli/mcp-stdio.js`).
 *
 * The bridge's gateway WebSocket + reconnect loop keep the event loop alive
 * forever, so when the CLI that spawned it (claude / codex / opencode / a chat
 * CLI turn) exits, the bridge used to linger as an orphan (~80 MB each, one per
 * agent run). The MCP SDK's StdioServerTransport does not react to stdin EOF.
 *
 * This watches the three signs the client is gone and exits cleanly:
 *   - stdin ends / closes / errors (client closed its end of the pipe)
 *   - stdout errors with EPIPE (client stopped reading)
 *   - the parent process died (ppid changed from its startup value, or
 *     `kill(originalPpid, 0)` reports ESRCH) — polled every ~5 s
 *
 * Only for stdio mode. Never install it for the HTTP sidecar or the gateway's
 * in-process MCP server.
 */

export const LIFELINE_POLL_MS = 5000;

export type LifelineReason =
  | "stdin-end"
  | "stdin-close"
  | "stdin-error"
  | "stdout-epipe"
  | "parent-gone";

type Listenable = {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
};

export type StdioLifelineOptions = {
  /** Stop the MCP server (closes the gateway socket). */
  stop: () => Promise<void> | void;
  /** Default: process.exit. */
  exit?: (code: number) => void;
  stdin?: Listenable;
  stdout?: Listenable;
  /** Current parent pid. Default: () => process.ppid. */
  getPpid?: () => number;
  /** True while `pid` exists. Default: process.kill(pid, 0) (EPERM = alive). */
  isAlive?: (pid: number) => boolean;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  pollMs?: number;
  onExit?: (reason: LifelineReason) => void;
  /** Hard cap on how long stop() may take before we exit anyway. */
  stopTimeoutMs?: number;
};

export function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export type StdioLifeline = {
  /** Run one parent-liveness check now (also what the timer calls). */
  check: () => void;
  readonly exiting: boolean;
  dispose: () => void;
};

export function installStdioLifeline(opts: StdioLifelineOptions): StdioLifeline {
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const getPpid = opts.getPpid ?? (() => process.ppid);
  const isAlive = opts.isAlive ?? defaultIsAlive;
  const stdin = opts.stdin ?? process.stdin;
  const stdout = opts.stdout ?? process.stdout;
  const setIv = opts.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
  const clearIv =
    opts.clearInterval ?? ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>));
  const stopTimeoutMs = opts.stopTimeoutMs ?? 3000;
  const originalPpid = getPpid();
  let exiting = false;
  let timer: unknown = null;

  const shutdown = (reason: LifelineReason) => {
    if (exiting) return;
    exiting = true;
    if (timer !== null) clearIv(timer);
    timer = null;
    try {
      opts.onExit?.(reason);
    } catch {
      /* logging only */
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      exit(0);
    };
    const guard = setTimeout(finish, stopTimeoutMs);
    (guard as { unref?: () => void }).unref?.();
    Promise.resolve()
      .then(() => opts.stop())
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(guard);
        finish();
      });
  };

  const check = () => {
    if (exiting) return;
    // ppid <= 1 at startup means we were already reparented (or run by init):
    // no parent to watch.
    if (originalPpid <= 1) return;
    const now = getPpid();
    if (now !== originalPpid || !isAlive(originalPpid)) shutdown("parent-gone");
  };

  stdin.on("end", () => shutdown("stdin-end"));
  stdin.on("close", () => shutdown("stdin-close"));
  stdin.on("error", () => shutdown("stdin-error"));
  stdout.on("error", (err: unknown) => {
    if ((err as NodeJS.ErrnoException)?.code === "EPIPE") shutdown("stdout-epipe");
  });

  if (originalPpid > 1) {
    timer = setIv(check, opts.pollMs ?? LIFELINE_POLL_MS);
    (timer as { unref?: () => void } | null)?.unref?.();
  }

  return {
    check,
    get exiting() {
      return exiting;
    },
    dispose: () => {
      if (timer !== null) clearIv(timer);
      timer = null;
    },
  };
}
