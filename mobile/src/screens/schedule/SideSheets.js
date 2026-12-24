/** Filters and view options, connecting calendars, and the list behind a folded group. */
import React, { useEffect, useRef, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { withAlpha } from '../../theme/color-utils';
import { BottomSheet, Button, Field, useUIKit } from '../../ui-kit';
import { deviceTz, fmtDay, fmtMin, relTime, tzLabel } from './time';
import { SOURCES } from './model';
import { authUrl, codeFrom, exchangeCode } from './google';
import { friendly } from './useScheduleData';
import { ItemRow, fromEntry } from './AgendaView';
import { Group, Line, Picks } from './parts';
import { Tog } from './EditSheet';
import { themedStyles } from '../../theme/themed-styles';

export function FilterSheet({ visible, onClose, side, prefs, setPrefs, counts, calendars, errors, meta, ctx, onConnect, onRetry, savedAt }) {
  const { colors, type } = useUIKit();
  const hidden = new Set(prefs.hidden);
  const hiddenCals = new Set(prefs.hiddenCals);
  const flip = (key, k) => { const s = new Set(prefs[key]); if (!s.delete(k)) s.add(k); setPrefs({ [key]: [...s] }); };
  const phone = deviceTz();
  return (
    <BottomSheet visible={visible} onClose={onClose} title="Show on calendar" side={side} testID="cal-filters" maxHeightRatio={0.88}
      headerRight={hidden.size || hiddenCals.size ? <Pressable onPress={() => setPrefs({ hidden: [], hiddenCals: [] })} accessibilityRole="button" style={styles.reset} testID="cal-show-all"><Text style={[type.smallStrong, { color: colors.primary }]}>Show all</Text></Pressable> : null}>
      <View style={styles.grid}>
        {SOURCES.map((s) => {
          const on = !hidden.has(s.key);
          return (
            <Pressable key={s.key} onPress={() => flip('hidden', s.key)} accessibilityRole="switch" aria-checked={on} accessibilityLabel={`${s.label}, ${counts[s.key] || 0}`} testID={`cal-src-${s.key}`}
              style={[styles.src, { borderColor: on ? withAlpha(s.color, 0.45) : withAlpha(colors.text, 0.1), backgroundColor: on ? withAlpha(s.color, 0.1) : 'transparent' }]}>
              <Ionicons name={on ? s.icon : 'eye-off-outline'} size={17} color={on ? s.color : colors.textMuted} />
              <Text numberOfLines={1} style={[type.smallStrong, { color: on ? colors.text : colors.textMuted, flex: 1 }]}>{s.label}</Text>
              <Text style={[type.caption, { color: colors.textMuted }]}>{counts[s.key] || 0}</Text>
            </Pressable>
          );
        })}
      </View>

      {errors.map((e) => <Line key={e.key} icon="alert-circle-outline" color={colors.warning || colors.error} sub={e.error} onPress={() => onRetry(e.key)} right={<Text style={[type.smallStrong, { color: colors.primary }]}>Retry</Text>}>{`${e.name} could not be read`}</Line>)}

      <Group label="Calendars">
        {[{ id: 'infinibot', summary: 'InfiniBot calendar', backgroundColor: '#7FB2FF' }, ...calendars].map((x) => (
          <Pressable key={x.id} onPress={() => flip('hiddenCals', x.id)} accessibilityRole="switch" aria-checked={!hiddenCals.has(x.id)} accessibilityLabel={x.summary} style={styles.cal}>
            <Ionicons name={hiddenCals.has(x.id) ? 'square-outline' : 'checkbox'} size={20} color={hiddenCals.has(x.id) ? colors.textMuted : x.backgroundColor} />
            <Text numberOfLines={1} style={[type.body, { color: hiddenCals.has(x.id) ? colors.textMuted : colors.text, flex: 1 }]}>{x.summaryOverride || x.summary}</Text>
            {x.accessRole && !['owner', 'writer'].includes(x.accessRole) ? <Text style={[type.caption, { color: colors.textMuted }]}>read only</Text> : null}
          </Pressable>
        ))}
        <Line icon="logo-google" onPress={onConnect} sub={meta.google === 'on' ? 'Connected' : 'Not connected. Everything else works without it.'} testID="cal-connect">Google Calendar</Line>
        <Line icon="calendar-number-outline" onPress={onConnect} sub={meta.calendly ? 'Connected' : 'Not connected'}>Calendly</Line>
      </Group>

      <Group label="Week view"><Picks options={[[7, '7 days'], [3, '3 days']]} value={prefs.span} onChange={(v) => setPrefs({ span: v })} /></Group>
      <Group label="Week starts on"><Picks options={[[1, 'Monday'], [0, 'Sunday']]} value={prefs.ws} onChange={(v) => setPrefs({ ws: v })} /></Group>
      <Group label="Timezone">
        <Picks options={[['phone', `This phone · ${tzLabel(phone, ctx.now)}`], ...(ctx.ownerTz && ctx.ownerTz !== phone ? [['owner', `InfiniBot · ${tzLabel(ctx.ownerTz, ctx.now)}`]] : [])]} value={prefs.tz} onChange={(v) => setPrefs({ tz: v })} />
      </Group>
      <View style={styles.row}><Text style={[type.body, { color: colors.text, flex: 1 }]}>24-hour clock</Text><Tog value={prefs.h24} onChange={(v) => setPrefs({ h24: v })} label="24-hour clock" colors={colors} /></View>
      <View style={styles.row}><Text style={[type.body, { color: colors.text, flex: 1 }]}>Show finished tasks</Text><Tog value={prefs.showDone} onChange={(v) => setPrefs({ showDone: v })} label="Show finished tasks" colors={colors} /></View>
      {savedAt ? <Text style={[type.small, { color: colors.textMuted }]}>Saved on this phone {relTime(savedAt, ctx.now)} for offline use.</Text> : null}
    </BottomSheet>
  );
}

/** Google and Calendly. The sign-in lives on the gateway, shared with the web page. */
export function ConnectSheet({ visible, onClose, side, meta, send, online, onDone }) {
  const { colors, type } = useUIKit();
  const [f, setF] = useState({ clientId: '', secret: '', code: '' });
  const [st, setSt] = useState({ step: 'keys', busy: false, error: null, redirect: '', session: null, copied: false });
  const poll = useRef(null);
  const p = (x) => setSt((s) => ({ ...s, ...x }));
  const cfg = meta.googleConfig || {};
  useEffect(() => {
    if (!visible) { clearInterval(poll.current); return undefined; }
    setF({ clientId: cfg.clientId || '', secret: '', code: '' });
    p({ step: 'keys', error: null, session: null });
    if (online) send('calendar.oauth.config', {}).then((r) => p({ redirect: r.redirectUrl || '' }), (e) => p({ error: friendly(e) }));
    return () => clearInterval(poll.current);
  }, [visible, online]); // eslint-disable-line react-hooks/exhaustive-deps

  const finish = async (code) => {
    clearInterval(poll.current);
    p({ busy: true, error: null });
    try {
      const t = await exchangeCode({ code, clientId: f.clientId.trim(), clientSecret: f.secret.trim(), redirectUri: st.redirect });
      await send('calendar.config.set', { clientId: f.clientId.trim(), clientSecret: f.secret.trim(), ...t });
      p({ busy: false });
      onDone('Google Calendar connected');
    } catch (e) { p({ busy: false, error: friendly(e) }); }
  };
  const start = async () => {
    if (!f.clientId.trim() || !f.secret.trim()) { p({ error: 'Both the client ID and the secret are needed.' }); return; }
    p({ busy: true, error: null });
    try {
      const { sessionId } = await send('calendar.oauth.startSession', {});
      p({ busy: false, step: 'code', session: sessionId });
      Linking.openURL(authUrl(f.clientId.trim(), st.redirect, sessionId));
      const till = Date.now() + 5 * 60000;
      poll.current = setInterval(async () => {
        if (Date.now() > till) { clearInterval(poll.current); return; }
        const r = await send('calendar.oauth.pollCode', { sessionId }).catch(() => null);
        if (r?.code) finish(r.code);
      }, 2500);
    } catch (e) { p({ busy: false, error: friendly(e) }); }
  };
  const act = async (method, params, msg) => {
    p({ busy: true, error: null });
    try {
      const r = await send(method, params);
      if (r?.url) Linking.openURL(r.url);
      else if (method === 'calendly.connect' && !r?.connected) throw new Error(r?.error || 'Calendly is not set up on this InfiniBot yet.');
      p({ busy: false });
      onDone(r?.url ? 'Finish the Calendly sign-in in your browser' : msg);
    } catch (e) { p({ busy: false, error: friendly(e) }); }
  };
  return (
    <BottomSheet visible={visible} onClose={onClose} title="Connect calendars" side={side} maxHeightRatio={0.9} testID="cal-connect-sheet">
      {!online ? <Line icon="cloud-offline-outline">Connect to InfiniBot first.</Line> : null}
      {st.error ? <Line icon="alert-circle" color={colors.error}>{st.error}</Line> : null}
      {meta.google === 'on' ? (
        <>
          <Line icon="logo-google" sub="Events from every calendar you show in Google appear here.">Google Calendar is connected</Line>
          <Button title="Disconnect Google" variant="danger" loading={st.busy} onPress={() => act('calendar.config.set', { clear: true }, 'Google Calendar disconnected')} />
        </>
      ) : st.step === 'keys' ? (
        <>
          <Text style={[type.body, { color: colors.textSecondary }]}>Google asks for your own free sign-in key. If you already connected Google on your computer’s Schedule page, it shows up here by itself.</Text>
          <Group label="1. Add this address to your Google key">
            <Pressable onPress={async () => { await Clipboard.setStringAsync(st.redirect); p({ copied: true }); }} accessibilityRole="button" accessibilityLabel="Copy redirect address" style={[styles.copy, { borderColor: colors.border, backgroundColor: colors.inputBg }]}>
              <Text numberOfLines={1} style={[type.monoSmall, { color: colors.text, flex: 1 }]}>{st.redirect || 'Loading…'}</Text>
              <Ionicons name={st.copied ? 'checkmark' : 'copy-outline'} size={17} color={colors.primary} />
            </Pressable>
            <Line icon="open-outline" onPress={() => Linking.openURL('https://console.cloud.google.com/apis/credentials')} sub="Create an OAuth client of type “Web application”, then paste the address under “Authorized redirect URIs”.">Open Google Cloud</Line>
          </Group>
          <Group label="2. Paste the key">
            <View style={{ gap: 8 }}>
              <Field value={f.clientId} onChangeText={(v) => setF({ ...f, clientId: v })} placeholder="Client ID" accessibilityLabel="Client ID" autoCapitalize="none" autoCorrect={false} />
              <Field value={f.secret} onChangeText={(v) => setF({ ...f, secret: v })} placeholder="Client secret" accessibilityLabel="Client secret" secureTextEntry autoCapitalize="none" autoCorrect={false} />
            </View>
          </Group>
          <Button title="Sign in with Google" icon="logo-google" loading={st.busy} disabled={!online || !st.redirect} onPress={start} testID="cal-google-start" />
        </>
      ) : (
        <>
          <Text style={[type.body, { color: colors.textSecondary }]}>After you allow access, Google sends you to an address on the computer that runs InfiniBot. A phone usually cannot open it. Copy that whole address from the browser and paste it here.</Text>
          <Field value={f.code} onChangeText={(v) => setF({ ...f, code: v })} placeholder="Paste the address or the code" accessibilityLabel="Address or code" autoCapitalize="none" autoCorrect={false} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button title="Back" variant="outline" onPress={() => { clearInterval(poll.current); p({ step: 'keys' }); }} />
            <Button title="Finish" style={{ flex: 1 }} loading={st.busy} disabled={!codeFrom(f.code)} onPress={() => finish(codeFrom(f.code))} />
          </View>
        </>
      )}
      <View style={[styles.rule, { backgroundColor: withAlpha(colors.text, 0.1) }]} />
      <Line icon="calendar-number-outline" sub={meta.calendly ? 'Your Calendly bookings show here. They can only be changed in Calendly.' : 'Shows your Calendly bookings here.'}>Calendly</Line>
      <Button title={meta.calendly ? 'Disconnect Calendly' : 'Connect Calendly'} variant={meta.calendly ? 'danger' : 'outline'} disabled={!online || st.busy} onPress={() => act(meta.calendly ? 'calendly.disconnect' : 'calendly.connect', {}, meta.calendly ? 'Calendly disconnected' : 'Calendly connected')} />
    </BottomSheet>
  );
}

/** What is inside "+5" or "9 frequent jobs". */
export function ListSheet({ list, onClose, side, ctx, onOpen }) {
  const { colors, type } = useUIKit();
  const last = useRef(list);
  if (list) last.current = list;
  const l = list || last.current;
  return (
    <BottomSheet visible={!!list} onClose={onClose} title={l?.title} subtitle={l ? fmtDay(l.day, { long: true }) : ''} side={side} testID="cal-list">
      <View style={{ marginHorizontal: -16 }}>
        {(l?.items || []).map((x) => (x.entry
          ? <ItemRow key={x.entry.id} item={fromEntry(x)} time={x.count ? `${x.count}×` : ''} colors={colors} type={type} now={ctx.now} onOpen={onOpen} />
          : <ItemRow key={x.key} item={x} time={x.allDay || x.bar ? 'All day' : fmtMin(x.a, ctx.h24)} colors={colors} type={type} now={ctx.now} onOpen={onOpen} />))}
      </View>
    </BottomSheet>
  );
}

const styles = themedStyles(() => ({
  reset: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  src: { width: '48.6%', flexGrow: 1, height: 46, borderRadius: 13, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 11 },
  cal: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 44 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 44 },
  copy: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 46, borderRadius: 12, borderWidth: 1, paddingHorizontal: 12 },
  rule: { height: StyleSheet.hairlineWidth },
}));
