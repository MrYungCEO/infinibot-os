/** Team list logic for the office HUD: groups, counts, search, "who needs me next". Pure, unit-tested. */
import { ATTENTION_PHASES } from "./agent-markers";
import type { OfficeAgentData } from "./agent-binding";
import { formatElapsed } from "./run-phase";

export type TeamGroup = "needs" | "busy" | "done" | "idle";
export type TeamFilter = TeamGroup | "all";

export const GROUP_LABEL: Record<TeamFilter, string> = { all: "Everyone", needs: "Needs you", busy: "Working", done: "Done", idle: "Idle" };
const ORDER: Record<TeamGroup, number> = { needs: 0, busy: 1, done: 2, idle: 3 };

type Row = Pick<OfficeAgentData, "id" | "name" | "phase" | "task" | "tool" | "roomId" | "agentId">;

export function groupOf(a: Pick<Row, "phase">): TeamGroup {
  const p = a.phase?.phase ?? "idle";
  if (ATTENTION_PHASES.has(p)) return "needs";
  if (p === "done") return "done";
  return p === "idle" ? "idle" : "busy";
}

export function teamCounts(list: readonly Row[]): Record<TeamFilter, number> {
  const c: Record<TeamFilter, number> = { all: list.length, needs: 0, busy: 0, done: 0, idle: 0 };
  for (const a of list) c[groupOf(a)]++;
  return c;
}

/** Everyone matching the filter and search words, people who need you first. */
export function filterTeam<T extends Row>(list: readonly T[], filter: TeamFilter, query: string, roomName: (id: string | undefined) => string = () => ""): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return list
    .map((a, i) => ({ a, i, g: groupOf(a) }))
    .filter(({ a, g }) => {
      if (filter !== "all" && g !== filter) return false;
      if (!words.length) return true;
      const hay = `${a.name} ${a.agentId ?? ""} ${a.task ?? ""} ${a.phase?.label ?? ""} ${roomName(a.roomId)}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .sort((x, y) => ORDER[x.g] - ORDER[y.g] || x.i - y.i)
    .map((x) => x.a);
}

/** The next agent waiting on the owner after `current` (wraps); null when nobody is. */
export function nextNeedsYou(list: readonly Row[], current: string | null): string | null {
  const ids = list.filter((a) => groupOf(a) === "needs").map((a) => a.id);
  if (!ids.length) return null;
  return ids[(ids.indexOf(current ?? "") + 1) % ids.length]!;
}

/** What to show under a name: the task, else the tool, never the status twice. */
export function taskLine(a: Row): string {
  const t = (a.task ?? "").trim();
  if (t && t !== a.phase?.label) return t;
  return a.phase?.toolLabel && a.phase.toolLabel !== a.phase.label ? a.phase.toolLabel : "";
}

export function elapsedShort(a: Pick<Row, "phase">): string {
  return groupOf(a) === "idle" ? "" : formatElapsed(a.phase?.elapsedMs).replace(/m \d\ds$/, "m");
}
