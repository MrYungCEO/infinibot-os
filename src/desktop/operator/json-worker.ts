/**
 * One resident helper process spoken to over JSON lines ({id, op, ...} →
 * {id, ok, ...}). Used by the AT-SPI helper (python3) and the UIA helper
 * (powershell). Restarts lazily after a crash; every call has a timeout.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

export type WorkerSpawn = () => ChildProcessWithoutNullStreams;

export class JsonLineWorker {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private seq = 1;
  private pending = new Map<
    number,
    {
      resolve: (v: Record<string, unknown>) => void;
      reject: (e: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  lastError = "";

  constructor(
    private readonly start: WorkerSpawn,
    private readonly name: string,
    private readonly readyTimeoutMs = 8_000,
  ) {}

  /** Build a spawn function for a command (env passed through). */
  static spawner(cmd: string, args: string[], env: NodeJS.ProcessEnv): WorkerSpawn {
    return () => spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], env });
  }

  private boot(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      let proc: ChildProcessWithoutNullStreams;
      try {
        proc = this.start();
      } catch (e) {
        this.ready = null;
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      this.proc = proc;
      const timer = setTimeout(() => {
        reject(new Error(`${this.name} helper did not start (${this.lastError || "no output"})`));
        this.kill();
      }, this.readyTimeoutMs);
      const rl = createInterface({ input: proc.stdout });
      rl.on("line", (line) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }
        if (msg.id === 0 && msg.ready) {
          clearTimeout(timer);
          resolve();
          return;
        }
        const p = this.pending.get(Number(msg.id));
        if (!p) return;
        this.pending.delete(Number(msg.id));
        clearTimeout(p.timer);
        if (msg.ok === false) p.reject(new Error(String(msg.error ?? `${this.name} error`)));
        else p.resolve(msg);
      });
      proc.stderr.on("data", (d: Buffer) => {
        this.lastError = d.toString("utf8").trim().slice(-400);
      });
      proc.on("error", (e) => {
        clearTimeout(timer);
        this.lastError = e.message;
        reject(e);
        this.reset(e);
      });
      proc.on("exit", (code) => {
        clearTimeout(timer);
        const e = new Error(`${this.name} helper exited (${code}) ${this.lastError}`.trim());
        reject(e);
        this.reset(e);
      });
    });
    this.ready.catch(() => undefined);
    return this.ready;
  }

  private reset(e: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(e);
    }
    this.pending.clear();
    this.proc = null;
    this.ready = null;
  }

  async call(
    op: string,
    args: Record<string, unknown> = {},
    timeoutMs = 3_000,
  ): Promise<Record<string, unknown>> {
    await this.boot();
    const proc = this.proc;
    if (!proc) throw new Error(`${this.name} helper is not running`);
    const id = this.seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.name} ${op} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      proc.stdin.write(`${JSON.stringify({ ...args, id, op })}\n`);
    });
  }

  /** Start the helper ahead of the first call (pre-warm). */
  warm(): Promise<void> {
    return this.boot();
  }

  kill(): void {
    try {
      this.proc?.kill();
    } catch {
      /* gone */
    }
    this.reset(new Error(`${this.name} helper stopped`));
  }
}
