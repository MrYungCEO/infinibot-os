/**
 * chat-parity — pure helpers that bring the mobile chat to the web chat's
 * feature set (ui/src/ui/views/webchat.ts). Unit-tested in
 * src/__tests__/chat-parity.test.js.
 *
 *   attachments   several images / videos / documents per message, shaped
 *                 exactly like the web's chat.send attachments
 *                 (ui/src/ui/controllers/chat.ts, chat/attachments.ts)
 *   slash hints   the composer's "/" list (route commands + gateway commands)
 *   regenerate    re-send the last user message (webchat.ts regenerate)
 *   edit          the user text to put back in the composer
 *   thinking      "Thinking… 12s" label for a running reply
 */

export const CHAT_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
export const INLINE_IMAGE_MAX_BYTES = 5_000_000;
export const MAX_ATTACHMENTS = 8;

const MIME_BY_EXT = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
};

/** Same accept list as the web composer's file input. */
export const CHAT_ATTACHMENT_ACCEPT = 'image/*,video/*,application/pdf,.docx,.xlsx,.pptx,.txt,.md,.csv';

export function mimeFor(fileName, mimeType) {
  if (mimeType && mimeType !== 'application/octet-stream') return String(mimeType).toLowerCase();
  const ext = String(fileName || '').split('.').pop()?.toLowerCase() || '';
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

export function attachmentKind(mimeType) {
  const m = String(mimeType || '');
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  return 'document';
}

export function isSupportedMime(mimeType) {
  const m = String(mimeType || '');
  return m.startsWith('image/') || m.startsWith('video/') || m === 'application/pdf'
    || Object.values(MIME_BY_EXT).includes(m);
}

export function safeFileName(name) {
  return (String(name || 'attachment').split(/[\\/]/).pop() || 'attachment')
    .replace(/[^\w.\- ]+/g, '_').trim().slice(0, 120) || 'attachment';
}

/** Bytes represented by a base64 string (no data: prefix). */
export function base64Bytes(b64) {
  const s = String(b64 || '');
  if (!s) return 0;
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  return Math.floor((s.length * 3) / 4) - pad;
}

/**
 * Accept old callers (one `{ uri, base64, mimeType }` image) and new ones
 * (an array). Returns a clean array of picked files.
 */
export function normalizeAttachments(input) {
  const list = Array.isArray(input) ? input : input ? [input] : [];
  return list
    .filter((a) => a && typeof a === 'object' && (a.base64 || a.content))
    .map((a) => {
      const base64 = a.base64 || a.content;
      const fileName = a.fileName ? safeFileName(a.fileName) : undefined;
      const mimeType = mimeFor(fileName, a.mimeType);
      return {
        uri: a.uri || null,
        base64,
        mimeType,
        kind: attachmentKind(mimeType),
        ...(fileName ? { fileName } : {}),
        size: a.size || base64Bytes(base64),
      };
    })
    .slice(0, MAX_ATTACHMENTS);
}

/** A reason a picked file can't be sent, or null. */
export function attachmentProblem(att) {
  if (!att) return 'Nothing to attach.';
  if (!isSupportedMime(att.mimeType)) {
    return `Unsupported file type: ${att.fileName || att.mimeType}. Use PDF, DOCX, XLSX, PPTX, TXT/MD, CSV, image, or video.`;
  }
  if (!att.size) return `${att.fileName || 'The file'} is empty.`;
  if (att.size > CHAT_ATTACHMENT_MAX_BYTES) {
    return `${att.fileName || 'The file'} is larger than the 25 MB chat limit. Upload it on Files, then ask the agent about it.`;
  }
  return null;
}

/** Documents (and anything too big to inline) go through files.upload first. */
export function needsUpload(att) {
  if (att.kind === 'image') return att.size > INLINE_IMAGE_MAX_BYTES;
  return att.kind === 'document';
}

/** files.upload path, same layout as the web: chat-uploads/<day>/<id8>-<name>. */
export function uploadPath(att, id, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  const ext = attachmentKind(att.mimeType) === 'image' ? 'jpg' : 'bin';
  const name = att.fileName || `attachment.${ext}`;
  return `chat-uploads/${day}/${String(id).replace(/-/g, '').slice(0, 8)}-${safeFileName(name)}`;
}

/**
 * The chat.send `attachments` entry for one file. `uploaded` is the
 * files.upload / files.secure.upload result when the file was uploaded first.
 */
export function apiAttachment(att, uploaded = null) {
  const ocrId = uploaded?.ocr?.id || uploaded?.entry?.id || undefined;
  const filePath = uploaded?.path || undefined;
  const inline = att.kind === 'image' ? att.size <= INLINE_IMAGE_MAX_BYTES : !ocrId;
  return {
    type: att.kind,
    mimeType: att.mimeType,
    ...(inline ? { content: att.base64 } : {}),
    ...(att.fileName ? { fileName: att.fileName } : {}),
    ...(ocrId ? { ocrId } : {}),
    ...(filePath ? { filePath } : {}),
  };
}

/** Default prompt when only files were sent (the web sends no text; agents need a nudge). */
export function defaultPromptFor(atts) {
  if (!atts.length) return '';
  if (atts.every((a) => a.kind === 'image')) return atts.length > 1 ? 'What is in these images?' : 'What is in this image?';
  return atts.length > 1 ? 'Please look at these files.' : 'Please look at this file.';
}

/** Optimistic transcript blocks for what the user just sent. */
export function optimisticContent(message, atts) {
  const content = [{ type: 'text', text: message }];
  for (const a of atts) {
    if (a.kind === 'image') {
      content.push({ type: 'image', source: { type: 'base64', media_type: a.mimeType, data: a.base64 } });
    } else {
      content.push({ type: 'file', fileName: a.fileName || 'file', mimeType: a.mimeType });
    }
  }
  return content;
}

// ── slash commands ───────────────────────────────────────────────────────

/** Route commands (mobile runs these itself) — same list as the web's ROUTE_COMMAND_HINTS. */
export const ROUTE_COMMAND_HINTS = [
  { command: '/cli claude', description: 'Chat with Claude Code in a folder' },
  { command: '/cli codex', description: 'Chat with Codex in a folder' },
  { command: '/cli opencode', description: 'Chat with OpenCode in a folder' },
  { command: '/cli gemini', description: 'Chat with Gemini CLI in a folder' },
  { command: '/cli grok', description: 'Chat with Grok Build in a folder' },
  { command: '/agent', description: 'Back to the InfiniBot agent' },
];

/** Gateway commands (handled inside chat.send) — the web's slash popup list. */
export const GATEWAY_COMMAND_HINTS = [
  { command: '/help', description: 'Show available commands' },
  { command: '/status', description: 'Show current status' },
  { command: '/new', description: 'Start a new session' },
  { command: '/reset', description: 'Reset current session' },
  { command: '/compact', description: 'Compact session context' },
  { command: '/think', description: 'Toggle extended thinking' },
  { command: '/reasoning', description: 'Set reasoning level' },
  { command: '/verbose', description: 'Toggle verbose mode' },
  { command: '/model', description: 'Set model for session' },
  { command: '/models', description: 'List or switch models' },
  { command: '/subagents', description: 'List/stop subagent runs' },
  { command: '/approve', description: 'Approve exec requests' },
  { command: '/skill', description: 'Run a skill by name' },
  { command: '/context', description: 'Explain how context is built' },
  { command: '/whoami', description: 'Show your sender id' },
];

/** Hints for the composer text, or [] once it is not a bare "/command" prefix. */
export function slashHints(text, { cli = true, limit = 8 } = {}) {
  const s = String(text || '');
  if (!s.startsWith('/') || /\n/.test(s)) return [];
  const q = s.toLowerCase();
  const all = [...(cli ? ROUTE_COMMAND_HINTS : ROUTE_COMMAND_HINTS.filter((h) => h.command === '/agent')), ...GATEWAY_COMMAND_HINTS];
  // Prefix match while typing; a loose "contains" match only for the first word.
  const loose = !q.includes(' ') && q.length > 2;
  return all.filter((h) => h.command.startsWith(q) || (loose && h.command.includes(q.slice(1)))).slice(0, limit);
}

// ── regenerate / edit ────────────────────────────────────────────────────

/** The last user turn that a regenerate would re-send, or null. */
export function lastUserTurn(turns) {
  for (let i = (turns?.length || 0) - 1; i >= 0; i -= 1) {
    const t = turns[i];
    if (t?.role === 'user' && (t.text || '').trim()) return t;
  }
  return null;
}

/** Can this assistant turn be regenerated? Only the latest reply, when idle. */
export function canRegenerate(turns, turnId, isStreaming) {
  if (isStreaming || !turns?.length) return false;
  const last = turns[turns.length - 1];
  return Boolean(last && last.id === turnId && last.role === 'assistant' && lastUserTurn(turns));
}

/** Text for "regenerate": the last user message. */
export function regeneratePrompt(turns) {
  return lastUserTurn(turns)?.text?.trim() || null;
}

/** "Continue" after a turn timeout — webchat.ts CONTINUE_PROMPT, verbatim. */
export const CONTINUE_PROMPT =
  "Continue from where you stopped. Use the tool results already gathered above and don't repeat those calls.";

/** Gateway-synthesized turn-timeout notices (src/agents/pi-embedded-runner/turn-timeout.ts). */
export const TURN_TIMEOUT_MODEL = 'turn-timeout';

/** Show "Continue" on this assistant turn? (latest turn, a timeout notice, idle) */
export function canContinue(turns, turnId, isStreaming) {
  if (isStreaming || !turns?.length) return false;
  const last = turns[turns.length - 1];
  return Boolean(last && last.id === turnId && last.role === 'assistant' && last.timeoutNotice);
}

// ── thinking label ───────────────────────────────────────────────────────

export function elapsedLabel(startedAt, now = Date.now()) {
  if (!startedAt) return '';
  const s = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m${String(s % 60).padStart(2, '0')}s`;
}

export function thinkingLabel(startedAt, now = Date.now()) {
  const e = elapsedLabel(startedAt, now);
  return e ? `Thinking… ${e}` : 'Thinking…';
}

/** Tool card state word (adds "failed", like the web tool card). */
export function toolState(tool) {
  if (tool?.pending) return 'running…';
  if (tool?.isError) return 'failed';
  return tool?.result ? 'completed' : 'called';
}

/** Elapsed time on a tool card ("1.2s"), when both ends are known. */
export function toolElapsed(tool, now = Date.now()) {
  if (!tool?.startedAt) return '';
  const end = tool.endedAt || (tool.pending ? now : null);
  if (!end) return '';
  const ms = Math.max(0, end - tool.startedAt);
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : elapsedLabel(tool.startedAt, end);
}

// ── response actions (web <ib-response-actions>, same prompts) ───────────

export const RESPONSE_ACTIONS = [
  { id: 'summarize', label: 'Summarize', prompt: 'Summarize the response below clearly and concisely.' },
  { id: 'tasks', label: 'Turn into tasks', prompt: 'Turn the response below into actionable Kanban tasks. Use the kanban tool to create them, then link me to the created tasks.' },
  { id: 'draft', label: 'Draft email/message', prompt: 'Turn the response below into a polished email or message. Ask one concise question only if the audience or tone is genuinely ambiguous.' },
  { id: 'translate', label: 'Translate', prompt: 'Translate the response below. If no target language was specified in the conversation, ask which language to use.' },
  { id: 'checklist', label: 'Make checklist', prompt: 'Turn the response below into a practical markdown checklist.' },
];

/** The chat.send message for a response action (web: response-actions.ts sendAiAction). */
export function responseActionMessage(instruction, markdown) {
  return `${instruction}\n\n<agent_response>\n${markdown}\n</agent_response>`;
}
