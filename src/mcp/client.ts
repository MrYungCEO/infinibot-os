/**
 * MCP Client - Spawns and manages external MCP servers
 *
 * This module:
 * 1. Reads MCP configs from ~/.claude/mcp.json and state/mcp-servers.json
 * 2. Spawns MCP servers as child processes (command + args)
 * 3. Connects via stdio using MCP protocol
 * 4. Registers them with the federation mcp-proxy for routing
 * 5. Exposes tools to agents
 */

import { spawn, ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { createSubsystemLogger } from "../logging/subsystem.js";
import {
  discoverLocalMCPServers,
  type LocalMCPServer,
  type MCPServerConfig,
} from "./local-discovery.js";
import { registerLocalMCP, unregisterLocalMCP } from "../federation/mcp-proxy.js";

const log = createSubsystemLogger("mcp").child("client");

// ══════════════════════════════════════════════════════════════════════════════
// Types
// ══════════════════════════════════════════════════════════════════════════════

export interface MCPToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface MCPClientInstance {
  id: string;
  name: string;
  config: MCPServerConfig;
  process: ChildProcess | null;
  status: "starting" | "running" | "stopped" | "error";
  tools: MCPToolDefinition[];
  error?: string;
  startedAt?: number;
  /** Last tools/call through this server (for connector status cards). */
  lastCallAt?: number;
  lastCallTool?: string;
  lastCallOk?: boolean;
  lastCallError?: string;
}

interface MCPMessage {
  jsonrpc: "2.0";
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

// ══════════════════════════════════════════════════════════════════════════════
// MCP Client Manager (Singleton)
// ══════════════════════════════════════════════════════════════════════════════

class MCPClientManager extends EventEmitter {
  private instances = new Map<string, MCPClientInstance>();
  private pendingRequests = new Map<
    string,
    {
      resolve: (result: unknown) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private messageBuffers = new Map<string, string>();
  /** In-process invokers for remote (HTTP) MCP servers registered via registerRemote(). */
  private remoteInvokers = new Map<
    string,
    (tool: string, args: Record<string, unknown>) => Promise<unknown>
  >();

  /**
   * Start all configured MCP servers
   */
  async startAll(): Promise<void> {
    const servers = discoverLocalMCPServers();
    log.info(`discovered ${servers.length} MCP servers to start`);

    for (const server of servers) {
      // Never start InfiniBot's own MCP server as an "external" client of this
      // gateway: it re-exported the gateway's tools as infinibot_<tool>, which
      // the next server re-imported (infinibot_infinibot_<tool>, …).
      if (isSelfMcpServer(server.name, server.config)) {
        log.info(`skipping self MCP: ${server.name} (InfiniBot's own tools are native here)`);
        continue;
      }
      // Skip HTTP-based servers (like supabase, infranodus)
      if (server.config.url || (server.config as any).type === "http") {
        log.info(`skipping HTTP MCP: ${server.name}`);
        continue;
      }

      try {
        await this.start(server);
      } catch (err) {
        log.error(`failed to start MCP ${server.name}: ${err}`);
      }
    }
  }

  /**
   * Start a single MCP server
   */
  async start(server: LocalMCPServer): Promise<MCPClientInstance> {
    const { name, config } = server;

    if (this.instances.has(name)) {
      const existing = this.instances.get(name)!;
      if (existing.status === "running") {
        log.debug(`MCP ${name} already running`);
        return existing;
      }
    }

    log.info(`starting MCP: ${name} (${config.command})`);

    const instance: MCPClientInstance = {
      id: randomUUID(),
      name,
      config,
      process: null,
      status: "starting",
      tools: [],
      startedAt: Date.now(),
    };

    this.instances.set(name, instance);

    try {
      // Resolve environment variables
      const env = { ...process.env };
      if (config.env) {
        for (const [key, value] of Object.entries(config.env)) {
          // Replace ${VAR} with actual env value
          env[key] = value.replace(/\$\{(\w+)\}/g, (_, varName) => process.env[varName] || "");
        }
      }

      // Spawn the process
      // Windows quirk: passing args with `shell: true` triggers DEP0190 and,
      // worse, breaks when `command` is an absolute path containing spaces
      // (e.g. "C:\Program Files\nodejs\node.exe") — cmd.exe parses the path
      // up to the first space as the executable and treats the rest as args,
      // so the child dies with exit code 1 before we ever read its stdout.
      // Only opt into `shell: true` when we *need* PATHEXT resolution: a bare
      // command like "npx" or "uvx" with no path separator and no extension.
      const cmd = config.command ?? "";
      const looksLikeAbsolutePath = /^[a-zA-Z]:[\\/]/.test(cmd) || cmd.startsWith("/");
      const hasPathSeparator = cmd.includes("/") || cmd.includes("\\");
      const hasExtension = /\.[a-z0-9]+$/i.test(cmd);
      const useShell =
        process.platform === "win32" &&
        !looksLikeAbsolutePath &&
        !hasPathSeparator &&
        !hasExtension;
      const proc = spawn(cmd, config.args || [], {
        cwd: config.cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        shell: useShell,
      });

      instance.process = proc;

      // Handle stdout (MCP responses)
      proc.stdout?.on("data", (data: Buffer) => {
        this.handleStdout(name, data.toString());
      });

      // Handle stderr (logging)
      proc.stderr?.on("data", (data: Buffer) => {
        log.debug(`[${name}] stderr: ${data.toString().trim()}`);
      });

      // Handle process exit
      proc.on("exit", (code) => {
        log.info(`MCP ${name} exited with code ${code}`);
        instance.status = "stopped";
        instance.process = null;
        // A hot restart replaces the instance before the old child exits:
        // only tear down the federation route when it is still ours.
        if (this.instances.get(name) === instance) unregisterLocalMCP(name);
      });

      proc.on("error", (err) => {
        log.error(`MCP ${name} process error: ${err.message}`);
        instance.status = "error";
        instance.error = err.message;
      });

      // Wait for process to be ready
      await this.waitForReady(name, 5000);

      // Initialize MCP protocol
      await this.initialize(name);

      // Discover tools
      const tools = await this.listTools(name);
      instance.tools = tools;
      instance.status = "running";

      // Register with federation proxy
      registerLocalMCP(
        name,
        tools.map((t) => t.name),
        async (tool: string, args: Record<string, unknown>) => {
          return this.callTool(name, tool, args);
        },
      );

      log.info(
        `MCP ${name} started with ${tools.length} tools: ${tools.map((t) => t.name).join(", ")}`,
      );
      this.emit("started", { name, tools });

      return instance;
    } catch (err) {
      instance.status = "error";
      instance.error = err instanceof Error ? err.message : String(err);
      log.error(`failed to start MCP ${name}: ${instance.error}`);
      // Don't leave a half-started child behind (it would hold the name's stdio).
      try {
        instance.process?.kill();
      } catch {
        /* already gone */
      }
      throw err;
    }
  }

  /**
   * Register a remote (HTTP) MCP server whose transport lives in-process
   * (e.g. the built-in KinglyVault connection). It shows up in getAllTools()
   * / mcp.tools.list and routes mcp.tools.invoke exactly like a stdio server.
   */
  registerRemote(
    name: string,
    config: MCPServerConfig,
    tools: MCPToolDefinition[],
    invoke: (tool: string, args: Record<string, unknown>) => Promise<unknown>,
  ): MCPClientInstance {
    const instance: MCPClientInstance = {
      id: randomUUID(),
      name,
      config,
      process: null,
      status: "running",
      tools,
      startedAt: Date.now(),
    };
    this.instances.set(name, instance);
    this.remoteInvokers.set(name, invoke);
    registerLocalMCP(
      name,
      tools.map((t) => t.name),
      invoke,
    );
    log.info(`remote MCP ${name} registered with ${tools.length} tools`);
    this.emit("started", { name, tools });
    return instance;
  }

  /**
   * Stop a specific MCP server
   */
  async stop(name: string): Promise<void> {
    const instance = this.instances.get(name);
    this.remoteInvokers.delete(name);
    if (!instance) return;

    const proc = instance.process;
    instance.status = "stopped";
    unregisterLocalMCP(name);
    this.instances.delete(name);
    this.messageBuffers.delete(name);
    if (proc && proc.exitCode === null) {
      // Wait (briefly) for the child to go so a restart never runs two copies.
      const exited = new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 3000);
        proc.once("exit", () => {
          clearTimeout(t);
          resolve();
        });
      });
      proc.kill();
      await exited;
    }
    log.info(`stopped MCP: ${name}`);
  }

  /**
   * Hot (re)start ONE configured external MCP server without a gateway
   * restart: re-reads the MCP config files, stops the running copy (if any)
   * and starts the entry again so its tools appear immediately. Returns null
   * when no enabled entry with that name is configured (the server is then
   * just stopped).
   */
  async restartConfigured(name: string): Promise<MCPClientInstance | null> {
    await this.stop(name);
    const server = discoverLocalMCPServers().find((s) => s.name === name);
    if (!server) return null;
    if (isSelfMcpServer(server.name, server.config)) {
      throw new Error(`${name} is InfiniBot's own MCP server`);
    }
    if (server.config.url || (server.config as { type?: string }).type === "http") {
      throw new Error(`${name} is an HTTP MCP entry; only stdio entries can be started here`);
    }
    return this.start(server);
  }

  /**
   * Stop all MCP servers
   */
  async stopAll(): Promise<void> {
    for (const name of this.instances.keys()) {
      await this.stop(name);
    }
  }

  /**
   * Get status of all MCP instances
   */
  getStatus(): MCPClientInstance[] {
    return Array.from(this.instances.values());
  }

  /**
   * Get tools from a specific MCP
   */
  getTools(name: string): MCPToolDefinition[] {
    return this.instances.get(name)?.tools || [];
  }

  /**
   * Get all tools from all MCPs
   */
  getAllTools(): Array<{ mcp: string; tool: MCPToolDefinition }> {
    const allTools: Array<{ mcp: string; tool: MCPToolDefinition }> = [];
    for (const [name, instance] of this.instances) {
      for (const tool of instance.tools) {
        allTools.push({ mcp: name, tool });
      }
    }
    return allTools;
  }

  // ════════════════════════════════════════════════════════════════════════════
  // MCP Protocol Implementation
  // ════════════════════════════════════════════════════════════════════════════

  private async waitForReady(name: string, _timeoutMs: number): Promise<void> {
    const instance = this.instances.get(name);
    const initialProc = instance?.process;
    if (!instance || !initialProc) throw new Error(`MCP ${name} not started`);

    // Give process time to start
    await new Promise((resolve) => setTimeout(resolve, 500));

    // The 'exit' handler nulls out instance.process when the child dies, so
    // re-read state defensively here. If we lost the reference, the process
    // already exited; report it without dereferencing null.
    const proc = instance.process;
    if (!proc) {
      throw new Error(`MCP ${name} exited during startup (process terminated before ready)`);
    }
    if (proc.exitCode !== null) {
      throw new Error(`MCP ${name} exited during startup with code ${proc.exitCode}`);
    }
  }

  private async initialize(name: string): Promise<void> {
    const result = await this.sendRequest(name, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: {
        name: "infinibot",
        version: "1.0.0",
      },
    });

    log.debug(`MCP ${name} initialized: ${JSON.stringify(result)}`);

    // Send initialized notification
    this.sendNotification(name, "notifications/initialized", {});
  }

  private async listTools(name: string): Promise<MCPToolDefinition[]> {
    const result = (await this.sendRequest(name, "tools/list", {})) as {
      tools?: MCPToolDefinition[];
    };
    return result.tools || [];
  }

  async callTool(name: string, toolName: string, args: Record<string, unknown>): Promise<unknown> {
    log.debug(`calling MCP tool: ${name}.${toolName}`);
    const instance = this.instances.get(name);
    if (instance) {
      instance.lastCallAt = Date.now();
      instance.lastCallTool = toolName;
    }
    try {
      const remote = this.remoteInvokers.get(name);
      const result = remote
        ? await remote(toolName, args)
        : await this.sendRequest(name, "tools/call", { name: toolName, arguments: args });
      if (instance) {
        const isError = Boolean((result as { isError?: boolean } | null)?.isError);
        instance.lastCallOk = !isError;
        instance.lastCallError = undefined;
      }
      return result;
    } catch (err) {
      if (instance) {
        instance.lastCallOk = false;
        instance.lastCallError = err instanceof Error ? err.message : String(err);
      }
      throw err;
    }
  }

  private sendRequest(name: string, method: string, params: unknown): Promise<unknown> {
    const instance = this.instances.get(name);
    if (!instance?.process?.stdin) {
      return Promise.reject(new Error(`MCP ${name} not available`));
    }

    const id = randomUUID();
    const message: MCPMessage = {
      jsonrpc: "2.0",
      id,
      method,
      params,
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`MCP ${name} request timeout: ${method}`));
      }, 30000);

      this.pendingRequests.set(id, { resolve, reject, timer });

      const line = JSON.stringify(message) + "\n";
      log.debug(`[${name}] >>> ${line.trim()}`);
      instance.process!.stdin!.write(line);
    });
  }

  private sendNotification(name: string, method: string, params: unknown): void {
    const instance = this.instances.get(name);
    if (!instance?.process?.stdin) return;

    const message: MCPMessage = {
      jsonrpc: "2.0",
      method,
      params,
    };

    const line = JSON.stringify(message) + "\n";
    log.debug(`[${name}] >>> ${line.trim()}`);
    instance.process.stdin.write(line);
  }

  private handleStdout(name: string, data: string): void {
    // Buffer partial messages
    const buffer = (this.messageBuffers.get(name) || "") + data;
    const lines = buffer.split("\n");

    // Keep incomplete last line in buffer
    this.messageBuffers.set(name, lines.pop() || "");

    for (const line of lines) {
      if (!line.trim()) continue;

      log.debug(`[${name}] <<< ${line}`);

      try {
        const msg: MCPMessage = JSON.parse(line);
        this.handleMessage(name, msg);
      } catch {
        log.debug(`[${name}] non-JSON output: ${line}`);
      }
    }
  }

  private handleMessage(name: string, msg: MCPMessage): void {
    // Response to a request
    if (msg.id !== undefined) {
      const pending = this.pendingRequests.get(String(msg.id));
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingRequests.delete(String(msg.id));

        if (msg.error) {
          pending.reject(new Error(`MCP error: ${msg.error.message}`));
        } else {
          pending.resolve(msg.result);
        }
      }
    }

    // Notification from server
    if (msg.method && !msg.id) {
      log.debug(`[${name}] notification: ${msg.method}`);
      this.emit("notification", { name, method: msg.method, params: msg.params });
    }
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// Singleton Export
// ══════════════════════════════════════════════════════════════════════════════

let mcpClientManager: MCPClientManager | null = null;

/**
 * True when an MCP config entry is InfiniBot's own stdio server (the
 * `infinibot` entry claude-code-register writes, or any entry that runs this
 * install's dist/cli/mcp-stdio.js). Pure.
 */
export function isSelfMcpServer(
  name: string,
  config: { command?: string; args?: string[] } | undefined,
  selfStdioPath: string | undefined = resolveSelfStdioPath(),
): boolean {
  if (name === "infinibot") return true;
  const args = Array.isArray(config?.args) ? config!.args : [];
  if (!selfStdioPath) return false;
  return args.some((a) => typeof a === "string" && a.replace(/\\/g, "/") === selfStdioPath);
}

function resolveSelfStdioPath(): string | undefined {
  try {
    // dist/mcp/client.js → dist/cli/mcp-stdio.js
    return new URL("../cli/mcp-stdio.js", import.meta.url).pathname;
  } catch {
    return undefined;
  }
}

export function getMCPClientManager(): MCPClientManager {
  if (!mcpClientManager) {
    mcpClientManager = new MCPClientManager();
  }
  return mcpClientManager;
}

/**
 * Start all configured MCP servers.
 * Call this during gateway startup.
 */
export async function startMCPServers(): Promise<void> {
  const manager = getMCPClientManager();
  await manager.startAll();
}

/**
 * Stop all MCP servers.
 * Call this during gateway shutdown.
 */
export async function stopMCPServers(): Promise<void> {
  const manager = getMCPClientManager();
  await manager.stopAll();
}

/**
 * Get all available MCP tools for agent prompts.
 */
export function getMCPToolsForAgent(): Array<{ mcp: string; tool: MCPToolDefinition }> {
  const manager = getMCPClientManager();
  return manager.getAllTools();
}

/**
 * Call an MCP tool directly.
 */
export async function callMCPTool(
  mcpName: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const manager = getMCPClientManager();
  return manager.callTool(mcpName, toolName, args);
}
