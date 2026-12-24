/**
 * AgentSettings — change an agent from the phone, with the same calls as the
 * web drawer (lib/agents/agent-saves.js): agents.editor.save for the entry and
 * its channel bindings, agents.management.update for Secure only, config.patch
 * for the default agent, agents.editor.delete / undo. Choices save at once and
 * go back when the gateway refuses; text has its own Save button.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';

import { Button, Field, IconButton, SPACE, SegmentedControl, SkeletonRow } from '../../ui-kit';
import { bindingFrom, defaultAgentCall, describeBinding, patches, saveAgent, saveErrorText, timeoutProblem } from '../../lib/agents/agent-saves';
import { BACKEND_CLI_COMMAND, editorRpc, fmtAgo } from '../../lib/agents/web-agents.generated';
import { TOOL_NAMES } from './useAgentsData';
import { InfoRow, Muted, Notice, Panel, PickerDialog, Section, SelectRow, Tags, ToggleRow } from './parts';
import { themedStyles } from '../../theme/themed-styles';

const TOOL_PRESETS = [
  { label: 'Essential', values: ['exec', 'read', 'write', 'edit', 'web_search', 'web_fetch', 'browser', 'kanban', 'image', 'memory_search', 'memory_get'] },
  { label: 'Full dev', values: ['exec', 'process', 'read', 'write', 'edit', 'web_search', 'web_fetch', 'browser', 'canvas', 'kanban', 'image', 'memory_search', 'memory_get', 'notes', 'research', 'sessions_spawn', 'subagent_progress'] },
  { label: 'Allow all', values: [] },
];
const count = (list, one, many, none) => (list.length ? `${list.length} ${list.length === 1 ? one : many}` : none);

/** Save runner: one at a time, the new value shown at once, put back on failure. */
export function useSaver(data, agentId) {
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  const [pending, setPending] = useState({});
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const run = async (key, value, fn, done) => {
    if (busy) return false;
    setBusy(key);
    setNotice(null);
    if (value !== undefined) setPending((p) => ({ ...p, [key]: value }));
    try {
      const res = await fn();
      await data.reload();
      if (live.current) setNotice({ kind: 'ok', text: res?.warnings?.length ? `${done} Note: ${res.warnings.map((w) => w.message).join(' ')}` : done });
      return true;
    } catch (e) {
      if (live.current) setNotice({ kind: 'err', text: saveErrorText(e) });
      return false;
    } finally {
      if (live.current) {
        setBusy(null);
        setPending((p) => { const { [key]: _gone, ...rest } = p; return rest; });
      }
    }
  };
  /** Patch the agent's own entry. */
  const patch = (key, value, build, done = 'Saved.') => run(key, value, () => saveAgent(data.req, agentId, (cur, bindings) => ({ patch: build(cur, bindings) })), done);
  return { busy, notice, setNotice, pending, run, patch };
}

export function AgentSettings({ data, view, entry, onDirty, ask, onVoice, onDeleted }) {
  const s = useSaver(data, view.id);
  const [pick, setPick] = useState(null);
  const [text, setText] = useState({});
  const { pending: p, busy } = s;
  useEffect(() => { onDirty(Object.keys(text).length > 0); }, [text, onDirty]);

  if (!entry) {
    return (
      <Muted style={styles.top}>
        {view.virtual
          ? `${view.name} is not set up as an agent. It is listed because runs used this command-line coder. To change its settings, add a CLI agent with the command “${BACKEND_CLI_COMMAND[view.backend] || view.backend}” on the web.`
          : 'This agent is not in this InfiniBot’s config.'}
      </Muted>
    );
  }

  const native = (p.type ?? entry.type) !== 'cli';
  const val = (k) => (k in text ? text[k] : entry[k] ?? '');
  const edit = (k) => (v) => setText((t) => {
    const next = { ...t, [k]: v };
    if (v === String(entry[k] ?? '')) delete next[k];
    return next;
  });
  const dirty = (...keys) => keys.some((k) => k in text);
  const saveText = async (key, keys, build, done) => {
    if (await s.patch(key, undefined, build, done)) setText((t) => Object.fromEntries(Object.entries(t).filter(([k]) => !keys.includes(k))));
  };
  const choose = (key, cfg) => setPick({ key, ...cfg });
  const modelNow = p.model ?? entry.model;
  const modelText = modelNow === 'default' ? `Default${data.config?.defaultModel ? ` (${data.config.defaultModel})` : ''}` : modelNow;
  const opt = (list) => list.map((v) => ({ value: v, label: v }));
  const timeoutErr = 'timeoutMinutes' in text ? timeoutProblem(text.timeoutMinutes) : null;
  const tools = p.tools ?? entry.tools;
  const skills = p.skills ?? entry.skills;
  const mcps = p.mcps ?? entry.mcps;
  const subs = p.subagents ?? entry.subagents;
  const ids = data.entries.filter((e) => e.id !== entry.id && !e.archived).map((e) => ({ value: e.id, label: e.name, group: e.id }));

  const makeDefault = () => ask({
    title: `Make ${entry.name} the default?`,
    body: 'New chats and unassigned messages go to this agent from now on.',
    action: 'Make default',
    run: async () => {
      const call = defaultAgentCall(await data.req('config.get', {}), entry.id);
      await data.req(call.method, call.params);
      s.setNotice({ kind: 'ok', text: `${entry.name} is now the default agent.` });
      await data.reload();
    },
  });
  const archive = () => ask({
    title: entry.archived ? `Restore ${entry.name}?` : `Archive ${entry.name}?`,
    body: entry.archived ? 'It comes back on the roster and can be started again.' : 'Archived agents are hidden and cannot be started. Nothing is deleted. Find it again under Filters, Status, Archived.',
    action: entry.archived ? 'Restore' : 'Archive',
    run: async () => {
      await saveAgent(data.req, entry.id, (cur) => ({ patch: patches.archived(cur, !entry.archived) }));
      await data.reload();
      s.setNotice({ kind: 'ok', text: entry.archived ? 'Restored.' : 'Archived.' });
    },
  });
  const remove = () => ask({
    title: `Delete ${entry.name}?`,
    body: 'This removes the agent and its channel links. Its files stay on disk, and you can undo it right after.',
    action: 'Delete',
    danger: true,
    run: async () => {
      const res = await editorRpc.remove({ request: data.req }, entry.id);
      await data.reload();
      onDirty(false);
      onDeleted({ id: entry.id, name: entry.name, auditId: res?.auditId });
    },
  });

  return (
    <View testID="agent-settings">
      {s.notice ? <Notice {...s.notice} onClose={() => s.setNotice(null)} /> : null}

      <Section title="Brain">
        <SegmentedControl
          options={[{ key: 'native', label: 'AI model' }, { key: 'cli', label: 'Command-line coder' }]}
          value={native ? 'native' : 'cli'}
          onChange={(t) => t !== entry.type && s.patch('type', t, (cur) => patches.type(cur, t), t === 'cli' ? 'Saved. Now set the command it runs.' : 'Saved.')}
          testID="settings-type"
        />
        {native ? (
          <SelectRow
            label="Model"
            value={modelText}
            hint={data.catalogErrors.models ? 'The model list did not load fully.' : undefined}
            disabled={!!busy}
            testID="settings-model"
            onPress={() => choose('model', {
              title: 'Choose a model',
              options: [{ value: 'default', label: 'Default', group: data.config?.defaultModel || 'Set in Settings' }, ...data.models],
              value: entry.model,
              allowCustom: true,
              save: (m) => s.patch('model', m, (cur) => patches.model(cur, m)),
            })}
          />
        ) : (
          <>
            <Field label="Command" value={val('cliCommand')} onChangeText={edit('cliCommand')} placeholder="claude, codex, opencode…" autoCapitalize="none" autoCorrect={false} mono testID="settings-cli" />
            {dirty('cliCommand') ? <Button title="Save command" size="sm" loading={busy === 'cli'} onPress={() => saveText('cli', ['cliCommand'], (cur) => patches.cliCommand(cur, text.cliCommand), 'Command saved.')} /> : null}
            <ToggleRow title="Approve its actions automatically" detail="It edits files and runs commands without asking." value={p.auto ?? entry.autoApprove} disabled={!!busy} onChange={(on) => s.patch('auto', on, (cur) => patches.autoApprove(cur, on))} />
          </>
        )}
        {native ? (
          <ToggleRow
            title="Secure only"
            detail="Always runs in Secure Mode, on a model on this machine."
            value={p.secure ?? entry.secureOnly}
            disabled={!!busy}
            testID="settings-secure"
            onChange={(on) => s.run('secure', on, () => data.req('agents.management.update', { id: entry.id, secureOnly: on }), on ? 'This agent now only runs in Secure Mode.' : 'This agent can run normally again.')}
          />
        ) : null}
      </Section>

      <Section title="What it can use">
        {native ? (
          <SelectRow label="Tools" value={count(tools, 'tool allowed', 'tools allowed', 'Default tool set')} disabled={!!busy} testID="settings-tools"
            onPress={() => choose('tools', { title: 'Allowed tools', subtitle: 'Nothing ticked means the default tool set.', multi: true, presets: TOOL_PRESETS, options: opt(TOOL_NAMES), value: entry.tools, allowCustom: true, save: (l) => s.patch('tools', l, (cur) => patches.tools(cur, l), 'Tools saved.') })} />
        ) : null}
        <SelectRow label="Skills" value={count(skills, 'skill chosen', 'skills chosen', 'Every available skill')} hint={data.catalogErrors.skills ? 'The skill list did not load.' : undefined} disabled={!!busy} testID="settings-skills"
          onPress={() => choose('skills', { title: 'Skills', subtitle: 'Nothing ticked means every available skill.', multi: true, options: opt(data.skills), value: entry.skills, save: (l) => s.patch('skills', l, (cur) => patches.skills(cur, l), 'Skills saved.'), emptyText: 'No skills on this InfiniBot.' })} />
        <SelectRow label="MCP servers" value={count(mcps, 'server chosen', 'servers chosen', 'Every connected server')} disabled={!!busy} testID="settings-mcps"
          onPress={() => choose('mcps', { title: 'MCP servers', subtitle: 'Nothing ticked means every connected server.', multi: true, options: opt(data.mcps), value: entry.mcps, save: (l) => s.patch('mcps', l, (cur) => patches.mcps(cur, l), 'MCP servers saved.'), emptyText: 'No MCP servers connected.' })} />
        <SelectRow label="Can hand work to" value={subs.includes('*') ? 'Any agent' : count(subs, 'agent', 'agents', 'Not set')} disabled={!!busy} testID="settings-subagents"
          onPress={() => choose('subagents', { title: 'Can hand work to', multi: true, options: [{ value: '*', label: 'Any agent' }, ...ids], value: entry.subagents, save: (l) => s.patch('subagents', l, (cur) => patches.subagents(cur, l), 'Delegation saved.') })} />
      </Section>

      <Section title="Who it is">
        <Field label="Name" value={val('name')} onChangeText={edit('name')} testID="settings-name" />
        <Field label="Description" value={val('description')} onChangeText={edit('description')} multiline rows={2} placeholder="What this agent is for" />
        <View style={styles.pair}>
          <Field label="Role" value={val('role')} onChangeText={edit('role')} style={styles.flex} />
          <Field label="Department" value={val('department')} onChangeText={edit('department')} style={styles.flex} />
        </View>
        {dirty('name', 'description', 'role', 'department') ? (
          <Button title="Save details" loading={busy === 'identity'} disabled={!String(val('name')).trim()} testID="settings-save-identity"
            onPress={() => saveText('identity', ['name', 'description', 'role', 'department'], (cur) => patches.identity(cur, { ...pickKeys(text, ['name', 'description', 'role', 'department']) }), 'Details saved.')} />
        ) : null}
      </Section>

      {native ? (
        <Section title="Instructions">
          <Field
            label="System prompt"
            helper={val('systemPrompt') ? undefined : data.config?.defaultPrompt ? 'Empty: it follows the default instructions.' : 'Empty: no extra instructions.'}
            value={val('systemPrompt')}
            onChangeText={edit('systemPrompt')}
            multiline
            rows={8}
            placeholder="How should this agent behave?"
            testID="settings-prompt"
          />
          {dirty('systemPrompt') ? (
            <View style={styles.pair}>
              <Button title="Undo edits" variant="ghost" style={styles.flex} onPress={() => setText(({ systemPrompt: _drop, ...t }) => t)} />
              <Button title="Save" style={styles.flex} loading={busy === 'prompt'} testID="settings-save-prompt" onPress={() => saveText('prompt', ['systemPrompt'], (cur) => patches.prompt(cur, text.systemPrompt), 'Instructions saved.')} />
            </View>
          ) : null}
        </Section>
      ) : null}

      <Section title="Limits">
        <Field label="Stop a run after (minutes)" value={String(val('timeoutMinutes'))} onChangeText={edit('timeoutMinutes')} keyboardType="number-pad" placeholder="Default" error={timeoutErr || undefined} helper="1 to 240. Empty uses the default." testID="settings-timeout" />
        {dirty('timeoutMinutes') ? <Button title="Save limit" size="sm" disabled={!!timeoutErr} loading={busy === 'timeout'} onPress={() => saveText('timeout', ['timeoutMinutes'], (cur) => patches.timeout(cur, text.timeoutMinutes), 'Limit saved.')} /> : null}
      </Section>

      <Section title="More">
        <Panel>
          <InfoRow first title="Workspace" detail={entry.workspace || data.config?.defaultWorkspace || 'Default folder'} />
          <InfoRow title="Agent ID" detail={entry.id} />
          {entry.plugin ? <InfoRow title="Comes from" detail={`The ${entry.plugin} plugin`} /> : null}
        </Panel>
        <Button title="Voice settings" icon="mic-outline" variant="secondary" onPress={onVoice} />
        {entry.isDefault ? <Muted>This is your default agent.</Muted> : <Button title="Make default agent" icon="star-outline" variant="secondary" onPress={makeDefault} disabled={!!busy} testID="settings-default" />}
        <Button title={entry.archived ? 'Restore agent' : 'Archive agent'} icon="archive-outline" variant="secondary" onPress={archive} disabled={!!busy} testID="settings-archive" />
        <Button title="Delete agent" icon="trash-outline" variant="danger" onPress={remove} disabled={!!busy || entry.isDefault} testID="settings-delete" />
        {entry.isDefault ? <Muted>To archive or delete it, make another agent the default first.</Muted> : null}
      </Section>

      <PickerDialog visible={!!pick} {...(pick || { options: [] })} onPick={(v) => pick.save(v)} onClose={() => setPick(null)} />
    </View>
  );
}

const pickKeys = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

// ── Channels ────────────────────────────────────────────────────────────────

const BLANK = { channel: '', accountId: '', guildId: '', peerKind: '', peerId: '' };
const PEERS = [{ key: '', label: 'Any chat' }, { key: 'dm', label: 'Direct' }, { key: 'group', label: 'Group' }, { key: 'channel', label: 'Channel' }];

/**
 * Which messages this agent answers. The web shows the links here and edits
 * them in its Customize editor; on the phone both are on this tab.
 */
export function ChannelsTab({ data, view, entry, now, ask, onDirty }) {
  const s = useSaver(data, view.id);
  const [state, setState] = useState({ loading: !!entry, error: null, bindings: [], channels: [] });
  const [form, setForm] = useState(null);
  const [pick, setPick] = useState(false);
  const { req } = data;
  const load = async () => {
    if (!entry) return;
    setState((x) => ({ ...x, loading: true, error: null }));
    const client = { request: req };
    const [got, catalog] = await Promise.allSettled([editorRpc.get(client, view.id), editorRpc.catalog(client)]);
    setState({
      loading: false,
      error: got.status === 'rejected' ? saveErrorText(got.reason) : null,
      bindings: got.value?.bindings || [],
      channels: catalog.value?.channels || [],
    });
  };
  useEffect(() => { if (data.connected) void load(); }, [view.id, data.connected]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onDirty(!!form?.channel); }, [form, onDirty]);

  const save = (next, done) => s.run('bindings', undefined, () => saveAgent(req, view.id, (_cur, bindings) => ({ patch: {}, bindings: next(bindings) })), done)
    .then((ok) => { if (ok) void load(); return ok; });
  const same = (a, b) => JSON.stringify(a.match) === JSON.stringify(b.match);
  const add = async () => {
    const b = bindingFrom(view.id, form);
    if (await save((cur) => [...cur.filter((x) => !same(x, b)), b], 'Channel added.')) setForm(null);
  };
  const remove = (b) => ask({
    title: `Remove ${b.match?.channel}?`,
    body: 'Messages there go to the default agent again.',
    action: 'Remove',
    danger: true,
    run: async () => {
      await saveAgent(req, view.id, (_cur, bindings) => ({ patch: {}, bindings: bindings.filter((x) => !same(x, b)) }));
      s.setNotice({ kind: 'ok', text: 'Channel removed.' });
      await load();
    },
  });

  const byChannel = useMemo(() => {
    const m = new Map();
    for (const x of entry?.sessions || []) {
      const ch = x.channel || 'App and web chat';
      const cur = m.get(ch) || { n: 0, last: 0 };
      m.set(ch, { n: cur.n + 1, last: Math.max(cur.last, x.updatedAt || 0) });
    }
    return [...m.entries()].sort((a, b) => b[1].n - a[1].n);
  }, [entry]);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <View testID="agent-channels">
      {s.notice ? <Notice {...s.notice} onClose={() => s.setNotice(null)} /> : null}
      <Section title="Answers on" style={styles.top}>
        {!entry ? <Muted>{view.virtual ? 'Command-line coders run spawned tasks and do not answer channels.' : 'This agent is not in this InfiniBot’s config.'}</Muted>
          : state.loading && !state.bindings.length ? <SkeletonRow avatar={false} />
            : state.error ? <Notice kind="err" text={`Channel links did not load: ${state.error}`} />
              : state.bindings.length ? (
                <Panel>
                  {state.bindings.map((b, i) => (
                    <InfoRow key={JSON.stringify(b.match)} first={!i} title={b.match?.channel} detail={describeBinding(b)} right={<IconButton icon="trash-outline" onPress={() => remove(b)} disabled={!!s.busy} accessibilityLabel={`Remove ${b.match?.channel}`} />} />
                  ))}
                </Panel>
              ) : <Muted>No channels of its own. You reach it in chat, by call, or through other agents.</Muted>}
        {entry && !state.error && !form ? <Button title="Add a channel" icon="add" variant="secondary" onPress={() => setForm(BLANK)} disabled={state.loading} testID="channels-add" /> : null}
        {form ? (
          <View style={styles.form}>
            <SelectRow label="Channel" value={form.channel || 'Choose one'} hint={state.channels.length ? undefined : 'No channels are set up yet. Add one in Setup first.'} disabled={!state.channels.length} onPress={() => setPick(true)} />
            <Field label="Account ID (optional)" value={form.accountId} onChangeText={set('accountId')} autoCapitalize="none" autoCorrect={false} mono />
            <Field label="Server ID (optional)" value={form.guildId} onChangeText={set('guildId')} autoCapitalize="none" autoCorrect={false} mono />
            <SegmentedControl options={PEERS} value={form.peerKind} onChange={set('peerKind')} size="sm" />
            {form.peerKind ? <Field label="Chat ID" value={form.peerId} onChangeText={set('peerId')} autoCapitalize="none" autoCorrect={false} mono /> : null}
            <View style={styles.pair}>
              <Button title="Cancel" variant="ghost" style={styles.flex} onPress={() => setForm(null)} />
              <Button title="Add channel" style={styles.flex} loading={s.busy === 'bindings'} disabled={!form.channel || (!!form.peerKind && !form.peerId.trim())} onPress={add} testID="channels-save" />
            </View>
          </View>
        ) : null}
      </Section>
      <Section title="Recent conversations" note="last 24 hours">
        {byChannel.length ? (
          <Panel>{byChannel.map(([ch, x], i) => <InfoRow key={ch} first={!i} title={ch} detail={`${x.n} ${x.n === 1 ? 'session' : 'sessions'} · last ${fmtAgo(x.last || null, now)}`} />)}</Panel>
        ) : <Muted>No sessions in the last 24 hours.</Muted>}
      </Section>
      {state.channels.length && entry ? <Section title="Channels set up here"><Tags items={state.channels} empty="" /></Section> : null}
      <PickerDialog visible={pick} title="Choose a channel" options={state.channels.map((c) => ({ value: c, label: c }))} value={form?.channel} onPick={set('channel')} onClose={() => setPick(false)} />
    </View>
  );
}

const styles = themedStyles(() => ({
  flex: { flex: 1 },
  top: { marginTop: SPACE.xs },
  pair: { flexDirection: 'row', gap: SPACE.md },
  form: { gap: SPACE.sm },
}));

export default AgentSettings;
