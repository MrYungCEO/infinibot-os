/**
 * Live status of a chat nav row (sessions list, contacts list, group rows) —
 * derived ONLY from real gateway state, never from timers:
 *
 *   waiting  approvals / ask_user / sign-in pending        → pulsing gold badge
 *   typing   the running turn's newest activity is text    → three-dot bubble
 *   working  tools / sub-agents running, or thinking       → ring + "Running 2 tools…"
 *   error    the last turn ended in an error               → red dot
 *   idle     nothing in flight (unread is shown separately)
 *
 * Pure (web control UI + mobile mirror in mobile/src/chat/nav-status.js).
 */

export type NavTurnTool = { name: string; endedAt?: number };
export type NavTurn = {
  text?: string;
  textAt?: number;
  startedAt?: number;
  tools?: NavTurnTool[];
  /** Placeholder from chat.turn.snapshot (running, nothing seen yet). */
  pending?: boolean;
};

export type NavStatusKind = "idle" | "typing" | "working" | "waiting" | "error";

export type NavMemberActivity = { agentId: string; name: string; kind: "typing" | "working" };

export type NavStatus = {
  kind: NavStatusKind;
  /** Short label for the row ("typing…", "Running 2 tools…", "Waiting on you"). */
  label: string;
  toolsRunning: number;
  unread: number;
  /** Group chats: which members are active right now, typing first. */
  members: NavMemberActivity[];
};

/** Tools that start a background run (sub-agents). Kept in sync with group-chat/activity.ts. */
const SUBAGENT_TOOLS = new Set([
  "claude_coder",
  "codex_coder",
  "grok_coder",
  "opencode_coder",
  "gemini_coder",
  "sessions_spawn",
  "queue_run",
  "goal_run",
]);

export function openTools(turn: NavTurn | null | undefined): NavTurnTool[] {
  return (turn?.tools ?? []).filter((t) => !t.endedAt);
}

/** typing / working for one running turn (null = no turn). */
export function turnActivity(
  turn: NavTurn | null | undefined,
): { kind: "typing" | "working"; label: string; toolsRunning: number } | null {
  if (!turn) return null;
  const open = openTools(turn);
  if (open.length) {
    const subagents = open.filter((t) => SUBAGENT_TOOLS.has(t.name)).length;
    const label =
      subagents === open.length
        ? subagents === 1
          ? "Sub-agent running…"
          : `${subagents} sub-agents running…`
        : open.length === 1
          ? "Running a tool…"
          : `Running ${open.length} tools…`;
    return { kind: "working", label, toolsRunning: open.length };
  }
  const lastToolAt = Math.max(0, ...(turn.tools ?? []).map((t) => t.endedAt ?? 0));
  if (!turn.pending && turn.text && (turn.textAt ?? 0) >= lastToolAt)
    return { kind: "typing", label: "typing…", toolsRunning: 0 };
  return {
    kind: "working",
    label: turn.pending && !turn.text ? "Working…" : "Thinking…",
    toolsRunning: 0,
  };
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]}, ${names[1]} +${names.length - 2}`;
}

/** "CMO and Ledger are typing…", "Ledger is working…", "CMO is typing, Ledger is working…". */
export function groupActivityLabel(members: NavMemberActivity[]): string {
  const typing = members.filter((m) => m.kind === "typing").map((m) => m.name);
  const working = members.filter((m) => m.kind === "working").map((m) => m.name);
  const part = (names: string[], verb: string) =>
    names.length ? `${joinNames(names)} ${names.length === 1 ? "is" : "are"} ${verb}` : "";
  const t = part(typing, "typing");
  const w = part(working, "working");
  if (t && w && typing.length + working.length <= 3) return `${t}, ${w}…`;
  if (t) return `${t}…`;
  return w ? `${w}…` : "";
}

export type NavStatusInput = {
  turn?: NavTurn | null;
  /** Pending approvals + ask_user + secret requests for this chat. */
  waiting?: number;
  /** The last turn ended in an error and nothing has run since. */
  error?: boolean;
  unread?: number;
  /** Group chats: each active member's own running turn. */
  members?: Array<{ agentId: string; name: string; turn: NavTurn | null | undefined }>;
};

export function deriveNavStatus(input: NavStatusInput): NavStatus {
  const unread = Math.max(0, input.unread ?? 0);
  const members: NavMemberActivity[] = [];
  for (const m of input.members ?? []) {
    const a = turnActivity(m.turn);
    if (a) members.push({ agentId: m.agentId, name: m.name, kind: a.kind });
  }
  members.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "typing" ? -1 : 1));
  const base = { unread, members };
  if ((input.waiting ?? 0) > 0)
    return { ...base, kind: "waiting", label: "Waiting on you", toolsRunning: 0 };
  const own = turnActivity(input.turn);
  if (members.length) {
    const kind = members.some((m) => m.kind === "typing") ? "typing" : "working";
    return {
      ...base,
      kind,
      label: groupActivityLabel(members),
      toolsRunning: own?.toolsRunning ?? 0,
    };
  }
  if (own) return { ...base, ...own };
  if (input.error) return { ...base, kind: "error", label: "Last turn failed", toolsRunning: 0 };
  return { ...base, kind: "idle", label: "", toolsRunning: 0 };
}

/** Group id shared by a group's key (`groupchat-<id>`) and its members' keys (`gcmember-<id>`). */
export function groupIdOf(key: string | null | undefined): string | null {
  const m = /^agent:[^:]+:(?:groupchat-|gcmember-)(.+)$/.exec((key ?? "").trim().toLowerCase());
  return m ? m[1]! : null;
}

/** Agent id of a session key. */
export function agentOfKey(key: string | null | undefined): string | null {
  const m = /^agent:([^:]+):/.exec(key ?? "");
  return m ? m[1]! : null;
}
