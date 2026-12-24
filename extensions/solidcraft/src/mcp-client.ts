/**
 * Minimal MCP (JSON-RPC over stdio) client for `solidcraft-cli mcp`.
 *
 * The server is always started headless and restricted: `--allow-path` to the
 * design's folder and `--require-allow-path`, so an agent can never make
 * SolidCraft read or write outside the designs folder.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export interface ToolResult {
  ok: boolean;
  /** Parsed JSON of the first text block when it is JSON, else the text. */
  data: unknown;
  text: string;
  /** Image blocks (e.g. `screenshot`), base64. */
  images: Array<{ data: string; mimeType: string }>;
}

export interface McpClientOptions {
  binary: string;
  allowPaths: string[];
  /** Open this design file (.sc) at start. */
  inFile?: string;
  callTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

export function mcpArgs(opts: Pick<McpClientOptions, "allowPaths" | "inFile">): string[] {
  const args = ["mcp", "--headless", "--compact", "--require-allow-path"];
  for (const p of opts.allowPaths) args.push("--allow-path", p);
  if (opts.inFile) args.push("--in", opts.inFile);
  return args;
}

export class SolidcraftMcpClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buf = "";
  private nextId = 0;
  private pending = new Map<number, Pending>();
  private stderrTail: string[] = [];
  private exited: string | null = null;
  instructions = "";
  serverInfo: Record<string, unknown> = {};
  tools: string[] = [];
  /** Serialises calls: SolidCraft keeps one design per session. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: McpClientOptions) {}

  get alive(): boolean {
    return !!this.proc && this.exited === null;
  }

  async start(): Promise<void> {
    if (this.proc) return;
    const proc = spawn(this.opts.binary, mcpArgs(this.opts), {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...this.opts.env },
      windowsHide: true,
    });
    this.proc = proc;
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (d: string) => this.onData(d));
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (d: string) => {
      for (const l of d.split(/\r?\n/)) if (l.trim()) this.stderrTail.push(l.trim());
      if (this.stderrTail.length > 20) this.stderrTail.splice(0, this.stderrTail.length - 20);
    });
    const onGone = (why: string) => {
      if (this.exited !== null) return;
      this.exited = why;
      const err = new Error(`SolidCraft MCP server stopped (${why}). ${this.stderrTail.slice(-3).join(" | ")}`.trim());
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      this.pending.clear();
    };
    proc.on("exit", (code, sig) => onGone(sig ? `signal ${sig}` : `exit ${code}`));
    proc.on("error", (e) => onGone(e.message));
    const init = (await this.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "infinibot-solidcraft", version: "1" },
    }, 30_000)) as { instructions?: string; serverInfo?: Record<string, unknown> };
    this.instructions = init?.instructions ?? "";
    this.serverInfo = init?.serverInfo ?? {};
    this.notify("notifications/initialized");
    const list = (await this.request("tools/list", {}, 15_000)) as { tools?: Array<{ name: string }> };
    this.tools = (list?.tools ?? []).map((t) => t.name);
  }

  stderr(): string[] {
    return [...this.stderrTail];
  }

  private onData(d: string): void {
    this.buf += d;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg: { id?: number; result?: unknown; error?: { message?: string; code?: number } };
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof msg.id !== "number") continue;
      const p = this.pending.get(msg.id);
      if (!p) continue;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(`SolidCraft MCP error ${msg.error.code ?? ""}: ${msg.error.message ?? "unknown"}`.trim()));
      else p.resolve(msg.result);
    }
  }

  private notify(method: string, params?: unknown): void {
    this.proc?.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) })}\n`);
  }

  private request(method: string, params: unknown, timeoutMs = this.opts.callTimeoutMs ?? 120_000): Promise<unknown> {
    if (!this.proc || this.exited !== null) return Promise.reject(new Error(`SolidCraft MCP server is not running${this.exited ? ` (${this.exited})` : ""}.`));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`SolidCraft MCP ${method} timed out after ${Math.round(timeoutMs / 1000)} s.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc!.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  /** Call one MCP tool; results are serialised per session. */
  callTool(name: string, args: Record<string, unknown> = {}, timeoutMs?: number): Promise<ToolResult> {
    const run = async (): Promise<ToolResult> => {
      const res = (await this.request("tools/call", { name, arguments: args }, timeoutMs)) as {
        content?: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
        isError?: boolean;
      };
      const text = (res?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
      let data: unknown = text;
      try {
        data = JSON.parse(text);
      } catch {
        /* plain text reply */
      }
      const images = (res?.content ?? [])
        .filter((c) => c.type === "image" && typeof c.data === "string")
        .map((c) => ({ data: c.data as string, mimeType: c.mimeType ?? "image/png" }));
      return { ok: !res?.isError, data, text, images };
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  async stop(): Promise<void> {
    const p = this.proc;
    if (!p) return;
    try {
      p.stdin.end();
    } catch {
      /* already closed */
    }
    await new Promise<void>((resolve) => {
      if (this.exited !== null) return resolve();
      const t = setTimeout(() => {
        try {
          p.kill("SIGKILL");
        } catch {
          /* gone */
        }
        resolve();
      }, 3000);
      p.once("exit", () => {
        clearTimeout(t);
        resolve();
      });
      try {
        p.kill("SIGTERM");
      } catch {
        resolve();
      }
    });
    this.proc = null;
  }
}
