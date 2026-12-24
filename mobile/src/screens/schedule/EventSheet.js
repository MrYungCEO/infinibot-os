/** Full details of one item, and everything that can be done with it. */
import React, { useEffect, useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { withAlpha } from '../../theme/color-utils';
import { BottomSheet, Skeleton, useUIKit } from '../../ui-kit';
import { DAY, MIN, deviceTz, fmtDay, fmtDur, fmtMs, fmtRange, partsAt, relTime, tzCity } from './time';
import { ENTRY_LABEL, SOURCE, entrySrc, matchRun, nextText, postState } from './model';
import { rules } from './move';
import { occurrences } from './recur';
import { itemIcon, tint } from './look';
import { Act, Line } from './parts';
import { themedStyles } from '../../theme/themed-styles';

const strip = (s) => String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
const link = (s) => /https?:\/\/[^\s<>"]+/.exec(String(s || ''))?.[0];
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function whenText(item, { tz, h24, today, now }) {
  if (item.allDay) return item.d0 === item.d1 ? fmtDay(item.d0, { long: true }) : `${fmtDay(item.d0)} – ${fmtDay(item.d1)}`;
  const a = partsAt(item.start, tz);
  if (item.point) return `${fmtDay(a.day, { long: true })}, ${fmtMs(item.start, tz, h24)}`;
  const b = partsAt(item.end, tz);
  return a.day === b.day ? `${fmtDay(a.day, { long: true })}, ${fmtRange(a.min, b.min, h24)}` : `${fmtDay(a.day)}, ${fmtMs(item.start, tz, h24)} – ${fmtDay(b.day)}, ${fmtMs(item.end, tz, h24)}`;
}

export function EventSheet({ item, onClose, ctx, send, side, calendars, agents, busy, on }) {
  const { colors, type } = useUIKit();
  const { tz, h24, now, today, online, ownerTz } = ctx;
  const r = item?.ref || {};
  const entry = item?.entryId ? r : null;
  const [hist, setHist] = useState(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    setHist(null);
    setAll(false);
    if (!entry || !online || !(r.actions || []).includes('history')) return undefined;
    let live = true;
    send('schedules.history', { id: r.id, limit: 30 }).then((h) => live && setHist(h.runs || []), () => live && setHist([]));
    return () => { live = false; };
  }, [item?.key, r.lastRunAtMs]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!item) return <BottomSheet visible={false} onClose={onClose} side={side} />;

  const c = tint(item);
  const rule = rules(item, ctx);
  const can = (a) => (r.actions || []).includes(a);
  const job = r.job;
  const run = entry && item.past && !item.whole ? matchRun(hist, item.start) : null;
  const other = entry && (r.cadence?.tz || r.tz) && (r.cadence?.tz || r.tz) !== tz && item.start !== Infinity ? r.cadence.tz || r.tz : null;
  const meet = item.kind === 'google' ? r.hangoutLink || r.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video')?.uri || link(r.location) || link(r.description) : item.kind === 'booking' ? r.joinUrl : link(r.location);
  const next = entry && r.enabled ? (r.cadence?.kind === 'event' ? r.upcoming || [] : occurrences(r, now, now + 400 * DAY, { ownerTz, now }).slice(0, 4)) : [];
  const bodyText = item.kind === 'booking' ? r.notes : entry ? (r.workflowId ? '' : job?.payload?.message || job?.payload?.text || '') : strip(r.description);
  const agent = entry && (agents || []).find((a) => a.id === (job?.agentId || r.owner));
  const editable = item.kind === 'google' ? item.writable && item.organizer : item.kind === 'local' || item.kind === 'task' || (entry && ((r.source === 'cron' && job) || (r.source === 'reminder' && r.alert && !item.past) || r.source === 'scheduled-task'));
  const deletable = item.kind === 'local' || (item.kind === 'google' && item.writable) || (item.kind === 'booking' && ['pending', 'confirmed'].includes(r.status)) || (item.kind === 'post' && !['posted', 'posting'].includes(item.state)) || (entry && can('delete'));
  const over = item.kind === 'booking' && item.end < now;

  return (
    <BottomSheet visible onClose={onClose} side={side} maxHeightRatio={0.86} testID="cal-event" scroll
      headerRight={null}
    >
      <View style={styles.top}>
        <View style={[styles.badge, { backgroundColor: withAlpha(c, 0.16) }]}><Ionicons name={SOURCE[item.src]?.icon || itemIcon(item)} size={20} color={c} /></View>
        <View style={styles.flex}>
          <Text style={[type.h2, { color: colors.text }]} accessibilityRole="header">{item.title}</Text>
          <Text style={[type.small, { color: colors.textSecondary }]}>{entry ? ENTRY_LABEL[r.source] && entrySrc(r) !== 'workflow' ? ENTRY_LABEL[r.source] : 'Workflow' : item.kind === 'google' ? (calendars || []).find((x) => x.id === r.calendarId)?.summary || 'Google Calendar' : item.kind === 'local' ? 'InfiniBot calendar' : item.kind === 'post' ? 'Content Studio' : item.kind === 'calendly' ? 'Calendly' : SOURCE[item.src].label.replace(/s$/, '')}{item.repeating && !entry ? ' · repeats' : ''}{entry && r.name !== item.title && !/^(Reminder|Goal|Queue|Workflow loop): /.test(r.name || '') ? ` · ${r.name}` : ''}</Text>
        </View>
        <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" hitSlop={6} style={styles.close}><Ionicons name="close" size={20} color={colors.textSecondary} /></Pressable>
      </View>

      <View>
        {item.start !== Infinity ? (
          <Line icon="time-outline" sub={[
            item.allDay ? (item.kind === 'task' ? (item.done ? 'Done' : item.d0 < today ? 'Overdue' : item.d0 === today ? 'Due today' : `Due in ${item.d0 - today} day${item.d0 - today === 1 ? '' : 's'}`) : 'All day') : item.point ? relTime(item.start, now) : `${fmtDur(item.end - item.start)} · ${item.start > now ? `starts ${relTime(item.start, now)}` : item.end > now ? `ends ${relTime(item.end, now)}` : `ended ${relTime(item.end, now)}`}`,
            other && !item.allDay ? `${fmtMs(item.start, other, h24)} in ${tzCity(other)}` : tz !== deviceTz() && !item.allDay ? `${tzCity(tz)} time` : null,
          ].filter(Boolean).join(' · ')}>{whenText(item, ctx)}</Line>
        ) : null}
        {entry ? (
          <Line icon="repeat" sub={r.enabled ? next.length > 1 ? `Then ${next.slice(item.start === next[0] || item.whole ? 1 : 0).slice(0, 3).map((t) => `${fmtDay(partsAt(t, tz).day, { today })} ${fmtMs(t, tz, h24)}`).join(', ')}` : null : 'Paused. No runs until you turn it on.'}>{r.cadenceLabel}</Line>
        ) : null}
        {entry && item.past && !item.whole ? (
          hist === null && can('history') && online ? <View style={{ paddingVertical: 8 }}><Skeleton height={16} width="70%" /></View>
            : run ? <Line icon={run.status === 'error' ? 'alert-circle' : 'checkmark-circle'} color={run.status === 'error' ? colors.error : undefined} sub={[run.error || run.summary].filter(Boolean).join('')?.slice(0, 400) || null}>{`${run.status === 'error' ? 'This run failed' : run.status === 'skipped' ? 'This run was skipped' : 'This run finished'}${run.durationMs ? ` in ${run.durationMs < 60000 ? `${Math.max(1, Math.round(run.durationMs / 1000))} s` : fmtDur(run.durationMs)}` : ''}`}</Line>
              : can('history') && hist ? <Line icon="help-circle-outline" sub="It may have been paused then, or the record is gone.">No run on record for this time</Line> : null
        ) : null}
        {entry && (!item.past || item.whole || !run) && r.lastRunAtMs ? (
          <Line icon={r.lastStatus === 'error' ? 'alert-circle' : 'checkmark-circle-outline'} color={r.lastStatus === 'error' ? colors.error : undefined} sub={r.lastError || null}>{r.lastStatus === 'running' ? 'Running now' : `Last run ${r.lastStatus === 'error' ? 'failed' : r.lastStatus === 'skipped' ? 'was skipped' : 'finished'} ${relTime(r.lastRunAtMs, now)}`}</Line>
        ) : null}
        {entry && nextText(r, now).startsWith('Missed') ? <Line icon="warning-outline" color={colors.warning}>{nextText(r, now)}</Line> : null}
        {entry && (agent || r.target) ? <Line icon="person-circle-outline" sub={job?.payload?.model ? `Model: ${job.payload.model}` : null}>{agent?.name || r.target}</Line> : null}
        {item.kind === 'post' ? r.posts.map((p) => <Line key={p.entryId} icon={p.state === 'failed' ? 'alert-circle' : p.state === 'posted' ? 'checkmark-circle' : 'send-outline'} color={p.state === 'failed' ? colors.error : undefined} sub={p.error || (p.exact === false ? 'Goes out around this time' : null)} onPress={p.url ? () => Linking.openURL(p.url) : undefined}>{`${p.account?.name || p.account?.handle || cap(p.platform)} · ${postState(p.state)}`}</Line>) : null}
        {item.kind === 'booking' ? (
          <>
            {r.status === 'pending' ? <Line icon="hourglass-outline" color={colors.warning}>Waiting for your OK</Line> : null}
            {r.email ? <Line icon="mail-outline" onPress={() => Linking.openURL(`mailto:${r.email}`)}>{r.email}</Line> : null}
            {r.phone ? <Line icon="call-outline" onPress={() => Linking.openURL(`tel:${r.phone}`)}>{r.phone}</Line> : null}
            {Object.entries(r.answers || {}).filter(([, v]) => v).map(([k, v]) => <Line key={k} icon="chatbox-ellipses-outline" sub={String(v)}>{cap(k.replace(/[_-]/g, ' '))}</Line>)}
          </>
        ) : null}
        {meet ? <Line icon="videocam-outline" onPress={() => Linking.openURL(meet)} testID="cal-join">{item.end < now ? meet.replace(/^https?:\/\//, '') : 'Join the call'}</Line> : null}
        {r.location && r.location !== meet ? <Line icon="location-outline" onPress={() => Linking.openURL(`https://maps.google.com/?q=${encodeURIComponent(r.location)}`)}>{r.location}</Line> : null}
        {item.kind === 'google' && r.attendees?.length ? (
          <Line icon="people-outline" sub={r.attendees.slice(0, 8).map((a) => `${a.displayName || a.email}${a.responseStatus === 'accepted' ? ' ✓' : a.responseStatus === 'declined' ? ' (no)' : ''}`).join(', ')}>{`${r.attendees.length} ${r.attendees.length === 1 ? 'person' : 'people'}`}</Line>
        ) : null}
        {item.kind === 'task' && (r.projectName || r.priority) ? <Line icon="folder-outline">{[r.projectName, r.priority ? `${cap(String(r.priority))} priority` : null].filter(Boolean).join(' · ')}</Line> : null}
        {bodyText ? (
          <Pressable onPress={() => setAll((v) => !v)} accessibilityRole="button" accessibilityLabel={all ? 'Show less' : 'Show all text'} style={[styles.notes, { backgroundColor: withAlpha(colors.text, 0.04) }]}>
            <Text numberOfLines={all ? undefined : 5} style={[type.small, { color: colors.textSecondary }]}>{bodyText}</Text>
          </Pressable>
        ) : null}
      </View>

      <View style={styles.acts}>
        {item.kind === 'booking' && r.status === 'pending' ? <><Act icon="checkmark" label="Accept" tone="main" busy={busy} onPress={() => on.booking(item, 'confirm')} testID="cal-accept" /><Act icon="close" label="Decline" tone="danger" busy={busy} onPress={() => on.booking(item, 'decline')} /></> : null}
        {over && r.status === 'confirmed' ? <><Act icon="checkmark-done" label="They came" busy={busy} onPress={() => on.booking(item, 'completed')} /><Act icon="person-remove-outline" label="No-show" busy={busy} onPress={() => on.booking(item, 'no_show')} /></> : null}
        {item.kind === 'task' ? <Act icon={item.done ? 'arrow-undo-outline' : 'checkmark'} label={item.done ? 'Not done' : 'Mark done'} tone="main" busy={busy} disabled={!online} onPress={() => on.done(item)} testID="cal-done" /> : null}
        {entry && can('run') ? <Act icon="play" label="Run now" tone="main" busy={busy} disabled={!online} onPress={() => on.run(item)} testID="cal-run" /> : null}
        {entry && can('toggle') ? <Act icon={r.enabled ? 'pause' : 'play-skip-forward'} label={r.enabled ? 'Pause' : 'Turn on'} busy={busy} disabled={!online} onPress={() => on.toggle(r, !r.enabled)} testID="cal-pause" /> : null}
        {editable ? <Act icon="create-outline" label="Edit" disabled={!online} onPress={() => on.edit(item)} testID="cal-edit" /> : null}
        {item.kind === 'booking' && rule.move ? <Act icon="calendar-outline" label="New time" disabled={!online} onPress={() => on.retime(item)} testID="cal-retime" /> : null}
        {item.kind === 'post' && rule.move ? <Act icon="calendar-outline" label="New time" disabled={!online} onPress={() => on.retime(item)} testID="cal-retime" /> : null}
        {item.kind === 'task' ? <Act icon="open-outline" label="Open task" onPress={() => on.openTask(item)} testID="cal-open" /> : null}
        {item.kind === 'post' ? <Act icon="open-outline" label="Open post" onPress={() => on.openPost(item)} testID="cal-open" /> : null}
        {entry && r.source === 'cron' ? <Act icon="chatbubble-ellipses-outline" label="Chat" onPress={() => on.openChat(item)} testID="cal-open" /> : null}
        {item.kind === 'google' && r.htmlLink ? <Act icon="logo-google" label="In Google" onPress={() => Linking.openURL(r.htmlLink)} /> : null}
        {deletable ? <Act icon="trash-outline" label={item.kind === 'post' ? 'Unschedule' : item.kind === 'booking' ? 'Cancel' : 'Delete'} tone="danger" busy={busy} disabled={!online} onPress={() => on.remove(item)} testID="cal-delete" /> : null}
      </View>
      {!rule.move || rule.all || rule.why ? (
        <Text style={[type.small, { color: colors.textMuted }]}>{rule.move ? (rule.all ? 'Hold and drag this in the calendar to move every run.' : `Hold and drag it to move it. ${rule.why || ''}`) : rule.why}</Text>
      ) : null}

      {entry && hist?.length ? (
        <View>
          <Text style={[type.smallStrong, { color: colors.textMuted, marginBottom: 4 }]}>Recent runs</Text>
          {hist.slice(0, all ? 30 : 5).map((h, i) => (
            <View key={i} style={styles.hist}>
              <View style={[styles.dot, { backgroundColor: h.status === 'error' ? colors.error : h.status === 'skipped' ? colors.textMuted : colors.success || '#5ED6A1' }]} />
              <Text style={[type.small, { color: colors.textSecondary, width: 128 }]}>{fmtDay(partsAt(h.at, tz).day, { today })}, {fmtMs(h.at, tz, h24)}</Text>
              <Text numberOfLines={all ? 4 : 1} style={[type.small, { color: h.status === 'error' ? colors.error : colors.textMuted, flex: 1 }]}>{h.error || h.summary || (h.status === 'ok' ? 'Finished' : h.status)}</Text>
            </View>
          ))}
          {hist.length > 5 ? <Pressable onPress={() => setAll((v) => !v)} accessibilityRole="button" style={styles.moreRow}><Text style={[type.smallStrong, { color: colors.primary }]}>{all ? 'Show less' : `Show all ${hist.length}`}</Text></Pressable> : null}
        </View>
      ) : null}
    </BottomSheet>
  );
}
export const NEAR = 10 * MIN;

const styles = themedStyles(() => ({
  flex: { flex: 1, minWidth: 0 },
  top: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  badge: { width: 42, height: 42, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  close: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start' },
  notes: { borderRadius: 12, padding: 12, marginTop: 6 },
  acts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  hist: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 30 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  moreRow: { minHeight: 44, justifyContent: 'center' },
}));
