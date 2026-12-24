/**
 * Shared live state for every inline agent mesh card in the chat.
 *
 * One gateway subscription (the same `subagent.*` lifecycle events and
 * `verification.completion` pushes that feed the Activity page and the Agent
 * Mesh) and one debounced `subagents.list` fetch serve all cards, however many
 * replies are on screen. Runs that already left the live list (a reloaded
 * thread, an old reply) are read once from their durable verification record.
 * A slow refresh and the 1 s elapsed ticker only run while a tracked run is
 * live; finished runs never schedule anything.
 */
import type { GatewayBrowserClient, GatewayEventFrame } from "../gateway";
import {
  isTerminalRun,
  mergeRun,
  runFromSubagentRow,
  runFromVerification,
  type MeshRunState,
} from "./agent-mesh-logic";

type Listener = () => void;

const LIST_DEBOUNCE_MS = 350;
const LIVE_REFRESH_MS = 10_000;

export class AgentMeshStore {
  readonly runs = new Map<string, MeshRunState>();
  /** Clock for elapsed labels (advances only while a tracked run is live). */
  now = Date.now();

  private client: GatewayBrowserClient | null = null;
  private unsubscribe: (() => void) | null = null;
  private readonly listeners = new Set<Listener>();
  private readonly tracked = new Set<string>();
  private readonly fetchedRecord = new Set<string>();
  private readonly fetchedFinalRecord = new Set<string>();
  private listTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private listInFlight = false;

  attach(client: GatewayBrowserClient | null): void {
    if (client === this.client) return;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.client = client;
    if (!client) return;
    this.unsubscribe = client.subscribe((evt) => this.onEvent(evt));
    if (this.tracked.size) this.scheduleList(0);
  }

  /** A card is showing these runs (idempotent). */
  track(runIds: string[]): void {
    let added = false;
    for (const id of runIds) {
      if (!id || this.tracked.has(id)) continue;
      this.tracked.add(id);
      added = true;
    }
    if (added) this.scheduleList(0);
    this.updateTimers();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
      if (this.listeners.size === 0) this.stopTimers();
    };
  }

  get(runId: string): MeshRunState | undefined {
    return this.runs.get(runId);
  }

  /** Apply a run update (tests + event folding). */
  apply(patch: MeshRunState): void {
    this.runs.set(patch.runId, mergeRun(this.runs.get(patch.runId), patch));
  }

  private emit(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        /* a broken card never stops the others */
      }
    }
  }

  private anyLive(): boolean {
    for (const id of this.tracked) if (!isTerminalRun(this.runs.get(id))) return true;
    return false;
  }

  private updateTimers(): void {
    const live = this.anyLive() && this.listeners.size > 0;
    if (live && !this.refreshTimer) {
      this.refreshTimer = setInterval(() => this.scheduleList(0), LIVE_REFRESH_MS);
    }
    if (live && !this.tickTimer) {
      this.tickTimer = setInterval(() => {
        this.now = Date.now();
        this.emit();
      }, 1000);
    }
    if (!live) this.stopTimers();
  }

  private stopTimers(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.refreshTimer = null;
    this.tickTimer = null;
  }

  private onEvent(evt: GatewayEventFrame): void {
    if (evt.event === "verification.completion") {
      const run = runFromVerification((evt.payload ?? {}) as Record<string, unknown>);
      if (run && this.tracked.has(run.runId)) {
        this.apply(run);
        this.now = Date.now();
        this.updateTimers();
        this.emit();
      }
      return;
    }
    if (evt.event.startsWith("subagent.") || evt.event === "subagent:completed") {
      const runId = (evt.payload as { runId?: unknown } | undefined)?.runId;
      // Unknown run ids may be a card's spawn whose tool result hasn't rendered yet.
      if (typeof runId !== "string" || this.tracked.has(runId) || this.tracked.size) this.scheduleList(LIST_DEBOUNCE_MS);
    }
  }

  private scheduleList(delay: number): void {
    if (!this.client || this.tracked.size === 0) return;
    if (this.listTimer) return;
    this.listTimer = setTimeout(() => {
      this.listTimer = null;
      void this.fetchList();
    }, delay);
  }

  private async fetchList(): Promise<void> {
    const client = this.client;
    if (!client || this.listInFlight) return;
    this.listInFlight = true;
    try {
      const res = await client.request<{ subagents?: unknown[] }>("subagents.list", {
        includeCompleted: true,
        compact: true,
        limit: 100,
      });
      const seen = new Set<string>();
      for (const raw of res?.subagents ?? []) {
        const run = raw && typeof raw === "object" ? runFromSubagentRow(raw as Record<string, unknown>) : null;
        if (!run || !this.tracked.has(run.runId)) continue;
        seen.add(run.runId);
        this.apply(run);
      }
      // Verdicts (and runs that already left the live list) come from the
      // durable verification record: once per run, again once it finishes.
      const needRecord = [...this.tracked].filter((id) => {
        const r = this.runs.get(id);
        if (!this.fetchedRecord.has(id)) return true;
        const ended = Boolean(r?.endedAt || (r?.status && /complete|error|timeout/.test(r.status)));
        if (!ended || this.fetchedFinalRecord.has(id)) return false;
        const v = r?.verification;
        return !v || v === "running" || v === "reviewing" || v === "continuing";
      });
      await Promise.all(needRecord.slice(0, 12).map((id) => this.fetchRecord(id)));
    } catch {
      /* gateway busy: the next event / refresh tries again */
    } finally {
      this.listInFlight = false;
      this.now = Date.now();
      this.updateTimers();
      this.emit();
    }
  }

  private async fetchRecord(runId: string): Promise<void> {
    const client = this.client;
    if (!client) return;
    const r = this.runs.get(runId);
    if (this.fetchedRecord.has(runId) && (r?.endedAt || r?.status)) this.fetchedFinalRecord.add(runId);
    this.fetchedRecord.add(runId);
    try {
      const res = await client.request<{ record?: Record<string, unknown> }>("verification.get", { runId });
      const run = res?.record ? runFromVerification(res.record) : null;
      if (run) this.apply(run);
    } catch {
      /* no record (verification off, or a native sub-agent) — the list state stands */
    }
  }
}

let shared: AgentMeshStore | null = null;

export function agentMeshStore(): AgentMeshStore {
  shared ??= new AgentMeshStore();
  return shared;
}
