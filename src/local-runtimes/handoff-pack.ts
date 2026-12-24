import { computeContextBudget, estimateTokens, type ThinkLevel } from "./context-budget.js";

/**
 * Context split for local parent → local child agents.
 *
 * A child on a 100k-token Qwen slot can't take the parent's whole transcript
 * (and shouldn't: it bleeds irrelevant context and costs minutes of prefill).
 * The parent builds a bounded HANDOFF PACK per child — goal, acceptance
 * criteria, constraints, exact files, only the relevant memory / history
 * excerpts, the allowed tools and a token budget — sized to the child's
 * context. The child answers with a capped RESULT block the parent merges.
 */

export type HandoffExcerpt = { source: string; text: string; relevance?: number };

export type HandoffInput = {
  goal: string;
  acceptance?: string[];
  constraints?: string[];
  files?: string[];
  memory?: HandoffExcerpt[];
  /** Parent history excerpts, oldest → newest. */
  history?: Array<{ role: string; text: string }>;
  allowedTools?: string[];
  child: {
    contextWindow: number;
    maxTokens: number;
    thinkLevel?: ThinkLevel | string;
    /** System prompt + tool schemas the child pays before any message. */
    overheadTokens?: number;
  };
  depth: number;
  maxDepth: number;
  /** Fraction of the child's usable prompt the pack may use. Default 0.3. */
  packShare?: number;
  /** Max tokens the child's RESULT may use. Default 1200. */
  resultTokens?: number;
};

export type HandoffPack = {
  text: string;
  tokens: number;
  /** Max tokens the pack was allowed. */
  capTokens: number;
  /** Room left for the child's own work (tool outputs, reasoning) after overhead + pack. */
  workTokens: number;
  dropped: { memory: number; history: number; truncated: number };
  allowedTools: string[];
  resultTokens: number;
  canSpawnChildren: boolean;
};

const PER_EXCERPT_MAX = 1500;

function clip(text: string, maxTokens: number): { text: string; clipped: boolean } {
  const t = text.trim();
  if (estimateTokens(t) <= maxTokens) return { text: t, clipped: false };
  const chars = Math.max(0, Math.floor(maxTokens * 3.6) - 12);
  return { text: `${t.slice(0, chars)} …[cut]`, clipped: true };
}

export const RESULT_CONTRACT = [
  "When you are done, end your reply with exactly one RESULT block:",
  "<<<RESULT",
  '{"status":"done|blocked|failed","summary":"1-3 sentences","changed_files":["path"],"evidence":["command + outcome, or file:line"],"open_issues":["…"]}',
  "RESULT>>>",
].join("\n");

export function buildHandoffPack(input: HandoffInput): HandoffPack {
  const budget = computeContextBudget({
    contextWindow: input.child.contextWindow,
    maxTokens: input.child.maxTokens,
    thinkLevel: input.child.thinkLevel,
  });
  const overhead = Math.max(0, input.child.overheadTokens ?? 0);
  const free = Math.max(0, budget.usablePrompt - overhead);
  const capTokens = Math.max(400, Math.floor(free * (input.packShare ?? 0.3)));
  const resultTokens = input.resultTokens ?? 1200;
  const canSpawnChildren = input.depth + 1 < input.maxDepth;
  const allowedTools = [...new Set(input.allowedTools ?? [])].filter(
    (t) => canSpawnChildren || t !== "local_delegate",
  );
  const dropped = { memory: 0, history: 0, truncated: 0 };

  // Fixed sections — always included (goal is clipped only if absurdly long).
  const head: string[] = [];
  const goal = clip(input.goal, Math.floor(capTokens * 0.25));
  if (goal.clipped) dropped.truncated += 1;
  head.push(
    "# HANDOFF PACK",
    `Depth ${input.depth + 1}/${input.maxDepth}. You are a sub-agent; do only this task.`,
    "",
    "## Goal",
    goal.text,
  );
  if (input.acceptance?.length)
    head.push("", "## Acceptance criteria", ...input.acceptance.map((a) => `- ${a.trim()}`));
  if (input.constraints?.length)
    head.push("", "## Constraints", ...input.constraints.map((c) => `- ${c.trim()}`));
  if (input.files?.length)
    head.push("", "## Files / paths (exact)", ...input.files.map((f) => `- ${f.trim()}`));
  head.push(
    "",
    "## Tools you may use",
    allowedTools.length ? allowedTools.join(", ") : "(none — answer from the pack)",
    "",
    "## Budget",
    `Keep your work within ~${Math.max(0, free - capTokens)} tokens of context; your RESULT within ${resultTokens} tokens.`,
    canSpawnChildren
      ? "You may delegate one level further with local_delegate."
      : "Do not delegate further.",
  );
  const tail = ["", "## Result format", RESULT_CONTRACT];
  let used = estimateTokens(head.join("\n")) + estimateTokens(tail.join("\n"));

  const sections: string[] = [];
  // Memory: most relevant first; each excerpt clipped.
  const memory = [...(input.memory ?? [])].sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0));
  const memLines: string[] = [];
  for (const m of memory) {
    const c = clip(m.text, PER_EXCERPT_MAX);
    const line = `- [${m.source}] ${c.text}`;
    const t = estimateTokens(line);
    if (used + t > capTokens * 0.7) {
      dropped.memory += 1;
      continue;
    }
    if (c.clipped) dropped.truncated += 1;
    memLines.push(line);
    used += t;
  }
  if (memLines.length) sections.push("", "## Relevant memory", ...memLines);

  // History: newest first until the cap, then restored to chronological order.
  const hist = [...(input.history ?? [])].reverse();
  const histLines: string[] = [];
  for (const h of hist) {
    const c = clip(h.text, PER_EXCERPT_MAX);
    const line = `- ${h.role}: ${c.text}`;
    const t = estimateTokens(line);
    if (used + t > capTokens) {
      dropped.history += 1;
      continue;
    }
    if (c.clipped) dropped.truncated += 1;
    histLines.unshift(line);
    used += t;
  }
  if (histLines.length) sections.push("", "## Relevant history (excerpts)", ...histLines);

  const text = [...head, ...sections, ...tail].join("\n");
  const tokens = estimateTokens(text);
  return {
    text,
    tokens,
    capTokens,
    workTokens: Math.max(0, free - tokens),
    dropped,
    allowedTools,
    resultTokens,
    canSpawnChildren,
  };
}

export type ChildResult = {
  status: "done" | "blocked" | "failed";
  summary: string;
  changed_files: string[];
  evidence: string[];
  open_issues: string[];
  /** true when the child gave no parsable RESULT block (synthesised from text). */
  synthesized?: boolean;
};

function strList(v: unknown, max: number, maxLen: number): string[] {
  return Array.isArray(v)
    ? v
        .filter((x) => typeof x === "string" && x.trim())
        .slice(0, max)
        .map((x) => (x as string).trim().slice(0, maxLen))
    : [];
}

/** Parse (and cap) the child's RESULT block; synthesise one from the text if missing. */
export function parseChildResult(text: string, capTokens = 1200): ChildResult {
  const m = /<<<RESULT\s*([\s\S]*?)\s*RESULT>>>/m.exec(text ?? "");
  let parsed: Record<string, unknown> | null = null;
  if (m) {
    try {
      parsed = JSON.parse(m[1]!) as Record<string, unknown>;
    } catch {
      const brace = /\{[\s\S]*\}/.exec(m[1]!);
      try {
        parsed = brace ? (JSON.parse(brace[0]) as Record<string, unknown>) : null;
      } catch {
        parsed = null;
      }
    }
  }
  const summaryCap = Math.max(200, Math.floor(capTokens * 3.6 * 0.4));
  if (!parsed) {
    const plain = (text ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
    return {
      status: plain ? "done" : "failed",
      summary: plain ? plain.slice(-summaryCap) : "child produced no output",
      changed_files: [],
      evidence: [],
      open_issues: ["child returned no RESULT block"],
      synthesized: true,
    };
  }
  const status = parsed.status === "blocked" || parsed.status === "failed" ? parsed.status : "done";
  return {
    status,
    summary: String(parsed.summary ?? "")
      .trim()
      .slice(0, summaryCap),
    changed_files: strList(parsed.changed_files ?? parsed.files_changed, 40, 300),
    evidence: strList(parsed.evidence, 12, 400),
    open_issues: strList(parsed.open_issues, 12, 400),
  };
}

/** Merge child RESULTs into one block for the parent's context, within `capTokens`. */
export function formatChildResults(
  results: Array<{ label: string; result: ChildResult; sessionKey?: string; ms?: number }>,
  capTokens = 3000,
): string {
  const per = Math.max(150, Math.floor(capTokens / Math.max(1, results.length)));
  const blocks = results.map(({ label, result, sessionKey, ms }) => {
    const lines = [
      `### ${label} — ${result.status}${ms ? ` (${Math.round(ms / 1000)}s)` : ""}${sessionKey ? ` [${sessionKey}]` : ""}`,
      result.summary,
      result.changed_files.length ? `changed: ${result.changed_files.join(", ")}` : "",
      result.evidence.length ? `evidence: ${result.evidence.join(" | ")}` : "",
      result.open_issues.length ? `open: ${result.open_issues.join(" | ")}` : "",
    ].filter(Boolean);
    return clip(lines.join("\n"), per).text;
  });
  return ["## Sub-agent results", ...blocks].join("\n\n");
}
