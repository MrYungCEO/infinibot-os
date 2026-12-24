/**
 * CLI session index — every session each coding CLI's own `/resume` would
 * offer, read straight from the CLIs' on-disk stores (never written), plus
 * what InfiniBot knows about them (chat threads bound to them, coder runs,
 * open tmux panes / processes).
 *
 *   list()     summaries, newest first, filtered + paginated
 *   history()  normalized transcript (user / assistant / tool calls), paged
 *   watch()    lease a light watcher; changes are pushed through onChange
 *
 * Cost control (this runs inside the live gateway): summaries read only a
 * file's head (until the first prompt) and tail; message counts are kept
 * incrementally (only appended bytes are re-read), big files are counted in
 * the background; transcripts are parsed incrementally and LRU-cached. The
 * summary cache is persisted so a restart doesn't rescan gigabytes.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { CLI_CHAT_BACKENDS, type CliChatBackend } from "../cli-chat/runner.js";
import { scanLiveProcesses, type LiveProcesses } from "./live.js";
import {
  ClaudeParser,
  CodexParser,
  GrokParser,
  clip,
  isInjectedContext,
  parseGeminiSession,
  parseOpenCodeRows,
  preview,
  readGrokSummary,
  toMs,
  type IncrementalParser,
  type OpenCodeRow,
} from "./parsers.js";
import {
  codexIdFromFile,
  forEachLine,
  geminiProjectCwd,
  listClaudeFiles,
  listCodexFiles,
  listGeminiFiles,
  listGrokSessionDirs,
  opencodeDbPath,
  readCodexTitles,
  resolveCliStoreRoots,
  tailLines,
  type CliStoreRoots,
  type StoreFile,
} from "./stores.js";
import type { CliHistoryMessage, CliSessionOrigin, CliSessionSummary } from "./types.js";

export type { CliHistoryMessage, CliSessionSummary } from "./types.js";

const HEAD_MAX = 2 << 20;
const TAIL_BYTES = 64 << 10;
/** Grok transcripts up to this size are parsed for their summary. */
const INLINE_COUNT_MAX = 12 << 20;
/** Unread bytes up to this are counted during the scan; more goes to the background queue. */
const INLINE_COUNT_BYTES = 512 << 10;
const LIVE_TTL_MS = 4_000;
const RECENT_OPEN_MS = 120_000;
const TRANSCRIPT_LRU = 6;

export function resumeCommandFor(backend: CliChatBackend, id: string, cwd?: string): string {
  const cd = cwd ? `cd ${JSON.stringify(cwd)} && ` : "";
  switch (backend) {
    case "claude-code":
      return `${cd}claude --resume ${id}`;
    case "codex":
      return `${cd}codex resume ${id}`;
    case "gemini":
      return `${cd}gemini --resume ${id}`;
    case "grok":
      return `${cd}grok --resume ${id}`;
    case "opencode":
      return `${cd}opencode --session ${id}`;
  }
}

/** Origins InfiniBot itself knows (chat threads, coder runs), keyed `${backend}:${id}`. */
export type OriginsProvider = () => {
  origins: Map<string, CliSessionOrigin[]>;
  /** Sessions InfiniBot is running a turn in right now. */
  active: Set<string>;
};

type Cached = {
  backend: CliChatBackend;
  file: string;
  size: number;
  mtimeMs: number;
  summary: Omit<CliSessionSummary, "open" | "openVia" | "status" | "origins">;
  /** Incremental count state (bytes consumed, prompts, replies, last role). */
  count?: { offset: number; prompts: number; replies: number; last: "u" | "a" | "" };
};

type TranscriptCache = {
  key: string;
  file: string;
  size: number;
  mtimeMs: number;
  offset: number;
  parser: IncrementalParser | null;
  messages: CliHistoryMessage[];
};

export type ListParams = {
  backend?: CliChatBackend | null;
  query?: string;
  cwd?: string;
  openOnly?: boolean;
  limit?: number;
  offset?: number;
};

export type ListResult = {
  sessions: CliSessionSummary[];
  total: number;
  offset: number;
  nextOffset: number | null;
  backends: Array<{ backend: CliChatBackend; total: number; open: number }>;
  projects: Array<{ cwd: string; count: number }>;
  scannedAt: number;
};

function key(backend: CliChatBackend, id: string) {
  return `${backend}:${id}`;
}

// ── message counting (cheap line classification, no JSON.parse) ───────────

function classifyClaudeLine(line: string): "u" | "a" | null {
  if (line.charCodeAt(0) !== 123) return null;
  if (line.startsWith('{"type":"api-request')) return null;
  if (line.includes('"isSidechain":true')) return null;
  if (line.includes('"type":"assistant"'))
    return line.includes('"type":"text"') || line.includes('"type":"tool_use"') ? "a" : null;
  if (line.includes('"type":"user"')) {
    if (
      line.includes('"isMeta":true') ||
      line.includes('"tool_result"') ||
      line.includes("<local-command-") ||
      line.includes('"isCompactSummary":true')
    )
      return null;
    return "u";
  }
  return null;
}

function classifyCodexLine(line: string): "u" | "a" | null {
  if (!line.includes('"type":"response_item"')) return null;
  if (line.includes('"role":"assistant"')) return "a";
  if (line.includes('"type":"function_call"') || line.includes('"type":"custom_tool_call"'))
    return "a";
  if (line.includes('"role":"user"')) {
    try {
      const o = JSON.parse(line) as { payload?: { content?: Array<{ text?: string }> } };
      const text = (o.payload?.content ?? []).map((c) => c.text ?? "").join("\n");
      return isInjectedContext(text) ? null : "u";
    } catch {
      return null;
    }
  }
  return null;
}

// ── the index ─────────────────────────────────────────────────────────────

export class CliSessionIndex {
  readonly roots: CliStoreRoots;
  private files = new Map<string, Cached>();
  private byKey = new Map<string, Cached>();
  private grokCache = new Map<string, Cached>();
  private opencode: { at: number; mtime: number; sessions: Cached[] } | null = null;
  private transcripts: TranscriptCache[] = [];
  private live: { at: number; value: LiveProcesses } | null = null;
  private countQueue: Cached[] = [];
  private counting = false;
  private scanAt = 0;
  private scanning: Promise<void> | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private watchers: fs.FSWatcher[] = [];
  private watchedDirs = new Set<string>();
  private watchLeaseUntil = 0;
  private watchTimer: ReturnType<typeof setInterval> | null = null;
  private pendingChanged = new Set<string>();
  private changeTimer: ReturnType<typeof setTimeout> | null = null;
  onChange: ((sessions: CliSessionSummary[]) => void) | null = null;
  originsProvider: OriginsProvider | null = null;

  constructor(
    private opts: {
      home?: string;
      env?: NodeJS.ProcessEnv;
      /** Where the summary cache is persisted (absent = memory only). */
      cacheFile?: string;
      /** For tests: skip the /proc scan. */
      liveScan?: (roots: CliStoreRoots) => LiveProcesses;
      now?: () => number;
    } = {},
  ) {
    this.roots = resolveCliStoreRoots(opts.home ?? os.homedir(), opts.env);
    this.loadPersisted();
  }

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  // ── persistence ──

  private loadPersisted() {
    const f = this.opts.cacheFile;
    if (!f) return;
    try {
      const raw = JSON.parse(fs.readFileSync(f, "utf-8")) as { v?: number; files?: Cached[] };
      if (raw.v !== 2 || !Array.isArray(raw.files)) return;
      for (const c of raw.files) {
        if (!c?.file || !c.summary?.id) continue;
        this.files.set(c.file, c);
        this.byKey.set(key(c.backend, c.summary.id), c);
      }
    } catch {
      /* cold start */
    }
  }

  private schedulePersist() {
    const f = this.opts.cacheFile;
    if (!f || this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      try {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        const tmp = `${f}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ v: 2, files: [...this.files.values()] }));
        fs.renameSync(tmp, f);
      } catch {
        /* best effort */
      }
    }, 2_000);
    this.persistTimer.unref?.();
  }

  // ── summaries ──

  private summarizeClaude(sf: StoreFile, prev?: Cached): Cached | null {
    const id = path.basename(sf.file, ".jsonl");
    const head = new ClaudeParser();
    let firstPrompt: string | undefined;
    forEachLine(
      sf.file,
      0,
      (line) => {
        head.feed(line);
        const u = head.b.messages.find((m) => m.role === "user");
        if (u) firstPrompt = u.text;
        return Boolean(firstPrompt && head.meta.cwd);
      },
      HEAD_MAX,
    );
    const tail = new ClaudeParser();
    for (const line of tailLines(sf.file, sf.size, TAIL_BYTES)) tail.feed(line);
    const lastUser = [...tail.b.messages].reverse().find((m) => m.role === "user");
    const title = tail.title() ?? head.title();
    if (!firstPrompt && !title && !lastUser && !tail.lastPrompt) return null;
    const cwd = head.meta.cwd ?? tail.meta.cwd;
    return {
      backend: "claude-code",
      file: sf.file,
      size: sf.size,
      mtimeMs: sf.mtimeMs,
      count: prev?.count,
      summary: {
        backend: "claude-code",
        id,
        title: preview(title ?? firstPrompt ?? tail.lastPrompt, 120) ?? id.slice(0, 8),
        firstPrompt: preview(firstPrompt),
        lastPrompt: preview(lastUser?.text ?? tail.lastPrompt),
        cwd,
        model: tail.meta.model ?? head.meta.model,
        gitBranch: tail.gitBranch ?? head.gitBranch,
        source: head.entrypoint ?? tail.entrypoint,
        createdAt: head.meta.createdAt,
        updatedAt: Math.max(tail.meta.updatedAt ?? 0, sf.mtimeMs),
        messageCount: null,
        resumeCommand: resumeCommandFor("claude-code", id, cwd),
        file: sf.file,
        sizeBytes: sf.size,
      },
    };
  }

  private summarizeCodex(sf: StoreFile, titles: Map<string, string>, prev?: Cached): Cached | null {
    const head = new CodexParser();
    forEachLine(
      sf.file,
      0,
      (line) => {
        head.feed(line);
        return Boolean(head.firstPrompt && head.meta.model);
      },
      HEAD_MAX,
    );
    const id = head.id ?? codexIdFromFile(sf.file);
    if (!id) return null;
    const tail = new CodexParser();
    for (const line of tailLines(sf.file, sf.size, TAIL_BYTES)) tail.feed(line);
    const firstPrompt = head.firstPrompt;
    if (!firstPrompt && !tail.lastPrompt) return null;
    const cwd = head.meta.cwd ?? tail.meta.cwd;
    const title = titles.get(id);
    return {
      backend: "codex",
      file: sf.file,
      size: sf.size,
      mtimeMs: sf.mtimeMs,
      count: prev?.count,
      summary: {
        backend: "codex",
        id,
        title: preview(title ?? firstPrompt ?? tail.lastPrompt, 120) ?? id.slice(0, 8),
        firstPrompt: preview(firstPrompt),
        lastPrompt: preview(tail.lastPrompt),
        cwd,
        model: tail.meta.model ?? head.meta.model,
        source: head.source,
        createdAt: head.meta.createdAt,
        updatedAt: Math.max(tail.meta.updatedAt ?? 0, sf.mtimeMs),
        messageCount: null,
        resumeCommand: resumeCommandFor("codex", id, cwd),
        file: sf.file,
        sizeBytes: sf.size,
      },
    };
  }

  private summarizeGemini(sf: StoreFile, knownCwds: Set<string>): Cached | null {
    let raw: string;
    try {
      raw = fs.readFileSync(sf.file, "utf-8");
    } catch {
      return null;
    }
    const g = parseGeminiSession(raw);
    if (!g.id || !g.firstPrompt) return null;
    if (g.kind && g.kind !== "main") return null;
    const cwd = geminiProjectCwd(this.roots, path.dirname(sf.dir), knownCwds);
    return {
      backend: "gemini",
      file: sf.file,
      size: sf.size,
      mtimeMs: sf.mtimeMs,
      summary: {
        backend: "gemini",
        id: g.id,
        title: preview(g.firstPrompt, 120) ?? g.id.slice(0, 8),
        firstPrompt: preview(g.firstPrompt),
        lastPrompt: preview(g.lastPrompt),
        cwd,
        model: g.transcript.meta.model,
        createdAt: g.createdAt,
        updatedAt: Math.max(g.updatedAt ?? 0, sf.mtimeMs),
        messageCount: g.transcript.messages.length,
        resumeCommand: resumeCommandFor("gemini", g.id, cwd),
        file: sf.file,
        sizeBytes: sf.size,
      },
    };
  }

  private summarizeGrok(d: {
    dir: string;
    id: string;
    cwd?: string;
    mtimeMs: number;
    size: number;
  }): Cached | null {
    let sum: ReturnType<typeof readGrokSummary> = {};
    try {
      sum = readGrokSummary(JSON.parse(fs.readFileSync(path.join(d.dir, "summary.json"), "utf-8")));
    } catch {
      /* updates only */
    }
    const file = path.join(d.dir, "updates.jsonl");
    let firstPrompt: string | undefined;
    let lastPrompt: string | undefined;
    let count: number | undefined = sum.messageCount;
    let updatedAt = sum.updatedAt;
    if (d.size > 0 && d.size <= INLINE_COUNT_MAX) {
      const p = new GrokParser();
      try {
        forEachLine(file, 0, (line) => p.feed(line));
      } catch {
        /* unreadable */
      }
      const msgs = p.b.finish();
      const users = msgs.filter((m) => m.role === "user");
      firstPrompt = users[0]?.text;
      lastPrompt = users[users.length - 1]?.text;
      count = msgs.length;
      updatedAt = Math.max(updatedAt ?? 0, p.meta.updatedAt ?? 0) || undefined;
    }
    if (!firstPrompt && !sum.title) return null;
    const cwd = sum.cwd ?? d.cwd;
    return {
      backend: "grok",
      file,
      size: d.size,
      mtimeMs: d.mtimeMs,
      summary: {
        backend: "grok",
        id: d.id,
        title: preview(sum.title ?? firstPrompt, 120) ?? d.id.slice(0, 8),
        firstPrompt: preview(firstPrompt),
        lastPrompt: preview(lastPrompt),
        cwd,
        model: sum.model,
        createdAt: sum.createdAt,
        updatedAt: Math.max(updatedAt ?? 0, d.mtimeMs),
        messageCount: count ?? null,
        resumeCommand: resumeCommandFor("grok", d.id, cwd),
        file,
        sizeBytes: d.size,
      },
    };
  }

  private openDb(file: string): {
    prepare: (sql: string) => { all: (...a: unknown[]) => unknown[] };
    close: () => void;
  } | null {
    try {
      // Lazy: a missing native binding must not break the gateway.
      const Database = createRequire(import.meta.url)("better-sqlite3") as new (
        f: string,
        o: Record<string, unknown>,
      ) => {
        prepare: (sql: string) => { all: (...a: unknown[]) => unknown[] };
        close: () => void;
      };
      return new Database(file, { readonly: true, fileMustExist: true });
    } catch {
      return null;
    }
  }

  private scanOpenCode(): Cached[] {
    const db = opencodeDbPath(this.roots);
    let mtime = 0;
    try {
      const st = fs.statSync(db);
      mtime = st.mtimeMs;
      try {
        mtime = Math.max(mtime, fs.statSync(`${db}-wal`).mtimeMs);
      } catch {
        /* no wal */
      }
    } catch {
      this.opencode = null;
      return [];
    }
    if (this.opencode && this.opencode.mtime === mtime) return this.opencode.sessions;
    const conn = this.openDb(db);
    if (!conn) return this.opencode?.sessions ?? [];
    const sessions: Cached[] = [];
    try {
      const rows = conn
        .prepare(
          `SELECT s.id, s.directory, s.title, s.model, s.time_created, s.time_updated,
             (SELECT COUNT(*) FROM message m WHERE m.session_id = s.id) AS n,
             (SELECT p.data FROM part p JOIN message m ON m.id = p.message_id
                WHERE p.session_id = s.id AND m.data LIKE '%"role":"user"%' AND p.data LIKE '{"type":"text"%'
                ORDER BY p.time_created ASC LIMIT 1) AS first_part
           FROM session s
           WHERE s.parent_id IS NULL AND s.time_archived IS NULL
           ORDER BY s.time_updated DESC LIMIT 2000`,
        )
        .all() as Array<Record<string, unknown>>;
      for (const r of rows) {
        const id = String(r.id);
        let first: string | undefined;
        try {
          first = (JSON.parse(String(r.first_part ?? "")) as { text?: string }).text;
        } catch {
          /* none */
        }
        let model: string | undefined;
        try {
          model = (JSON.parse(String(r.model ?? "")) as { id?: string }).id;
        } catch {
          model = typeof r.model === "string" ? r.model : undefined;
        }
        const rawTitle = String(r.title ?? "");
        const title = /^New session - \d{4}-/.test(rawTitle) ? undefined : rawTitle;
        if (!first && !title) continue;
        const cwd = typeof r.directory === "string" ? r.directory : undefined;
        const c: Cached = {
          backend: "opencode",
          file: db,
          size: 0,
          mtimeMs: Number(r.time_updated) || 0,
          summary: {
            backend: "opencode",
            id,
            title: preview(title ?? first, 120) ?? id,
            firstPrompt: preview(first),
            cwd,
            model,
            createdAt: toMs(r.time_created),
            updatedAt: toMs(r.time_updated) ?? 0,
            messageCount: Number(r.n) || 0,
            resumeCommand: resumeCommandFor("opencode", id, cwd),
            file: db,
          },
        };
        sessions.push(c);
      }
    } catch {
      /* schema drift: keep what we had */
      return this.opencode?.sessions ?? [];
    } finally {
      conn.close();
    }
    const prev = new Map((this.opencode?.sessions ?? []).map((c) => [c.summary.id, c.summary]));
    for (const c of sessions) {
      const p = prev.get(c.summary.id);
      if (!this.opencode) break; // first read: nothing "changed"
      if (!p || p.updatedAt !== c.summary.updatedAt || p.messageCount !== c.summary.messageCount)
        this.pendingChanged.add(key("opencode", c.summary.id));
    }
    this.opencode = { at: this.now(), mtime, sessions };
    return sessions;
  }

  /** Re-stat every store and refresh changed summaries. */
  async refresh(force = false): Promise<void> {
    if (!force && this.now() - this.scanAt < 5_000) return;
    if (this.scanning) return this.scanning;
    this.scanning = (async () => {
      try {
        await this.doScan();
      } finally {
        this.scanAt = this.now();
        this.scanning = null;
      }
    })();
    return this.scanning;
  }

  private async doScan() {
    const seen = new Set<string>();
    const knownCwds = new Set<string>();
    const codexTitles = readCodexTitles(this.roots);
    // Yield to the event loop between batches: this runs inside the live gateway.
    let work = 0;
    const yieldSoon = async () => {
      work += 1;
      if (work % 16 === 0) await new Promise((r) => setImmediate(r));
    };
    const visit = async (sf: StoreFile, make: (prev?: Cached) => Cached | null) => {
      seen.add(sf.file);
      const prev = this.files.get(sf.file);
      if (prev && prev.size === sf.size && prev.mtimeMs === sf.mtimeMs) {
        if (prev.summary.cwd) knownCwds.add(prev.summary.cwd);
        return;
      }
      await yieldSoon();
      let next: Cached | null = null;
      try {
        next = make(prev);
      } catch {
        next = null;
      }
      if (prev) this.byKey.delete(key(prev.backend, prev.summary.id));
      if (!next) {
        this.files.delete(sf.file);
        return;
      }
      // Grown append-only file: keep counting from where we stopped.
      if (prev?.count && sf.size < prev.count.offset) next.count = undefined;
      this.files.set(sf.file, next);
      this.byKey.set(key(next.backend, next.summary.id), next);
      if (next.summary.cwd) knownCwds.add(next.summary.cwd);
      if (this.scanAt > 0) this.pendingChanged.add(key(next.backend, next.summary.id));
    };
    for (const sf of listClaudeFiles(this.roots))
      await visit(sf, (prev) => this.summarizeClaude(sf, prev));
    for (const sf of listCodexFiles(this.roots))
      await visit(sf, (prev) => this.summarizeCodex(sf, codexTitles, prev));
    for (const sf of listGeminiFiles(this.roots))
      await visit(sf, () => this.summarizeGemini(sf, knownCwds));
    for (const [file, c] of this.files) {
      if (!seen.has(file)) {
        this.files.delete(file);
        this.byKey.delete(key(c.backend, c.summary.id));
      }
    }
    // Codex titles change without the rollout changing.
    for (const c of this.files.values()) {
      if (c.backend !== "codex") continue;
      const t = codexTitles.get(c.summary.id);
      if (t) c.summary.title = preview(t, 120) ?? c.summary.title;
    }
    const grokSeen = new Set<string>();
    for (const d of listGrokSessionDirs(this.roots)) {
      grokSeen.add(d.dir);
      const prev = this.grokCache.get(d.dir);
      if (prev && prev.mtimeMs === d.mtimeMs && prev.size === d.size) continue;
      const next = this.summarizeGrok(d);
      if (next) {
        this.grokCache.set(d.dir, next);
        if (this.scanAt > 0) this.pendingChanged.add(key("grok", d.id));
      } else this.grokCache.delete(d.dir);
    }
    for (const dir of [...this.grokCache.keys()])
      if (!grokSeen.has(dir)) this.grokCache.delete(dir);
    this.scanOpenCode();
    this.schedulePersist();
    this.ensureCounts();
  }

  // ── counting ──

  private countFile(c: Cached): void {
    const classify =
      c.backend === "claude-code"
        ? classifyClaudeLine
        : c.backend === "codex"
          ? classifyCodexLine
          : null;
    if (!classify) return;
    const st = c.count ?? { offset: 0, prompts: 0, replies: 0, last: "" as const };
    if (st.offset > c.size) Object.assign(st, { offset: 0, prompts: 0, replies: 0, last: "" });
    try {
      st.offset = forEachLine(c.file, st.offset, (line) => {
        const k = classify(line);
        if (k === "u") {
          st.prompts += 1;
          st.last = "u";
        } else if (k === "a" && st.last === "u") {
          st.replies += 1;
          st.last = "a";
        }
      });
    } catch {
      return;
    }
    c.count = st;
    c.summary.messageCount = st.prompts + st.replies;
  }

  /** Count small files now; queue big ones for the background. */
  private ensureCounts() {
    for (const c of this.files.values()) {
      if (c.backend !== "claude-code" && c.backend !== "codex") continue;
      if (c.count && c.count.offset >= c.size) {
        c.summary.messageCount = c.count.prompts + c.count.replies;
        continue;
      }
      const pending = c.size - (c.count?.offset ?? 0);
      if (pending <= INLINE_COUNT_BYTES) this.countFile(c);
      else if (!this.countQueue.includes(c)) this.countQueue.push(c);
    }
    if (this.countQueue.length && !this.counting) {
      // Newest first: what the list shows first gets its number first.
      this.countQueue.sort((a, b) => b.mtimeMs - a.mtimeMs);
      this.counting = true;
      const step = () => {
        const c = this.countQueue.shift();
        if (!c) {
          this.counting = false;
          this.schedulePersist();
          return;
        }
        this.countFile(c);
        this.pendingChanged.add(key(c.backend, c.summary.id));
        this.flushChangesSoon();
        setTimeout(step, 25).unref?.();
      };
      setTimeout(step, 25).unref?.();
    }
  }

  // ── live state + origins ──

  private liveState(): LiveProcesses {
    if (this.live && this.now() - this.live.at < LIVE_TTL_MS) return this.live.value;
    const scan = this.opts.liveScan ?? scanLiveProcesses;
    let value: LiveProcesses;
    try {
      value = scan(this.roots);
    } catch {
      value = { claude: new Map(), ids: new Map(), files: new Map(), cwds: new Map() };
    }
    this.live = { at: this.now(), value };
    return value;
  }

  private decorate(
    c: Cached,
    live: LiveProcesses,
    extra: ReturnType<OriginsProvider> | null,
  ): CliSessionSummary {
    const s = c.summary;
    const k = key(s.backend, s.id);
    const out: CliSessionSummary = { ...s, open: false };
    const origins: CliSessionOrigin[] = [...(extra?.origins.get(k) ?? [])];
    if (s.backend === "claude-code") {
      const l = live.claude.get(s.id);
      if (l) {
        out.open = true;
        out.openVia = l.tmux ? "tmux" : "process";
        out.status = l.status;
        if (l.tmux || l.name) origins.push({ kind: "terminal", tmux: l.tmux, name: l.name });
      }
    } else {
      const ids = live.ids.get(s.backend);
      const files = live.files.get(s.backend);
      // OpenCode keeps every session in one shared DB: a held-open file says nothing per session.
      if (ids?.has(s.id) || (s.backend !== "opencode" && s.file && files?.has(s.file))) {
        out.open = true;
        out.openVia = "process";
      } else if (
        s.cwd &&
        live.cwds.get(s.backend)?.has(s.cwd) &&
        this.now() - s.updatedAt < RECENT_OPEN_MS
      ) {
        out.open = true;
        out.openVia = "recent";
      }
    }
    if (extra?.active.has(k)) {
      out.open = true;
      out.openVia = "chat-turn";
      out.status = "busy";
    } else if (!out.open && origins.some((o) => o.kind === "coder" && o.running)) {
      out.open = true;
      out.openVia = "coder-run";
    }
    if (origins.length) out.origins = origins;
    return out;
  }

  private allCached(): Cached[] {
    return [...this.files.values(), ...this.grokCache.values(), ...(this.opencode?.sessions ?? [])];
  }

  private originsSnapshot(): ReturnType<OriginsProvider> | null {
    try {
      return this.originsProvider?.() ?? null;
    } catch {
      return null;
    }
  }

  // ── public API ──

  async list(params: ListParams = {}): Promise<ListResult> {
    await this.refresh();
    const live = this.liveState();
    const extra = this.originsSnapshot();
    const all = this.allCached().map((c) => this.decorate(c, live, extra));
    all.sort((a, b) => Number(b.open) - Number(a.open) || b.updatedAt - a.updatedAt);
    const backends = CLI_CHAT_BACKENDS.map((backend) => {
      const rows = all.filter((s) => s.backend === backend);
      return { backend, total: rows.length, open: rows.filter((s) => s.open).length };
    });
    const q = params.query?.trim().toLowerCase() ?? "";
    const words = q.split(/\s+/).filter(Boolean);
    const filtered = all.filter((s) => {
      if (params.backend && s.backend !== params.backend) return false;
      if (params.openOnly && !s.open) return false;
      if (params.cwd && s.cwd !== params.cwd) return false;
      if (!words.length) return true;
      const hay =
        `${s.id} ${s.title} ${s.firstPrompt ?? ""} ${s.lastPrompt ?? ""} ${s.cwd ?? ""} ${s.model ?? ""} ${s.gitBranch ?? ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    const projectCounts = new Map<string, number>();
    for (const s of all) {
      if (params.backend && s.backend !== params.backend) continue;
      if (s.cwd) projectCounts.set(s.cwd, (projectCounts.get(s.cwd) ?? 0) + 1);
    }
    const limit = Math.max(1, Math.min(500, params.limit ?? 50));
    const offset = Math.max(0, params.offset ?? 0);
    const page = filtered.slice(offset, offset + limit);
    // Strip the store path from the wire shape (local detail).
    return {
      sessions: page.map(({ file: _f, ...rest }) => rest),
      total: filtered.length,
      offset,
      nextOffset: offset + limit < filtered.length ? offset + limit : null,
      backends,
      projects: [...projectCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 100)
        .map(([cwd, count]) => ({ cwd, count })),
      scannedAt: this.scanAt,
    };
  }

  private findCached(backend: CliChatBackend, id: string): Cached | undefined {
    if (backend === "grok") return [...this.grokCache.values()].find((c) => c.summary.id === id);
    if (backend === "opencode") return this.opencode?.sessions.find((c) => c.summary.id === id);
    return this.byKey.get(key(backend, id));
  }

  async get(backend: CliChatBackend, id: string): Promise<CliSessionSummary | null> {
    let c = this.findCached(backend, id);
    if (!c) {
      await this.refresh(true);
      c = this.findCached(backend, id);
    }
    if (!c) return null;
    const { file: _f, ...rest } = this.decorate(c, this.liveState(), this.originsSnapshot());
    return rest;
  }

  /** Store file of a session (for the chat bridge's watcher), or null. */
  fileOf(backend: CliChatBackend, id: string): string | null {
    return this.findCached(backend, id)?.file ?? null;
  }

  private transcriptFor(c: Cached): CliHistoryMessage[] {
    const k = key(c.backend, c.summary.id);
    let st: { size: number; mtimeMs: number } = { size: c.size, mtimeMs: c.mtimeMs };
    if (c.backend !== "opencode") {
      try {
        const s = fs.statSync(c.file);
        st = { size: s.size, mtimeMs: s.mtimeMs };
      } catch {
        return [];
      }
    }
    let t = this.transcripts.find((x) => x.key === k);
    if (t && t.size === st.size && t.mtimeMs === st.mtimeMs) {
      this.touch(t);
      return t.messages;
    }
    if (c.backend === "claude-code" || c.backend === "codex" || c.backend === "grok") {
      // Append-only JSONL: feed only the new bytes to the saved parser.
      if (!t || !t.parser || st.size < t.offset) {
        t = {
          key: k,
          file: c.file,
          size: 0,
          mtimeMs: 0,
          offset: 0,
          parser:
            c.backend === "claude-code"
              ? new ClaudeParser()
              : c.backend === "codex"
                ? new CodexParser()
                : new GrokParser(),
          messages: [],
        };
        this.transcripts = this.transcripts.filter((x) => x.key !== k);
        this.transcripts.push(t);
      }
      const parser = t.parser!;
      t.offset = forEachLine(c.file, t.offset, (line) => parser.feed(line));
      t.messages = parser.b.finish().slice();
    } else if (c.backend === "gemini") {
      const g = parseGeminiSession(fs.readFileSync(c.file, "utf-8"));
      t = {
        key: k,
        file: c.file,
        size: 0,
        mtimeMs: 0,
        offset: 0,
        parser: null,
        messages: g.transcript.messages,
      };
      this.transcripts = this.transcripts.filter((x) => x.key !== k);
      this.transcripts.push(t);
    } else {
      const conn = this.openDb(c.file);
      let rows: OpenCodeRow[] = [];
      if (conn) {
        try {
          rows = (
            conn
              .prepare(
                `SELECT m.id AS messageId, m.data AS messageData, p.data AS partData, m.time_created AS time
                 FROM message m LEFT JOIN part p ON p.message_id = m.id
                 WHERE m.session_id = ? ORDER BY m.time_created ASC, m.id ASC, p.id ASC`,
              )
              .all(c.summary.id) as OpenCodeRow[]
          ).map((r) => ({ ...r, time: Number(r.time) }));
        } finally {
          conn.close();
        }
      }
      t = {
        key: k,
        file: c.file,
        size: 0,
        mtimeMs: 0,
        offset: 0,
        parser: null,
        messages: parseOpenCodeRows(rows).messages,
      };
      this.transcripts = this.transcripts.filter((x) => x.key !== k);
      this.transcripts.push(t);
    }
    t.size = st.size;
    t.mtimeMs = st.mtimeMs;
    while (this.transcripts.length > TRANSCRIPT_LRU) this.transcripts.shift();
    // The parsed transcript is the exact count.
    c.summary.messageCount = t.messages.length;
    return t.messages;
  }

  private touch(t: TranscriptCache) {
    this.transcripts = [...this.transcripts.filter((x) => x !== t), t];
  }

  async history(
    backend: CliChatBackend,
    id: string,
    opts: { limit?: number; beforeIndex?: number } = {},
  ): Promise<{
    session: CliSessionSummary;
    messages: CliHistoryMessage[];
    total: number;
    startIndex: number;
    hasMore: boolean;
  } | null> {
    let c = this.findCached(backend, id);
    if (!c) {
      await this.refresh(true);
      c = this.findCached(backend, id);
    }
    if (!c) return null;
    const all = this.transcriptFor(c);
    const limit = Math.max(1, Math.min(2000, opts.limit ?? 200));
    const end = Math.max(0, Math.min(all.length, opts.beforeIndex ?? all.length));
    const start = Math.max(0, end - limit);
    const { file: _f, ...session } = this.decorate(c, this.liveState(), this.originsSnapshot());
    return {
      session,
      messages: all.slice(start, end),
      total: all.length,
      startIndex: start,
      hasMore: start > 0,
    };
  }

  /** Full normalized transcript (for the chat bridge). */
  async transcript(
    backend: CliChatBackend,
    id: string,
  ): Promise<{ session: CliSessionSummary; messages: CliHistoryMessage[] } | null> {
    const res = await this.history(backend, id, { limit: 2000 });
    if (!res) return null;
    if (!res.hasMore) return { session: res.session, messages: res.messages };
    const c = this.findCached(backend, id)!;
    return { session: res.session, messages: this.transcriptFor(c) };
  }

  // ── live sync ──

  /**
   * Keep a light watcher running for `ms` (renewed by every list / watch
   * call). Directory watches on each store folder; changed sessions are
   * re-summarized and pushed through `onChange` (debounced).
   */
  watch(ms = 10 * 60_000): { until: number; dirs: number } {
    this.watchLeaseUntil = Math.max(this.watchLeaseUntil, this.now() + ms);
    if (!this.watchTimer) {
      this.watchTimer = setInterval(() => {
        if (this.now() > this.watchLeaseUntil) {
          this.stopWatching();
          return;
        }
        // Safety net for missed events + new folders.
        this.syncWatchDirs();
        void this.refresh(true).then(() => this.flushChangesSoon());
      }, 30_000);
      this.watchTimer.unref?.();
    }
    this.syncWatchDirs();
    return { until: this.watchLeaseUntil, dirs: this.watchedDirs.size };
  }

  private syncWatchDirs() {
    const want = new Set<string>();
    const cutoff = this.now() - 3 * 24 * 3600_000;
    for (const c of this.files.values()) if (c.mtimeMs > cutoff) want.add(path.dirname(c.file));
    want.add(path.join(this.roots.claude, "projects"));
    want.add(path.join(this.roots.claude, "sessions"));
    want.add(path.join(this.roots.gemini, "tmp"));
    want.add(path.join(this.roots.grok, "sessions"));
    for (const g of this.grokCache.values()) if (g.mtimeMs > cutoff) want.add(path.dirname(g.file));
    want.add(this.roots.opencode);
    const today = new Date(this.now());
    for (let d = 0; d < 2; d++) {
      const t = new Date(today.getTime() - d * 86400_000);
      want.add(
        path.join(
          this.roots.codex,
          "sessions",
          String(t.getFullYear()),
          String(t.getMonth() + 1).padStart(2, "0"),
          String(t.getDate()).padStart(2, "0"),
        ),
      );
    }
    // Cap the number of inotify watches we hold.
    for (const dir of [...want].slice(0, 256)) {
      if (this.watchedDirs.has(dir)) continue;
      try {
        const w = fs.watch(dir, { persistent: false }, () => this.onFsEvent());
        w.on("error", () => undefined);
        this.watchers.push(w);
        this.watchedDirs.add(dir);
      } catch {
        /* missing dir */
      }
    }
  }

  private fsDebounce: ReturnType<typeof setTimeout> | null = null;
  private onFsEvent() {
    if (this.fsDebounce) return;
    this.fsDebounce = setTimeout(() => {
      this.fsDebounce = null;
      this.live = null;
      void this.refresh(true).then(() => this.flushChangesSoon());
    }, 800);
    this.fsDebounce.unref?.();
  }

  private flushChangesSoon() {
    if (this.changeTimer) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      if (!this.pendingChanged.size || !this.onChange) {
        this.pendingChanged.clear();
        return;
      }
      const keys = [...this.pendingChanged].slice(-100);
      this.pendingChanged.clear();
      const live = this.liveState();
      const extra = this.originsSnapshot();
      const out: CliSessionSummary[] = [];
      for (const k of keys) {
        const i = k.indexOf(":");
        const c = this.findCached(k.slice(0, i) as CliChatBackend, k.slice(i + 1));
        if (!c) continue;
        const { file: _f, ...rest } = this.decorate(c, live, extra);
        out.push(rest);
      }
      if (out.length) this.onChange(out);
    }, 300);
    this.changeTimer.unref?.();
  }

  stopWatching() {
    for (const w of this.watchers) {
      try {
        w.close();
      } catch {
        /* closed */
      }
    }
    this.watchers = [];
    this.watchedDirs.clear();
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.watchTimer = null;
    this.watchLeaseUntil = 0;
  }

  get watching(): boolean {
    return this.watchTimer !== null;
  }
}

export { clip };
