/**
 * HQ sheets: one item and everything you can do with it, the list behind a
 * number (with bulk actions), delegate to agents, the day's recap, settings,
 * an agent run, and a quick task. Mirrors web hq-overlays.ts.
 */
import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import * as Clipboard from 'expo-clipboard';

import { Button, Field, useUIKit } from '../../ui-kit';
import { useBiz } from './context';
import { Actions, BarIcon, Choices, DateRow, Empty, Facts, Loading, Pane, Picker, Row, SearchBar, T, Tag } from './kit';
import { Ring } from './charts';
import { SheetFrame, WideButton } from './sheet-frame';
import {
  GOAL_TAG, PIPELINE_ORDER, addDaysKey, dayKey, decisionAdvicePrompt, followupDraftPrompt, isTaskBlocked, isTaskDone, isTaskOverdue,
  nextStage, parseSubtasks, subtaskPrompt, taskItem, taskPrio,
} from './hq-model';
import { EVENT_LABEL, METRIC_LABEL, fmtDue, isOverdueCommitment, normPrio, parseOptions, recapText } from './hq-derive';
import { date, dollars, relTime } from './hub-model';

export const KIND_LABEL = { task: 'Task', decision: 'Decision', risk: 'Risk', commitment: 'Commitment', opportunity: 'Deal', client: 'Client', project: 'Project' };
const KIND_LIST = { decision: ['decisions', 'ceoDecisions'], risk: ['risks'], commitment: ['commitments'], opportunity: ['opportunities'], client: ['clients'] };
const day = (s) => (s ? date(Date.parse(s)) : undefined);

/** The row as it is now, so an action shows at once. */
export function liveItem(state, item) {
  const lists = item.kind === 'task' ? [state.tasks] : item.kind === 'project' ? [state.projects] : KIND_LIST[item.kind].map((k) => state.objects[k] || []);
  for (const l of lists) {
    const raw = l.find((x) => x.id === item.id);
    if (raw) return { ...item, raw, title: raw.title || raw.name || item.title };
  }
  return item;
}

const DAYS_TASK = [['Tomorrow', 1], ['+3 days', 3], ['Next week', 7]];
const DAYS_LONG = [['+1 week', 7], ['+2 weeks', 14], ['+1 month', 30]];
function WhenPane({ title, days, onPick, busy }) {
  const [at, setAt] = useState('');
  return (
    <Pane title={title}>
      <Actions items={days.map(([label, n]) => ({ label, busy, onPress: () => onPick({ days: n }) }))} />
      <DateRow instant={false} label="Or pick a date" value={at} onChange={(v) => { setAt(v); if (v) onPick({ date: v }); }} />
    </Pane>
  );
}
function TextPane({ title, label, placeholder, initial = '', rows = 3, action, onSave, busy, hint, danger, optional }) {
  const [text, setText] = useState(initial);
  return (
    <Pane title={title}>
      <Field label={label} value={text} onChangeText={setText} placeholder={placeholder} multiline={rows > 1} rows={rows} />
      {hint ? <T v="small" tone="muted">{hint}</T> : null}
      <Button title={action} variant={danger ? 'danger' : 'primary'} onPress={() => onSave(text.trim())} loading={busy} disabled={!optional && !text.trim()} />
    </Pane>
  );
}
const usePeople = () => { const { state } = useBiz(); return (state.objects.people || []).map((p) => p.name).filter(Boolean); };
function PersonField({ value, onChange, label }) {
  const people = usePeople();
  return (
    <View style={{ gap: 8 }}>
      <Field label={label} value={value} onChangeText={onChange} placeholder="Name" autoCapitalize="words" />
      {people.length ? <Choices options={people.slice(0, 12).map((n) => ({ key: n, label: n }))} value={value} onChange={onChange} /> : null}
    </View>
  );
}
export function useAgentOptions() {
  const { state } = useBiz();
  const list = state.agents.length ? state.agents : [{ id: 'main', name: 'Main' }, { id: 'coder', name: 'Coder' }];
  return list.map((a) => ({ key: a.id, label: a.name && a.name !== a.id ? `${a.name} (${a.id})` : a.id }));
}
function TaskOutPane({ title, initial, action, busy, onSave, withDate }) {
  const { hq } = useBiz();
  const [text, setText] = useState(initial);
  const [at, setAt] = useState(withDate ? addDaysKey(Date.now(), 2) : '');
  const [pid, setPid] = useState(hq.taskProjects[0]?.id ?? '');
  return (
    <Pane title={title}>
      <Field label="Task" value={text} onChangeText={setText} />
      {withDate ? <DateRow label="Due" value={at} onChange={setAt} clearable={false} /> : null}
      <Picker label="Project" options={hq.taskProjects.map((p) => ({ key: p.id, label: p.name }))} value={pid} onChange={setPid} />
      <Button title={action} loading={busy} disabled={!pid || !text.trim()} onPress={() => onSave({ text: text.trim(), projectId: pid, ...(withDate ? { date: at } : {}) })} />
    </Pane>
  );
}

/** Ask an agent; shows waiting, the answer, or the real error with a retry. */
function useAsk() {
  const { store } = useBiz();
  const [ai, setAi] = useState({ loading: false });
  const ask = async (prompt, onText) => {
    setAi({ loading: true });
    try { const text = await store.ask(prompt); setAi({ loading: false, text }); onText?.(text); } catch (e) { setAi({ loading: false, error: e.message }); }
  };
  return [ai, ask, setAi];
}
function AiState({ ai, retry }) {
  if (ai.loading) return <View><T v="small" tone="muted">Asking an agent. This runs on your configured model and can take a minute.</T><View style={{ height: 8 }} /><Loading rows={2} /></View>;
  if (ai.error) return <View style={{ gap: 8 }}><T v="small" tone="danger">{ai.error}</T><Button title="Try again" variant="secondary" size="sm" onPress={retry} /></View>;
  return null;
}

function HandoffPane({ task, onDone }) {
  const { store, hq } = useBiz();
  const agents = useAgentOptions();
  const [mode, setMode] = useState('goal');
  const [agentId, setAgent] = useState('main');
  const [context, setContext] = useState('');
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    const [r] = await store.handOff([task], { mode, agentId, context: context.trim(), projectName: hq.projectName });
    setBusy(false);
    store.toast(r.ok ? `Started: ${r.msg}` : r.msg, r.ok ? 'ok' : 'err');
    if (r.ok) onDone();
  };
  return (
    <Pane title="Hand to an agent">
      <Choices options={[{ key: 'goal', label: 'Verified goal run', icon: 'shield-checkmark-outline' }, { key: 'coder', label: 'Coder session', icon: 'code-slash-outline' }]} value={mode} onChange={(m) => { setMode(m); setAgent(m === 'coder' ? 'coder' : 'main'); }} />
      <Picker label="Agent" options={agents} value={agentId} onChange={setAgent} />
      <Field label="Anything the agent should know (optional)" value={context} onChangeText={setContext} multiline rows={2} />
      <T v="small" tone="muted">{mode === 'goal' ? "Keeps working until a judge sees evidence the task is done (3 attempts, 1 hour at most). You'll be told the verdict." : 'Starts a coder session with this task as its brief. Progress shows under Team.'}</T>
      <Button title="Confirm and start" onPress={start} loading={busy} icon="play" />
    </Pane>
  );
}
function BreakdownPane({ item, projectName, act, busy }) {
  const [ai, ask, setAi] = useAsk();
  const [text, setText] = useState(null);
  const go = () => ask(subtaskPrompt(item.raw), (t) => setText(parseSubtasks(t).join('\n')));
  const lines = (text || '').split('\n').filter((l) => l.trim());
  return (
    <Pane title="Break down into subtasks">
      {text === null && !ai.loading ? <Actions items={[{ label: 'Ask AI for subtasks', icon: 'sparkles-outline', primary: true, onPress: go }, { label: 'Write my own', onPress: () => { setAi({}); setText(''); } }]} /> : null}
      <AiState ai={ai} retry={go} />
      {text !== null ? (
        <>
          <Field label="One subtask per line" helper="Edit before creating" value={text} onChangeText={setText} multiline rows={5} />
          <Button title={`Create ${lines.length} in ${projectName}`} disabled={!lines.length} loading={busy} onPress={() => act('task.subtasks', { subtasks: lines })} />
        </>
      ) : null}
    </Pane>
  );
}
function DecidePane({ d, initial, act, busy }) {
  const [option, setOption] = useState(initial?.option || '');
  const [rationale, setRationale] = useState(initial?.rationale || '');
  const options = parseOptions(d.options);
  const rec = (d.recommendation || '').replace(/^recommend:\s*/i, '').split('\n')[0].trim();
  return (
    <Pane title="Record the decision">
      {options.length ? <Choices options={options.map((o) => ({ key: o, label: o }))} value={option} onChange={setOption} /> : null}
      <Field label="Decision" value={option} onChangeText={setOption} placeholder={rec || 'What did you decide?'} />
      <Field label="Why (kept in the decision log)" value={rationale} onChangeText={setRationale} multiline rows={2} />
      <Button title="Record decision" disabled={!option.trim()} loading={busy} onPress={() => act('decision.decide', { option: option.trim(), rationale }, true)} />
    </Pane>
  );
}
function AdvicePane({ d, onUse, act, busy }) {
  const [ai, ask] = useAsk();
  const go = () => ask(decisionAdvicePrompt(d));
  useEffect(() => { go(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Pane title="AI recommendation">
      <AiState ai={ai} retry={go} />
      {ai.text ? (
        <>
          <T v="body" selectable>{ai.text}</T>
          <Actions items={[
            { label: 'Decide with this', primary: true, onPress: () => onUse({ option: (ai.text.match(/recommend:\s*(.+)/i)?.[1] ?? '').trim(), rationale: ai.text.split('\n').slice(1).join('\n').trim() }) },
            { label: 'Save as recommendation', busy, onPress: () => act('decision.saveRecommendation', { text: ai.text }) },
          ]} />
        </>
      ) : null}
    </Pane>
  );
}
function DraftPane({ item, prompt, act, busy }) {
  const { store, hq } = useBiz();
  const [ai, ask] = useAsk();
  const [text, setText] = useState('');
  const go = () => ask(prompt, setText);
  useEffect(() => { go(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const projectId = hq.taskProjects[0]?.id;
  return (
    <Pane title="Message draft">
      <AiState ai={ai} retry={go} />
      {ai.text ? (
        <>
          <Field label="Draft" helper="Nothing is sent from here" value={text} onChangeText={setText} multiline rows={6} />
          <Actions items={[
            { label: 'Copy', icon: 'copy-outline', primary: true, onPress: () => Clipboard.setStringAsync(text).then(() => store.toast('Draft copied'), () => store.toast("Couldn't copy, select the text instead", 'err')) },
            { label: 'Save as follow-up task', busy, disabled: !projectId, onPress: () => act(`${item.kind}.followup`, { text: `Send follow-up: ${item.title}`, projectId }, false, (plan) => { plan.steps[0].params = { ...plan.steps[0].params, description: text }; return plan; }) },
          ]} />
        </>
      ) : null}
    </Pane>
  );
}
const Block = ({ title, children }) => (children ? <View style={{ gap: 6 }}><T v="label" tone="muted">{title}</T>{typeof children === 'string' ? <T v="body" selectable>{children}</T> : children}</View> : null);
const notesTail = (s, n) => (s && s.trim() ? s.trim().slice(-n) : '');

export function FocusPage({ item: first, pane: initialPane = null }) {
  const { store, state, hq, back, open, openItem, openList, openRecord, leave, navigation } = useBiz();
  const item = liveItem(state, first);
  const raw = item.raw;
  const { id, kind } = item;
  const busy = Boolean(state.busy[id]);
  const [pane, setPane] = useState(initialPane);
  const [seed, setSeed] = useState(null);
  const toggle = (p) => () => { setSeed(null); setPane(pane === p ? null : p); };
  const act = async (action, args = {}, close = false, edit) => {
    if (await store.perform(action, item, args, { edit })) { if (close) back(); else setPane(null); }
  };
  const run = (action, args, close) => () => act(action, args, close);
  const snooze = { label: 'Snooze', icon: 'moon-outline', busy, onPress: run('snooze', {}, true) };
  const button = (label, p, icon, extra) => ({ label, icon, on: pane === p, disabled: busy, onPress: toggle(p), ...extra });

  let tags = []; let facts = []; let body = null; let actions = []; let more = null;
  if (kind === 'task') {
    const done = isTaskDone(raw);
    const blocked = isTaskBlocked(raw);
    const approval = raw.autonomousStatus === 'pending_approval';
    const runs = store.runsFor(id);
    const related = hq.open.filter((x) => x.projectId === raw.projectId && x.id !== id).slice(0, 4);
    tags = [
      done ? { label: 'done', tone: 'ok' } : blocked ? { label: 'blocked', tone: 'danger' } : isTaskOverdue(raw) ? { label: fmtDue(raw), tone: 'danger' } : { label: (raw.status || 'todo').replace('_', ' ') },
      taskPrio(raw) >= 2 && { label: taskPrio(raw) >= 3 ? 'critical' : 'high', tone: taskPrio(raw) >= 3 ? 'danger' : 'warn' },
      approval && { label: 'awaiting approval', tone: 'warn' },
    ];
    facts = [
      { label: 'Project', value: hq.projectName(raw.projectId) }, { label: 'Due', value: raw.dueDate ? `${day(raw.dueDate)} · ${fmtDue(raw)}` : 'No date' },
      { label: 'Priority', value: normPrio(raw.priority || raw.priorityLevel) }, { label: 'Owner', value: raw.assignee || 'Unassigned' },
      { label: 'Agent', value: raw.assignedAgent }, { label: 'Agent status', value: raw.autonomousStatus?.replace('_', ' ') },
      { label: 'Updated', value: raw.updatedAt ? relTime(new Date(raw.updatedAt).getTime()) : undefined },
    ];
    body = (
      <>
        <Block title="Notes and history">{notesTail(raw.description, 1600) || <T v="small" tone="muted">No notes yet.</T>}</Block>
        <Block title="Agent runs">
          {state.goals === null && !state.goalsError ? <T v="small" tone="muted">Loading…</T> : runs.length ? (
            <View>{runs.map((g, i) => <Row key={g.id} first={!i} title={g.title.replace(GOAL_TAG(id), '').trim()} sub={`${g.checksPassing ?? 0}/${g.checksTotal ?? 0} checks · ${date(g.createdAt)}`} tags={[{ label: g.status, tone: goalTone(g.status) }]} onPress={() => leave(() => navigation.navigate('GoalsModal'))} />)}</View>
          ) : <T v="small" tone="muted">{state.goalsError || 'No agent has worked on this yet.'}</T>}
        </Block>
        {related.length ? <Block title={`Also open in ${hq.projectName(raw.projectId)}`}><View>{related.map((t, i) => <Row key={t.id} first={!i} title={t.title} sub={fmtDue(t)} onPress={() => openItem(taskItem(t))} />)}</View></Block> : null}
      </>
    );
    actions = [
      approval && { label: 'Approve', icon: 'checkmark', primary: true, busy, onPress: run('task.approve') },
      blocked && button('Unblock', 'unblock', 'lock-open-outline', { primary: pane !== 'unblock' }),
      { label: done ? 'Reopen' : 'Mark done', icon: done ? 'refresh' : 'checkmark', primary: !blocked && !approval, busy, onPress: done ? run('task.reopen') : run('task.done', {}, true) },
      button('Reschedule', 'when', 'calendar-outline'), button('Priority', 'priority', 'flag-outline'), button('Assign', 'assign', 'person-outline'),
      !done && button('Hand to agent', 'handoff', 'flash-outline'), !done && button('Break down', 'breakdown', 'git-branch-outline'),
      button('Add note', 'note', 'create-outline'), button('Escalate', 'escalate', 'alert-circle-outline'), { ...snooze, onPress: run('task.snooze', {}, true) },
    ];
  } else if (kind === 'decision') {
    const decided = /decided/i.test(raw.status || '');
    tags = [{ label: raw.status || 'open', tone: decided ? 'ok' : 'warn' }, raw.priority && { label: raw.priority, tone: /P0/i.test(raw.priority) ? 'danger' : 'warn' }];
    facts = [
      { label: 'Needed by', value: day(raw.decisionDeadline) }, { label: 'Owner', value: raw.owner }, { label: 'Requested by', value: raw.requestedBy }, { label: 'Type', value: raw.decisionType },
      { label: 'Financial impact', value: raw.financialImpact ? dollars(raw.financialImpact) : undefined }, { label: 'Decided', value: raw.finalDecision },
    ];
    body = <>{raw.decisionRequired ? <T v="h3">{raw.decisionRequired}</T> : null}<Block title="Options">{raw.options}</Block><Block title="Why now">{raw.whyNow}</Block><Block title="If delayed">{raw.impactIfDelayed}</Block><Block title="Recommendation">{raw.recommendation}</Block><Block title="Why">{raw.rationale}</Block></>;
    actions = [
      !decided && button('Decide', 'decide', 'checkmark', { primary: pane !== 'decide' }), button('Ask AI', 'ai', 'sparkles-outline'),
      !decided && button('Delegate', 'delegate', 'person-outline'), !decided && button('Defer', 'when', 'calendar-outline'), snooze,
    ];
  } else if (kind === 'risk') {
    tags = [{ label: raw.status || 'Open', tone: /mitigated|closed/i.test(raw.status || '') ? 'ok' : 'danger' }, raw.riskScore && { label: `score ${raw.riskScore}`, tone: 'danger' }];
    facts = [
      { label: 'Category', value: raw.category }, { label: 'Owner', value: raw.owner || 'Unassigned' }, { label: 'Priority', value: raw.priority }, { label: 'Level', value: raw.riskLevel },
      { label: 'Exposure', value: raw.financialValue ? dollars(raw.financialValue) : undefined }, { label: 'Next action', value: raw.nextAction }, { label: 'Next review', value: day(raw.nextActionDate || raw.nextReviewDate) },
    ];
    actions = [
      button('Mitigate', 'mitigate', 'shield-checkmark-outline', { primary: pane !== 'mitigate' }), { label: 'Resolve', icon: 'checkmark', busy, onPress: run('risk.resolve', {}, true) },
      button('Move review', 'when', 'calendar-outline'), { label: 'Escalate', icon: 'alert-circle-outline', busy, onPress: run('risk.escalate') }, snooze,
    ];
    more = { label: 'Open the risk register', onPress: () => leave(() => navigation.navigate('Risks')) };
  } else if (kind === 'commitment') {
    tags = [{ label: raw.status || 'Expected', tone: /paid/i.test(raw.status || '') ? 'ok' : isOverdueCommitment(raw) ? 'danger' : 'warn' }, { label: dollars(raw.remainingBalance || raw.amount), tone: 'gold' }];
    facts = [
      { label: 'Direction', value: raw.direction }, { label: 'Amount', value: dollars(raw.amount), mono: true }, { label: 'Paid', value: dollars(raw.amountPaid), mono: true },
      { label: 'Remaining', value: dollars(raw.remainingBalance), mono: true }, { label: 'Due', value: day(raw.dueDate) }, { label: 'Owner', value: raw.owner || 'Unassigned' },
    ];
    actions = [
      { label: 'Resolve (settled)', icon: 'checkmark', primary: true, busy, onPress: run('commitment.resolve', {}, true) }, button('Renegotiate date', 'when', 'calendar-outline'),
      button('Chase', 'mitigate', 'megaphone-outline'), snooze,
    ];
    more = { label: 'Open commitments', onPress: () => leave(() => navigation.navigate('Commitments')) };
  } else if (kind === 'opportunity') {
    const at = PIPELINE_ORDER.findIndex((s) => s.toLowerCase() === (raw.stage || 'New').toLowerCase());
    tags = [{ label: raw.stage || 'New', tone: 'gold' }, raw.estimatedValue && { label: dollars(raw.estimatedValue), tone: 'gold' }, raw.stale && { label: 'going cold', tone: 'danger' }];
    facts = [{ label: 'Owner', value: raw.owner || 'Unassigned' }, { label: 'Next step', value: raw.nextAction || 'None set' }, { label: 'Next step date', value: day(raw.nextActionDate) }, { label: 'Expected close', value: day(raw.expectedCloseDate) }];
    body = <><Ladder at={at} /><Block title="Notes and touches">{notesTail(raw.notes, 1200)}</Block></>;
    actions = [
      button('Set next step', 'next', 'arrow-forward', { primary: pane !== 'next' }),
      !/won|lost/i.test(raw.stage || '') && { label: `Advance to ${nextStage(raw.stage)}`, icon: 'trending-up-outline', busy, onPress: run('opportunity.advance') },
      button('Log touch', 'touch', 'chatbubble-outline'), button('Follow-up task', 'followup', 'checkbox-outline'), button('Draft message', 'draft', 'sparkles-outline'), snooze,
    ];
    more = { label: 'Open opportunities', onPress: () => leave(() => navigation.navigate('Opportunities')) };
  } else if (kind === 'client') {
    tags = [{ label: raw.status || 'active', tone: 'gold' }];
    facts = [{ label: 'Pipeline', value: raw.pipelineStatus }, { label: 'Owner', value: raw.owner }];
    actions = [
      { label: 'Full record', icon: 'person-circle-outline', primary: true, onPress: () => openRecord('client', id) }, button('Log touch', 'touch', 'chatbubble-outline'),
      button('Follow-up task', 'followup', 'checkbox-outline'), button('Draft message', 'draft', 'sparkles-outline'),
    ];
  } else if (kind === 'project') {
    const list = hq.open.filter((t) => t.projectId === id);
    const stuck = list.filter((t) => isTaskBlocked(t) || isTaskOverdue(t));
    tags = [{ label: raw.status || '—', tone: 'gold' }, typeof raw.progress === 'number' && { label: `${raw.progress}%` }, stuck.length > 0 && { label: `${stuck.length} blocking`, tone: 'danger' }];
    facts = [{ label: 'Due', value: day(raw.dueDate) }, { label: 'Owner', value: raw.assignedInstances?.[0] }, { label: 'Open tasks', value: list.length }];
    body = <Block title="What's blocking completion">{stuck.length ? <View>{stuck.slice(0, 6).map((t, i) => <Row key={t.id} first={!i} title={t.title} sub={fmtDue(t)} tags={[{ label: isTaskBlocked(t) ? 'blocked' : 'overdue', tone: 'danger' }]} onPress={() => openItem(taskItem(t))} />)}</View> : <T v="small" tone="muted">Nothing blocked or overdue.</T>}</Block>;
    actions = [
      { label: 'Select tasks…', icon: 'checkbox-outline', primary: true, disabled: !list.length, onPress: () => openList(`${raw.name}: open tasks`, list.map(taskItem)) },
      { label: 'New task', icon: 'add', onPress: () => open('taskForm', { projectId: id }) },
      { label: 'Open in Projects', icon: 'open-outline', onPress: () => leave(() => navigation.navigate('Kanban', { projectId: id })) },
    ];
  }

  const paneView = {
    when: () => <WhenPane busy={busy} days={kind === 'task' ? DAYS_TASK : DAYS_LONG} title={{ task: 'Reschedule', decision: 'Defer until', risk: 'Move the review date', commitment: 'Renegotiate the due date' }[kind]}
      onPick={(a) => act({ task: 'task.reschedule', decision: 'decision.defer', risk: 'risk.renegotiate', commitment: 'commitment.renegotiate' }[kind], a, kind === 'decision')} />,
    priority: () => <Pane title="Set priority"><Choices options={['low', 'medium', 'high', 'critical'].map((p) => ({ key: p, label: p }))} value={normPrio(raw.priority)} onChange={(p) => act('task.priority', { priority: p })} /></Pane>,
    assign: () => <AssignPane task={raw} act={act} busy={busy} />,
    note: () => <TextPane title="Add note" label="Note" placeholder="What happened, what's next" action="Save note" busy={busy} onSave={(text) => act('task.note', { text })} />,
    unblock: () => <TextPane title="Unblock" label="What changed" placeholder="e.g. client approved the scope" action="Unblock" busy={busy} onSave={(text) => act('task.unblock', { text })} />,
    escalate: () => <TextPane title="Escalate" label="Why (optional)" placeholder="Who needs to act and by when" action="Escalate to critical" danger optional busy={busy} onSave={(text) => act('task.escalate', { text })} />,
    handoff: () => <HandoffPane task={raw} onDone={() => setPane(null)} />,
    breakdown: () => <BreakdownPane item={item} projectName={hq.projectName(raw.projectId)} act={act} busy={busy} />,
    decide: () => <DecidePane key={seed ? 'ai' : 'own'} d={raw} initial={seed} act={act} busy={busy} />,
    ai: () => <AdvicePane d={raw} act={act} busy={busy} onUse={(v) => { setSeed(v); setPane('decide'); }} />,
    delegate: () => <DelegateDecision act={act} busy={busy} />,
    mitigate: () => <TaskOutPane title={kind === 'risk' ? 'Create a mitigation task' : 'Create a chase task'} initial={kind === 'risk' ? `Mitigate risk: ${item.title}` : `Chase / renegotiate: ${item.title}`} action="Create task" busy={busy} onSave={(a) => act(`${kind}.mitigate`, a)} />,
    next: () => <NextStepPane act={act} busy={busy} />,
    touch: () => <TextPane title="Log a touch" label="What happened" placeholder="Call, email or meeting, and the outcome" action="Log touch" busy={busy} onSave={(text) => act(`${kind}.touch`, { text })} />,
    followup: () => <TaskOutPane title="Follow-up task" initial={`Follow up: ${item.title}`} action="Create task" withDate busy={busy} onSave={(a) => act(`${kind}.followup`, a)} />,
    draft: () => <DraftPane item={item} act={act} busy={busy} prompt={kind === 'client'
      ? followupDraftPrompt(raw.name, raw.pipelineStatus ? `Client status: ${raw.pipelineStatus}` : '')
      : followupDraftPrompt(raw.name, `${raw.stage || ''} deal worth ${dollars(raw.estimatedValue)}. ${raw.nextAction ? `Next step: ${raw.nextAction}.` : ''}`)} />,
  }[pane];

  return (
    <SheetFrame eyebrow={KIND_LABEL[kind]} title={item.title} tags={tags.filter(Boolean).map((t) => <Tag key={t.label} {...t} />)}>
      <Actions items={actions} />
      {paneView ? paneView() : null}
      <Facts items={facts} />
      {body}
      {more ? <Button title={more.label} variant="ghost" onPress={more.onPress} /> : null}
    </SheetFrame>
  );
}

export const goalTone = (s) => (s === 'completed' ? 'ok' : /failed|exhausted|cancel/.test(s) ? 'danger' : 'gold');
function AssignPane({ task, act, busy }) {
  const agents = useAgentOptions();
  const [person, setPerson] = useState(task.assignee || '');
  const [agent, setAgent] = useState(task.assignedAgent || 'main');
  return (
    <Pane title="Assign">
      <PersonField label="Person" value={person} onChange={setPerson} />
      <Button title="Assign person" disabled={!person.trim()} loading={busy} onPress={() => act('task.assign', { person: person.trim() })} />
      <Picker label="Or an agent" options={agents} value={agent} onChange={setAgent} />
      <Button title="Assign agent" variant="secondary" loading={busy} onPress={() => act('task.assignAgent', { agentId: agent })} />
      <T v="small" tone="muted">Assigning an agent only records who owns it. Use “Hand to agent” to start work.</T>
    </Pane>
  );
}
function DelegateDecision({ act, busy }) {
  const [person, setPerson] = useState('');
  return (
    <Pane title="Delegate">
      <PersonField label="Who prepares or decides" value={person} onChange={setPerson} />
      <T v="small" tone="muted">Moves it off your queue, back to Preparing, with the new owner.</T>
      <Button title="Delegate" disabled={!person.trim()} loading={busy} onPress={() => act('decision.delegate', { person: person.trim() }, true)} />
    </Pane>
  );
}
function NextStepPane({ act, busy }) {
  const [text, setText] = useState('');
  const [at, setAt] = useState(addDaysKey(Date.now(), 2));
  return (
    <Pane title="Next step">
      <Field label="Next step" value={text} onChangeText={setText} placeholder="e.g. Send revised proposal" />
      <DateRow label="By" value={at} onChange={setAt} clearable={false} />
      <Button title="Save next step" disabled={!text.trim()} loading={busy} onPress={() => act('opportunity.next', { text: text.trim(), date: at })} />
    </Pane>
  );
}
function Ladder({ at }) {
  const { colors, alpha } = useUIKit();
  return (
    <View style={{ gap: 6 }} accessible accessibilityLabel={`Stage ${at + 1} of ${PIPELINE_ORDER.length}: ${PIPELINE_ORDER[at] || 'other'}`}>
      <View style={{ flexDirection: 'row', gap: 3 }}>{PIPELINE_ORDER.map((s, i) => <View key={s} style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: i <= at ? colors.primary : alpha(colors.text, 0.1) }} />)}</View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><T v="caption" tone="faint">New</T><T v="caption" tone="primary">{PIPELINE_ORDER[at]}</T><T v="caption" tone="faint">Won</T></View>
    </View>
  );
}

/** The list behind a number. Tasks can be selected and changed together. */
export function ListPage({ title, items, hint }) {
  const { store, state, hq, openItem } = useBiz();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState([]);
  const [picking, setPicking] = useState(false);
  const [pane, setPane] = useState(null);
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(60);
  const [person, setPerson] = useState('');
  const live = items.map((i) => liveItem(state, i));
  const shown = q ? live.filter((i) => `${i.title} ${i.kind === 'task' ? `${hq.projectName(i.raw.projectId)} ${i.raw.assignee || ''}` : ''}`.toLowerCase().includes(q.toLowerCase())) : live;
  const selectable = shown.filter((i) => i.kind === 'task' && !isTaskDone(i.raw));
  const chosen = selectable.filter((i) => sel.includes(i.id));
  const all = selectable.length > 0 && chosen.length === selectable.length;
  const bulk = async (action, args) => {
    setBusy(true);
    await store.bulk(action, chosen.map((i) => i.raw), args);
    setBusy(false); setSel([]); setPane(null);
  };
  const n = chosen.length;
  return (
    <SheetFrame title={title} subtitle={hint || `${live.length} item${live.length === 1 ? '' : 's'}`} footer={picking ? (
      <View style={{ flex: 1, gap: 10 }}>
        {pane === 'when' && n ? <WhenPane title={`Reschedule ${n}`} days={[['Tomorrow', 1], ['Next week', 7]]} busy={busy} onPick={(a) => bulk('task.reschedule', a)} /> : null}
        {pane === 'assign' && n ? <Pane title={`Assign ${n}`}><PersonField label="Person" value={person} onChange={setPerson} /><Button title={`Assign ${n}`} disabled={!person.trim()} loading={busy} onPress={() => bulk('task.assign', { person: person.trim() })} /></Pane> : null}
        <Actions items={[
          { label: `Mark ${n || ''} done`.replace('  ', ' '), icon: 'checkmark', primary: true, disabled: !n, busy: busy && !pane, onPress: () => bulk('task.done') },
          { label: 'Reschedule', icon: 'calendar-outline', disabled: !n || busy, on: pane === 'when', onPress: () => setPane(pane === 'when' ? null : 'when') },
          { label: 'Assign', icon: 'person-outline', disabled: !n || busy, on: pane === 'assign', onPress: () => setPane(pane === 'assign' ? null : 'assign') },
        ]} />
      </View>
    ) : null}>
      {live.length > 7 ? <SearchBar value={q} onChange={setQ} placeholder={`Search ${live.length} items`} /> : null}
      {selectable.length ? (
        <Actions items={picking
          ? [{ label: all ? 'Clear selection' : `Select all ${selectable.length}`, on: all, icon: all ? 'checkmark-circle' : 'ellipse-outline', onPress: () => setSel(all ? [] : selectable.map((i) => i.id)) }, { label: 'Finish selecting', onPress: () => { setPicking(false); setSel([]); setPane(null); } }]
          : [{ label: 'Select several', icon: 'checkbox-outline', onPress: () => setPicking(true) }]} />
      ) : null}
      <View>
        {shown.slice(0, limit).map((i, n2) => <ItemRow key={`${i.kind}${i.id}`} item={i} first={!n2} selected={picking && i.kind === 'task' && !isTaskDone(i.raw) ? sel.includes(i.id) : undefined}
          onPress={() => (picking && i.kind === 'task' && !isTaskDone(i.raw) ? setSel((s) => (s.includes(i.id) ? s.filter((x) => x !== i.id) : [...s, i.id])) : openItem(i))} quick={!picking} />)}
        {!shown.length ? <Empty text={q ? 'No match' : 'Nothing here, all clear.'} /> : null}
        {shown.length > limit ? <Button title={`Show ${Math.min(60, shown.length - limit)} more of ${shown.length}`} variant="ghost" onPress={() => setLimit(limit + 60)} /> : null}
      </View>
    </SheetFrame>
  );
}

/** One HQ item as a row, with the same flags the web shows. */
export function ItemRow({ item, first, onPress, selected, quick, hideProject }) {
  const { store, state, hq, openItem } = useBiz();
  const { raw, kind } = item;
  const busy = Boolean(state.busy[item.id]);
  const props = {
    task: () => {
      const done = isTaskDone(raw);
      const late = isTaskOverdue(raw);
      return {
        dotTone: done ? 'ok' : isTaskBlocked(raw) || late ? 'danger' : raw.status === 'in_progress' ? 'gold' : raw.status === 'todo' ? 'info' : 'muted', done,
        sub: [!hideProject && hq.projectName(raw.projectId), raw.assignee || raw.assignedAgent].filter(Boolean).join(' · '),
        tags: done ? [] : [isTaskBlocked(raw) && { label: 'blocked', tone: 'danger' }, raw.dueDate && { label: fmtDue(raw), tone: late ? 'danger' : 'muted' }, taskPrio(raw) >= 2 && { label: taskPrio(raw) >= 3 ? 'critical' : 'high', tone: taskPrio(raw) >= 3 ? 'danger' : 'warn' }, raw.autonomousStatus === 'pending_approval' && { label: 'needs approval', tone: 'warn' }],
        right: quick && !done && !busy ? <BarIcon icon="checkmark" label={`Mark ${item.title} done`} onPress={() => store.perform('task.done', item)} /> : undefined,
      };
    },
    decision: () => ({ icon: 'git-compare-outline', sub: [raw.status, raw.owner].filter(Boolean).join(' · '), tags: [raw.priority && { label: raw.priority, tone: /P0/.test(raw.priority) ? 'danger' : 'warn' }, raw.decisionDeadline && { label: `by ${day(raw.decisionDeadline)}`, tone: 'gold' }] }),
    risk: () => ({ icon: 'shield-outline', tone: 'danger', sub: [raw.category, raw.owner].filter(Boolean).join(' · '), tags: [raw.riskScore && { label: `score ${raw.riskScore}`, tone: 'danger' }, raw.priority && { label: raw.priority, tone: 'warn' }] }),
    commitment: () => ({ icon: 'cash-outline', tone: 'warn', sub: [raw.direction, raw.owner].filter(Boolean).join(' · '), value: dollars(raw.remainingBalance || raw.amount), tags: [isOverdueCommitment(raw) && { label: 'overdue', tone: 'danger' }] }),
    opportunity: () => ({ icon: 'trending-up-outline', sub: [raw.stage || 'New', raw.nextAction && `next: ${raw.nextAction}`].filter(Boolean).join(' · '), value: raw.estimatedValue ? dollars(raw.estimatedValue) : undefined, tags: [raw.needsAction && { label: 'no next step', tone: 'warn' }, raw.stale && { label: 'going cold', tone: 'danger' }, raw.priority && { label: raw.priority }] }),
    client: () => ({ avatar: raw.name, sub: [raw.status, raw.pipelineStatus].filter(Boolean).join(' · ') }),
    project: () => { const s = hq.projectStats(item.id); return { icon: 'albums-outline', sub: [raw.assignedInstances?.[0], `${s.open} open`, raw.dueDate && `due ${day(raw.dueDate)}`].filter(Boolean).join(' · '), value: typeof raw.progress === 'number' ? `${raw.progress}%` : undefined, tags: [s.blockers > 0 && { label: `${s.blockers} blocker${s.blockers > 1 ? 's' : ''}`, tone: 'danger' }] }; },
  }[kind]();
  return <Row first={first} title={item.title} busy={busy} selected={selected} onPress={onPress || (() => openItem(item))} label={`${KIND_LABEL[kind]}: ${item.title}`} {...props} />;
}

export function DelegatePage({ tasks }) {
  const { store, hq, state, back, leave, navigation } = useBiz();
  const agents = useAgentOptions();
  const [sel, setSel] = useState(tasks.map((t) => t.id));
  const [agentId, setAgent] = useState('main');
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState(null);
  const n = sel.length;
  const start = async () => {
    setRunning(true);
    setResults(await store.handOff(tasks.filter((t) => sel.includes(t.id)), { mode: 'goal', agentId, context: '', projectName: hq.projectName }));
    setRunning(false);
  };
  if (results) {
    return (
      <SheetFrame eyebrow="Delegate to agents" title={`${results.filter((r) => r.ok).length} of ${results.length} started`} footer={<><WideButton title="View goal runs" variant="secondary"  onPress={() => leave(() => navigation.navigate('GoalsModal'))} /><WideButton title="Done"  onPress={back} /></>}>
        <View>{results.map((r, i) => <Row key={r.id} first={!i} lines={2} title={tasks.find((t) => t.id === r.id)?.title} sub={r.msg} tags={[{ label: r.ok ? 'started' : 'failed', tone: r.ok ? 'ok' : 'danger' }]} />)}</View>
      </SheetFrame>
    );
  }
  return (
    <SheetFrame eyebrow="Delegate to agents" title="Hand the rest to agents?" footer={<><WideButton title="Cancel" variant="ghost"  disabled={running} onPress={back} /><WideButton title={running ? 'Starting…' : `Start ${n} goal run${n === 1 ? '' : 's'}`}  loading={running} disabled={!n} onPress={start} /></>}>
      <T v="small" tone="muted">These tasks don't need your judgement. Each becomes a goal run that keeps going until a judge sees evidence it's done. Decisions, approvals, contracts and payments are never proposed. Nothing starts until you confirm.</T>
      <View>{tasks.map((t, i) => <Row key={t.id} first={!i} title={t.title} sub={hq.projectName(t.projectId)} tags={[isTaskOverdue(t) ? { label: 'overdue', tone: 'danger' } : isTaskBlocked(t) && { label: 'blocked', tone: 'danger' }]} selected={sel.includes(t.id)} busy={Boolean(state.busy[t.id])} onPress={() => !running && setSel((s) => (s.includes(t.id) ? s.filter((x) => x !== t.id) : [...s, t.id]))} />)}</View>
      <Picker label="Agent" options={agents} value={agentId} onChange={setAgent} />
    </SheetFrame>
  );
}

export function RecapPage() {
  const { store, hq, openItem } = useBiz();
  const p = hq.progress;
  const text = recapText(hq);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    await store.act('notes.create', { name: `HQ recap ${dayKey(Date.now())}`, body: text, tags: ['hq-recap', 'daily-report'], category: 'report' }, 'Recap saved to Notes');
    setBusy(false);
  };
  return (
    <SheetFrame eyebrow="End of day" title={p.hitToday ? 'Target hit, nice work' : `${p.today} of ${p.target} done today`} footer={<><WideButton title="Copy" variant="secondary" icon="copy-outline"  onPress={() => Clipboard.setStringAsync(text).then(() => store.toast('Recap copied'), () => store.toast("Couldn't copy", 'err'))} /><WideButton title="Save to Notes"  loading={busy} onPress={save} /></>}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
        <Ring pct={p.pct} size={76}><T v="metricSmall">{p.today}</T></Ring>
        <View style={{ flex: 1, gap: 4 }}><T v="bodyStrong">{p.streak}-day streak</T><T v="small" tone="muted">{p.week} finished this week{p.bulkWeek ? `, plus ${p.bulkWeek} bulk changes that are not counted` : ''}</T></View>
      </View>
      {hq.deltas.length ? <Block title="Since this morning"><View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{hq.deltas.map((d) => <Tag key={d.key} label={`${METRIC_LABEL[d.key]} ${d.from} → ${d.to}`} tone={d.change < 0 ? 'ok' : 'danger'} />)}</View></Block> : null}
      <Block title="Done today">{p.todayEvents.length ? <View>{p.todayEvents.map((e, i) => <Row key={e.id || i} first={!i} title={e.title} sub={EVENT_LABEL[e.kind] || e.kind} value={new Date(e.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} />)}</View> : <T v="small" tone="muted">Nothing completed yet today.</T>}</Block>
      <Block title="Carry into tomorrow">{hq.nextActions.length ? <View>{hq.nextActions.slice(0, 3).map((a, i) => <Row key={a.item.id} first={!i} title={a.item.title} sub={a.reason} onPress={() => openItem(a.item)} />)}</View> : <T v="small" tone="muted">Nothing urgent is waiting.</T>}</Block>
    </SheetFrame>
  );
}

export function SettingsPage() {
  const { store, state, hq, back } = useBiz();
  const [target, setTarget] = useState(String(hq.progress.target));
  const [parent, setParent] = useState(hq.parentId || '');
  const [busy, setBusy] = useState(false);
  const n = Number(target);
  const ok = Number.isInteger(n) && n >= 1 && n <= 100;
  const save = async () => { setBusy(true); const done = await store.saveSettings({ dailyTarget: n, parentProjectId: parent || null }); setBusy(false); if (done) back(); };
  return (
    <SheetFrame title="Targets and sources" footer={<WideButton title="Save" disabled={!ok} loading={busy} onPress={save} />}>
      <Field label="Daily completion target" value={target} onChangeText={setTarget} keyboardType="number-pad" mono error={ok ? undefined : 'A whole number from 1 to 100'} helper="Tasks, decisions, risks and commitments all count. A streak is days at or over this number." />
      <Picker label="Business parent project" value={parent} onChange={setParent} options={[{ key: '', label: `Auto-detect (${hq.detectedParentId ? hq.projectName(hq.detectedParentId) : 'none found'})` }, ...state.projects.filter((p) => !p.parentProjectId).map((p) => ({ key: p.id, label: p.name }))]} />
      <T v="small" tone="muted">The project whose child boards are named Clients, Opportunities, Risks, Decisions, Commitments and CEO Queue.</T>
    </SheetFrame>
  );
}

/** Quick task. The due date is a second call, as on the web: create takes none. */
export function TaskFormPage({ projectId }) {
  const { store, hq, state, back } = useBiz();
  const options = projectId && !hq.taskProjects.some((p) => p.id === projectId) ? [{ id: projectId, name: hq.projectName(projectId) }, ...hq.taskProjects] : hq.taskProjects;
  const [v, setV] = useState({ title: '', notes: '', due: '', priority: 'medium', pid: projectId || options[0]?.id || '', person: '' });
  const set = (k) => (x) => setV((p) => ({ ...p, [k]: x }));
  const save = async () => {
    store.setBusy('new-task', true);
    const extra = { ...(v.due ? { dueDate: v.due } : {}), ...(v.person.trim() ? { assignee: v.person.trim() } : {}) };
    const steps = [{ method: 'kanban.tasks.create', params: { projectId: v.pid, title: v.title.trim(), description: v.notes.trim(), priority: v.priority, status: 'todo' } }];
    if (Object.keys(extra).length) steps.push({ method: 'kanban.tasks.update', params: (prev) => { const id = prev?.id ?? prev?.task?.id; if (!id) throw new Error('the gateway returned no task id'); return { id, patch: extra }; } });
    const r = await store.runPlan({ steps });
    store.setBusy('new-task', false);
    if (r.results.length) store.loadBoard();
    if (r.ok || r.results.length) { store.toast(r.ok ? 'Task created' : `Task created, but its date or owner was not saved: ${r.error}`, r.ok ? 'ok' : 'err'); back(); } else store.toast(`Couldn't create the task: ${r.error}`, 'err');
  };
  return (
    <SheetFrame title="New task" footer={<WideButton title="Create task"  disabled={!v.title.trim() || !v.pid} loading={Boolean(state.busy['new-task'])} onPress={save} />}>
      <Field label="What needs doing" value={v.title} onChangeText={set('title')} autoFocus />
      <Picker label="Project" options={options.map((p) => ({ key: p.id, label: p.name }))} value={v.pid} onChange={set('pid')} />
      <DateRow label="Due" value={v.due} onChange={set('due')} />
      <Choices label="Priority" options={['low', 'medium', 'high', 'critical'].map((p) => ({ key: p, label: p }))} value={v.priority} onChange={set('priority')} />
      <PersonField label="Owner (optional)" value={v.person} onChange={set('person')} />
      <Field label="Notes (optional)" value={v.notes} onChangeText={set('notes')} multiline rows={3} />
    </SheetFrame>
  );
}

/** One agent run: what it is doing, what it did, and where it happens. */
export function RunPage({ runId }) {
  const { state, leave, navigation, openItem } = useBiz();
  const r = (state.runs || []).find((x) => x.runId === runId);
  if (!r) return <SheetFrame title="Agent run"><Empty text="This run is no longer listed." icon="flash-off-outline" /></SheetFrame>;
  const task = r.kanbanTaskId && state.tasks.find((t) => t.id === r.kanbanTaskId);
  return (
    <SheetFrame eyebrow="Agent run" title={r.label || 'Agent'} tags={<Tag label={r.status} tone={runTone(r.status)} />} footer={<WideButton title="Open agents" variant="secondary"  onPress={() => leave(() => navigation.navigate('AgentsModal'))} />}>
      <Facts items={[
        { label: 'Now', value: r.lastActivity?.label }, { label: 'Progress', value: typeof r.progress === 'number' && r.progress > 0 ? `${Math.round(r.progress <= 1 ? r.progress * 100 : r.progress)}%` : undefined },
        { label: 'Started', value: r.startedAt ? relTime(r.startedAt) : undefined }, { label: 'Last update', value: r.lastUpdateAt ? relTime(r.lastUpdateAt) : undefined },
        { label: 'Files touched', value: r.filesTouchedCount }, { label: 'Runs on', value: r.coderBackend },
        task && { label: 'Task', value: task.title, onPress: () => openItem(taskItem(task)) },
      ]} />
      <Block title="Latest updates">{r.recentUpdates?.length ? <View>{[...r.recentUpdates].reverse().map((u, i) => <Row key={i} first={!i} lines={4} title={u.message} sub={relTime(u.timestamp)} />)}</View> : null}</Block>
      <Block title="Brief">{(r.task || '').slice(0, 1800)}</Block>
    </SheetFrame>
  );
}
export const runTone = (s) => (/running|active|progress|pending|queued|working/i.test(s || '') ? 'gold' : /complete|done|ok|success/i.test(s || '') ? 'ok' : /fail|error|timeout|killed/i.test(s || '') ? 'danger' : 'muted');
export const isRunning = (r) => runTone(r.status) === 'gold';
