/**
 * ScheduleCards — the schedule proposals / cards an agent put in this chat
 * (web: <ib-schedule-cards> + <ib-schedule-modal>). A pending proposal can be
 * saved or declined right here; "Edit" opens the web schedule editor (cadence
 * presets, days, cron) on the native web surface. Cards from schedule_show
 * list the matching schedules.
 */
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { useChatTokens } from './chat-tokens';
import {
  attachScheduleGateway, clearScheduleError, confirmSchedule, declineSchedule, draftCadenceLabel,
  draftTargetLabel, getScheduleState, scheduleRecordsForSession, scheduleStatusLabel, subscribeSchedule,
} from './schedule-chat-store';
import { tap } from '../utils/haptics';
import { themedStyles } from '../theme/themed-styles';

/** Mount once per connected gateway (ChatScreen does). */
export function useScheduleGateway(gateway) {
  const status = gateway?.status;
  useEffect(() => {
    attachScheduleGateway(gateway);
    return () => attachScheduleGateway(null);
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
}

function Card({ rec, busy, onEdit }) {
  const t = useChatTokens();
  const [open, setOpen] = useState(rec.status === 'pending');
  const pending = rec.kind === 'proposal' && rec.status === 'pending' && (!rec.expiresAt || rec.expiresAt > Date.now());
  const sub = rec.kind === 'proposal'
    ? [draftCadenceLabel(rec.draft?.cadence), draftTargetLabel(rec.draft?.target)].filter(Boolean).join(' · ')
    : rec.note;
  return (
    <View
      testID={`schedule-card-${rec.id}`}
      style={[styles.card, { borderColor: pending ? t.accent : t.border, backgroundColor: t.side, borderRadius: t.radius.panel }]}
    >
      <Pressable onPress={() => { tap(); setOpen((v) => !v); }} style={styles.head} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <View style={[styles.icon, { backgroundColor: t.accentSoft }]}>
          <Ionicons name={rec.kind === 'card' ? 'calendar-outline' : 'alarm-outline'} size={15} color={t.accent} />
        </View>
        <View style={styles.titles}>
          <Text numberOfLines={1} style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 13.5 }}>{rec.title}</Text>
          <Text numberOfLines={1} style={{ color: pending ? t.accent : t.muted, fontSize: 12 }}>{scheduleStatusLabel(rec)}</Text>
        </View>
        <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={14} color={t.muted} />
      </Pressable>
      {open ? (
        <View style={styles.body}>
          {sub ? <Text style={{ color: t.text, fontSize: 12.5, lineHeight: 18 }}>{sub}</Text> : null}
          {rec.kind === 'proposal' && rec.note ? <Text style={{ color: t.muted, fontSize: 12, lineHeight: 17 }}>{rec.note}</Text> : null}
          {rec.kind === 'card' ? (rec.entries || []).slice(0, 8).map((e) => (
            <View key={e.id} style={[styles.entry, { borderTopColor: t.borderNeutral }]}>
              <Text numberOfLines={1} style={{ color: t.textStrong, fontSize: 12.5, fontFamily: t.font.medium, flex: 1 }}>{e.name}</Text>
              <Text numberOfLines={1} style={{ color: e.enabled ? t.muted : t.warn, fontSize: 12, maxWidth: '50%' }}>{e.enabled ? e.cadenceLabel : 'Paused'}</Text>
            </View>
          )) : null}
          {pending ? (
            <View style={styles.actions}>
              <Pressable
                disabled={busy}
                onPress={() => { tap(); confirmSchedule(rec.id); }}
                style={[styles.btn, { backgroundColor: t.accent }]}
                accessibilityRole="button"
                testID="schedule-confirm"
              >
                {busy ? <ActivityIndicator size="small" color={t.accentForeground} /> : <Text style={{ color: t.accentForeground, fontFamily: t.font.semiBold, fontSize: 13 }}>{rec.action === 'delete' ? 'Delete it' : 'Save schedule'}</Text>}
              </Pressable>
              <Pressable disabled={busy} onPress={() => { tap(); onEdit?.(rec); }} style={[styles.btn, styles.ghost, { borderColor: t.borderStrong }]} accessibilityRole="button">
                <Text style={{ color: t.text, fontFamily: t.font.semiBold, fontSize: 13 }}>Edit</Text>
              </Pressable>
              <Pressable disabled={busy} onPress={() => { tap(); declineSchedule(rec.id); }} style={[styles.btn, styles.ghost, { borderColor: t.borderStrong }]} accessibilityRole="button" testID="schedule-decline">
                <Text style={{ color: t.muted, fontFamily: t.font.semiBold, fontSize: 13 }}>Decline</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function ScheduleCards({ sessionKey, onEdit, style }) {
  const t = useChatTokens();
  const st = useSyncExternalStore(subscribeSchedule, getScheduleState, getScheduleState);
  const recs = useMemo(() => scheduleRecordsForSession(st, sessionKey), [st, sessionKey]);
  if (!recs.length) return null;
  return (
    <View style={[styles.wrap, style]} testID="schedule-cards">
      {recs.map((r) => <Card key={r.id} rec={r} busy={st.busyId === r.id} onEdit={onEdit} />)}
      {st.error ? (
        <Pressable onPress={clearScheduleError} accessibilityRole="alert">
          <Text style={[styles.err, { color: t.danger, backgroundColor: t.dangerSubtle }]}>{st.error}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = themedStyles(() => ({
  wrap: { gap: 8, marginBottom: 12 },
  card: { borderWidth: 1, overflow: 'hidden' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, minHeight: 50 },
  icon: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  titles: { flex: 1, minWidth: 0 },
  body: { paddingHorizontal: 12, paddingBottom: 12, gap: 6 },
  entry: { flexDirection: 'row', alignItems: 'center', gap: 8, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 6, flexWrap: 'wrap' },
  btn: { minHeight: 44, borderRadius: 999, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center' },
  ghost: { borderWidth: 1 },
  err: { fontSize: 12, padding: 8, borderRadius: 8, overflow: 'hidden' },
}));
