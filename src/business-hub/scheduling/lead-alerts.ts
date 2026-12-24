/**
 * Lead tiers (A/B/C) + the lead / booking alert text and the kanban
 * follow-up. Pure formatting lives here so the engine stays readable and the
 * messages are unit-testable.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ownerDmChatId } from "../../infra/alert-channels.js";
import type { EventType, LeadGrade, LeadTier, Question, SchedulerSettings } from "./types.js";

/** hot → A · warm → B · cold / disqualified / ungraded → C. */
export function leadTier(grade: LeadGrade | null | undefined): LeadTier {
  return grade === "hot" ? "A" : grade === "warm" ? "B" : "C";
}

export const tierTag = (t: LeadTier) => `tier-${t}`;

const TIER_BADGE: Record<LeadTier, string> = { A: "🅰️ A-lead", B: "🅱️ B-lead", C: "©️ C-lead" };

/** Tags with exactly one tier-X tag (replacing any older one). */
export function withTierTag(tags: string[], tier: LeadTier): string[] {
  return [...tags.filter((t) => !/^tier-[ABC]$/.test(t)), tierTag(tier)];
}

export type LeadAlert = {
  kind: "lead" | "booking" | "request" | "cancelled" | "rescheduled";
  tier: LeadTier | null;
  et: Pick<EventType, "name" | "questions">;
  name: string;
  email: string;
  phone?: string | null;
  answers?: Record<string, string>;
  /** Pre-formatted time line ("Thu, Dec 11, 3:00 PM EST"). */
  when?: string | null;
  joinUrl?: string | null;
  source?: string | null;
  outcome?: string | null;
  extra?: string | null;
};

const HEAD: Record<LeadAlert["kind"], string> = {
  lead: "New lead",
  booking: "📅 Booked",
  request: "📥 Booking request (needs your OK)",
  cancelled: "❌ Cancelled",
  rescheduled: "🔁 Rescheduled",
};

function answerLines(questions: Question[], answers: Record<string, string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const q of questions) {
    const v = answers[q.id];
    seen.add(q.id);
    if (v == null || String(v).trim() === "") continue;
    out.push(`• ${q.label.replace(/\s+/g, " ").slice(0, 60)}: ${String(v).slice(0, 300)}`);
  }
  for (const [k, v] of Object.entries(answers)) {
    if (seen.has(k) || v == null || String(v).trim() === "") continue;
    out.push(`• ${k}: ${String(v).slice(0, 300)}`);
  }
  return out;
}

/** Plain-text Telegram message (no parse mode, so nothing needs escaping). */
export function formatLeadAlert(a: LeadAlert): string {
  const head = [a.tier ? TIER_BADGE[a.tier] : null, HEAD[a.kind], a.et.name]
    .filter(Boolean)
    .join(" · ");
  const lines = [head, `${a.name} <${a.email}>${a.phone ? ` · ${a.phone}` : ""}`];
  if (a.when) lines.push(`🕒 ${a.when}`);
  if (a.joinUrl) lines.push(a.joinUrl);
  const ans = answerLines(a.et.questions ?? [], a.answers ?? {});
  if (ans.length) lines.push("", ...ans);
  const meta = [
    a.outcome ? `Outcome: ${a.outcome}` : null,
    a.source ? `Source: ${a.source}` : null,
  ].filter(Boolean);
  if (meta.length) lines.push("", ...(meta as string[]));
  if (a.extra) lines.push(a.extra);
  return lines.join("\n").slice(0, 3900);
}

/**
 * Kanban follow-up card on the configured project for the configured tiers.
 * Best effort: returns the task id, or null (never throws — a lead is never
 * lost over a kanban problem).
 */
export async function createLeadFollowUp(
  settings: Pick<SchedulerSettings, "followUp">,
  input: { tier: LeadTier; title: string; description: string; dueInDays?: number },
): Promise<string | null> {
  const f = settings.followUp;
  if (!f?.projectId || !f.tiers.includes(input.tier)) return null;
  try {
    const [{ upsertTask }, events] = await Promise.all([
      import("../../databases/kanban-store-ops.js"),
      import("../../tasks/kanban-events.js").catch(() => null),
    ]);
    const due = new Date(
      Date.now() + (input.dueInDays ?? (input.tier === "A" ? 1 : 2)) * 86_400_000,
    )
      .toISOString()
      .slice(0, 10);
    const t = upsertTask({
      title: input.title.slice(0, 200),
      description: input.description.slice(0, 4000),
      status: "todo",
      priority: input.tier === "A" ? "high" : "medium",
      projectId: f.projectId,
      dueDate: due,
    } as never) as { id?: string; title?: string };
    try {
      events?.broadcastKanbanChanged?.({
        entity: "task",
        op: "create",
        id: t?.id,
        projectId: f.projectId,
        title: t?.title ?? input.title,
      } as never);
    } catch {}
    return t?.id ?? null;
  } catch {
    return null;
  }
}

/** Telegram message straight to the owner's DM (not an alert channel). */
export async function sendOwnerDm(text: string, f: typeof fetch = fetch): Promise<boolean> {
  try {
    const dir = process.env.INFINIBOT_STATE_DIR?.trim() || join(homedir(), ".infinibot");
    const c = JSON.parse(readFileSync(join(dir, "infinibot.json"), "utf8")) as {
      channels?: {
        telegram?: { botToken?: string; defaultChatId?: string | number; allowFrom?: unknown[] };
      };
    };
    const t = c.channels?.telegram;
    const chatId = ownerDmChatId(t);
    if (!t?.botToken || !chatId) return false;
    const r = await f(`https://api.telegram.org/bot${t.botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    return !!r?.ok;
  } catch {
    return false;
  }
}
