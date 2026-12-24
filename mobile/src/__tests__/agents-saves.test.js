/** The frames the Agents page, Voice tab and Issues tab send to the gateway. */
import { assignCall, bindingFrom, defaultAgentCall, describeBinding, patches, saveAgent, saveErrorText, spawnCall, stoppableRuns, timeoutProblem } from '../lib/agents/agent-saves';
import { activateCall, fromLines, isPrivatePersona, personaFromPreset, personaProblem, setCall, uniqueId, voiceChoices } from '../lib/agents/voice-model';
import { attachCall, issueProblem, issueStats, listParams, newIssueDraft, saveIssueCall } from '../lib/agents/issues-model';

/** Keys agents.editor.save accepts (src/gateway/server-methods/agents-editor.ts). */
const fs = require('fs');
const path = require('path');
const server = fs.readFileSync(path.join(__dirname, '../../../src/gateway/server-methods/agents-editor.ts'), 'utf8');
const EDITABLE = new Set([...server.match(/EDITABLE_KEYS = \[([\s\S]*?)\] as const/)[1].matchAll(/"(\w+)"/g)].map((m) => m[1]));

describe('agent patches', () => {
  const entry = {
    id: 'a', name: 'A', model: { primary: 'x/y', fallbacks: ['z/z'] }, tools: { allow: ['read'], deny: ['exec'], alsoAllow: ['q'] },
    subagents: { allowAgents: ['b'], model: 'm' }, identity: { emoji: 'E', description: 'old' }, limits: { timeoutMinutes: 5, maxSpawn: 2 },
  };

  test('a save never drops the settings next to the one it changes', () => {
    expect(patches.model(entry, 'n/m')).toEqual({ model: { primary: 'n/m', fallbacks: ['z/z'] } });
    expect(patches.model({ model: 'x/y' }, 'n/m')).toEqual({ model: 'n/m' });
    expect(patches.tools(entry, ['read', ' kanban ', 'read'])).toEqual({ tools: { allow: ['read', 'kanban'], deny: ['exec'] } });
    expect(patches.subagents(entry, [])).toEqual({ subagents: { model: 'm' } });
    expect(patches.timeout(entry, '')).toEqual({ limits: { maxSpawn: 2 } });
    expect(patches.identity(entry, { description: 'new' })).toMatchObject({ name: 'A', identity: { emoji: 'E', description: 'new' } });
  });

  test('empty means null, which deletes the key', () => {
    expect(patches.model(entry, 'default')).toEqual({ model: null });
    expect(patches.tools({ tools: { allow: ['x'] } }, [])).toEqual({ tools: null });
    expect(patches.skills(entry, [])).toEqual({ skills: null });
    expect(patches.mcps(entry, ['m'])).toEqual({ enabledMCPs: ['m'] });
    expect(patches.prompt(entry, '  ')).toEqual({ systemPrompt: null });
    expect(patches.type(entry, 'native')).toEqual({ type: 'native', cliCommand: null, autoApprove: null });
    expect(patches.archived(entry, false)).toEqual({ archived: null });
  });

  test('every key is one the gateway lets the editor write', () => {
    expect(EDITABLE.size).toBeGreaterThan(20);
    const args = { tools: ['x'], skills: ['x'], mcps: ['x'], subagents: ['x'], identity: { name: 'n' }, timeout: 3, type: 'native' };
    for (const [name, build] of Object.entries(patches)) {
      for (const key of Object.keys(build(entry, args[name] ?? 'v'))) expect({ name, key, ok: EDITABLE.has(key) }).toEqual({ name, key, ok: true });
    }
  });

  test('time limit', () => {
    expect(['', '1', '240'].map(timeoutProblem)).toEqual([null, null, null]);
    for (const bad of ['0', '241', '1.5', 'x']) expect(timeoutProblem(bad)).toBeTruthy();
  });

  test('save reads the agent first and sends its hash back', async () => {
    const calls = [];
    const req = async (method, params) => {
      calls.push([method, params]);
      return method.endsWith('.get') ? { agent: entry, hash: 'h1', bindings: [{ agentId: 'a', match: { channel: 'telegram' } }] } : { ok: true };
    };
    await saveAgent(req, 'a', (agent, bindings) => ({ patch: patches.autoApprove(agent, true), bindings: [...bindings, bindingFrom('a', { channel: 'discord', guildId: ' 9 ' })] }));
    expect(calls[0][0]).toBe('agents.editor.get');
    expect(calls[1]).toEqual(['agents.editor.save', {
      id: 'a', patch: { autoApprove: true }, expectedHash: 'h1',
      bindings: [{ agentId: 'a', match: { channel: 'telegram' } }, { agentId: 'a', match: { channel: 'discord', guildId: '9' } }],
    }]);
  });

  test('a refused save is reported, never swallowed', async () => {
    const req = async (method) => {
      if (method.endsWith('.save')) throw new Error('model: bad value');
      return { agent: entry, hash: 'h' };
    };
    await expect(saveAgent(req, 'a', () => ({ patch: {} }))).rejects.toThrow('model: bad value');
    expect(saveErrorText(new Error('changed somewhere else'))).toMatch(/Reload/);
    expect(saveErrorText(new Error('model: bad value'))).toBe('model: bad value');
  });

  test('channel rules', () => {
    expect(bindingFrom('a', { channel: 'telegram', peerKind: 'dm', peerId: ' 5 ' })).toEqual({ agentId: 'a', match: { channel: 'telegram', peer: { kind: 'dm', id: '5' } } });
    expect(describeBinding({ match: { channel: 'x' } })).toBe('Every message on this channel');
  });
});

describe('agent actions', () => {
  test('making an agent the default carries the config hash', () => {
    const snap = { hash: 'H', config: { agents: { list: [{ id: 'a', default: true }, { id: 'b' }] } } };
    const { method, params } = defaultAgentCall(snap, 'b');
    expect(method).toBe('config.patch');
    expect(params).toMatchObject({ baseHash: 'H', restart: 'auto' });
    expect(JSON.parse(params.raw).agents.list).toEqual([{ id: 'a', default: false }, { id: 'b', default: true }]);
    expect(snap.config.agents.list[0].default).toBe(true); // the loaded config is not touched
    expect(() => defaultAgentCall({ ...snap, hash: null }, 'b')).toThrow(/Reload/);
    expect(() => defaultAgentCall(snap, 'zz')).toThrow(/not in the config/);
  });

  test('assign, spawn, stop', () => {
    expect(assignCall('a', 'do it', 0).params).toMatchObject({ sessionKey: 'agent:a:main', message: 'do it' });
    expect(spawnCall({ id: 'a' }, 't').params).toEqual({ task: 't', agentId: 'a', label: 't' });
    expect(spawnCall({ id: 'cli:x', virtual: true, backend: 'codex' }, 't').params).toEqual({ task: 't', label: 't', coderBackend: 'codex' });
    const runs = [{ agentId: 'a', state: 'running' }, { agentId: 'a', state: 'done' }, { agentId: 'b', state: 'running' }];
    expect(stoppableRuns({ id: 'a' }, runs)).toEqual([runs[0]]);
  });
});

describe('voice', () => {
  const personas = [{ id: 'calm', name: 'Calm' }];
  test('a preset becomes a saveable persona', () => {
    expect(uniqueId('calm', personas)).toBe('calm-2');
    expect(personaFromPreset({ id: 'calm', name: 'Calm', card: 'c', blurb: 'b', sample: 's', badge: 'x' }, personas)).toEqual({ id: 'calm-2', name: 'Calm', card: 'c' });
  });
  test('payloads', () => {
    expect(setCall('a', personas, 'calm')).toEqual({ method: 'voice.persona.set', params: { agentId: 'a', personas, activePersonaId: 'calm' } });
    expect(activateCall('a', 'calm')).toEqual({ method: 'voice.persona.setActive', params: { agentId: 'a', personaId: 'calm' } });
  });
  test('limits, private personas and voices', () => {
    expect(personaProblem({ name: '' })).toBeTruthy();
    expect(personaProblem({ name: 'x', card: 'y'.repeat(901) })).toBeTruthy();
    expect(personaProblem({ name: 'x', rules: Array(13).fill('r') })).toBeTruthy();
    expect(personaProblem({ name: 'x', card: 'ok' })).toBeNull();
    expect(fromLines(' a \n\n b')).toEqual(['a', 'b']);
    expect(isPrivatePersona({ id: 'p', presetId: 'q' }, {}, [{ id: 'q', privateOnly: true }])).toBe(true);
    expect(voiceChoices({ voices: { kokoro: [{ id: 'k1', name: 'K' }] } }, 'kokoro', 'gone').map((v) => v.value)).toEqual(['gone', 'k1']);
  });
});

describe('issues', () => {
  test('create sends the form, update sends the id and never the attachments', () => {
    const draft = { ...newIssueDraft(new Date('2026-12-19T10:00:00Z')), title: 'T' };
    expect(draft.dateReported).toBe('2026-12-19');
    expect(saveIssueCall(draft)).toEqual({ method: 'issues.create', params: draft });
    expect(saveIssueCall({ ...draft, id: 'x', attachments: [1] }, 'x')).toEqual({ method: 'issues.update', params: { ...draft, id: 'x' } });
    expect(attachCall('x', { name: 'a.png', base64: 'QQ==', mimeType: 'image/png' })).toEqual({ method: 'issues.attach', params: { issueId: 'x', name: 'a.png', content: 'QQ==', mimeType: 'image/png' } });
  });
  test('checks, filters and totals', () => {
    expect(issueProblem({ title: ' ' })).toBeTruthy();
    expect(issueProblem({ title: 'T', dateFixed: '1/2/26' })).toMatch(/YYYY/);
    expect(issueProblem({ title: 'T', dateFixed: '2026-01-02' })).toBeNull();
    expect(listParams({ query: ' a ', status: '', severity: 'high' })).toEqual({ query: 'a', severity: 'high' });
    expect(issueStats([{ status: 'open', severity: 'critical', ceoInputRequired: true }, { status: 'fixed', severity: 'critical' }])).toEqual({ active: 1, critical: 1, resolved: 1, ceo: 1 });
  });
});
