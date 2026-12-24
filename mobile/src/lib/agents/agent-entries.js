/**
 * agent-entries — config.get + sessions.list → the roster rows the Agents page
 * works with. Same shaping as the web's buildAgentEntries
 * (ui/src/ui/controllers/agents-management.ts). Pure.
 */
import { agentAllowedMcps } from './web-agents.generated';

const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : []);
const text = (v) => (typeof v === 'string' ? v : '');

export function primaryModel(model) {
  return (typeof model === 'string' ? model : text(model?.primary)) || 'default';
}

/** data: / http(s) avatars are used as they are; a workspace file is served at /avatar/<id>. */
export function avatarOf(agent) {
  const a = text(agent?.identity?.avatar).trim();
  if (!a) return { url: '', viaGateway: false };
  if (/^(data:|https?:)/i.test(a)) return { url: a, viaGateway: false };
  return { url: `/avatar/${encodeURIComponent(agent.id)}`, viaGateway: true };
}

export function buildAgentEntries(list, sessionRows, now = Date.now()) {
  const byAgent = new Map();
  for (const row of sessionRows || []) {
    const parts = text(row?.key).split(':');
    const agentId = parts[0] === 'agent' ? parts[1] || 'unknown' : 'unknown';
    const sub = text(row?.key).includes('subagent');
    const info = {
      key: row.key,
      title: row.displayName || row.label || row.derivedTitle || row.key,
      kind: sub ? 'subagent' : agentId === 'main' ? 'main' : 'other',
      channel: row.lastChannel || row.channel || '',
      updatedAt: row.updatedAt || null,
      active: row.updatedAt ? now - row.updatedAt < (sub ? 600000 : 120000) : false,
      totalTokens: row.totalTokens,
    };
    if (!byAgent.has(agentId)) byAgent.set(agentId, []);
    byAgent.get(agentId).push(info);
  }
  return (list || []).filter((a) => a && typeof a.id === 'string').map((a) => {
    const sessions = (byAgent.get(a.id) || []).sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0));
    const av = avatarOf(a);
    return {
      id: a.id,
      name: a.name || a.id,
      workspace: text(a.workspace),
      type: a.type === 'cli' ? 'cli' : 'native',
      model: primaryModel(a.model),
      isDefault: a.default === true,
      isDisabled: a.disabled === true,
      sessions,
      sessionCount: sessions.length,
      activeSessionCount: sessions.filter((s) => s.active).length,
      lastSessionAt: sessions[0]?.updatedAt || null,
      systemPrompt: text(a.systemPrompt),
      tools: strings(a.tools?.allow),
      skills: strings(Array.isArray(a.skills) ? a.skills : a.skills?.allow),
      mcps: agentAllowedMcps(a),
      subagents: strings(a.subagents?.allowAgents),
      cliCommand: text(a.cliCommand),
      autoApprove: a.autoApprove === true,
      timeoutMinutes: a.limits?.timeoutMinutes ?? null,
      avatarUrl: av.url,
      avatarViaGateway: av.viaGateway,
      plugin: text(a._plugin) || null,
      seedVersion: text(a._seedVersion) || null,
      description: text(a.identity?.description),
      secureOnly: a.secureOnly === true,
      department: text(a.department),
      role: text(a.role),
      archived: a.archived === true,
    };
  });
}

/** Everything the list needs out of a config.get snapshot. */
export function readConfigSnapshot(snapshot) {
  const config = snapshot?.config || snapshot || {};
  const d = config.agents?.defaults || {};
  return {
    list: Array.isArray(config.agents?.list) ? config.agents.list : [],
    providers: config.models?.providers || null,
    defaultModel: primaryModel(d.model) === 'default' ? '' : primaryModel(d.model),
    defaultPrompt: text(d.systemPrompt),
    defaultWorkspace: text(d.workspace),
    hash: snapshot?.hash || null,
  };
}

/** { provider: [ids] } → sorted 'provider/id' options. */
export function modelOptions(choices) {
  const out = [];
  for (const [provider, ids] of Object.entries(choices || {})) {
    for (const id of ids) out.push({ value: `${provider}/${id}`, label: id, group: provider });
  }
  return out.sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
}

const STATUS_FILTERS = new Set(['working', 'blocked', 'error', 'idle', 'disabled']);

/**
 * The web page's filters on top of filterRoster: archived agents are hidden
 * unless asked for, plus department and brain (model / CLI).
 */
export function narrowRoster(views, entryById, f) {
  return views.filter((v) => {
    const e = entryById.get(v.id);
    if (f.status === 'archived' ? !e?.archived : e?.archived) return false;
    if (STATUS_FILTERS.has(f.status) && v.state !== f.status) return false;
    if (f.department && f.department !== 'all' && (e?.department || '') !== f.department) return false;
    if (f.brain && f.brain !== 'all' && (v.backend ? `cli:${v.backend}` : v.model || 'default') !== f.brain) return false;
    return true;
  });
}

/** Choices for the department and brain filters. */
export function filterChoices(views, entries) {
  const departments = [...new Set(entries.map((e) => e.department).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const brains = new Map();
  for (const v of views) {
    const key = v.backend ? `cli:${v.backend}` : v.model || 'default';
    brains.set(key, { key, label: v.backend ? `${v.backend} (CLI)` : v.model || 'Default model', count: (brains.get(key)?.count || 0) + 1 });
  }
  return { departments, brains: [...brains.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)) };
}
