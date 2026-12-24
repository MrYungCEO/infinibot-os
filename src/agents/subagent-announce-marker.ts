/**
 * Hidden marker on the subagent-completion announce turn.
 *
 * The announce prompt ("A background task … Summarize this naturally …") goes
 * to the requester's model as a user turn so it can write a short reply. The
 * chat UI must not render that prompt as a bubble; it recognises the turn by
 * this marker (never by scraping the prose) and turns the compact payload into
 * a non-blocking completion-queue item.
 *
 * Format — one HTML comment line, first line of the turn:
 *   <!--infinibot:subagent-announce {"v":1,"runId":…,"title":…,"status":…}-->
 * JSON `<` and `>` are \u-escaped so the comment can never be closed early.
 * Keep in sync with ui/src/ui/chat/subagent-announce-marker.ts.
 */

export const SUBAGENT_ANNOUNCE_MARKER = "infinibot:subagent-announce";

export type SubagentAnnounceStatus = "verified" | "unverified" | "failed" | "timed out";

export type SubagentAnnouncePayload = {
  v: 1;
  runId?: string;
  /** Human label only (no session keys, no run ids). */
  title: string;
  status: SubagentAnnounceStatus;
  /** One short line of real output; omitted when there is none. */
  findings?: string;
  /** e.g. "4m 12s". */
  runtime?: string;
  /** Epoch ms the run ended (or the announce was built). */
  endedAt?: number;
};

export function announceStatusFor(params: {
  outcome: "ok" | "error" | "timeout" | "unknown";
  verificationState?: string | null;
}): SubagentAnnounceStatus {
  if (params.outcome === "timeout") return "timed out";
  if (params.outcome === "error") return "failed";
  const v = (params.verificationState ?? "").toLowerCase();
  if (v === "verified" || v === "accepted") return "verified";
  if (v === "failed" || v === "rejected") return "failed";
  return "unverified";
}

/** First meaningful line of a run's reply, plain text, ≤ max chars. */
export function announceFindingsLine(
  reply: string | undefined | null,
  max = 160,
): string | undefined {
  if (!reply) return undefined;
  for (const raw of reply.replace(/```[\s\S]*?```/g, "\n").split(/\r?\n/)) {
    const line = raw
      .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/, "")
      .replace(/[*_`~]+/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/<<<RESULT|RESULT>>>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!line || line === "(no output)" || /^[-=_*]{3,}$/.test(line) || line === "NO_REPLY")
      continue;
    return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
  }
  return undefined;
}

export function buildSubagentAnnounceMarker(payload: Omit<SubagentAnnouncePayload, "v">): string {
  const body: SubagentAnnouncePayload = { v: 1, ...payload };
  if (!body.findings) delete body.findings;
  if (!body.runtime) delete body.runtime;
  const json = JSON.stringify(body).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  return `<!--${SUBAGENT_ANNOUNCE_MARKER} ${json}-->`;
}
