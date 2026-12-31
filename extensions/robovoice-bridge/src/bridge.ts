/**
 * Thin RoboVoice Desktop / Edge bridge state and HTTP client.
 *
 * Implements the cross-app RPC contract expected by RoboVoice Desktop
 * (`electron/src/main/infinibot.ts`):
 *   - robovoice.link.status  { remote?: boolean }
 *   - robovoice.link.start   { apiBase?: string }
 *   - robovoice.unlink       {}
 *   - robovoice.test         { apiBase?: string; baseUrl?: string }
 *
 * Persists link metadata and tokens in InfiniBot state (`link.json`, 0600)
 * without ever exposing tokens in RPC payloads.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_ROBOVOICE_API = "https://robovoice.io";
export const BRIDGE_REQUEST_TIMEOUT_MS = 15_000;

export interface RoboVoiceOrg {
  id: string;
  name: string;
}

export interface RoboVoiceLocation {
  id?: string;
  name?: string;
  dashboardUrl?: string;
}

export interface RoboVoiceDevice {
  id?: string;
  name?: string;
  state?: string;
  lastSeenAt?: string | null;
}

export interface RoboVoiceAgentEntry {
  agentId: string;
  name: string;
  characterId?: string;
}

export interface PendingLinkState {
  apiBase: string;
  userCode: string;
  verificationUri?: string;
  verificationUriComplete?: string;
  expiresAt: number;
  status: "pending" | "linking" | "linked" | "error";
  error?: string;
}

export interface LinkStatusResponse {
  linked: boolean;
  apiBase: string;
  installId: string;
  org?: RoboVoiceOrg;
  location?: RoboVoiceLocation;
  device?: RoboVoiceDevice;
  agents: RoboVoiceAgentEntry[];
  remoteError?: string;
  pending: PendingLinkState | null;
}

export interface UnlinkResponse {
  ok: boolean;
  linked: false;
  locationKept: string | null;
  deviceRevoked: string | null;
  remoteError?: string;
}

export interface TestBridgeResponse {
  ok: boolean;
  linked: boolean;
  apiBase: string;
  org?: RoboVoiceOrg;
  location?: RoboVoiceLocation;
  agents?: RoboVoiceAgentEntry[];
  status?: number;
  latencyMs: number;
  remoteError?: string;
  error?: string;
}

interface PersistedBridgeState {
  installId: string;
  apiBase?: string;
  linked?: boolean;
  linkedAt?: string;
  unlinkedAt?: string;
  org?: RoboVoiceOrg;
  location?: RoboVoiceLocation;
  device?: RoboVoiceDevice;
  agents?: RoboVoiceAgentEntry[];
  accessToken?: string;
  deviceKey?: string;
}

interface DeviceCodeStartPayload {
  device_code?: string;
  user_code?: string;
  verification_uri?: string;
  verification_uri_complete?: string;
  expires_in?: number;
  interval?: number;
}

interface TokenPollPayload {
  access_token?: string;
  org?: { id?: string; name?: string };
  error?: string;
  code?: string;
  message?: string;
}

interface RemoteLinkPayload {
  linked?: boolean;
  org?: { id?: string; name?: string };
  location?: { id?: string; name?: string; dashboard_url?: string | null } | null;
  location_missing?: boolean;
  device?: {
    device_id?: string;
    device_key?: string;
    name?: string;
    state?: string;
    last_seen_at?: string | null;
  } | null;
  agents?: Record<
    string,
    { name?: string; character_id?: string | null }
  > | Array<{ agentId?: string; name?: string; characterId?: string }>;
  error?: string;
  message?: string;
}

export interface RoboVoiceBridgeOptions {
  stateFilePath: string;
  defaultApiBase?: string;
  version?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export class RoboVoiceBridgeError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "RoboVoiceBridgeError";
  }
}

export function normalizeApiBase(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new RoboVoiceBridgeError(`Invalid RoboVoice URL: ${raw}`, "bad_url", 400);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new RoboVoiceBridgeError("RoboVoice URL must use http or https", "bad_url", 400);
  }
  return `${url.protocol}//${url.host}`;
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? "request failed");
}

function normalizeAgents(
  raw: RemoteLinkPayload["agents"] | undefined,
  fallback: RoboVoiceAgentEntry[] = [],
): RoboVoiceAgentEntry[] {
  if (!raw) return fallback;
  if (Array.isArray(raw)) {
    return raw
      .filter((entry) => entry && typeof entry === "object")
      .map((entry, idx) => ({
        agentId: typeof entry.agentId === "string" && entry.agentId ? entry.agentId : `agent-${idx}`,
        name: typeof entry.name === "string" && entry.name ? entry.name : String(entry.agentId ?? "Agent"),
        ...(typeof entry.characterId === "string" ? { characterId: entry.characterId } : {}),
      }));
  }
  if (typeof raw === "object") {
    return Object.entries(raw).map(([agentId, row]) => ({
      agentId,
      name: typeof row?.name === "string" && row.name ? row.name : agentId,
      ...(typeof row?.character_id === "string" && row.character_id
        ? { characterId: row.character_id }
        : {}),
    }));
  }
  return fallback;
}

export class RoboVoiceBridgeService {
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly env: NodeJS.ProcessEnv;
  private pending: (PendingLinkState & { abort: AbortController }) | null = null;

  constructor(private readonly opts: RoboVoiceBridgeOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.timeoutMs = opts.timeoutMs ?? BRIDGE_REQUEST_TIMEOUT_MS;
    this.env = opts.env ?? process.env;
  }

  private readState(): PersistedBridgeState {
    try {
      if (fs.existsSync(this.opts.stateFilePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.opts.stateFilePath, "utf8")) as Partial<PersistedBridgeState>;
        if (parsed && typeof parsed === "object" && typeof parsed.installId === "string" && parsed.installId.trim()) {
          return {
            ...parsed,
            installId: parsed.installId.trim(),
          };
        }
      }
    } catch {
      // Corrupt state file — reinitialize safely below.
    }
    const fresh: PersistedBridgeState = { installId: crypto.randomUUID() };
    this.writeState(fresh);
    return fresh;
  }

  private writeState(state: PersistedBridgeState): void {
    const dir = path.dirname(this.opts.stateFilePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.opts.stateFilePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.opts.stateFilePath);
    try {
      fs.chmodSync(this.opts.stateFilePath, 0o600);
    } catch {
      // Best-effort on platforms without POSIX chmod.
    }
  }

  resolveApiBase(override?: string): string {
    if (override?.trim()) return normalizeApiBase(override);
    const st = this.readState();
    if (st.apiBase?.trim()) return normalizeApiBase(st.apiBase);
    if (this.opts.defaultApiBase?.trim()) return normalizeApiBase(this.opts.defaultApiBase);
    if (this.env.ROBOVOICE_API?.trim()) return normalizeApiBase(this.env.ROBOVOICE_API);
    return DEFAULT_ROBOVOICE_API;
  }

  pendingLogin(): PendingLinkState | null {
    if (!this.pending) return null;
    const { abort: _abort, ...pub } = this.pending;
    return { ...pub };
  }

  cancelPending(): void {
    this.pending?.abort.abort();
    this.pending = null;
  }

  private machinePayload() {
    return {
      hostname: os.hostname(),
      platform: `${os.platform()}-${os.arch()}`,
      version: this.opts.version ?? "infinibot",
    };
  }

  private async requestJson<T>(
    apiBase: string,
    pathname: string,
    init: {
      method?: string;
      token?: string;
      body?: unknown;
      query?: Record<string, string | undefined>;
    } = {},
  ): Promise<{ status: number; ok: boolean; data: T }> {
    const url = new URL(`${apiBase}${pathname}`);
    for (const [k, v] of Object.entries(init.query ?? {})) {
      if (v) url.searchParams.set(k, v);
    }
    const headers: Record<string, string> = {
      accept: "application/json",
      "user-agent": "infinibot-robovoice-bridge",
    };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.token) headers.authorization = `Bearer ${init.token}`;

    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), {
        method: init.method ?? "GET",
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new RoboVoiceBridgeError(
        `Cannot reach RoboVoice at ${apiBase} (${errMsg(err)})`,
        "network",
        0,
      );
    }
    const text = await res.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { error: text.slice(0, 200) };
    }
    return { status: res.status, ok: res.ok, data: parsed as T };
  }

  async status(params: { remote?: boolean } = {}): Promise<LinkStatusResponse> {
    const st = this.readState();
    const apiBase = this.resolveApiBase();
    const localLinked = Boolean(st.linked && st.accessToken && st.org?.id);

    const out: LinkStatusResponse = {
      linked: localLinked,
      apiBase,
      installId: st.installId,
      ...(st.org ? { org: st.org } : {}),
      ...(st.location ? { location: st.location } : {}),
      ...(st.device ? { device: st.device } : {}),
      agents: Array.isArray(st.agents) ? st.agents : [],
      pending: this.pendingLogin(),
    };

    if (params.remote === false || !localLinked || !st.accessToken) {
      return out;
    }

    try {
      const res = await this.requestJson<RemoteLinkPayload>(apiBase, "/api/edge/infinibot/link", {
        token: st.accessToken,
        query: { install_id: st.installId },
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          out.linked = false;
          out.remoteError =
            res.data.message || res.data.error || "RoboVoice link token was rejected or revoked";
        } else {
          out.remoteError = res.data.message || res.data.error || `HTTP ${res.status}`;
        }
        return out;
      }

      const remote = res.data;
      if (remote.org?.id && remote.org?.name) {
        out.org = { id: remote.org.id, name: remote.org.name };
      }
      if (remote.location) {
        out.location = {
          ...(remote.location.id ? { id: remote.location.id } : {}),
          ...(remote.location.name ? { name: remote.location.name } : {}),
          ...(remote.location.dashboard_url ? { dashboardUrl: remote.location.dashboard_url } : {}),
        };
      }
      if (remote.device) {
        out.device = {
          ...(remote.device.device_id ? { id: remote.device.device_id } : {}),
          ...(remote.device.name ? { name: remote.device.name } : {}),
          ...(remote.device.state ? { state: remote.device.state } : {}),
          lastSeenAt: remote.device.last_seen_at ?? null,
        };
      }
      out.agents = normalizeAgents(remote.agents, out.agents);
      out.linked = Boolean(remote.linked) && localLinked;
      if (remote.location_missing) {
        out.remoteError = "The linked location was deleted in RoboVoice — link again to recreate it.";
      }

      // Persist refreshed non-secret metadata cleanly.
      this.writeState({
        ...st,
        linked: out.linked,
        org: out.org,
        location: out.location,
        device: out.device,
        agents: out.agents,
      });
      return out;
    } catch (err) {
      out.remoteError = errMsg(err);
      return out;
    }
  }

  async startLink(params: { apiBase?: string } = {}): Promise<PendingLinkState> {
    const apiBase = this.resolveApiBase(params.apiBase);
    this.cancelPending();

    const startRes = await this.requestJson<DeviceCodeStartPayload & { error?: string; message?: string }>(
      apiBase,
      "/api/edge/auth/start",
      {
        method: "POST",
        body: {
          client_name: `InfiniBot (${os.hostname()})`,
          ...this.machinePayload(),
        },
      },
    );
    if (!startRes.ok || !startRes.data.device_code || !startRes.data.user_code) {
      throw new RoboVoiceBridgeError(
        startRes.data.message || startRes.data.error || `RoboVoice auth start failed (HTTP ${startRes.status})`,
        "auth_start_failed",
        startRes.status || 502,
      );
    }

    const expiresInSec =
      typeof startRes.data.expires_in === "number" && startRes.data.expires_in > 0
        ? startRes.data.expires_in
        : 600;
    const intervalSec =
      typeof startRes.data.interval === "number" && startRes.data.interval > 0
        ? startRes.data.interval
        : 3;

    const abort = new AbortController();
    const pending: PendingLinkState & { abort: AbortController } = {
      apiBase,
      userCode: startRes.data.user_code,
      ...(startRes.data.verification_uri ? { verificationUri: startRes.data.verification_uri } : {}),
      ...(startRes.data.verification_uri_complete
        ? { verificationUriComplete: startRes.data.verification_uri_complete }
        : {}),
      expiresAt: Date.now() + expiresInSec * 1000,
      status: "pending",
      abort,
    };
    this.pending = pending;

    void this.pollAndComplete(pending, startRes.data.device_code, intervalSec * 1000);
    return this.pendingLogin()!;
  }

  private async pollAndComplete(
    pending: PendingLinkState & { abort: AbortController },
    deviceCode: string,
    initialIntervalMs: number,
  ): Promise<void> {
    let intervalMs = Math.max(50, initialIntervalMs);
    try {
      let tokenPayload: TokenPollPayload | null = null;
      while (Date.now() < pending.expiresAt) {
        if (pending.abort.signal.aborted || this.pending !== pending) return;
        await this.sleep(intervalMs);
        if (pending.abort.signal.aborted || this.pending !== pending) return;

        let pollRes: { status: number; ok: boolean; data: TokenPollPayload };
        try {
          pollRes = await this.requestJson<TokenPollPayload>(pending.apiBase, "/api/edge/auth/token", {
            method: "POST",
            body: { device_code: deviceCode },
          });
        } catch {
          // Transient network hiccup while polling: keep waiting until expiry.
          continue;
        }

        if (pollRes.ok && pollRes.data.access_token) {
          tokenPayload = pollRes.data;
          break;
        }

        const code = pollRes.data.code || pollRes.data.error;
        if (code === "authorization_pending") continue;
        if (code === "slow_down") {
          intervalMs += 2000;
          continue;
        }
        if (code === "access_denied") {
          throw new RoboVoiceBridgeError("Sign-in was declined in RoboVoice", "access_denied", 403);
        }
        if (code === "expired_token") {
          throw new RoboVoiceBridgeError("The sign-in code expired — start again", "expired_token", 400);
        }
        throw new RoboVoiceBridgeError(
          pollRes.data.message || pollRes.data.error || `RoboVoice auth poll failed (HTTP ${pollRes.status})`,
          code || "auth_poll_failed",
          pollRes.status || 502,
        );
      }

      if (!tokenPayload?.access_token) {
        throw new RoboVoiceBridgeError("The sign-in code expired — start again", "expired_token", 400);
      }

      if (pending.abort.signal.aborted || this.pending !== pending) return;
      pending.status = "linking";

      const st = this.readState();
      const linkRes = await this.requestJson<RemoteLinkPayload>(
        pending.apiBase,
        "/api/edge/infinibot/link",
        {
          method: "POST",
          token: tokenPayload.access_token,
          body: {
            install_id: st.installId,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            ...this.machinePayload(),
          },
        },
      );
      if (!linkRes.ok) {
        throw new RoboVoiceBridgeError(
          linkRes.data.message || linkRes.data.error || `RoboVoice link registration failed (HTTP ${linkRes.status})`,
          "link_failed",
          linkRes.status || 502,
        );
      }

      const orgId = linkRes.data.org?.id || tokenPayload.org?.id || "robovoice";
      const orgName = linkRes.data.org?.name || tokenPayload.org?.name || "RoboVoice";
      const location: RoboVoiceLocation | undefined = linkRes.data.location
        ? {
            ...(linkRes.data.location.id ? { id: linkRes.data.location.id } : {}),
            ...(linkRes.data.location.name ? { name: linkRes.data.location.name } : {}),
            ...(linkRes.data.location.dashboard_url
              ? { dashboardUrl: linkRes.data.location.dashboard_url }
              : {}),
          }
        : undefined;
      const device: RoboVoiceDevice | undefined = linkRes.data.device
        ? {
            ...(linkRes.data.device.device_id ? { id: linkRes.data.device.device_id } : {}),
            ...(linkRes.data.device.name ? { name: linkRes.data.device.name } : {}),
            ...(linkRes.data.device.state ? { state: linkRes.data.device.state } : {}),
            lastSeenAt: linkRes.data.device.last_seen_at ?? null,
          }
        : undefined;
      const agents = normalizeAgents(linkRes.data.agents, []);

      this.writeState({
        installId: st.installId,
        apiBase: pending.apiBase,
        linked: true,
        linkedAt: new Date().toISOString(),
        org: { id: orgId, name: orgName },
        ...(location ? { location } : {}),
        ...(device ? { device } : {}),
        agents,
        accessToken: tokenPayload.access_token,
        ...(linkRes.data.device?.device_key ? { deviceKey: linkRes.data.device.device_key } : {}),
      });
      pending.status = "linked";
    } catch (err) {
      if (this.pending === pending) {
        pending.status = "error";
        pending.error = errMsg(err);
      }
    }
  }

  async unlink(): Promise<UnlinkResponse> {
    this.cancelPending();
    const st = this.readState();
    const apiBase = this.resolveApiBase();
    let locationKept: string | null = st.location?.id ?? null;
    let deviceRevoked: string | null = st.device?.id ?? null;
    let remoteError: string | undefined;

    if (st.accessToken) {
      try {
        const res = await this.requestJson<{
          ok?: boolean;
          location_kept?: string | null;
          device_revoked?: string | null;
          error?: string;
          message?: string;
        }>(apiBase, "/api/edge/infinibot/link", {
          method: "DELETE",
          token: st.accessToken,
          body: { install_id: st.installId },
        });
        if (res.ok) {
          locationKept = res.data.location_kept ?? locationKept;
          deviceRevoked = res.data.device_revoked ?? deviceRevoked;
        } else {
          remoteError = res.data.message || res.data.error || `HTTP ${res.status}`;
        }
      } catch (err) {
        remoteError = errMsg(err);
      }
    }

    this.writeState({
      installId: st.installId,
      apiBase: st.apiBase,
      linked: false,
      unlinkedAt: new Date().toISOString(),
      agents: [],
    });

    return {
      ok: true,
      linked: false,
      locationKept,
      deviceRevoked,
      ...(remoteError ? { remoteError } : {}),
    };
  }

  async test(params: { apiBase?: string; baseUrl?: string } = {}): Promise<TestBridgeResponse> {
    const startedAt = Date.now();
    const explicit = params.baseUrl?.trim() || params.apiBase?.trim();
    const st = this.readState();
    const localLinked = Boolean(st.linked && st.accessToken && st.org?.id);

    if (localLinked && (!explicit || normalizeApiBase(explicit) === this.resolveApiBase())) {
      const live = await this.status({ remote: true });
      const ok = Boolean(live.linked && !live.remoteError);
      return {
        ok,
        linked: live.linked,
        apiBase: live.apiBase,
        ...(live.org ? { org: live.org } : {}),
        ...(live.location ? { location: live.location } : {}),
        agents: live.agents,
        latencyMs: Date.now() - startedAt,
        ...(live.remoteError ? { remoteError: live.remoteError, error: live.remoteError } : {}),
      };
    }

    const targetBase = this.resolveApiBase(explicit);
    try {
      const res = await this.fetchImpl(`${targetBase}/api/health`, {
        method: "GET",
        headers: { accept: "application/json", "user-agent": "infinibot-robovoice-bridge" },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const latencyMs = Date.now() - startedAt;
      return {
        ok: res.ok,
        linked: false,
        apiBase: targetBase,
        status: res.status,
        latencyMs,
        ...(res.ok ? {} : { error: `RoboVoice health check returned HTTP ${res.status}` }),
      };
    } catch (err) {
      return {
        ok: false,
        linked: false,
        apiBase: targetBase,
        latencyMs: Date.now() - startedAt,
        error: `Cannot reach RoboVoice at ${targetBase} (${errMsg(err)})`,
      };
    }
  }
}
