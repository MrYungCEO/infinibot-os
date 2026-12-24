/**
 * Chat composer Agent | CLI routing for the mobile chat — same rules as the
 * web chat (ui/src/ui/chat/chat-route.ts): a thread talks to the gateway agent
 * (default) or to a coding CLI (Claude Code / Codex / OpenCode / Gemini CLI / Grok Build)
 * in a folder, through the gateway's chat.cli.* RPCs. The choice is saved per
 * thread (AsyncStorage + chat.cli.mode on the gateway).
 */

export const CLI_BACKENDS = ['claude-code', 'codex', 'opencode', 'gemini', 'grok'];

export const CLI_LABELS = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  gemini: 'Gemini CLI',
  grok: 'Grok Build',
};

export const AGENT_ROUTE = { mode: 'agent' };

export function normalizeBackend(raw) {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase().replace(/-cli$/, '');
  if (v === 'claude' || v === 'claude-code' || v === 'claudecode' || v === 'cc') return 'claude-code';
  if (v === 'codex') return 'codex';
  if (v === 'opencode' || v === 'oc') return 'opencode';
  if (v === 'gemini') return 'gemini';
  if (v === 'grok' || v === 'grok-build' || v === 'grokbuild') return 'grok';
  return null;
}

export function parseRoute(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.mode === 'agent') return AGENT_ROUTE;
  if (raw.mode !== 'cli') return null;
  const backend = normalizeBackend(raw.backend);
  if (!backend) return null;
  const out = { mode: 'cli', backend };
  if (typeof raw.cwd === 'string' && raw.cwd.trim()) out.cwd = raw.cwd.trim();
  if (typeof raw.model === 'string' && raw.model.trim()) out.model = raw.model.trim();
  return out;
}

export const routeStorageKey = (threadKey) => `infinibot.chat.route.${threadKey || '__draft'}`;

/** `/cli codex [folder]`, `/cli`, `/codex`, `/agent [id]` → command; anything else → null. */
export function parseRouteCommand(text) {
  const m = String(text || '').trim().match(/^\/(cli|agent|codex|opencode|gemini|claude-code)(?:\s+([\s\S]*))?$/i);
  if (!m) return null;
  const cmd = m[1].toLowerCase();
  const rest = (m[2] || '').trim();
  if (cmd === 'agent') return rest ? { kind: 'agent', agentId: rest.split(/\s+/)[0] } : { kind: 'agent' };
  if (cmd !== 'cli') return { kind: 'cli', backend: normalizeBackend(cmd), ...(rest ? { cwd: rest } : {}) };
  if (!rest) return { kind: 'cli', backend: null };
  const [first, ...more] = rest.split(/\s+/);
  const backend = normalizeBackend(first);
  if (!backend) {
    if (/^[~/.]/.test(first)) return { kind: 'cli', backend: null, cwd: rest };
    return { kind: 'cli-unknown', name: first };
  }
  const cwd = more.join(' ').trim();
  return { kind: 'cli', backend, ...(cwd ? { cwd } : {}) };
}

/** cliRouting.status row → { id, label, status: ready|login|unavailable, version }. */
export function backendInfo(row) {
  const id = normalizeBackend(row?.id);
  if (!id) return null;
  const status = !row.installed ? 'unavailable' : row.auth === 'signed-out' ? 'login' : 'ready';
  return { id, label: CLI_LABELS[id], status, version: String(row.version || '').match(/\d+\.\d+(?:\.\d+)?/)?.[0] };
}

export function folderName(p) {
  if (!p) return 'Home';
  const parts = String(p).replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

/**
 * chat.cli.send params. An image goes as a chat.send-style attachment: the
 * gateway saves it under the Files root and lists the path in the prompt so
 * the CLI reads it with its own tools (src/gateway/cli-chat-attachments.ts).
 * An image with no text gets the same default question as Agent mode.
 */
export function cliSendParams({ sessionKey, message, runId, cliMeta, image = null }) {
  const text = String(message || '').trim();
  const att = image?.base64
    ? [{ type: 'image', mimeType: image.mimeType || 'image/jpeg', ...(image.fileName ? { fileName: image.fileName } : {}), content: image.base64 }]
    : [];
  return {
    sessionKey,
    message: text || (att.length ? 'What is in this image?' : ''),
    idempotencyKey: runId,
    ...(cliMeta || {}),
    ...(att.length ? { attachments: att } : {}),
  };
}

/**
 * Subscription CLI brains for the model picker (agent mode): cliRouting.status
 * backends → rows like models.list ones (`claude-cli/default` …), so every
 * API and CLI backend is pickable in one list. Rows the catalog already has
 * are skipped.
 */
export function cliBrainRows(status, existingIds = [], query = '') {
  const have = new Set(existingIds);
  const q = String(query || '').trim().toLowerCase();
  const rows = [];
  for (const b of Array.isArray(status?.backends) ? status.backends : []) {
    if (!b || typeof b.id !== 'string' || !/^(claude|codex|gemini|grok|opencode)-cli$/.test(b.id)) continue;
    const id = `${b.id}/${typeof b.model === 'string' && b.model ? b.model : 'default'}`;
    if (have.has(id)) continue;
    const backend = normalizeBackend(b.id);
    const name = `${(backend && CLI_LABELS[backend]) || b.label || b.id} (subscription)`;
    if (q && !id.toLowerCase().includes(q) && !name.toLowerCase().includes(q)) continue;
    rows.push({
      id,
      name,
      provider: b.id,
      cli: true,
      usable: b.installed === true && b.auth !== 'signed-out',
      state: !b.installed ? 'Not installed' : b.auth === 'signed-out' ? 'Signed out' : 'Ready',
    });
  }
  return rows;
}

/** The CLI that wrote a gateway message (its `cli` meta), or null for the agent. */
export function messageCli(m) {
  return normalizeBackend(m?.cli?.backend);
}
