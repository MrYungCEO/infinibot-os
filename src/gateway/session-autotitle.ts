/**
 * Lazy session auto-titles.
 *
 * When `sessions.list` builds a row for a session that has no stored
 * `autoTitle` (and no user rename), it queues the session here. A small
 * background worker writes the title onto the session entry:
 *
 *   - fresh, user-facing chats (updated in the last few hours) get a 3-6 word
 *     summary from the agent's fast model (the same provider + key the voice
 *     fast path uses, so nothing new is configured), rate-limited;
 *   - everything else, and any model failure, stores the heuristic title
 *     (shared/session-title.ts) the row already showed.
 *
 * Writes are batched per store file and never touch `label`, so a rename
 * always wins. Nothing here blocks the list response.
 */
import { updateSessionStore } from "../config/sessions/store.js";
import {
  cleanTitleSource,
  normalizeModelTitle,
  TITLE_SYSTEM_PROMPT,
} from "../shared/session-title.js";

export type AutoTitleJob = {
  key: string;
  sessionId: string;
  updatedAt?: number | null;
  firstUserMessage: string;
  /** Title the list row showed (heuristic). */
  heuristic?: string;
};

export type StoredTitle = { key: string; sessionId: string; title: string };

export type TitleModel = (prompt: string, signal: AbortSignal) => Promise<string>;

type Deps = {
  /** Resolves the fast title model; null = heuristic only. */
  resolveModel: () => Promise<TitleModel | null>;
  /** Persist `autoTitle`s (one store write per store file). */
  persist: (titles: StoredTitle[]) => Promise<void>;
  now: () => number;
};

const FRESH_MS = 6 * 60 * 60_000;
const MODEL_TIMEOUT_MS = 8_000;
const MODEL_CALLS_PER_MIN = 6;
const MAX_QUEUE = 200;

/** Keys that are background plumbing, never worth a model call. */
const BACKGROUND_KEY_RE = /:(?:subagent|cron|hook|gcmember-|heartbeat|voice-|daily-review|goal)/i;

export class SessionAutoTitler {
  private readonly queue: AutoTitleJob[] = [];
  private readonly seen = new Set<string>();
  private running = false;
  private modelCalls: number[] = [];
  private model: TitleModel | null | undefined;

  constructor(private readonly deps: Deps) {}

  schedule(job: AutoTitleJob): void {
    if (!job.key || !job.sessionId || !job.firstUserMessage?.trim()) return;
    const id = `${job.key}|${job.sessionId}`;
    if (this.seen.has(id) || this.queue.length >= MAX_QUEUE) return;
    this.seen.add(id);
    this.queue.push(job);
    if (!this.running) {
      this.running = true;
      setTimeout(() => void this.drain(), 0);
    }
  }

  /** Test hook: wait until the queue is empty. */
  async idle(): Promise<void> {
    while (this.running) await new Promise((r) => setTimeout(r, 5));
  }

  private wantsModel(job: AutoTitleJob): boolean {
    const fresh = job.updatedAt ? this.deps.now() - job.updatedAt < FRESH_MS : false;
    if (!fresh || BACKGROUND_KEY_RE.test(job.key)) return false;
    // Very short messages ("hi", "PONG") already make a fine heuristic title.
    if (job.firstUserMessage.trim().split(/\s+/).length < 5) return false;
    const now = this.deps.now();
    this.modelCalls = this.modelCalls.filter((t) => now - t < 60_000);
    return this.modelCalls.length < MODEL_CALLS_PER_MIN;
  }

  private async modelTitle(job: AutoTitleJob): Promise<string> {
    if (this.model === undefined) {
      try {
        this.model = await this.deps.resolveModel();
      } catch {
        this.model = null;
      }
    }
    if (!this.model) return "";
    this.modelCalls.push(this.deps.now());
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), MODEL_TIMEOUT_MS);
    try {
      const source = cleanTitleSource(job.firstUserMessage).slice(0, 1500);
      if (!source) return "";
      const raw = await this.model(source, ac.signal);
      return normalizeModelTitle(raw);
    } catch {
      return "";
    } finally {
      clearTimeout(timer);
    }
  }

  private async drain(): Promise<void> {
    try {
      while (this.queue.length) {
        const batch: StoredTitle[] = [];
        while (this.queue.length && batch.length < 50) {
          const job = this.queue.shift()!;
          let title = "";
          if (this.wantsModel(job)) title = await this.modelTitle(job);
          if (!title) title = job.heuristic?.trim() ?? "";
          if (title) batch.push({ key: job.key, sessionId: job.sessionId, title });
        }
        if (!batch.length) continue;
        try {
          await this.deps.persist(batch);
        } catch {
          /* best effort: the rows keep showing the heuristic */
        }
      }
    } finally {
      this.running = false;
    }
  }
}

async function defaultResolveModel(): Promise<TitleModel | null> {
  const [
    { resolveFastVoiceModel },
    { completeSimpleLocalAware },
    { loadConfig },
    { resolveDefaultAgentId },
  ] = await Promise.all([
    import("./voice/voice-fast-turn.js"),
    import("../local-runtimes/local-complete.js"),
    import("../config/config.js"),
    import("../agents/agent-scope.js"),
  ]);
  const agentId = resolveDefaultAgentId(loadConfig());
  const handle = await resolveFastVoiceModel({ agentId } as Parameters<
    typeof resolveFastVoiceModel
  >[0]);
  return async (prompt, signal) => {
    const res = await completeSimpleLocalAware(
      handle.model,
      {
        systemPrompt: TITLE_SYSTEM_PROMPT,
        messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
      },
      {
        apiKey: handle.apiKey,
        maxTokens: 24,
        temperature: 0.2,
        signal,
        ...(handle.model.reasoning ? { reasoning: "minimal" as const } : {}),
      },
    );
    return res.content
      .map((c) => (c.type === "text" ? c.text : ""))
      .join("")
      .trim();
  };
}

async function defaultPersist(titles: StoredTitle[]): Promise<void> {
  const { loadSessionEntry } = await import("./session-utils.js");
  const byStore = new Map<string, Array<StoredTitle & { canonicalKey: string }>>();
  for (const t of titles) {
    const { storePath, canonicalKey, entry } = loadSessionEntry(t.key);
    if (!entry || entry.sessionId !== t.sessionId) continue;
    const list = byStore.get(storePath) ?? [];
    list.push({ ...t, canonicalKey });
    byStore.set(storePath, list);
  }
  for (const [storePath, list] of byStore) {
    await updateSessionStore(storePath, (store) => {
      for (const t of list) {
        const cur = store[t.canonicalKey];
        // Never overwrite a rename, a newer session, or an existing title.
        if (!cur || cur.sessionId !== t.sessionId || cur.label?.trim()) continue;
        if (cur.autoTitle?.trim() && cur.autoTitleSessionId === t.sessionId) continue;
        // Plain field write: keep updatedAt so the list order doesn't change.
        store[t.canonicalKey] = { ...cur, autoTitle: t.title, autoTitleSessionId: t.sessionId };
      }
    });
  }
}

let titler: SessionAutoTitler | null = null;

function disabled(): boolean {
  return process.env.VITEST === "true" || process.env.INFINIBOT_DISABLE_AUTO_TITLES === "1";
}

export function scheduleSessionAutoTitle(job: AutoTitleJob): void {
  if (disabled()) return;
  titler ??= new SessionAutoTitler({
    resolveModel: defaultResolveModel,
    persist: defaultPersist,
    now: () => Date.now(),
  });
  titler.schedule(job);
}
