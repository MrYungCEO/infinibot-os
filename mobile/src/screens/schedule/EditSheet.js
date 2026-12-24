/** Create and edit: event, reminder, agent prompt, workflow or task, with a live preview of when it runs. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Switch } from '../../ui-kit/Switch';
import { Ionicons } from '@expo/vector-icons';
import { withAlpha } from '../../theme/color-utils';
import { nativeHaptic } from '../../lib/native-haptic';
import { BottomSheet, Button, Field, useUIKit } from '../../ui-kit';
import { DatePickerPanel } from '../../components/DatePicker';
import { DOW, dow3, fmtDay, fmtMin, fmtMs, hm, parseDay, parseHm, partsAt, relTime, tzLabel, validTz, ymd } from './time';
import { MODES, cadenceFrom } from './recur';
import { REPEATS, TYPES, saveOps } from './edit';
import { Group, Picks } from './parts';
import { themedStyles } from '../../theme/themed-styles';

const ALERTS = [[0, 'At start'], [5, '5 min'], [10, '10 min'], [15, '15 min'], [30, '30 min'], [60, '1 hour'], [1440, '1 day']];
const EVERY = [[5, '5 min'], [15, '15 min'], [30, '30 min'], [60, '1 hour'], [180, '3 hours'], [360, '6 hours'], [720, '12 hours'], [1440, '1 day'], [10080, '1 week']];

export function EditSheet({ form, onClose, onSave, ctx, send, side, calendars, google, lists, saving, onNeed }) {
  const { colors, type } = useUIKit();
  const { tz, ownerTz, h24, today, now } = ctx;
  const [f, setF] = useState(form);
  const [pick, setPick] = useState(null);
  const [error, setError] = useState(null);
  const [adv, setAdv] = useState(false);
  const [zone, setZone] = useState(null); // typed timezone, null = one of the chips
  const last = useRef(form);
  useEffect(() => { if (form) { last.current = form; setF(form); setPick(null); setError(null); setAdv(false); setZone(null); } }, [form]);
  useEffect(() => { if (f && ['prompt', 'workflow', 'reminder'].includes(f.type)) onNeed(); }, [f?.type]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p) => { setError(null); setF((x) => ({ ...x, ...p })); };
  const cad = (p) => { setError(null); setF((x) => ({ ...x, cadence: { ...x.cadence, ...p } })); };
  const setAdvF = (p) => setF((x) => ({ ...x, adv: { ...x.adv, ...p } }));
  const cur = f || last.current;
  const isJob = cur && ['reminder', 'prompt', 'workflow'].includes(cur.type);

  // The gateway reads the schedule back, so what is shown is what will run.
  const c = isJob ? cadenceFrom(cur.cadence, { tz: cur.cadence.mode === 'once' ? tz : cur.cadence.tz || ownerTz || tz, now }) : null;
  const key = c?.cadence && cur.cadence.mode !== 'once' ? JSON.stringify(c.cadence) : null;
  const [prev, setPrev] = useState(null);
  useEffect(() => {
    setPrev(null);
    if (!key || !form) return undefined;
    let live = true;
    const t = setTimeout(() => send('schedules.preview', { cadence: JSON.parse(key) }).then((p) => live && setPrev(p), () => {}), 250);
    return () => { live = false; clearTimeout(t); };
  }, [key, form]); // eslint-disable-line react-hooks/exhaustive-deps

  const cals = useMemo(() => [['infinibot', 'InfiniBot', null, '#7FB2FF'], ...(google === 'on' ? (calendars || []).filter((x) => ['owner', 'writer'].includes(x.accessRole)).map((x) => [x.id, x.summaryOverride || x.summary, null, x.backgroundColor]) : [])], [calendars, google]);
  if (!cur) return <BottomSheet visible={false} onClose={onClose} side={side} />;
  const editing = !!cur.edit;
  const save = () => {
    const bad = isJob && !cur.cronOnly && cur.cadence.mode === 'cron' && prev && !prev.ok ? prev.error : null;
    const s = bad ? { error: bad } : saveOps(cur, { tz, ownerTz, workflows: lists.workflows || [], now: Date.now(), h24 });
    if (s.error) { setError(s.error); nativeHaptic('error'); return; }
    onSave(cur, s, setError);
  };
  const moveStart = (day, min) => {
    const len = (cur.endDay - cur.day) * 1440 + cur.endMin - cur.min;
    const e = min + len;
    set({ day, min, endDay: cur.allDay ? day + cur.endDay - cur.day : day + Math.floor(e / 1440), endMin: cur.allDay ? cur.endMin : ((e % 1440) + 1440) % 1440 });
  };
  const When = ({ k, label, day, min, time = true }) => (
    <Pressable onPress={() => setPick(pick === k ? null : k)} accessibilityRole="button" accessibilityLabel={`${label}: ${fmtDay(day, { long: true })}${time ? `, ${fmtMin(min, h24)}` : ''}. Change`} testID={`cal-when-${k}`} style={[styles.when, { borderColor: pick === k ? withAlpha(colors.primary, 0.6) : colors.border, backgroundColor: colors.inputBg }]}>
      <Text style={[type.caption, { color: colors.textMuted }]}>{label}</Text>
      <Text numberOfLines={1} style={[type.bodyStrong, { color: colors.text }]}>{fmtDay(day, { today })}{time ? `, ${fmtMin(min, h24)}` : ''}</Text>
    </Pressable>
  );
  const panel = (k, day, min, time, done) => (pick === k ? (
    <DatePickerPanel date={ymd(day)} time={time ? hm(min) : null} allowTime={time} onCancel={() => setPick(null)} onDone={(v) => { const d = parseDay(v.date); if (d !== null) done(d, parseHm(v.time) ?? min); setPick(null); }} testID="cal-picker" />
  ) : null);
  const title = editing ? { event: 'Edit event', reminder: 'Edit reminder', prompt: 'Edit job', workflow: 'Edit workflow run', task: 'Edit task' }[cur.type] : 'New';
  const m = cur.cadence.mode;

  return (
    <BottomSheet visible={!!form} onClose={onClose} title={title} side={side} maxHeightRatio={0.92} testID="cal-edit-sheet"
      subtitle={cur.type === 'task' || cur.allDay ? null : `Times in ${tzLabel(isJob && m !== 'once' && cur.cadence.tz ? cur.cadence.tz : tz, now)}`}
      footer={<View style={{ flex: 1, gap: 8 }}>
        {error ? <View style={styles.err} accessibilityRole="alert"><Ionicons name="alert-circle" size={16} color={colors.error} /><Text style={[type.small, { color: colors.error, flex: 1 }]}>{error}</Text></View> : null}
        <Button title={editing ? 'Save' : { event: 'Add event', reminder: 'Set reminder', prompt: 'Schedule prompt', workflow: 'Schedule workflow', task: 'Add task' }[cur.type]} fullWidth loading={saving} onPress={save} testID="cal-save" />
      </View>}
    >
      {!editing ? <Picks label="What to add" options={TYPES} value={cur.type} onChange={(t) => set({ type: t })} /> : null}

      {cur.type === 'event' ? (
        <>
          <Field value={cur.title} onChangeText={(v) => set({ title: v })} placeholder="Event name" accessibilityLabel="Event name" autoFocus={!editing && !cur.title} returnKeyType="done" testID="cal-title" />
          <Row label="All day" colors={colors} type={type}><Tog value={cur.allDay} onChange={(v) => set({ allDay: v, endDay: Math.max(cur.day, cur.endDay) })} label="All day" colors={colors} /></Row>
          <View style={styles.two}><When k="start" label="Starts" day={cur.day} min={cur.min} time={!cur.allDay} /><When k="end" label="Ends" day={cur.endDay} min={cur.endMin} time={!cur.allDay} /></View>
          {panel('start', cur.day, cur.min, !cur.allDay, moveStart)}
          {panel('end', cur.endDay, cur.endMin, !cur.allDay, (d, mm) => set({ endDay: d, endMin: mm }))}
          {!cur.allDay && pick === null ? <Picks label="Length" options={[[15, '15 min'], [30, '30 min'], [60, '1 h'], [90, '1.5 h'], [120, '2 h']]} value={(cur.endDay - cur.day) * 1440 + cur.endMin - cur.min} onChange={(v) => set({ endDay: cur.day + Math.floor((cur.min + v) / 1440), endMin: (cur.min + v) % 1440 })} /> : null}
          {!editing && cals.length > 1 ? <Group label="Calendar"><Picks options={cals} value={cur.calendarId} onChange={(v) => set({ calendarId: v, channels: [] })} /></Group> : null}
          <Field icon="location-outline" value={cur.location} onChangeText={(v) => set({ location: v })} placeholder="Place or call link" accessibilityLabel="Place or call link" />
          {cur.calendarId !== 'infinibot' ? (
            <>
              <Field icon="people-outline" value={cur.guests} onChangeText={(v) => set({ guests: v })} placeholder="Guests (emails)" accessibilityLabel="Guests" autoCapitalize="none" keyboardType="email-address" />
              {!editing ? <Group label="Repeats"><Picks options={REPEATS} value={cur.repeat} onChange={(v) => set({ repeat: v })} /></Group> : null}
            </>
          ) : null}
          {!cur.allDay ? (
            <Group label="Remind me">
              <Picks many options={[...(cur.calendarId !== 'infinibot' ? [['popup', 'Popup', 'notifications-outline'], ['email', 'Email', 'mail-outline']] : []), ['telegram', 'Telegram', 'paper-plane-outline']]} value={cur.channels} onChange={(v) => set({ channels: v, keepAlerts: false })} />
              {cur.channels.length ? <Picks options={ALERTS} value={cur.alert} onChange={(v) => set({ alert: v, keepAlerts: false })} /> : <Text style={[type.small, { color: colors.textMuted }]}>{cur.calendarId === 'infinibot' ? 'InfiniBot already sends a message 15 minutes and 1 minute before.' : 'Uses your Google Calendar default.'}</Text>}
            </Group>
          ) : null}
          <Field value={cur.notes} onChangeText={(v) => set({ notes: v })} placeholder="Notes" accessibilityLabel="Notes" multiline rows={3} />
        </>
      ) : null}

      {cur.type === 'task' ? (
        <>
          <Field value={cur.title} onChangeText={(v) => set({ title: v })} placeholder="What needs doing" accessibilityLabel="Task name" autoFocus={!editing} testID="cal-title" />
          <When k="due" label="Due" day={cur.day} time={false} />
          {panel('due', cur.day, 0, false, (d) => set({ day: d }))}
          <Field value={cur.notes} onChangeText={(v) => set({ notes: v })} placeholder="Notes" accessibilityLabel="Notes" multiline rows={3} />
        </>
      ) : null}

      {isJob ? (
        <>
          {cur.type === 'reminder' ? <Field value={cur.title} onChangeText={(v) => set({ title: v })} placeholder="Remind me to…" accessibilityLabel="Reminder" autoFocus={!editing} testID="cal-title" /> : null}
          {cur.type === 'prompt' && !cur.cronOnly ? (
            <>
              <Field value={cur.message} onChangeText={(v) => set({ message: v })} placeholder="What should the agent do?" accessibilityLabel="Prompt" multiline rows={4} autoFocus={!editing} testID="cal-prompt" />
              <Field value={cur.title} onChangeText={(v) => set({ title: v })} placeholder="Name (optional)" accessibilityLabel="Name" />
            </>
          ) : null}
          {cur.type === 'workflow' ? (
            lists.workflows ? lists.workflows.length ? <Group label="Workflow"><Picks options={lists.workflows.slice(0, 40).map((w) => [w.id, w.name])} value={cur.workflowId} onChange={(v) => set({ workflowId: v })} /></Group>
              : <Text style={[type.small, { color: colors.textMuted }]}>{lists.error || 'No saved workflows yet. Build one on the Workflows page first.'}</Text>
              : <Text style={[type.small, { color: colors.textMuted }]}>Loading workflows…</Text>
          ) : null}
          {cur.cronOnly ? <Text style={[type.small, { color: colors.textMuted }]}>Only the schedule of this agent task can be changed here.</Text> : null}

          <Group label="When">
            <Picks options={cur.cronOnly ? MODES.filter(([k]) => !['once', 'interval'].includes(k)) : MODES} value={m} onChange={(v) => cad({ mode: v })} />
            {m === 'once' ? <View style={{ gap: 12 }}><When k="once" label="Runs" day={cur.cadence.day} min={cur.cadence.min} />{panel('once', cur.cadence.day, cur.cadence.min, true, (d, mm) => cad({ day: d, min: mm }))}</View> : null}
            {m === 'weekly' ? (
              <View style={styles.week}>{[1, 2, 3, 4, 5, 6, 0].map((d) => {
                const on = cur.cadence.days.includes(d);
                return <Pressable key={d} onPress={() => cad({ days: on ? cur.cadence.days.filter((x) => x !== d) : [...cur.cadence.days, d] })} accessibilityRole="checkbox" aria-checked={on} accessibilityLabel={DOW[d]} style={[styles.dayBtn, { borderColor: on ? withAlpha(colors.primary, 0.65) : withAlpha(colors.text, 0.14), backgroundColor: on ? withAlpha(colors.primary, 0.14) : 'transparent' }]}><Text style={[type.smallStrong, { color: on ? colors.primary : colors.textSecondary }]}>{dow3(d).slice(0, 2)}</Text></Pressable>;
              })}</View>
            ) : null}
            {m === 'monthly' ? <Step label="Day of the month" text={String(cur.cadence.dom)} onStep={(d) => cad({ dom: ((cur.cadence.dom - 1 + d + 31) % 31) + 1 })} small={1} big={7} colors={colors} type={type} /> : null}
            {['daily', 'weekdays', 'weekly', 'monthly'].includes(m) ? <Step label="Time" text={fmtMin(cur.cadence.min, h24)} onStep={(d) => cad({ min: (cur.cadence.min + d + 1440) % 1440 })} small={15} big={60} colors={colors} type={type} units={['15', '1 h']} /> : null}
            {m === 'interval' ? <Picks label="Every" options={EVERY.some(([v]) => v === cur.cadence.every) ? EVERY : [[cur.cadence.every, `${cur.cadence.every} min`], ...EVERY]} value={cur.cadence.every} onChange={(v) => cad({ every: v })} /> : null}
            {m === 'cron' ? <Field mono value={cur.cadence.expr} onChangeText={(v) => cad({ expr: v })} placeholder="0 9 * * 1-5" accessibilityLabel="Cron expression" helper="minute  hour  day  month  weekday" autoCapitalize="none" autoCorrect={false} error={prev && !prev.ok ? prev.error : undefined} /> : null}
          </Group>
          {m !== 'once' && m !== 'interval' ? (
            <Group label="Timezone">
              <Picks options={[...new Set([cur.cadence.tz || ownerTz || tz, ownerTz, tz].filter(validTz))].map((z) => [z, tzLabel(z, now)]).concat([['', 'Other']])} value={zone === null ? cur.cadence.tz || ownerTz || tz : ''} onChange={(v) => { if (v) { setZone(null); cad({ tz: v, noTz: false }); } else setZone(''); }} />
              {zone !== null ? <Field value={zone} onChangeText={(v) => { setZone(v); if (validTz(v.trim())) cad({ tz: v.trim(), noTz: false }); }} placeholder="Europe/Berlin" accessibilityLabel="Other timezone" autoCapitalize="none" autoCorrect={false} helper={validTz(zone.trim()) ? tzLabel(zone.trim(), now) : 'Continent/City, as in Europe/Berlin'} testID="cal-zone" /> : null}
            </Group>
          ) : null}
          {c?.error && m !== 'cron' ? <Text style={[type.small, { color: colors.warning || colors.textMuted }]}>{c.error}</Text>
            : prev?.ok ? <View style={[styles.prev, { borderColor: withAlpha(colors.primary, 0.3) }]}><Text style={[type.bodyStrong, { color: colors.text }]}>{prev.label}</Text><Text style={[type.small, { color: colors.textSecondary }]}>Next: {(prev.upcoming || []).slice(0, 3).map((t) => `${fmtDay(partsAt(t, tz).day, { today })} ${fmtMs(t, tz, h24)}`).join(' · ')}</Text></View>
              : m === 'once' && c?.cadence ? <Text style={[type.small, { color: colors.textMuted }]}>Runs once, {relTime(c.cadence.atMs, now)}.</Text> : null}

          {cur.type === 'reminder' && !editing ? <Group label="Send to"><Picks options={[['telegram', 'Telegram', 'paper-plane-outline'], ['chat', 'Main chat', 'chatbubble-ellipses-outline']]} value={cur.via} onChange={(v) => set({ via: v })} /></Group> : null}
          {cur.type !== 'reminder' && !cur.cronOnly ? (
            <>
              {lists.agents?.length ? <Group label="Agent"><Picks options={[['', 'Default'], ...lists.agents.map((a) => [a.id, a.name || a.id])]} value={cur.agentId} onChange={(v) => set({ agentId: v })} /></Group> : null}
              <Pressable onPress={() => setAdv((v) => !v)} accessibilityRole="button" aria-expanded={adv} style={styles.more} testID="cal-advanced"><Text style={[type.smallStrong, { color: colors.textSecondary, flex: 1 }]}>Delivery and model</Text><Ionicons name={adv ? 'chevron-up' : 'chevron-down'} size={17} color={colors.textMuted} /></Pressable>
              {adv ? (
                <View style={{ gap: 12 }}>
                  <Row label="Send the answer to a channel" colors={colors} type={type}><Tog value={cur.adv.deliver} onChange={(v) => setAdvF({ deliver: v })} label="Send the answer to a channel" colors={colors} /></Row>
                  {cur.adv.deliver ? (
                    <>
                      <Picks label="Channel" options={[['last', 'Last used'], ['telegram', 'Telegram'], ['discord', 'Discord'], ['slack', 'Slack'], ['whatsapp', 'WhatsApp'], ...(['last', 'telegram', 'discord', 'slack', 'whatsapp'].includes(cur.adv.channel) ? [] : [[cur.adv.channel, cur.adv.channel]])]} value={cur.adv.channel} onChange={(v) => setAdvF({ channel: v })} />
                      <Field value={cur.adv.to} onChangeText={(v) => setAdvF({ to: v })} placeholder="Chat or channel id (optional)" accessibilityLabel="Deliver to" autoCapitalize="none" />
                      <Row label="Keep the job OK if sending fails" colors={colors} type={type}><Tog value={cur.adv.bestEffortDeliver} onChange={(v) => setAdvF({ bestEffortDeliver: v })} label="Keep the job OK if sending fails" colors={colors} /></Row>
                    </>
                  ) : null}
                  <Field value={cur.adv.model} onChangeText={(v) => setAdvF({ model: v })} placeholder="Model (agent default)" accessibilityLabel="Model" autoCapitalize="none" autoCorrect={false} />
                  <Group label="Thinking"><Picks options={[['', 'Default'], ['off', 'Off'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]} value={cur.adv.thinking} onChange={(v) => setAdvF({ thinking: v })} /></Group>
                  <Field value={cur.adv.timeoutSeconds} onChangeText={(v) => setAdvF({ timeoutSeconds: v.replace(/\D/g, '') })} placeholder="Time limit in seconds (none)" accessibilityLabel="Time limit in seconds" keyboardType="number-pad" />
                  <Group label="Post to main chat"><Picks options={[['summary', 'Summary'], ['full', 'Full answer']]} value={cur.adv.postToMainMode} onChange={(v) => setAdvF({ postToMainMode: v })} /></Group>
                  <Field value={cur.adv.postToMainPrefix} onChangeText={(v) => setAdvF({ postToMainPrefix: v })} placeholder="Start that message with (optional)" accessibilityLabel="Main chat prefix" />
                  <Group label="Start"><Picks options={[['now', 'On time'], ['next-heartbeat', 'With the next heartbeat']]} value={cur.adv.wakeMode} onChange={(v) => setAdvF({ wakeMode: v })} /></Group>
                  {cur.type === 'prompt' ? <Field value={cur.notes} onChangeText={(v) => set({ notes: v })} placeholder="Description" accessibilityLabel="Description" /> : null}
                </View>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
    </BottomSheet>
  );
}

const Row = ({ label, children, colors, type }) => <View style={styles.row}><Text style={[type.body, { color: colors.text, flex: 1 }]}>{label}</Text>{children}</View>;
export const Tog = ({ value, onChange, label, colors }) => <Switch value={!!value} onValueChange={onChange} accessibilityLabel={label} trackColor={{ false: withAlpha(colors.text, 0.16), true: withAlpha(colors.primary, 0.5) }} thumbColor={value ? colors.primary : '#B9BBC0'} activeThumbColor={colors.primary} />;
function Step({ label, text, onStep, small, big, units, colors, type }) {
  const b = (d, t) => <Pressable key={t} onPress={() => { nativeHaptic('selection'); onStep(d); }} accessibilityRole="button" accessibilityLabel={`${label} ${d > 0 ? 'later by' : 'earlier by'} ${t.slice(1)}`} style={({ pressed }) => [styles.stepBtn, pressed && { backgroundColor: withAlpha(colors.text, 0.08) }]}><Text style={[type.smallStrong, { color: colors.textSecondary }]}>{t}</Text></Pressable>;
  const [s, g] = units || [String(small), String(big)];
  return (
    <View style={[styles.step, { borderColor: colors.border, backgroundColor: colors.inputBg }]} accessibilityLabel={`${label}: ${text}`}>
      {b(-big, `−${g}`)}{b(-small, `−${s}`)}
      <Text style={[type.h3, { color: colors.text, flex: 1, textAlign: 'center' }]}>{text}</Text>
      {b(small, `+${s}`)}{b(big, `+${g}`)}
    </View>
  );
}

const styles = themedStyles(() => ({
  two: { flexDirection: 'row', gap: 8 },
  when: { flex: 1, minHeight: 54, borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 40, gap: 12 },
  err: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  week: { flexDirection: 'row', gap: 4, marginVertical: 4 },
  dayBtn: { flex: 1, height: 44, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  step: { flexDirection: 'row', alignItems: 'center', height: 48, borderRadius: 12, borderWidth: 1, marginTop: 4, paddingHorizontal: 2 },
  stepBtn: { width: 48, height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  prev: { borderWidth: 1, borderStyle: 'dashed', borderRadius: 12, padding: 12, gap: 2 },
  more: { flexDirection: 'row', alignItems: 'center', minHeight: 44 },
}));
