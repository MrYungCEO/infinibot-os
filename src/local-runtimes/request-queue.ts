/**
 * Per-runtime FIFO admission queue for llama-server slots.
 *
 * llama-server runs `--parallel N`: N requests decode at once, the rest wait
 * inside the server with no signal to the user (a long Qwen turn looked like a
 * stuck "Thinking…"). This queue is the gateway's view of those slots:
 *
 *  - strict FIFO per runtime (a `front` request — a parent resuming after its
 *    children — goes ahead of new arrivals, never ahead of a granted one);
 *  - each grant pins a slot (`id_slot`), preferring the slot this session used
 *    last so its prompt cache is still there;
 *  - when a slot changes owner, the `slots` hook saves the previous owner's KV
 *    state and restores (or erases) the new owner's, so sessions never share
 *    cache by accident;
 *  - a holder can `suspend()` (save + free the slot while it waits on a child)
 *    and `resume()` (queue at the front, restore) — the deadlock-free wait;
 *  - queue position + ETA are reported to the waiter on every change.
 */

export type QueueStatus = {
  runtimeId: string;
  /** 1-based position among waiters; 0 once granted. */
  position: number;
  /** Requests decoding right now. */
  active: number;
  slots: number;
  /** Rough wait, from the moving average of recent hold times. */
  etaSec: number;
  phase: "queued" | "restoring" | "granted";
  message: string;
};

export type SlotStateHooks = {
  /**
   * Called before `owner` gets `slotId`. `previous` is the session whose KV
   * state is in the slot now (null when empty/unknown). Must leave the slot
   * holding `owner`'s state (restored) or empty — never `previous`'s.
   * Returns what happened, for status/logging.
   */
  prepare?: (p: {
    runtimeId: string;
    slotId: number;
    owner: string;
    previous: string | null;
  }) => Promise<{ restored?: boolean; saved?: boolean; ms?: number } | void>;
  /** Persist `owner`'s state from `slotId` (suspend). */
  save?: (p: { runtimeId: string; slotId: number; owner: string }) => Promise<void>;
};

export type QueueAcquireOptions = {
  /** Session (cache owner). Requests without one get a unique anonymous owner. */
  sessionKey?: string;
  runId?: string;
  label?: string;
  /** Jump ahead of waiting new arrivals (parent resuming after children). */
  front?: boolean;
  signal?: AbortSignal;
  onStatus?: (s: QueueStatus) => void;
};

export type SlotLease = {
  runtimeId: string;
  /** Pinned llama-server slot (`id_slot`) — changes across suspend/resume. */
  readonly slotId: number;
  readonly owner: string;
  /** Release the slot for good. Idempotent. */
  release: () => void;
  /** Save this session's slot state and free the slot (e.g. while a child runs). */
  suspend: () => Promise<void>;
  /** Wait for a slot again (front of queue) and restore state. */
  resume: (opts?: { onStatus?: (s: QueueStatus) => void; signal?: AbortSignal }) => Promise<void>;
  readonly suspended: boolean;
};

type Waiter = {
  owner: string;
  front: boolean;
  enqueuedAt: number;
  label?: string;
  onStatus?: (s: QueueStatus) => void;
  grant: (slotId: number) => void;
  reject: (err: Error) => void;
};

type SlotInfo = {
  /** Session whose KV state the slot holds (last holder). */
  occupant: string | null;
  /** Granted to this lease right now. */
  busy: boolean;
  lastUsedAt: number;
};

type RuntimeQueue = {
  slots: SlotInfo[];
  waiters: Waiter[];
  /** EMA of hold time (ms). */
  avgHoldMs: number;
};

export class QueueAbortedError extends Error {
  constructor(message = "queued request aborted") {
    super(message);
    this.name = "QueueAbortedError";
  }
}

export type RequestQueueOptions = {
  slotsFor: (runtimeId: string) => number;
  hooks?: SlotStateHooks;
  now?: () => number;
  /** Initial hold-time estimate (ms) before any turn has finished. */
  defaultHoldMs?: number;
  log?: (message: string, meta?: Record<string, unknown>) => void;
};

let anonSeq = 0;

export class LocalRequestQueue {
  private readonly queues = new Map<string, RuntimeQueue>();
  private readonly now: () => number;

  constructor(private readonly opts: RequestQueueOptions) {
    this.now = opts.now ?? Date.now;
  }

  private q(runtimeId: string): RuntimeQueue {
    let q = this.queues.get(runtimeId);
    const n = Math.max(1, Math.floor(this.opts.slotsFor(runtimeId) || 1));
    if (!q) {
      q = {
        slots: Array.from({ length: n }, () => ({ occupant: null, busy: false, lastUsedAt: 0 })),
        waiters: [],
        avgHoldMs: this.opts.defaultHoldMs ?? 60_000,
      };
      this.queues.set(runtimeId, q);
    } else if (q.slots.length !== n) {
      // Slot count changed (config edit / server restart): grow, or shrink idle tail.
      while (q.slots.length < n) q.slots.push({ occupant: null, busy: false, lastUsedAt: 0 });
      while (q.slots.length > n && !q.slots[q.slots.length - 1]!.busy) q.slots.pop();
    }
    return q;
  }

  /** Snapshot for status UIs and tests. */
  snapshot(runtimeId: string): {
    slots: Array<{ occupant: string | null; busy: boolean }>;
    waiting: string[];
    avgHoldMs: number;
  } {
    const q = this.q(runtimeId);
    return {
      slots: q.slots.map((s) => ({ occupant: s.occupant, busy: s.busy })),
      waiting: q.waiters.map((w) => w.owner),
      avgHoldMs: q.avgHoldMs,
    };
  }

  /** Forget slot occupants (the server restarted: its KV is gone). */
  resetSlots(runtimeId: string): void {
    const q = this.queues.get(runtimeId);
    if (!q) return;
    for (const s of q.slots) if (!s.busy) s.occupant = null;
  }

  private status(runtimeId: string, q: RuntimeQueue, position: number): QueueStatus {
    const active = q.slots.filter((s) => s.busy).length;
    const slots = q.slots.length;
    const rounds = position <= 0 ? 0 : Math.ceil(position / slots);
    const etaSec = Math.round((rounds * q.avgHoldMs) / 1000);
    const message =
      position > 0
        ? `queued #${position} · ${active}/${slots} slot${slots === 1 ? "" : "s"} busy (~${etaSec}s)`
        : "local model slot ready";
    return {
      runtimeId,
      position,
      active,
      slots,
      etaSec,
      phase: position > 0 ? "queued" : "granted",
      message,
    };
  }

  private notifyWaiters(runtimeId: string, q: RuntimeQueue): void {
    q.waiters.forEach((w, i) => {
      try {
        w.onStatus?.(this.status(runtimeId, q, i + 1));
      } catch {
        // status listeners never break the queue
      }
    });
  }

  /** Free slot to give `owner`: its own last slot, else an empty one, else LRU. */
  private pickSlot(q: RuntimeQueue, owner: string): number {
    let best = -1;
    for (let i = 0; i < q.slots.length; i++) {
      const s = q.slots[i]!;
      if (s.busy) continue;
      if (s.occupant === owner) return i;
      if (best < 0) best = i;
      else {
        const b = q.slots[best]!;
        // Prefer empty slots, then the least recently used one.
        const score = (x: SlotInfo) => (x.occupant === null ? -1 : x.lastUsedAt);
        if (score(s) < score(b)) best = i;
      }
    }
    return best;
  }

  private pump(runtimeId: string): void {
    const q = this.q(runtimeId);
    let granted = false;
    while (q.waiters.length) {
      const head = q.waiters[0]!;
      const slot = this.pickSlot(q, head.owner);
      if (slot < 0) break;
      q.waiters.shift();
      q.slots[slot]!.busy = true;
      granted = true;
      head.grant(slot);
    }
    if (granted || q.waiters.length) this.notifyWaiters(runtimeId, q);
  }

  private enqueue(runtimeId: string, w: Waiter): void {
    const q = this.q(runtimeId);
    if (w.front) {
      // Ahead of normal arrivals, behind earlier front waiters (FIFO among them).
      const idx = q.waiters.findIndex((x) => !x.front);
      if (idx < 0) q.waiters.push(w);
      else q.waiters.splice(idx, 0, w);
    } else {
      q.waiters.push(w);
    }
  }

  private waitSlot(
    runtimeId: string,
    owner: string,
    opts: {
      front?: boolean;
      signal?: AbortSignal;
      onStatus?: (s: QueueStatus) => void;
      label?: string;
    },
  ): Promise<number> {
    if (opts.signal?.aborted) return Promise.reject(new QueueAbortedError());
    return new Promise<number>((resolve, reject) => {
      const q = this.q(runtimeId);
      let settled = false;
      const onAbort = () => {
        const idx = q.waiters.indexOf(w);
        if (idx >= 0) q.waiters.splice(idx, 1);
        if (!settled) {
          settled = true;
          reject(new QueueAbortedError());
        }
        this.notifyWaiters(runtimeId, q);
      };
      const w: Waiter = {
        owner,
        front: Boolean(opts.front),
        enqueuedAt: this.now(),
        label: opts.label,
        onStatus: opts.onStatus,
        grant: (slotId) => {
          opts.signal?.removeEventListener("abort", onAbort);
          if (settled) {
            // Aborted between grant and settle: give the slot straight back.
            q.slots[slotId]!.busy = false;
            queueMicrotask(() => this.pump(runtimeId));
            return;
          }
          settled = true;
          resolve(slotId);
        },
        reject: (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        },
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      this.enqueue(runtimeId, w);
      const pos = q.waiters.indexOf(w) + 1;
      this.pump(runtimeId);
      // Granted synchronously? pump already resolved; otherwise report position.
      if (!settled && pos > 0) {
        try {
          opts.onStatus?.(this.status(runtimeId, q, q.waiters.indexOf(w) + 1));
        } catch {
          // ignore
        }
      }
    });
  }

  /** Runs the slot-state hook; the slot is ours (busy) while it runs. */
  private async prepareSlot(
    runtimeId: string,
    slotId: number,
    owner: string,
    onStatus?: (s: QueueStatus) => void,
  ): Promise<void> {
    const q = this.q(runtimeId);
    const slot = q.slots[slotId]!;
    const previous = slot.occupant;
    if (previous !== owner && this.opts.hooks?.prepare) {
      try {
        onStatus?.({
          ...this.status(runtimeId, q, 0),
          phase: "restoring",
          message: "restoring this chat's context in the local model…",
        });
      } catch {
        // ignore
      }
      try {
        const r = await this.opts.hooks.prepare({ runtimeId, slotId, owner, previous });
        this.opts.log?.(`slot ${slotId} ${previous ?? "(empty)"} → ${owner}`, {
          runtimeId,
          ...(r ?? {}),
        });
      } catch (err) {
        // Slot state is an optimisation; a failed restore just reprocesses.
        this.opts.log?.(`slot ${slotId} prepare failed: ${String(err)}`, { runtimeId });
      }
    }
    slot.occupant = owner;
    slot.lastUsedAt = this.now();
  }

  private freeSlot(runtimeId: string, slotId: number, heldMs: number | null): void {
    const q = this.q(runtimeId);
    const slot = q.slots[slotId];
    if (!slot) return;
    slot.busy = false;
    slot.lastUsedAt = this.now();
    if (heldMs !== null && heldMs > 0) q.avgHoldMs = Math.round(q.avgHoldMs * 0.7 + heldMs * 0.3);
    this.pump(runtimeId);
  }

  /** Wait FIFO for a slot on `runtimeId`, then pin it to the session. */
  async acquire(runtimeId: string, options: QueueAcquireOptions = {}): Promise<SlotLease> {
    const owner = options.sessionKey?.trim() || `anon:${options.runId ?? ""}:${++anonSeq}`;
    let slotId = await this.waitSlot(runtimeId, owner, options);
    try {
      await this.prepareSlot(runtimeId, slotId, owner, options.onStatus);
    } catch (err) {
      this.freeSlot(runtimeId, slotId, null);
      throw err;
    }
    let grantedAt = this.now();
    let released = false;
    let suspended = false;
    const self = this;
    const lease: SlotLease = {
      runtimeId,
      owner,
      get slotId() {
        return slotId;
      },
      get suspended() {
        return suspended;
      },
      release() {
        if (released) return;
        released = true;
        if (!suspended) self.freeSlot(runtimeId, slotId, self.now() - grantedAt);
      },
      async suspend() {
        if (released || suspended) return;
        suspended = true;
        try {
          await self.opts.hooks?.save?.({ runtimeId, slotId, owner });
        } catch (err) {
          self.opts.log?.(`slot ${slotId} save on suspend failed: ${String(err)}`, { runtimeId });
        }
        self.freeSlot(runtimeId, slotId, self.now() - grantedAt);
      },
      async resume(opts) {
        if (released || !suspended) return;
        const next = await self.waitSlot(runtimeId, owner, {
          front: true,
          signal: opts?.signal ?? options.signal,
          onStatus: opts?.onStatus ?? options.onStatus,
          label: options.label,
        });
        slotId = next;
        try {
          await self.prepareSlot(runtimeId, slotId, owner, opts?.onStatus ?? options.onStatus);
        } catch (err) {
          self.freeSlot(runtimeId, slotId, null);
          throw err;
        }
        suspended = false;
        grantedAt = self.now();
      },
    };
    return lease;
  }
}
