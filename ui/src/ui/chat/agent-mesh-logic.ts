/**
 * Inline agent mesh under a chat reply: pure helpers (unit-tested).
 *
 * A reply that spawned sub-agents (claude_coder / codex_coder / opencode_coder
 * / grok_coder / sessions_spawn, or any tool whose result carries a runId +
 * childSessionKey) gets a small live mesh card. The spawns come from the
 * reply's own tool calls, which live in the transcript, so a reloaded thread
 * rebuilds the same card; run state comes from the shared run store
 * (agent-mesh-store.ts).
 */

export type MeshBackend = "claude-code" | "codex" | "opencode" | "gemini" | "grok" | "agent";

export type SpawnRef = {
  runId: string;
  childSessionKey?: string;
  label: string;
  backend: MeshBackend;
  tool: string;
};

/** What the run store knows about a run (subagents.list row + verification record). */
export type MeshRunState = {
  runId: string;
  label?: string;
  backend?: string | null;
  /** subagents.list status (running / working / complete / error / timeout …). */
  status?: string;
  /** verification record state (verified / unverified / failed / reviewing …). */
  verification?: string;
  progress?: number;
  checkpoint?: string;
  startedAt?: number;
  endedAt?: number;
  sessionKey?: string;
};

export type MeshTone = "running" | "reviewing" | "verified" | "unverified" | "failed" | "waiting";

const SPAWN_TOOL_BACKENDS: Record<string, MeshBackend> = {
  claude_coder: "claude-code",
  codex_coder: "codex",
  opencode_coder: "opencode",
  grok_coder: "grok",
  gemini_coder: "gemini",
  sessions_spawn: "agent",
};

/** `mcp__infinibot__infinibot_claude_coder` → `claude_coder`. */
export function normalizeToolName(name: string | null | undefined): string {
  let n = String(name ?? "").trim().toLowerCase();
  n = n.replace(/^mcp__[a-z0-9_-]+?__/, "");
  while (n.startsWith("infinibot_")) n = n.slice("infinibot_".length);
  return n;
}

export function isSpawnTool(name: string | null | undefined): boolean {
  return normalizeToolName(name) in SPAWN_TOOL_BACKENDS;
}

function parseObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== "string") return null;
  const t = raw.trim();
  if (!t) return null;
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(t.slice(start, end + 1)) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

const RUN_KEYS = ["runId", "run_id", "childSessionKey", "child_session_key"];

function hasRunKey(o: Record<string, unknown>): boolean {
  return RUN_KEYS.some((k) => str(o[k]));
}

/** Text parts of an MCP `content: [{type:"text",text}]` array, joined. */
function contentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => (c && typeof c === "object" && (c as { type?: unknown }).type === "text" ? str((c as { text?: unknown }).text) : ""))
    .filter(Boolean)
    .join("\n");
}

/** Last-ditch scan of (possibly clipped / escaped) text for the spawn ids. */
function regexSpawnFields(text: string): Record<string, unknown> | null {
  // Envelopes escape the inner JSON (`\"runId\": \"coder-…\"`); unescape quotes first.
  const t = text.replace(/\\+"/g, '"');
  const pick = (keys: string[]) => {
    for (const k of keys) {
      const m = new RegExp(`"${k}"\\s*:\\s*"([^"\\s]+)"`).exec(t);
      if (m) return m[1];
    }
    return "";
  };
  const runId = pick(["runId", "run_id"]);
  if (!runId) return null;
  const out: Record<string, unknown> = { runId };
  const child = pick(["childSessionKey", "child_session_key"]);
  if (child) out.childSessionKey = child;
  for (const k of ["status", "label", "backend", "coderBackend"]) {
    const v = pick([k]);
    if (v) out[k] = v;
  }
  return out;
}

/**
 * A spawn tool's result object, unwrapping the shapes it arrives in:
 * plain JSON, the MCP envelope `{success,result:{content:[{type:"text",text}]}}`,
 * a bare `{content:[…]}`, a nested `result` / `details` object, or JSON inside
 * prose. Tool output is clipped (TOOL_OUTPUT_MAX), so when the inner JSON is
 * cut off the runId / childSessionKey are recovered with a regex (only when
 * `regex` is on: spawn tools, so a file read that mentions a runId isn't a spawn).
 */
export function parseSpawnResult(raw: unknown, opts: { regex?: boolean } = {}, depth = 0): Record<string, unknown> | null {
  if (raw == null || depth > 5) return null;
  if (typeof raw === "string") {
    const obj = parseObject(raw);
    const inner = obj ? parseSpawnResult(obj, opts, depth + 1) : null;
    if (inner && hasRunKey(inner)) return inner;
    return (opts.regex ? regexSpawnFields(raw) : null) ?? inner ?? obj;
  }
  if (Array.isArray(raw)) {
    const text = contentText(raw);
    return text ? parseSpawnResult(text, opts, depth + 1) : null;
  }
  if (typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (hasRunKey(o)) return o;
  for (const k of ["result", "details", "content", "output", "text"]) {
    const v = o[k];
    if (v == null) continue;
    const inner = parseSpawnResult(k === "content" && Array.isArray(v) ? contentText(v) : v, opts, depth + 1);
    if (inner && hasRunKey(inner)) return inner;
  }
  return o;
}

function backendOf(tool: string, args: Record<string, unknown> | null, result: Record<string, unknown> | null): MeshBackend {
  const raw = (str(args?.backend) || str(result?.backend) || str(result?.coderBackend)).toLowerCase();
  if (raw.includes("claude")) return "claude-code";
  if (raw.includes("codex")) return "codex";
  if (raw.includes("opencode")) return "opencode";
  if (raw.includes("gemini")) return "gemini";
  if (raw.includes("grok")) return "grok";
  return SPAWN_TOOL_BACKENDS[tool] ?? "agent";
}

/** Short node label: the spawn's label, else the task's first words. */
export function spawnLabel(args: Record<string, unknown> | null, result: Record<string, unknown> | null): string {
  const label = str(args?.label) || str(result?.label);
  if (label) return label.length > 40 ? `${label.slice(0, 39)}…` : label;
  const task = (str(args?.task) || str(args?.prompt) || str(args?.message)).replace(/\s+/g, " ");
  if (!task) return "Sub-agent";
  const words = task.split(" ").slice(0, 5).join(" ");
  return words.length > 40 ? `${words.slice(0, 39)}…` : words;
}

/**
 * Tool-call args. CLI transcripts store `input` clipped (e.g. 200 chars), so a
 * cut-off JSON object still yields its complete string fields (label, backend …).
 */
function parseArgs(raw: unknown): Record<string, unknown> | null {
  const obj = parseObject(raw);
  if (obj || typeof raw !== "string") return obj;
  const out: Record<string, unknown> = {};
  for (const m of raw.matchAll(/"([A-Za-z_]+)"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
    if (!(m[1] in out)) {
      try {
        out[m[1]] = JSON.parse(`"${m[2]}"`);
      } catch {
        out[m[1]] = m[2];
      }
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Sub-agents a reply's tool calls spawned, in call order (deduped by runId).
 * A spawn whose result is still pending (no runId yet) is skipped until the
 * result arrives.
 */
export function extractSpawns(tools: Array<{ name: string; args?: unknown; result?: unknown }>): SpawnRef[] {
  const out: SpawnRef[] = [];
  for (const t of tools) {
    const tool = normalizeToolName(t.name);
    const result = parseSpawnResult(t.result, { regex: isSpawnTool(tool) });
    const runId = str(result?.runId) || str(result?.run_id);
    const childSessionKey = str(result?.childSessionKey) || str(result?.child_session_key);
    // Spawn tools, or any tool that clearly started a child run.
    if (!runId || (!isSpawnTool(tool) && !childSessionKey)) continue;
    if (str(result?.status) === "error") continue;
    if (out.some((s) => s.runId === runId)) continue;
    const args = parseArgs(t.args);
    out.push({
      runId,
      ...(childSessionKey ? { childSessionKey } : {}),
      label: spawnLabel(args, result),
      backend: backendOf(tool, args, result),
      tool,
    });
  }
  return out;
}

const VERIFICATION_TONE: Record<string, MeshTone> = {
  running: "running",
  continuing: "running",
  reviewing: "reviewing",
  interrupted: "waiting",
  verified: "verified",
  accepted: "verified",
  unverified: "unverified",
  stalled: "unverified",
  needs_owner: "unverified",
  blocked: "waiting",
  needs_input: "waiting",
  failed: "failed",
  rejected: "failed",
};

/** Status of a node: the verification verdict wins over the raw run status. */
export function meshTone(run: MeshRunState | undefined): MeshTone {
  if (!run) return "running";
  const v = run.verification ? VERIFICATION_TONE[run.verification] : undefined;
  if (v) return v;
  const s = (run.status ?? "").toLowerCase();
  if (/error|fail|timeout|killed|abort/.test(s)) return "failed";
  if (/complete|done|success|finished|ended/.test(s) || run.endedAt) return "unverified";
  if (/block|waiting|input|paused/.test(s)) return "waiting";
  return "running";
}

export const TONE_LABELS: Record<MeshTone, string> = {
  running: "Running",
  reviewing: "Reviewing",
  verified: "Verified",
  unverified: "Unverified",
  failed: "Failed",
  waiting: "Waiting",
};

export function isLiveTone(t: MeshTone): boolean {
  return t === "running" || t === "reviewing";
}

/** Terminal for the store: nothing more will change without a new event. */
export function isTerminalRun(run: MeshRunState | undefined): boolean {
  if (!run) return false;
  return !isLiveTone(meshTone(run)) && meshTone(run) !== "waiting";
}

/** "42%" or the current checkpoint ("Running tests"), else "". */
export function progressLabel(run: MeshRunState | undefined): string {
  if (!run) return "Starting";
  const cp = (run.checkpoint ?? "").replace(/\s+/g, " ").trim();
  const pct = typeof run.progress === "number" && run.progress > 0 && run.progress < 100 ? `${Math.round(run.progress)}%` : "";
  if (cp && pct) return `${pct} · ${cp.length > 32 ? `${cp.slice(0, 31)}…` : cp}`;
  if (cp) return cp.length > 40 ? `${cp.slice(0, 39)}…` : cp;
  return pct;
}

/** Compact elapsed time: "8s", "3m 12s", "1h 04m". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, "0")}m`;
}

export function elapsedOf(run: MeshRunState | undefined, now: number): string {
  if (!run?.startedAt) return "";
  return formatElapsed((run.endedAt ?? now) - run.startedAt);
}

/** Logo key for <ib-provider-logo>; "agent" nodes show the InfiniBot mark. */
export function backendLogo(b: string | null | undefined): string | null {
  switch ((b ?? "").toLowerCase()) {
    case "claude-code":
    case "claude":
      return "claude";
    case "codex":
      return "openai";
    case "opencode":
      return "opencode";
    case "gemini":
      return "gemini";
    case "grok":
      return "grok";
    default:
      return null;
  }
}

/** Summary line for the card header ("2 running · 1 verified"). */
export function meshSummary(spawns: SpawnRef[], runs: Map<string, MeshRunState>): string {
  const counts = new Map<MeshTone, number>();
  for (const s of spawns) {
    const t = meshTone(runs.get(s.runId));
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const order: MeshTone[] = ["running", "reviewing", "waiting", "verified", "unverified", "failed"];
  return order
    .filter((t) => counts.get(t))
    .map((t) => `${counts.get(t)} ${TONE_LABELS[t].toLowerCase()}`)
    .join(" · ");
}

/** Fold a subagents.list row into run state. */
export function runFromSubagentRow(r: Record<string, unknown>): MeshRunState | null {
  const runId = str(r.runId);
  if (!runId) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  return {
    runId,
    label: str(r.label) || undefined,
    backend: str(r.coderBackend) || null,
    status: str(r.status) || undefined,
    progress: num(r.progress),
    checkpoint: str(r.currentCheckpoint) || undefined,
    startedAt: num(r.startedAt) ?? num(r.createdAt),
    endedAt: num(r.endedAt),
    sessionKey: str(r.sessionKey) || undefined,
  };
}

/** Fold a verification record (verification.get / .completion event) into run state. */
export function runFromVerification(r: Record<string, unknown>): MeshRunState | null {
  const runId = str(r.runId);
  if (!runId) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  return {
    runId,
    label: str(r.label) || undefined,
    backend: str(r.backend) || null,
    verification: str(r.state) || undefined,
    startedAt: num(r.startedAt),
    endedAt: num(r.terminalAt) ?? undefined,
    sessionKey: str(r.childSessionKey) || undefined,
  };
}

/** Merge store updates: defined fields of `patch` win. */
export function mergeRun(prev: MeshRunState | undefined, patch: MeshRunState): MeshRunState {
  const out: MeshRunState = { ...(prev ?? { runId: patch.runId }) };
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined && v !== null && v !== "") (out as Record<string, unknown>)[k] = v;
  }
  return out;
}
