const ENVELOPE_PREFIX = /^\[([^\]]+)\]\s*/;
/** The model-facing note runGatewayVoiceTurn puts in front of a voice caller's words. */
const VOICE_NOTE_PREFIX = /^\[Live voice call[^\]\n]*\]\s*\n?/;
const ENVELOPE_CHANNELS = [
  "WebChat",
  "WhatsApp",
  "Telegram",
  "Signal",
  "Slack",
  "Discord",
  "Google Chat",
  "iMessage",
  "Teams",
  "Matrix",
  "Zalo",
  "Zalo Personal",
  "BlueBubbles",
];

const MESSAGE_ID_LINE = /^\s*\[message_id:\s*[^\]]+\]\s*$/i;

function looksLikeEnvelopeHeader(header: string): boolean {
  if (/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z\b/.test(header)) return true;
  if (/\d{4}-\d{2}-\d{2} \d{2}:\d{2}\b/.test(header)) return true;
  return ENVELOPE_CHANNELS.some((label) => header.startsWith(`${label} `));
}

export function stripEnvelope(text: string): string {
  if (VOICE_NOTE_PREFIX.test(text)) return text.replace(VOICE_NOTE_PREFIX, "");
  const match = text.match(ENVELOPE_PREFIX);
  if (!match) return text;
  const header = match[1] ?? "";
  if (!looksLikeEnvelopeHeader(header)) return text;
  return text.slice(match[0].length);
}

function stripMessageIdHints(text: string): string {
  if (!text.includes("[message_id:")) return text;
  const lines = text.split(/\r?\n/);
  const filtered = lines.filter((line) => !MESSAGE_ID_LINE.test(line));
  return filtered.length === lines.length ? text : filtered.join("\n");
}

function stripEnvelopeFromContent(content: unknown[]): { content: unknown[]; changed: boolean } {
  let changed = false;
  const next = content.map((item) => {
    if (!item || typeof item !== "object") return item;
    const entry = item as Record<string, unknown>;
    if (entry.type !== "text" || typeof entry.text !== "string") return item;
    const stripped = stripMessageIdHints(stripEnvelope(entry.text));
    if (stripped === entry.text) return item;
    changed = true;
    return {
      ...entry,
      text: stripped,
    };
  });
  return { content: next, changed };
}

export function stripEnvelopeFromMessage(message: unknown): unknown {
  if (!message || typeof message !== "object") return message;
  const entry = message as Record<string, unknown>;
  const role = typeof entry.role === "string" ? entry.role.toLowerCase() : "";
  if (role !== "user") return message;

  let changed = false;
  const next: Record<string, unknown> = { ...entry };

  if (typeof entry.content === "string") {
    const stripped = stripMessageIdHints(stripEnvelope(entry.content));
    if (stripped !== entry.content) {
      next.content = stripped;
      changed = true;
    }
  } else if (Array.isArray(entry.content)) {
    const updated = stripEnvelopeFromContent(entry.content);
    if (updated.changed) {
      next.content = updated.content;
      changed = true;
    }
  } else if (typeof entry.text === "string") {
    const stripped = stripMessageIdHints(stripEnvelope(entry.text));
    if (stripped !== entry.text) {
      next.text = stripped;
      changed = true;
    }
  }

  return changed ? next : message;
}

export function stripEnvelopeFromMessages(messages: unknown[]): unknown[] {
  if (messages.length === 0) return messages;
  let changed = false;
  const next = messages.map((message) => {
    const stripped = stripEnvelopeFromMessage(message);
    if (stripped !== message) changed = true;
    return stripped;
  });
  return changed ? next : messages;
}

// ── voice-call turns ─────────────────────────────────────────────────────────

function firstText(entry: Record<string, unknown>): string {
  const c = entry.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    const t = c.find(
      (p) => p && typeof p === "object" && (p as { type?: unknown }).type === "text",
    ) as { text?: unknown } | undefined;
    return typeof t?.text === "string" ? t.text : "";
  }
  return typeof entry.text === "string" ? entry.text : "";
}

function withoutVoiceNote(entry: Record<string, unknown>): Record<string, unknown> {
  const c = entry.content;
  if (typeof c === "string") return { ...entry, content: c.replace(VOICE_NOTE_PREFIX, "") };
  if (Array.isArray(c)) {
    let done = false;
    return {
      ...entry,
      content: c.map((p) => {
        if (done || !p || typeof p !== "object") return p;
        const part = p as Record<string, unknown>;
        if (part.type !== "text" || typeof part.text !== "string") return p;
        done = true;
        return { ...part, text: part.text.replace(VOICE_NOTE_PREFIX, "") };
      }),
    };
  }
  if (typeof entry.text === "string")
    return { ...entry, text: entry.text.replace(VOICE_NOTE_PREFIX, "") };
  return entry;
}

/**
 * Voice calls bound to a chat: a caller's turn is either written by the agent
 * run (text starts with the "[Live voice call …]" note) or mirrored by the
 * voice step (`source: "voice"`). History shows the caller's words without
 * the note, and the turn — the caller's line plus every reply / tool message
 * up to the next user message — carries `voice: true` so the chat can badge it.
 */
export function markVoiceTurns(messages: unknown[]): unknown[] {
  if (messages.length === 0) return messages;
  let changed = false;
  let inVoiceTurn = false;
  const next = messages.map((message) => {
    if (!message || typeof message !== "object") return message;
    const entry = message as Record<string, unknown>;
    const role = typeof entry.role === "string" ? entry.role.toLowerCase() : "";
    if (role === "user") {
      const noted = VOICE_NOTE_PREFIX.test(firstText(entry));
      inVoiceTurn = noted || entry.source === "voice";
      if (!inVoiceTurn) return message;
      changed = true;
      return { ...(noted ? withoutVoiceNote(entry) : entry), voice: true };
    }
    const voice = inVoiceTurn || entry.source === "voice" || entry.stopReason === "voice";
    if (!voice || entry.voice === true) return message;
    changed = true;
    return { ...entry, voice: true };
  });
  return changed ? next : messages;
}
