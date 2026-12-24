/**
 * Mobile agent prompts: user-input requests (secret / question) + approvals,
 * from any backend (API agents and every CLI brain reach them through the
 * gateway), plus CLI-mode attachments, CLI brain rows, alias-aware tool
 * events and the /chat?input= deep link.
 */
import {
  activePrompt,
  answerReady,
  applyApproval,
  applyApprovalList,
  applyList,
  applyRecord,
  checkMessage,
  defaultAnswer,
  dismissPrompt,
  focusPrompt,
  initialPromptState,
  inputIdFromParams,
  missingKeyAction,
  parseApproval,
  parseRecord,
  promptsForGroup,
  promptsForSession,
  questionOptions,
  safeHelpUrl,
  sameChatSession,
  storageLabel,
  toggleMulti,
} from '../user-input/user-input-model';
import {
  _resetPromptStore,
  attachPromptGateway,
  answerRequest,
  checkProviderKey,
  declineRequest,
  getPromptState,
  laterRequest,
  provideSecret,
  resolveApproval,
} from '../user-input/user-input-store';
import { cliBrainRows, cliSendParams } from '../chat/cli-route';
import { emptyLive, reduceToolEvent, reduceChatEvent } from '../chat/session-sync';
import { resolveDeepLink } from '../navigation/deep-links';

const NOW = 1_800_000_000_000;
const rec = (over = {}) => ({
  id: 'ui_1',
  kind: 'question',
  title: 'Which repo?',
  prompt: 'Pick one',
  question: { type: 'single', options: [{ value: 'a' }, { value: 'b' }] },
  requester: { agentId: 'main', sessionKey: 'agent:main:webchat-abc', label: 'Claude Code', channel: 'webchat' },
  status: 'pending',
  createdAt: NOW - 1000,
  expiresAt: NOW + 60_000,
  ...over,
});
const appr = (over = {}) => ({
  id: 'ap_1',
  source: 'exec',
  title: 'Run command',
  summary: 'cwd: /repo',
  details: 'rm -rf build',
  risk: 'high',
  options: ['approve', 'deny', 'approve-always'],
  requester: { agentId: 'main', sessionKey: 'agent:main:webchat-abc', label: 'agent main' },
  status: 'pending',
  requestedAt: NOW - 500,
  expiresAt: NOW + 60_000,
  ...over,
});

describe('user-input model', () => {
  it('parses records and event payloads ({record})', () => {
    expect(parseRecord({ record: rec() })?.id).toBe('ui_1');
    expect(parseRecord(rec({ kind: 'nope' }))).toBeNull();
    expect(parseRecord(null)).toBeNull();
  });

  it('adds, orders and drops requests; resolved/expired ones leave', () => {
    let s = applyRecord(initialPromptState(), rec({ id: 'b', createdAt: NOW }), NOW);
    s = applyRecord(s, rec({ id: 'a', createdAt: NOW - 5 }), NOW);
    expect(s.pending.map((r) => r.id)).toEqual(['a', 'b']);
    s = applyRecord(s, rec({ id: 'a', status: 'answered' }), NOW);
    expect(s.pending.map((r) => r.id)).toEqual(['b']);
    s = applyRecord(s, rec({ id: 'b', expiresAt: NOW - 1 }), NOW);
    expect(s.pending).toEqual([]);
  });

  it('reloads from user_input.list keeping dismissals of still-open requests', () => {
    let s = applyRecord(initialPromptState(), rec({ id: 'x' }), NOW);
    s = dismissPrompt(s, 'x');
    s = applyList(s, { requests: [rec({ id: 'x' }), rec({ id: 'y', kind: 'secret', secret: { target: 'provider', provider: 'openrouter' } })] }, NOW);
    expect(s.pending.map((r) => r.id)).toEqual(['x', 'y']);
    expect(s.dismissed).toEqual(['x']);
    expect(s.supported).toBe(true);
  });

  it('approvals: parse {record}, exec options, drop on resolve', () => {
    const a = parseApproval({ record: appr() });
    expect(a.options).toEqual(['approve', 'deny', 'approve-always']);
    expect(parseApproval(appr({ options: ['weird'] })).options).toEqual(['approve', 'deny']);
    let s = applyApprovalList(initialPromptState(), { approvals: [appr()] }, NOW);
    expect(s.approvals).toHaveLength(1);
    s = applyApproval(s, { ...a, status: 'approved' }, NOW);
    expect(s.approvals).toHaveLength(0);
  });

  it('activePrompt: focus wins, else oldest not dismissed, across requests + approvals', () => {
    let s = applyRecord(initialPromptState(), rec({ id: 'q', createdAt: NOW - 10 }), NOW);
    s = applyApprovalList(s, { approvals: [appr({ id: 'ap', requestedAt: NOW - 20 })] }, NOW);
    expect(activePrompt(s).id).toBe('ap');
    s = dismissPrompt(s, 'ap');
    expect(activePrompt(s).id).toBe('q');
    s = dismissPrompt(s, 'q');
    expect(activePrompt(s)).toBeNull();
    s = focusPrompt(s, 'ap');
    expect(activePrompt(s).kind).toBe('approval');
  });

  it('matches chat sessions alias-aware (CLI turns report the canonical key)', () => {
    expect(sameChatSession('agent:main:webchat-abc', 'webchat-abc')).toBe(true);
    expect(sameChatSession('agent:main:webchat-abc', 'agent:main:webchat-abc')).toBe(true);
    expect(sameChatSession('agent:ops:webchat-abc', 'agent:main:webchat-abc')).toBe(false);
    expect(sameChatSession('agent:main:webchat-abc', 'agent:main:webchat-zzz')).toBe(false);
    let s = applyRecord(initialPromptState(), rec({ requester: { sessionKey: 'webchat-abc' } }), NOW);
    expect(promptsForSession(s, 'agent:main:webchat-abc')).toHaveLength(1);
    expect(promptsForSession(s, 'agent:main:webchat-other')).toHaveLength(0);
  });

  it('group chat chip picks up member turns (gcmember-<gid>)', () => {
    const s = applyRecord(initialPromptState(), rec({ requester: { sessionKey: 'agent:coder:gcmember-g42' } }), NOW);
    expect(promptsForGroup(s, 'g42')).toHaveLength(1);
    expect(promptsForGroup(s, 'g4')).toHaveLength(0);
  });

  it('question helpers: defaults, readiness, multi toggle, confirm options', () => {
    expect(defaultAnswer({ type: 'multi', default: 'a' })).toEqual(['a']);
    expect(defaultAnswer({ type: 'confirm', default: 'maybe' })).toBe('');
    expect(answerReady({ type: 'multi' }, [])).toBe(false);
    expect(answerReady({ type: 'text' }, ' hi ')).toBe(true);
    expect(toggleMulti(['a'], 'a')).toEqual([]);
    expect(toggleMulti(['a'], 'b')).toEqual(['a', 'b']);
    expect(questionOptions({ type: 'confirm' }).map((o) => o.value)).toEqual(['yes', 'no']);
  });

  it('secret helpers: where it is stored, https-only help link, check messages', () => {
    expect(storageLabel({ target: 'provider', provider: 'openrouter' }, 'main')).toMatch(/openrouter:default/);
    expect(storageLabel({ target: 'named', name: 'stripe', envVar: 'STRIPE_KEY' }, 'main')).toMatch(/STRIPE_KEY/);
    expect(safeHelpUrl('https://openrouter.ai/keys')).toBe('https://openrouter.ai/keys');
    expect(safeHelpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHelpUrl('http://x.y')).toBeNull();
    expect(checkMessage({ ok: true, modelCount: 3 }).message).toMatch(/3 models/);
    expect(checkMessage({ ok: false, error: 'Unknown provider' }).message).toMatch(/No live check/);
  });

  it('missing API key → Setup › AI brain action', () => {
    const a = missingKeyAction('No API key found for provider "anthropic". Add it in Setup › AI brain (/setup?step=model): …');
    expect(a).toEqual({ provider: 'anthropic', link: '/setup?step=model', label: 'Set the anthropic API key' });
    expect(missingKeyAction('All good')).toBeNull();
    expect(missingKeyAction('API key rejected — Setup › AI brain (/setup?step=model)')?.link).toBe('/setup?step=model');
  });

  it('deep link /chat?input=<id>', () => {
    expect(inputIdFromParams({ input: 'ui_abc123' })).toBe('ui_abc123');
    expect(inputIdFromParams({ input: '../../x' })).toBeNull();
    expect(resolveDeepLink('infinibot://chat?input=ui_abc123')).toMatchObject({ tab: 'Chat', params: { input: 'ui_abc123' } });
    expect(resolveDeepLink('/chat?input=ui_abc123')).toMatchObject({ tab: 'Chat', params: { input: 'ui_abc123' } });
    expect(resolveDeepLink('infinibot://chat/agent:main:webchat-1')).toMatchObject({ tab: 'Chat', sessionKey: 'agent:main:webchat-1' });
  });
});

describe('prompt store (fake gateway)', () => {
  function fakeGateway(responses = {}) {
    const subs = new Map();
    const calls = [];
    return {
      status: 'connected',
      calls,
      sendReq: jest.fn(async (method, params) => {
        calls.push({ method, params });
        const r = responses[method];
        if (r instanceof Error) throw r;
        return typeof r === 'function' ? r(params) : r;
      }),
      subscribeEvent: (event, fn) => {
        subs.set(event, fn);
        return () => subs.delete(event);
      },
      emit: (event, payload) => subs.get(event)?.(payload),
    };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  beforeEach(() => _resetPromptStore());

  it('loads open requests + approvals on connect and follows events', async () => {
    const gw = fakeGateway({ 'user_input.list': { requests: [rec()] }, 'approvals.list': { approvals: [appr()] } });
    attachPromptGateway(gw);
    await flush();
    expect(getPromptState().pending).toHaveLength(1);
    expect(getPromptState().approvals).toHaveLength(1);
    gw.emit('user_input.resolved', { record: rec({ status: 'answered' }) });
    expect(getPromptState().pending).toHaveLength(0);
    gw.emit('exec.approval.resolved', { id: 'ap_1', decision: 'deny' });
    expect(getPromptState().approvals).toHaveLength(0);
    gw.emit('user_input.requested', { record: rec({ id: 'ui_2', kind: 'secret', secret: { target: 'provider', provider: 'groq' } }) });
    expect(getPromptState().pending.map((r) => r.id)).toEqual(['ui_2']);
  });

  it('an old gateway without user_input.* keeps approvals working', async () => {
    const gw = fakeGateway({ 'user_input.list': new Error('unknown method: user_input.list'), 'approvals.list': { approvals: [appr()] } });
    attachPromptGateway(gw);
    await flush();
    expect(getPromptState().supported).toBe(false);
    expect(getPromptState().approvals).toHaveLength(1);
  });

  it('answers, declines and resolves approvals through the right RPCs', async () => {
    const gw = fakeGateway({
      'user_input.list': { requests: [rec()] },
      'approvals.list': { approvals: [appr()] },
      'user_input.answer': (p) => rec({ id: p.id, status: 'answered', result: { answer: p.answer } }),
      'user_input.cancel': (p) => rec({ id: p.id, status: 'cancelled' }),
      'approvals.resolve': () => ({ ok: true }),
    });
    attachPromptGateway(gw);
    await flush();
    expect(await answerRequest('ui_1', 'b')).toBe(true);
    expect(gw.calls.find((c) => c.method === 'user_input.answer').params).toEqual({ id: 'ui_1', answer: 'b' });
    expect(await declineRequest('ui_1')).toBe(true);
    expect(await resolveApproval('ap_1', 'approve-always', 'ok')).toBe(true);
    expect(gw.calls.find((c) => c.method === 'approvals.resolve').params).toEqual({ id: 'ap_1', action: 'approve-always', note: 'ok' });
    expect(getPromptState().approvals).toHaveLength(0);
  });

  it('a secret is sent once and never kept in the store', async () => {
    const SECRET = 'sk-or-v1-THIS-MUST-NOT-STICK';
    const secretRec = rec({ id: 'ui_s', kind: 'secret', secret: { target: 'provider', provider: 'openrouter', validate: true } });
    const gw = fakeGateway({
      'user_input.list': { requests: [secretRec] },
      'approvals.list': { approvals: [] },
      'quickstart.providers.validate': { ok: true, modelCount: 12 },
      'user_input.provide_secret': () => ({ ok: true, record: { ...secretRec, status: 'stored', result: { profileId: 'openrouter:default', validated: true } } }),
    });
    attachPromptGateway(gw);
    await flush();
    expect(await checkProviderKey('ui_s', 'openrouter', SECRET)).toBe(true);
    expect(getPromptState().check).toEqual({ id: 'ui_s', ok: true, message: 'Key works — 12 models available.' });
    expect(await provideSecret('ui_s', SECRET, true)).toBe(true);
    expect(gw.calls.find((c) => c.method === 'user_input.provide_secret').params).toEqual({ id: 'ui_s', value: SECRET, validate: true });
    expect(JSON.stringify(getPromptState())).not.toContain(SECRET);
    expect(getPromptState().pending).toHaveLength(0);
  });

  it('a rejected key keeps the request open with the reason (and no value)', async () => {
    const SECRET = 'bad-key-123';
    const secretRec = rec({ id: 'ui_s', kind: 'secret', secret: { target: 'provider', provider: 'openai' } });
    const gw = fakeGateway({
      'user_input.list': { requests: [secretRec] },
      'approvals.list': { approvals: [] },
      'user_input.provide_secret': () => ({ ok: false, rejected: true, error: 'openai rejected this key (401).' }),
    });
    attachPromptGateway(gw);
    await flush();
    expect(await provideSecret('ui_s', SECRET, true)).toBe(false);
    expect(getPromptState().pending).toHaveLength(1);
    expect(getPromptState().error).toMatch(/401/);
    expect(JSON.stringify(getPromptState())).not.toContain(SECRET);
  });

  it('"Later" hides the modal but keeps the request', async () => {
    const gw = fakeGateway({ 'user_input.list': { requests: [rec()] }, 'approvals.list': { approvals: [] } });
    attachPromptGateway(gw);
    await flush();
    laterRequest('ui_1');
    expect(activePrompt(getPromptState())).toBeNull();
    expect(getPromptState().pending).toHaveLength(1);
  });
});

describe('CLI backends on mobile', () => {
  it('CLI mode sends images as attachments (default question when no text)', () => {
    const p = cliSendParams({
      sessionKey: 'agent:main:webchat-1',
      message: '',
      runId: 'r1',
      cliMeta: { backend: 'codex', cwd: '/repo' },
      image: { base64: 'AAAA', mimeType: 'image/png' },
    });
    expect(p).toEqual({
      sessionKey: 'agent:main:webchat-1',
      message: 'What is in this image?',
      idempotencyKey: 'r1',
      backend: 'codex',
      cwd: '/repo',
      attachments: [{ type: 'image', mimeType: 'image/png', content: 'AAAA' }],
    });
    expect(cliSendParams({ sessionKey: 'k', message: 'hi', runId: 'r', cliMeta: { backend: 'gemini' } })).not.toHaveProperty('attachments');
  });

  it('lists every subscription CLI as a brain next to the API models', () => {
    const status = {
      backends: [
        { id: 'claude-cli', model: 'default', installed: true, auth: 'signed-in' },
        { id: 'codex-cli', model: 'gpt-5.5', installed: true, auth: 'signed-out' },
        { id: 'gemini-cli', model: 'default', installed: false, auth: 'unknown' },
        { id: 'grok-cli', model: 'default', installed: true, auth: 'unknown' },
        { id: 'opencode-cli', model: 'default', installed: true, auth: 'api-key' },
        { id: 'something-else', model: 'x', installed: true },
      ],
    };
    const rows = cliBrainRows(status, ['grok-cli/default']);
    expect(rows.map((r) => r.id)).toEqual(['claude-cli/default', 'codex-cli/gpt-5.5', 'gemini-cli/default', 'opencode-cli/default']);
    expect(rows.find((r) => r.id === 'codex-cli/gpt-5.5')).toMatchObject({ usable: false, state: 'Signed out' });
    expect(rows.find((r) => r.id === 'gemini-cli/default')).toMatchObject({ usable: false, state: 'Not installed' });
    expect(rows[0]).toMatchObject({ name: 'Claude Code (subscription)', usable: true, cli: true });
    expect(cliBrainRows(status, [], 'codex').map((r) => r.id)).toEqual(['codex-cli/gpt-5.5']);
    expect(cliBrainRows(null)).toEqual([]);
  });

  it('CLI brain tool events (canonical key) render as tool cards in the alias thread', () => {
    const live = { ...emptyLive(), runId: 'run-1' };
    const start = reduceToolEvent(live, {
      runId: 'run-1', sessionKey: 'agent:main:webchat-abc', stream: 'tool',
      data: { phase: 'start', name: 'Read', toolCallId: 'cli-run-1-1', args: {} },
    }, 'webchat-abc');
    expect(start.tools).toEqual([{ id: 'cli-run-1-1', name: 'Read', args: {}, pending: true, result: undefined, startedAt: expect.any(Number) }]);
    const done = reduceToolEvent(start, {
      runId: 'run-1', sessionKey: 'agent:main:webchat-abc', stream: 'tool',
      data: { phase: 'result', name: 'Read', toolCallId: 'cli-run-1-1', isError: false, meta: 'via CLI' },
    }, 'webchat-abc');
    expect(done.tools[0].pending).toBe(false);
    const other = reduceToolEvent(live, {
      runId: 'run-1', sessionKey: 'agent:main:webchat-zzz', stream: 'tool',
      data: { phase: 'start', name: 'Read', toolCallId: 'x' },
    }, 'webchat-abc');
    expect(other).toBe(live);
  });

  it('chat events for the canonical key reach the alias thread', () => {
    const r = reduceChatEvent(emptyLive(), { sessionKey: 'agent:main:webchat-abc', runId: 'r', state: 'delta', message: { content: [{ type: 'text', text: 'hi' }] } }, 'webchat-abc');
    expect(r.effect).not.toBeNull();
  });
});
