/**
 * Clear, real status for an office occupant. Pure (no three.js / DOM), unit-tested.
 *
 * Derived from the same run data the 2D map animates (MeshAgent status, the
 * latest tool call from `agent.tool`, gated check-ins from
 * `subagent.checkpoint`, and the verified-completion review from
 * `verification.*`):
 *
 *   idle      — nothing running (calm, dimmed)
 *   thinking  — running, no tool call for a while
 *   working   — running, recent activity (typing at the desk)
 *   tool      — a tool call in the last few seconds (tool icon above the head)
 *   approval  — waiting for the owner / a gated check-in (amber pulse)
 *   blocked   — blocked / needs input / stalled (red)
 *   failed    — run failed / verdict FAILED (red)
 *   audit     — in the Auditor room while the evidence review runs (purple)
 *   done      — verified / finished (green check, then it reports back)
 */
import type { LiveRun } from "./agent-binding";

export type OfficePhase = "idle" | "thinking" | "working" | "tool" | "approval" | "blocked" | "failed" | "audit" | "done";

export const PHASE_LABEL: Record<OfficePhase, string> = {
  idle: "Idle",
  thinking: "Thinking",
  working: "Working",
  tool: "Running tool",
  approval: "Needs approval",
  blocked: "Blocked",
  failed: "Failed",
  audit: "In audit",
  done: "Done",
};

export const PHASE_CSS: Record<OfficePhase, string> = {
  idle: "#8fa6c4",
  thinking: "#7cc4ff",
  working: "#3ddc84",
  tool: "#e9c46a",
  approval: "#ffb547",
  blocked: "#ff5a5a",
  failed: "#ff4d4d",
  audit: "#b48bff",
  done: "#3ddc84",
};

/** Phases that count as "actually running" — never culled, full brightness. */
export const ACTIVE_PHASES: ReadonlySet<OfficePhase> = new Set(["thinking", "working", "tool", "approval", "blocked", "failed", "audit", "done"]);

/** A tool call newer than this shows as "Running tool" with its icon. */
export const TOOL_HOT_MS = 9_000;
/** Running with no activity for this long reads as Thinking (same as agent-binding THINK_AFTER_MS). */
export const THINK_AFTER_MS = 25_000;

export type ToolFamily = "edit" | "shell" | "web" | "image" | "kanban" | "read" | "agent" | "other";

/** Same families + colours as the 2D map (ActivityMap.toolFamilyColor), plus agent-to-agent tools. */
export function toolFamily(kind: string | undefined): ToolFamily {
  const k = String(kind ?? "").toLowerCase();
  if (/sessions_send|subagent|sessions_spawn|agent_?mail|_coder\b/.test(k)) return "agent";
  if (/write|edit|multiedit|create|update|patch|apply|insert|notebook/.test(k)) return "edit";
  if (/bash|exec|shell|run|command|terminal|\bcmd\b|spawn|script/.test(k)) return "shell";
  if (/web|fetch|http|url|curl|download|\bapi\b|browser|request|search/.test(k)) return "web";
  if (/image|img|render|paint|draw|flux|comfy|sdxl|diffus|\bgen\b|video|visual/.test(k)) return "image";
  if (/kanban|task|board|ticket|issue|note/.test(k)) return "kanban";
  if (/read|list|cat|grep|glob|view|\bls\b|find|memory/.test(k)) return "read";
  return "other";
}

export const TOOL_ICON: Record<ToolFamily, string> = { edit: "✏️", shell: "⌨️", web: "🌐", image: "🎨", kanban: "📋", read: "📖", agent: "📨", other: "⚙️" };
export const TOOL_HEX: Record<ToolFamily, number> = { edit: 0xd4af37, shell: 0xffb547, web: 0x3ec6d8, image: 0xa78bfa, kanban: 0x3ddc84, read: 0x60a5fa, agent: 0xf472b6, other: 0xf0d58a };

export type Verdict = "VERIFIED" | "UNVERIFIED" | "FAILED" | "NEEDS_OWNER" | "ACCEPTED" | "REJECTED" | "BLOCKED" | "DONE";

/** verification state / verdict → office verdict (null while not terminal). */
export function verdictOf(state: string | undefined | null, verdict?: string | null): Verdict | null {
  switch (String(state ?? "").toLowerCase()) {
    case "verified":
      return "VERIFIED";
    case "accepted":
      return "ACCEPTED";
    case "failed":
      return "FAILED";
    case "rejected":
      return "REJECTED";
    case "needs_owner":
      return "NEEDS_OWNER";
    case "blocked":
    case "needs_input":
      return "BLOCKED";
    case "unverified":
    case "stalled":
      return "UNVERIFIED";
    case "running":
    case "reviewing":
    case "continuing":
    case "interrupted":
      return null;
    default: {
      const v = String(verdict ?? "").toUpperCase();
      return v === "VERIFIED" || v === "UNVERIFIED" || v === "FAILED" ? v : null;
    }
  }
}

export const isGoodVerdict = (v: Verdict | null | undefined) => v === "VERIFIED" || v === "ACCEPTED" || v === "DONE";

export const VERDICT_TEXT: Record<Verdict, string> = {
  VERIFIED: "Verified",
  ACCEPTED: "Accepted",
  DONE: "Done",
  UNVERIFIED: "Unverified",
  FAILED: "Failed",
  REJECTED: "Rejected",
  NEEDS_OWNER: "Needs owner",
  BLOCKED: "Blocked",
};

export const VERDICT_CSS: Record<Verdict, string> = {
  VERIFIED: "#3ddc84",
  ACCEPTED: "#3ddc84",
  DONE: "#3ddc84",
  UNVERIFIED: "#ffb547",
  NEEDS_OWNER: "#ff7ad9",
  BLOCKED: "#ffb547",
  FAILED: "#ff4d4d",
  REJECTED: "#ff4d4d",
};

export interface PhaseInput {
  run?: Pick<LiveRun, "status" | "lastActivityAt" | "startedAt" | "progress"> | null;
  tool?: { kind?: string; label: string; at: number } | null;
  /** A gated check-in is waiting for the operator (subagent.checkpoint pending). */
  checkpointPending?: boolean;
  /** Verified-completion review state (verification.list / verification.completion). */
  verification?: { state?: string; verdict?: string | null } | null;
  /** Office journey stage (comms-model): forces audit / done visuals while the run walks. */
  journey?: { stage: string; verdict?: Verdict | null } | null;
  now: number;
}

export interface PhaseInfo {
  phase: OfficePhase;
  label: string;
  /** 0..1 when the run reports progress. */
  progress?: number;
  elapsedMs?: number;
  toolLabel?: string;
  toolFamily?: ToolFamily;
  verdict?: Verdict | null;
}

const RUNNING = new Set(["working", "starting", "finishing", "running", "checkpoint", "active"]);
const APPROVAL = new Set(["waiting", "needs_input", "paused", "queued", "pending", "awaiting_approval", "approval"]);
const BLOCKED = new Set(["blocked", "stalled"]);
const FAILED = new Set(["failed", "error", "timeout"]);
const DONE = new Set(["completed", "done", "ok", "success"]);

export function normalizeProgress(p: unknown): number | undefined {
  const n = Number(p);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.min(1, n > 1 ? n / 100 : n);
}

/** The one place the office decides what an occupant is doing. */
export function derivePhase(input: PhaseInput): PhaseInfo {
  const { run, tool, now } = input;
  const progress = normalizeProgress(run?.progress);
  const started = Number(run?.startedAt ?? 0);
  const elapsedMs = started > 0 && now > started ? now - started : undefined;
  const base = { progress, elapsedMs };
  const j = input.journey;
  if (j) {
    if (j.stage === "to-audit" || j.stage === "audit") return { ...base, phase: "audit", label: j.stage === "to-audit" ? "Heading to audit" : "In audit", verdict: null };
    if (["verdict", "to-spawner", "report", "to-desk", "resting", "leave"].includes(j.stage)) {
      const v = j.verdict ?? null;
      const good = isGoodVerdict(v);
      const label = j.stage === "to-spawner" ? "Reporting back" : j.stage === "report" ? "Handing off report" : j.stage === "leave" ? "Leaving" : v ? VERDICT_TEXT[v] : "Done";
      return { ...base, phase: good || !v ? "done" : v === "FAILED" || v === "REJECTED" ? "failed" : "blocked", label, verdict: v, progress: good ? 1 : progress };
    }
  }
  const vs = String(input.verification?.state ?? "").toLowerCase();
  if (vs === "reviewing") return { ...base, phase: "audit", label: "In audit", verdict: null };
  if (input.checkpointPending) return { ...base, phase: "approval", label: "Needs approval" };
  if (!run) return { phase: "idle", label: PHASE_LABEL.idle };
  const s = String(run.status ?? "").toLowerCase();
  if (FAILED.has(s)) return { ...base, phase: "failed", label: PHASE_LABEL.failed };
  if (BLOCKED.has(s)) return { ...base, phase: "blocked", label: PHASE_LABEL.blocked };
  if (APPROVAL.has(s)) return { ...base, phase: "approval", label: s === "queued" || s === "pending" ? "Queued" : PHASE_LABEL.approval };
  if (DONE.has(s)) return { ...base, phase: "done", label: PHASE_LABEL.done, progress: 1 };
  if (RUNNING.has(s)) {
    if (tool && now - tool.at <= TOOL_HOT_MS) {
      const fam = toolFamily(tool.kind || tool.label);
      return { ...base, phase: "tool", label: tool.label || PHASE_LABEL.tool, toolLabel: tool.label, toolFamily: fam };
    }
    const last = Math.max(tool?.at ?? 0, Number(run.lastActivityAt ?? 0));
    if (last && now - last > THINK_AFTER_MS) return { ...base, phase: "thinking", label: PHASE_LABEL.thinking };
    return { ...base, phase: "working", label: PHASE_LABEL.working, toolLabel: tool?.label, toolFamily: tool ? toolFamily(tool.kind || tool.label) : undefined };
  }
  return { phase: "idle", label: PHASE_LABEL.idle };
}

/** "4m 05s" / "1h 02m" / "38s". */
export function formatElapsed(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms) || ms < 0) return "";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}
