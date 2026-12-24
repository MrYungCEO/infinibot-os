/**
 * ApprovalsScreen — the phone's approvals inbox, a mirror of the gateway's
 * unified approval registry (src/autonomy/approval-registry.ts), the same
 * store Telegram's Approve / Deny / Reply cards and the web inbox use.
 *
 *   • approvals.list on connect, approvals.list {since} on reconnect
 *     (catch-up), approval.requested / approval.resolved events while live;
 *   • approvals.resolve {id, action, note} to decide — first decision wins on
 *     every surface; a late or duplicate tap gets the server's explanation
 *     ("Already approved by @boss via Telegram at 17:52");
 *   • offline: last snapshot stays readable, decisions queue and send on
 *     reconnect (approval-queue.js).
 *
 * Deep link infinibot://approvals/<id> (push tap, Telegram "Open") opens this
 * with that request expanded. Route params: { approvalId? }.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, RefreshControl, ActivityIndicator, TextInput,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { COLORS } from '../constants/theme';
import {
  ACTION_LABEL, actionsFor, countdownText, mergeRecords, normalizeRecord, outcomeText, sortedLists,
} from '../approvals/approvals-model';
import { submitDecision, dismissApprovalNotifications } from '../approvals/approval-push';
import { setApprovalsInboxOpen } from '../user-input/user-input-store';
import { withAlpha } from '../theme/color-utils';
import { themedStyles } from '../theme/themed-styles';

const RISK = {
  low: { get color() { return COLORS.success; }, label: 'Low risk' },
  medium: { color: '#fbbf24', label: 'Medium risk' },
  high: { color: '#f97316', label: 'High risk' },
  critical: { get color() { return COLORS.error; }, label: 'Critical' },
};
const SNAPSHOT_KEY = 'infinibot.approvals.snapshot.v1';
const KIND_COLOR = { get ok() { return COLORS.success; }, get queued() { return COLORS.primary; }, get lost() { return COLORS.warning; }, get expired() { return COLORS.error; }, get invalid() { return COLORS.warning; }, get denied() { return COLORS.error; }, get gone() { return COLORS.error; }, get error() { return COLORS.error; } };

function eventRecord(payload) {
  return normalizeRecord(payload?.record ?? payload?.payload?.record ?? null);
}

export function ApprovalsScreen({ navigation, route, gateway }) {
  const insets = useSafeAreaInsets();
  const focusId = route?.params?.approvalId || null;
  const connected = gateway?.status === 'connected';
  const sendReq = gateway?.sendReq;

  const [byId, setById] = useState({});
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('pending');
  const [busy, setBusy] = useState({}); // id → action
  const [results, setResults] = useState({}); // id → {kind, text}
  const [notes, setNotes] = useState({}); // id → text
  const [noteOpen, setNoteOpen] = useState({}); // id → bool (redirect composer)
  const [expanded, setExpanded] = useState(() => (focusId ? { [focusId]: true } : {}));
  const [now, setNow] = useState(Date.now());
  const syncedAt = useRef(null); // gateway serverNow of the last full sync

  // While this inbox is on screen the global approval sheet stays closed.
  useEffect(() => {
    const focus = navigation?.addListener?.('focus', () => setApprovalsInboxOpen(true));
    const blur = navigation?.addListener?.('blur', () => setApprovalsInboxOpen(false));
    setApprovalsInboxOpen(true);
    return () => { focus?.(); blur?.(); setApprovalsInboxOpen(false); };
  }, [navigation]);

  // Last snapshot first, so the inbox is readable offline.
  useEffect(() => {
    AsyncStorage.getItem(SNAPSHOT_KEY).then((raw) => {
      if (!raw) return;
      try {
        const list = JSON.parse(raw);
        const snap = mergeRecords({}, list && typeof list === 'object' ? Object.values(list) : []);
        setById((cur) => mergeRecords(snap, Object.values(cur))); // live data beats the snapshot
        setLoaded(true);
      } catch { /* ignore */ }
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!loaded) return;
    AsyncStorage.setItem(SNAPSHOT_KEY, JSON.stringify(byId)).catch(() => {});
  }, [byId, loaded]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  const load = useCallback(async ({ full = false } = {}) => {
    if (!sendReq) return;
    try {
      const since = !full && syncedAt.current ? syncedAt.current : undefined;
      const [p, all] = await Promise.all([
        sendReq('approvals.list', { status: 'pending', limit: 100 }),
        sendReq('approvals.list', { status: 'all', limit: 60, ...(since ? { since: since - 5000 } : {}) }),
      ]);
      const incoming = [...(all?.approvals || []), ...(p?.approvals || [])];
      if (focusId && !incoming.some((r) => r?.id === focusId)) {
        try { incoming.push(await sendReq('approvals.get', { id: focusId })); } catch { /* gone */ }
      }
      setById((cur) => {
        // A full pending list is authoritative: anything we still think is
        // pending but the server no longer lists was settled while offline.
        const pendingIds = new Set((p?.approvals || []).map((r) => r.id));
        const stale = Object.values(cur).filter((r) => r.status === 'pending' && !pendingIds.has(r.id));
        let next = mergeRecords(cur, incoming);
        for (const r of stale) {
          if (next[r.id]?.status === 'pending') next = { ...next, [r.id]: { ...r, status: 'unknown' } };
        }
        return next;
      });
      syncedAt.current = Number(all?.serverNow) || Date.now();
      setError(null);
      setLoaded(true);
    } catch (e) {
      setError(e?.message || String(e));
    }
  }, [sendReq, focusId]);

  // Connect / reconnect → catch up (full the first time, delta afterwards).
  useEffect(() => { if (connected) void load(); }, [connected, load]);

  // Live updates from every surface.
  useEffect(() => {
    if (typeof gateway?.subscribeEvent !== 'function') return undefined;
    const on = (payload) => {
      const r = eventRecord(payload);
      if (r) setById((cur) => mergeRecords(cur, [r]));
      else void load();
    };
    const a = gateway.subscribeEvent('approval.requested', on);
    const b = gateway.subscribeEvent('approval.resolved', on);
    return () => { a?.(); b?.(); };
  }, [gateway?.subscribeEvent, load]); // eslint-disable-line react-hooks/exhaustive-deps

  // Records whose fate we lost while offline: fetch each once.
  useEffect(() => {
    if (!connected || !sendReq) return;
    for (const r of Object.values(byId)) {
      if (r.status !== 'unknown') continue;
      sendReq('approvals.get', { id: r.id })
        .then((rec) => setById((cur) => mergeRecords(cur, [rec])))
        .catch(() => setById((cur) => { const n = { ...cur }; delete n[r.id]; return n; }));
    }
  }, [byId, connected, sendReq]);

  const decide = useCallback(async (rec, action) => {
    if (busy[rec.id]) return; // double-tap guard (the server is idempotent too)
    const note = (notes[rec.id] || '').trim();
    if (action === 'redirect' && !note) {
      setNoteOpen((o) => ({ ...o, [rec.id]: true }));
      setResults((r) => ({ ...r, [rec.id]: { kind: 'invalid', text: 'Write the new instructions, then tap Redirect.' } }));
      return;
    }
    setBusy((b) => ({ ...b, [rec.id]: action }));
    try {
      const out = await submitDecision({ id: rec.id, action, note: note || undefined }, { sendReq, connected });
      setResults((r) => ({ ...r, [rec.id]: out }));
      if (out.kind === 'ok') {
        setNotes((n) => ({ ...n, [rec.id]: '' }));
        setNoteOpen((o) => ({ ...o, [rec.id]: false }));
      }
      if (out.kind !== 'queued' && out.kind !== 'error' && connected) {
        try {
          const fresh = await sendReq('approvals.get', { id: rec.id });
          setById((cur) => mergeRecords(cur, [fresh]));
          void dismissApprovalNotifications(rec.id);
        } catch { /* keep the outcome text */ }
      }
    } finally {
      setBusy((b) => { const n = { ...b }; delete n[rec.id]; return n; });
    }
  }, [busy, notes, sendReq, connected]);

  const { pending, done } = useMemo(() => sortedLists(byId, now), [byId, now]);
  const list = tab === 'pending' ? pending : done;
  const focusRec = focusId ? byId[focusId] : null;
  // A deep-linked request that is already settled still shows on top.
  const shown = focusRec && !list.includes(focusRec) ? [focusRec, ...list] : list;

  return (
    <View style={[s.root, { paddingTop: insets.top }]} testID="approvals-screen">
      <View style={s.header}>
        <Pressable onPress={() => navigation.goBack()} style={s.hBtn} hitSlop={10} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={22} color={COLORS.primary} />
        </Pressable>
        <View style={s.hMid}>
          <Text style={s.hTitle}>Approvals</Text>
          <Text style={s.hSub}>{pending.length ? `${pending.length} waiting for you` : 'All clear'}</Text>
        </View>
        <Pressable onPress={() => load({ full: true })} style={s.hBtn} hitSlop={10} accessibilityRole="button" accessibilityLabel="Refresh approvals">
          <Ionicons name="refresh" size={19} color={COLORS.primary} />
        </Pressable>
      </View>

      <View style={s.tabs} accessibilityRole="tablist">
        {[['pending', `Pending${pending.length ? ` · ${pending.length}` : ''}`], ['history', 'History']].map(([k, label]) => (
          <Pressable
            key={k}
            onPress={() => setTab(k)}
            style={[s.tab, tab === k && s.tabOn]}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === k }}
            testID={`approvals-tab-${k}`}
          >
            <Text style={[s.tabText, tab === k && s.tabTextOn]}>{label}</Text>
          </Pressable>
        ))}
      </View>

      {!connected ? (
        <View style={s.offline} testID="approvals-offline">
          <Ionicons name="cloud-offline-outline" size={15} color={COLORS.primary} />
          <Text style={s.offlineText}>Offline — showing the last update. Decisions are saved and sent when you reconnect.</Text>
        </View>
      ) : null}

      <ScrollView
        contentContainerStyle={{ padding: 14, paddingBottom: insets.bottom + 40, gap: 12 }}
        refreshControl={<RefreshControl refreshing={false} onRefresh={() => load({ full: true })} tintColor={COLORS.primary} />}
      >
        {error ? <Text style={s.err}>{error}</Text> : null}
        {!loaded && !error ? <ActivityIndicator color={COLORS.primary} style={{ marginTop: 30 }} /> : null}
        {loaded && !shown.length ? (
          <View style={s.emptyBox}>
            <Ionicons name={tab === 'pending' ? 'checkmark-done-circle-outline' : 'time-outline'} size={34} color={COLORS.primary} />
            <Text style={s.empty}>{tab === 'pending' ? 'Nothing needs your approval.' : 'No decisions yet.'}</Text>
            <Text style={s.emptySub}>Requests from your agents show up here, on Telegram and in the web app — decide on any one.</Text>
          </View>
        ) : null}
        {shown.map((a) => (
          <ApprovalCard
            key={a.id}
            a={a}
            now={now}
            focused={a.id === focusId}
            open={Boolean(expanded[a.id]) || shown.length === 1}
            onToggle={() => setExpanded((e) => ({ ...e, [a.id]: !e[a.id] }))}
            busy={busy[a.id]}
            result={results[a.id]}
            note={notes[a.id] || ''}
            noteOpen={Boolean(noteOpen[a.id])}
            onNote={(t) => setNotes((n) => ({ ...n, [a.id]: t }))}
            onDecide={(action) => decide(a, action)}
          />
        ))}
      </ScrollView>
    </View>
  );
}

function ApprovalCard({ a, now, focused, open, onToggle, busy, result, note, noteOpen, onNote, onDecide }) {
  const risk = RISK[a.risk] || RISK.medium;
  const expired = a.status === 'pending' && a.expiresAt && a.expiresAt <= now;
  const pending = a.status === 'pending' && !expired;
  const actions = pending ? actionsFor(a) : [];
  const outcome = a.status === 'unknown' ? 'Updating…' : outcomeText(a, now);
  const who = a.requester?.label || a.requester?.agentId || a.source;
  return (
    <View style={[s.card, focused && s.cardFocus, !pending && s.cardDone]} testID={`approval-card-${a.id}`}>
      <View style={s.row}>
        <View style={[s.riskPill, { borderColor: risk.color }]}>
          <View style={[s.dot, { backgroundColor: risk.color }]} />
          <Text style={[s.riskText, { color: risk.color }]}>{risk.label}</Text>
        </View>
        <Text style={s.when}>{pending ? countdownText(a.expiresAt, now) : ''}</Text>
      </View>
      <Text style={s.title}>{a.title}</Text>
      <Text style={s.meta} numberOfLines={1}>Requested by {who}</Text>
      {a.summary ? <Text style={s.summary}>{a.summary}</Text> : null}

      {a.details ? (
        <View>
          <Pressable onPress={onToggle} style={s.detailsHead} accessibilityRole="button" accessibilityLabel={open ? 'Hide exact command' : 'Show exact command'}>
            <Ionicons name="terminal-outline" size={13} color={COLORS.primary} />
            <Text style={s.detailsLabel}>Exact command</Text>
            <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={14} color="rgba(255,255,255,0.5)" />
          </Pressable>
          {open ? (
            <ScrollView style={s.detailsBox} contentContainerStyle={{ padding: 10 }} nestedScrollEnabled>
              <Text selectable style={s.details}>{a.details}</Text>
            </ScrollView>
          ) : null}
        </View>
      ) : null}

      {!pending && outcome ? (
        <View style={s.outcome} testID={`approval-outcome-${a.id}`}>
          <Ionicons
            name={a.status === 'approved' ? 'checkmark-circle' : a.status === 'redirected' ? 'return-up-forward' : 'close-circle'}
            size={15}
            color={a.status === 'approved' ? COLORS.success : a.status === 'redirected' ? COLORS.primary : COLORS.error}
          />
          <Text style={s.outcomeText}>{outcome}</Text>
        </View>
      ) : null}
      {!pending && a.note ? <Text style={s.noteShown}>“{a.note}”</Text> : null}

      {pending && noteOpen ? (
        <TextInput
          style={s.note}
          value={note}
          onChangeText={onNote}
          placeholder="New instructions for the agent"
          placeholderTextColor={COLORS.textMuted}
          multiline
          autoFocus
          testID={`approval-note-${a.id}`}
        />
      ) : null}

      {result ? (
        <Text style={[s.result, { color: KIND_COLOR[result.kind] || COLORS.primary }]} testID={`approval-result-${a.id}`}>{result.text}</Text>
      ) : null}

      {actions.length ? (
        <View style={s.actions}>
          {actions.map((o) => {
            const isBusy = busy === o;
            const go = o === 'approve';
            const no = o === 'deny';
            return (
              <Pressable
                key={o}
                disabled={Boolean(busy)}
                onPress={() => onDecide(o)}
                style={({ pressed }) => [s.btn, go ? s.btnGo : no ? s.btnNo : s.btnAlt, (pressed || busy) && { opacity: 0.6 }]}
                accessibilityRole="button"
                accessibilityLabel={`${ACTION_LABEL[o]}: ${a.title}`}
                testID={`approval-${o}-${a.id}`}
              >
                {isBusy ? <ActivityIndicator color={go ? '#000' : COLORS.primary} size="small" /> : (
                  <Text style={[s.btnText, no && { color: COLORS.error }, !go && !no && { color: COLORS.primary }]}>
                    {o === 'redirect' && noteOpen ? 'Send redirect' : ACTION_LABEL[o]}
                  </Text>
                )}
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const s = themedStyles(() => ({
  root: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, paddingVertical: 0, gap: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: withAlpha(COLORS.primary, 0.22) },
  hBtn: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: 'transparent' },
  hMid: { flex: 1, alignItems: 'center' },
  hTitle: { color: COLORS.text, fontSize: 16, fontWeight: '700' },
  hSub: { color: COLORS.textMuted, fontSize: 11.5, marginTop: 1 },
  tabs: { flexDirection: 'row', margin: 12, marginBottom: 2, padding: 3, borderRadius: 12, backgroundColor: COLORS.glassThin, borderWidth: 1, borderColor: withAlpha(COLORS.primary, 0.15) },
  tab: { flex: 1, minHeight: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 9 },
  tabOn: { backgroundColor: withAlpha(COLORS.primary, 0.16) },
  tabText: { color: COLORS.textMuted, fontWeight: '700', fontSize: 13 },
  tabTextOn: { color: COLORS.text },
  offline: { flexDirection: 'row', gap: 8, alignItems: 'center', marginHorizontal: 12, marginTop: 8, padding: 10, borderRadius: 10, backgroundColor: withAlpha(COLORS.primary, 0.08), borderWidth: 1, borderColor: withAlpha(COLORS.primary, 0.25) },
  offlineText: { color: COLORS.textSecondary, fontSize: 12, flex: 1 },
  err: { color: COLORS.error, fontSize: 13 },
  emptyBox: { alignItems: 'center', marginTop: 50, gap: 8, paddingHorizontal: 24 },
  empty: { color: COLORS.textSecondary, fontSize: 15, fontWeight: '700' },
  emptySub: { color: COLORS.textMuted, textAlign: 'center', fontSize: 12.5, lineHeight: 18 },
  card: { padding: 14, borderRadius: 16, backgroundColor: COLORS.glassPanel, borderWidth: 1, borderColor: COLORS.border, gap: 7 },
  cardFocus: { borderColor: COLORS.primary, borderWidth: 1.5, backgroundColor: COLORS.glassPanel },
  cardDone: { opacity: 0.9 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  riskPill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, borderWidth: 1 },
  riskText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.3 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  when: { color: COLORS.textMuted, fontSize: 11.5 },
  title: { color: COLORS.text, fontSize: 16, fontWeight: '800', lineHeight: 21 },
  meta: { color: COLORS.textMuted, fontSize: 12 },
  summary: { color: COLORS.textSecondary, fontSize: 13.5, lineHeight: 19 },
  detailsHead: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
  detailsLabel: { color: COLORS.primary, fontSize: 12, fontWeight: '700', flex: 1 },
  detailsBox: { backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 10, borderWidth: 1, borderColor: withAlpha(COLORS.primary, 0.15), maxHeight: 220 },
  details: { color: COLORS.textSecondary, fontSize: 12, fontFamily: 'monospace', lineHeight: 17 },
  outcome: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 2 },
  outcomeText: { color: COLORS.textSecondary, fontSize: 12.5, flex: 1 },
  noteShown: { color: COLORS.textMuted, fontSize: 12.5, fontStyle: 'italic' },
  note: { color: COLORS.text, minHeight: 64, borderRadius: 10, borderWidth: 1, borderColor: withAlpha(COLORS.primary, 0.35), padding: 10, fontSize: 13.5, textAlignVertical: 'top' },
  result: { fontSize: 12.5, fontWeight: '600' },
  actions: { flexDirection: 'row', gap: 8, marginTop: 4, flexWrap: 'wrap' },
  btn: { paddingHorizontal: 16, minHeight: 44, borderRadius: 12, minWidth: 92, alignItems: 'center', justifyContent: 'center', flexGrow: 1 },
  btnGo: { backgroundColor: COLORS.primary },
  btnNo: { borderWidth: 1, borderColor: 'rgba(248,113,113,0.55)' },
  btnAlt: { borderWidth: 1, borderColor: withAlpha(COLORS.primary, 0.45) },
  btnText: { color: COLORS.onPrimary, fontWeight: '800', fontSize: 14 },
}));

export default ApprovalsScreen;
