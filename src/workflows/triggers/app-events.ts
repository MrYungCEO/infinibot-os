/**
 * In-process app-event bus for workflow "app_event" triggers.
 *
 * Producers (kanban writes, inbound channel messages, Gmail hook pushes,
 * agent lifecycle) call `emitWorkflowAppEvent`. It is a no-op when nothing
 * subscribed, so producers pay almost nothing. This module must stay
 * dependency-free so any layer can import it without cycles.
 */

export interface AppEventDescriptor {
  type: string;
  label: string;
  description: string;
  /** Where in the codebase this is emitted (for the docs / UI). */
  source: string;
  /** Example payload — used by the UI's field picker. */
  sample: Record<string, unknown>;
}

/** Only events the codebase actually emits. */
export const APP_EVENT_TYPES: readonly AppEventDescriptor[] = [
  {
    type: "gmail.message.received",
    label: "New Gmail message",
    description:
      "A Gmail push arrived through the Gmail watcher (hooks preset `gmail`). One event per message.",
    source: "src/gateway/server-http.ts (hooks path `gmail`)",
    sample: {
      id: "18c2f…",
      from: "Ada <ada@example.com>",
      subject: "Invoice #42",
      snippet: "Hi, please find…",
      body: "…",
    },
  },
  {
    type: "kanban.task.status_changed",
    label: "Kanban task status changed",
    description: "A kanban task's status was written by the UI, an agent or the verifier.",
    source: "src/tasks/kanban-events.ts (noteKanbanTaskWrite)",
    sample: {
      taskId: "task_123",
      status: "done",
      done: true,
      title: "Ship triggers",
      projectId: "proj_1",
      source: "ui",
    },
  },
  {
    type: "channel.message.received",
    label: "Incoming channel message",
    description:
      "An inbound message on any chat channel (Telegram, Discord, Slack, WhatsApp, …). Secure-mode sessions are excluded.",
    source: "src/auto-reply/reply/dispatch-from-config.ts",
    sample: {
      channel: "telegram",
      from: "123456",
      senderName: "Ada",
      content: "hello",
      conversationId: "123456",
      messageId: "42",
    },
  },
  {
    type: "subagent.run.finished",
    label: "Sub-agent run finished",
    description: "A sub-agent run ended (status `ok`) or failed (status `error`).",
    source: "src/infra/agent-events.ts (lifecycle end/error on subagent sessions)",
    sample: {
      runId: "run_abc",
      sessionKey: "agent:main:subagent:xyz",
      status: "ok",
      error: null,
      label: "coder: fix login",
    },
  },
  {
    type: "kv.lesson.completed",
    label: "KinglyVault lesson completed",
    description:
      "The member finished a KinglyVault lesson (delivered by the KinglyVault relay, action flows.event).",
    source: "extensions/kinglyvault-relay (flows.event)",
    sample: { lessonId: 175, courseId: 2, title: "Webhooks & Triggers" },
  },
  {
    type: "kv.form.submitted",
    label: "KinglyVault form submitted",
    description: "A KinglyVault form was submitted by the member (relay flows.event).",
    source: "extensions/kinglyvault-relay (flows.event)",
    sample: { formId: "contact", fields: { email: "ada@example.com" } },
  },
  {
    type: "kv.file.uploaded",
    label: "File uploaded to KinglyVault",
    description:
      "The member uploaded a file to KinglyVault Workflows; payload carries a short-lived download link.",
    source: "extensions/kinglyvault-relay (flows.event)",
    sample: { fileId: "uuid", name: "leads.csv", size: 1234, mime: "text/csv", url: "https://…" },
  },
] as const;

export const APP_EVENT_TYPE_SET = new Set(APP_EVENT_TYPES.map((e) => e.type));

type Listener = (type: string, payload: Record<string, unknown>) => void;

const listeners = new Set<Listener>();

export function hasWorkflowAppEventListeners(): boolean {
  return listeners.size > 0;
}

export function onWorkflowAppEvent(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Emit an app event. Never throws into the producer. */
export function emitWorkflowAppEvent(type: string, payload: Record<string, unknown>): void {
  if (listeners.size === 0) return;
  for (const l of listeners) {
    try {
      l(type, payload);
    } catch {
      /* listeners must never break producers */
    }
  }
}
