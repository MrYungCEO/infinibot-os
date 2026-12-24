/**
 * Recognise the hidden subagent-completion announce turn.
 *
 * The gateway prefixes the announce prompt it sends to the model with
 *   <!--infinibot:subagent-announce {"v":1,…}-->
 * (src/agents/subagent-announce-marker.ts). The chat must never render that
 * user turn as a bubble; its payload becomes a completion-queue item.
 * A queued-collect turn can bundle several announces, so all markers count.
 */

import { extractText } from "./message-extract";

export const SUBAGENT_ANNOUNCE_MARKER = "infinibot:subagent-announce";

export type AnnounceStatus = "verified" | "unverified" | "failed" | "timed out";

export type AnnouncePayload = {
  runId?: string;
  title: string;
  status: AnnounceStatus;
  findings?: string;
  runtime?: string;
  endedAt?: number;
};

const MARKER_RE = /<!--infinibot:subagent-announce (\{[\s\S]*?\})-->/g;
const STATUSES: AnnounceStatus[] = ["verified", "unverified", "failed", "timed out"];

function messageText(message: unknown): string {
  if (typeof message === "string") return message;
  const m = message as { content?: unknown; text?: unknown } | null;
  if (typeof m?.content === "string") return m.content;
  if (typeof m?.text === "string") return m.text;
  return extractText(message) ?? "";
}

function messageRole(message: unknown): string {
  const r = (message as { role?: unknown } | null)?.role;
  return typeof r === "string" ? r.toLowerCase() : "";
}

/** True for the hidden announce turn (a user-role message carrying the marker). */
export function isSubagentAnnounceMessage(message: unknown): boolean {
  if (!message || typeof message !== "object") return false;
  const role = messageRole(message);
  if (role && role !== "user") return false;
  return messageText(message).includes(`<!--${SUBAGENT_ANNOUNCE_MARKER} `);
}

/** Every valid payload in a message (one per finished run). */
export function parseSubagentAnnounces(message: unknown): AnnouncePayload[] {
  const text = messageText(message);
  if (!text.includes(SUBAGENT_ANNOUNCE_MARKER)) return [];
  const out: AnnouncePayload[] = [];
  for (const m of text.matchAll(MARKER_RE)) {
    try {
      const raw = JSON.parse(m[1]) as Record<string, unknown>;
      const title = typeof raw.title === "string" ? raw.title.trim() : "";
      const status = STATUSES.includes(raw.status as AnnounceStatus) ? (raw.status as AnnounceStatus) : "unverified";
      if (!title) continue;
      out.push({
        runId: typeof raw.runId === "string" && raw.runId ? raw.runId : undefined,
        title,
        status,
        findings: typeof raw.findings === "string" && raw.findings.trim() ? raw.findings.trim() : undefined,
        runtime: typeof raw.runtime === "string" && raw.runtime.trim() ? raw.runtime.trim() : undefined,
        endedAt: typeof raw.endedAt === "number" ? raw.endedAt : undefined,
      });
    } catch {
      /* malformed marker: still hidden, just no queue item */
    }
  }
  return out;
}
