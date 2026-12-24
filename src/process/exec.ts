import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import { danger, shouldLogVerbose } from "../globals.js";
import { logDebug, logError } from "../logger.js";
import {
  processGroupSpawnOptions,
  terminateProcessGroup,
  trackProcessGroup,
} from "./process-group.js";
import { resolveCommandStdio } from "./spawn-utils.js";
import { spawnCli } from "./win-spawn.js";

const execFileAsync = promisify(execFile);

// Simple promise-wrapped execFile with optional verbosity logging.
export async function runExec(
  command: string,
  args: string[],
  opts: number | { timeoutMs?: number; maxBuffer?: number } = 10_000,
): Promise<{ stdout: string; stderr: string }> {
  const options =
    typeof opts === "number"
      ? { timeout: opts, encoding: "utf8" as const }
      : {
          timeout: opts.timeoutMs,
          maxBuffer: opts.maxBuffer,
          encoding: "utf8" as const,
        };
  try {
    const { stdout, stderr } = await execFileAsync(command, args, options);
    if (shouldLogVerbose()) {
      if (stdout.trim()) logDebug(stdout.trim());
      if (stderr.trim()) logError(stderr.trim());
    }
    return { stdout, stderr };
  } catch (err) {
    if (shouldLogVerbose()) {
      logError(danger(`Command failed: ${command} ${args.join(" ")}`));
    }
    throw err;
  }
}

export type SpawnResult = {
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  killed: boolean;
  /** The child's pid (undefined when it never started). */
  pid?: number;
};

export type CommandOptions = {
  timeoutMs: number;
  cwd?: string;
  input?: string;
  env?: NodeJS.ProcessEnv;
  windowsVerbatimArguments?: boolean;
  /**
   * Run the command as its own process-group leader and kill the WHOLE tree
   * (SIGTERM, SIGKILL after a grace) on timeout, when the leader exits
   * (leftover grandchildren such as MCP servers) and when this process exits.
   * Use for one-shot agent CLIs (claude -p, opencode run, codex exec, …).
   * stdin becomes "ignore" when no input is given (no TTY in a new session).
   */
  killTree?: boolean;
};

/** Grace between SIGTERM and SIGKILL for killTree runs. */
const TREE_KILL_GRACE_MS = 2000;
/** After a tree kill, stop waiting for stdio to close after this long. */
const TREE_CLOSE_WAIT_MS = 5000;

export async function runCommandWithTimeout(
  argv: string[],
  optionsOrTimeout: number | CommandOptions,
): Promise<SpawnResult> {
  const options: CommandOptions =
    typeof optionsOrTimeout === "number" ? { timeoutMs: optionsOrTimeout } : optionsOrTimeout;
  const { timeoutMs, cwd, input, env } = options;
  const { windowsVerbatimArguments } = options;
  const killTree = options.killTree === true;
  const hasInput = input !== undefined;

  const shouldSuppressNpmFund = (() => {
    const cmd = path.basename(argv[0] ?? "");
    if (cmd === "npm" || cmd === "npm.cmd" || cmd === "npm.exe") return true;
    if (cmd === "node" || cmd === "node.exe") {
      const script = argv[1] ?? "";
      return script.includes("npm-cli.js");
    }
    return false;
  })();

  const resolvedEnv = env ? { ...process.env, ...env } : { ...process.env };
  if (shouldSuppressNpmFund) {
    if (resolvedEnv.NPM_CONFIG_FUND == null) resolvedEnv.NPM_CONFIG_FUND = "false";
    if (resolvedEnv.npm_config_fund == null) resolvedEnv.npm_config_fund = "false";
  }

  const stdio = resolveCommandStdio({ hasInput, preferInherit: !killTree });
  if (killTree && !hasInput) stdio[0] = "ignore";
  // spawnCli routes Windows .cmd/.bat shims (npm CLIs like claude.cmd) through
  // cmd.exe so they don't throw EINVAL; plain passthrough otherwise.
  const child = spawnCli(argv[0], argv.slice(1), {
    stdio,
    cwd,
    env: resolvedEnv,
    windowsVerbatimArguments,
    ...(killTree ? processGroupSpawnOptions() : {}),
  });
  const untrack = killTree ? trackProcessGroup(child.pid) : () => {};
  // Spawn with inherited stdin (TTY) so tools like `pi` stay interactive when needed.
  return await new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let closeWait: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      if (killTree) {
        terminateProcessGroup(child, { graceMs: TREE_KILL_GRACE_MS });
        // A stray grandchild in another group may still hold stdout open:
        // never hang the caller on it.
        closeWait = setTimeout(() => {
          if (settled) return;
          settled = true;
          untrack();
          resolve({ stdout, stderr, code: null, signal: "SIGKILL", killed: true });
        }, TREE_KILL_GRACE_MS + TREE_CLOSE_WAIT_MS);
        closeWait.unref?.();
        return;
      }
      if (typeof child.kill === "function") {
        child.kill("SIGKILL");
      }
    }, timeoutMs);
    if (killTree) {
      // The CLI exited: anything it left in its group (MCP bridges, helper
      // daemons) is a leak — reap it so stdio closes and memory is freed.
      child.on("exit", () => terminateProcessGroup(child, { graceMs: TREE_KILL_GRACE_MS }));
    }

    if (hasInput && child.stdin) {
      child.stdin.write(input ?? "");
      child.stdin.end();
    }

    child.stdout?.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr?.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (closeWait) clearTimeout(closeWait);
      untrack();
      reject(err);
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (closeWait) clearTimeout(closeWait);
      untrack();
      resolve({ stdout, stderr, code, signal, killed: child.killed || timedOut, pid: child.pid });
    });
  });
}
