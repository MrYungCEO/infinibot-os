/**
 * agent-saves — every write of the Agents page, as data. Each builder returns
 * the exact patch the web sends (ui/src/ui/controllers/agents-management.ts),
 * so the shapes can be tested without a gateway.
 *
 *   saveAgent(req, id, build)     agents.editor.get → agents.editor.save
 *                                 { id, patch, expectedHash[, bindings] }
 *   everything else               { method, params }
 *
 * agents.editor.save replaces each top-level key it is given; null deletes it.
 * The gateway validates, writes and hot-reloads the agent (no restart).
 */
import { editorRpc, isUnknownMethodError } from './web-agents.generated';

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? { ...v } : {});
const orNull = (o) => (Object.keys(o).length ? o : null);
const clean = (list) => [...new Set((list || []).map((x) => String(x).trim()).filter(Boolean))];

export const patches = {
  model: (entry, model) => {
    if (!model || model === 'default') return { model: null };
    const cur = entry?.model;
    return { model: cur && typeof cur === 'object' ? { ...cur, primary: model } : model };
  },
  type: (_entry, type) => (type === 'cli' ? { type: 'cli' } : { type: 'native', cliCommand: null, autoApprove: null }),
  cliCommand: (_entry, v) => ({ cliCommand: String(v || '').trim() || null }),
  autoApprove: (_entry, on) => ({ autoApprove: on ? true : null }),
  /** Keeps tools.deny / profile; an empty list means "use the default profile". */
  tools: (entry, allow) => {
    const t = obj(entry?.tools);
    const list = clean(allow);
    if (list.length) {
      t.allow = list;
      delete t.alsoAllow;
    } else delete t.allow;
    return { tools: orNull(t) };
  },
  skills: (_entry, list) => ({ skills: clean(list).length ? clean(list) : null }),
  mcps: (_entry, list) => ({ enabledMCPs: clean(list).length ? clean(list) : null }),
  subagents: (entry, list) => {
    const s = obj(entry?.subagents);
    const ids = clean(list);
    if (ids.length) s.allowAgents = ids;
    else delete s.allowAgents;
    return { subagents: orNull(s) };
  },
  prompt: (_entry, v) => ({ systemPrompt: String(v || '').trim() || null }),
  identity: (entry, { name, description, role, department }) => {
    const id = obj(entry?.identity);
    const d = String(description ?? id.description ?? '').trim();
    if (d) id.description = d;
    else delete id.description;
    return {
      name: String(name ?? entry?.name ?? '').trim() || null,
      identity: orNull(id),
      role: String(role ?? entry?.role ?? '').trim() || null,
      department: String(department ?? entry?.department ?? '').trim() || null,
    };
  },
  timeout: (entry, minutes) => {
    const l = obj(entry?.limits);
    const n = Number(minutes);
    if (String(minutes ?? '').trim() === '') delete l.timeoutMinutes;
    else l.timeoutMinutes = n;
    return { limits: orNull(l) };
  },
  archived: (_entry, on) => ({ archived: on ? true : null }),
};

export function timeoutProblem(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isInteger(n) && n >= 1 && n <= 240 ? null : 'Use a whole number from 1 to 240.';
}

/**
 * Read the agent, build the patch from its current entry, save it. The hash
 * makes the gateway refuse when someone else changed the config in between.
 */
export async function saveAgent(req, id, build) {
  const client = { request: req };
  let got;
  try {
    got = await editorRpc.get(client, id);
  } catch (err) {
    if (isUnknownMethodError(err)) throw new Error('This gateway is too old to edit agents from here. Update InfiniBot and try again.');
    throw err;
  }
  const r = build(got.agent, got.bindings || []);
  return editorRpc.save(client, id, r.patch, got.hash, r.bindings);
}

/** The web's binding form → a config binding. */
export function bindingFrom(agentId, { channel, accountId, guildId, peerKind, peerId }) {
  const match = { channel };
  if (accountId?.trim()) match.accountId = accountId.trim();
  if (guildId?.trim()) match.guildId = guildId.trim();
  if (peerKind && peerId?.trim()) match.peer = { kind: peerKind, id: peerId.trim() };
  return { agentId, match };
}

export function describeBinding(b) {
  const m = b?.match || {};
  return [m.accountId ? `account ${m.accountId}` : '', m.guildId ? `server ${m.guildId}` : '', m.peer?.id ? `${m.peer.kind} ${m.peer.id}` : '']
    .filter(Boolean).join(' · ') || 'Every message on this channel';
}

/**
 * Make an agent the default. The gateway refuses a config.patch without
 * baseHash, and restarts itself unless told to only restart when it must.
 */
export function defaultAgentCall(snapshot, id) {
  const list = (snapshot?.config?.agents?.list || []).map((a) => ({ ...a }));
  if (!list.some((a) => a.id === id)) throw new Error(`Agent "${id}" is not in the config.`);
  if (!snapshot.hash) throw new Error('The gateway did not say which version of the config this is. Reload and try again.');
  for (const a of list) a.default = a.id === id;
  return { method: 'config.patch', params: { raw: JSON.stringify({ agents: { list } }), baseHash: snapshot.hash, restart: 'auto' } };
}

const stamp = (now) => now.toString(36);

export function assignCall(agentId, message, now = Date.now(), sessionKey = null) {
  return {
    method: 'chat.send',
    params: {
      sessionKey: sessionKey || `agent:${agentId}:main`,
      message,
      idempotencyKey: `${sessionKey ? 'agents-page-sec' : 'agents-page'}-${agentId}-${stamp(now)}`,
    },
  };
}

export function spawnCall(view, task) {
  const label = task.slice(0, 60);
  return {
    method: 'sessions.spawn',
    params: view.virtual ? { task, label, coderBackend: view.backend } : { task, agentId: view.id, label },
  };
}

/** Runs the Stop button acts on. */
export function stoppableRuns(view, runs) {
  return (runs || []).filter((r) => (r.agentId === view.id || (view.virtual && r.backend === view.backend)) && (r.state === 'running' || r.state === 'continuing'));
}

/** Plain words for a failed save. */
export function saveErrorText(err) {
  const m = err instanceof Error ? err.message : String(err?.message || err || 'Unknown error');
  if (/changed somewhere else|hash/i.test(m)) return 'This agent was changed somewhere else a moment ago. Reload and try again.';
  return m;
}
