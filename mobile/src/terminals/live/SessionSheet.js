/** Full-size view of one session: live output, message, stop, links. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, IconButton } from '../../ui-kit/Button';
import { ModalPage } from '../../components/ScreenBackdrop';
import { ALL_ORIENTATIONS } from '../../ui-kit/Sheet';
import { RADIUS, SPACE } from '../../ui-kit/tokens';
import { useTones } from './tones';
import { withAlpha } from '../../theme/color-utils';
import { ActivityLine } from './ActivityFeed';
import { CliMark, Hint, SessionMeta } from './LiveTile';
import { screenText } from './model';
import { useLiveOutput } from './useLiveSessions';
import { themedStyles } from '../../theme/themed-styles';

export function SessionSheet({ session, store, onClose, onMesh, onTask }) {
  return (
    <Modal visible animationType="slide" onRequestClose={onClose} supportedOrientations={ALL_ORIENTATIONS}>
      <ModalPage>
        <SessionView session={session} store={store} onClose={onClose} onMesh={onMesh} onTask={onTask} />
      </ModalPage>
    </Modal>
  );
}

function SessionView({ session: s, store, onClose, onMesh, onTask }) {
  const { colors, type } = useTones();
  const insets = useSafeAreaInsets();
  const out = useLiveOutput(store, s.id, s.source !== 'none');
  const [raw, setRaw] = useState(null);
  const [rawOn, setRawOn] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState(null);
  const [behind, setBehind] = useState(false);
  const scroll = useRef(null);
  const follow = useRef(true);
  const running = s.group === 'subagent' && !s.finished && !!s.runId;

  useEffect(() => {
    if (!rawOn) return undefined;
    let live = true;
    const load = () => store.raw(s).then((t) => live && setRaw(t), (e) => live && setNote({ text: e.message, bad: true }));
    load();
    const t = setInterval(load, 3000);
    return () => { live = false; clearInterval(t); };
  }, [rawOn, s.id, store]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = useCallback(async (fn) => {
    setBusy(true);
    setNote(null);
    try { setNote({ text: await fn() }); return true; } catch (e) { setNote({ text: e.message, bad: true }); return false; } finally { setBusy(false); }
  }, []);
  const send = async () => {
    const text = draft.trim();
    if (text && !busy && (await act(() => store.message(s, text)))) setDraft('');
  };
  const stop = async () => {
    if (await act(async () => { await store.stop(s); return 'Stopped'; })) setConfirm(false);
  };

  let body;
  if (rawOn) body = raw === null ? <Hint busy text="Reading the raw output…" /> : <Text selectable style={[type.monoSmall, { color: colors.textSecondary }]}>{raw || 'Nothing written yet.'}</Text>;
  else if (s.source === 'none') body = <Hint text={s.group === 'subagent' ? "This run's output isn't recorded, so there is nothing to show live." : "This session can't be viewed from here."} />;
  else if (!out) body = <Hint busy text="Opening live output…" />;
  else if (out.screen !== undefined) body = <ScrollView horizontal><Text selectable style={[type.monoSmall, { color: colors.text }]}>{screenText(out.screen) || 'Nothing on screen yet.'}</Text></ScrollView>;
  else if (!out.items.length) body = <Hint busy={!s.finished} text={s.finished ? 'This run ended without any output.' : 'Started. Waiting for its first step…'} />;
  else body = out.items.map((i, at) => <ActivityLine key={i.n} item={i} last={at === out.items.length - 1} over={s.finished} full />);

  const chip = (icon, label, onPress, tone = colors.text) => (
    <Pressable key={label} onPress={onPress} accessibilityRole="button" style={({ pressed }) => [styles.chip, { borderColor: withAlpha(tone, 0.24), backgroundColor: withAlpha(tone, pressed ? 0.18 : 0.08) }]}>
      <Ionicons name={icon} size={15} color={tone} />
      <Text style={[type.smallStrong, { color: tone }]}>{label}</Text>
    </Pressable>
  );
  const chips = [
    s.source === 'log' ? chip(rawOn ? 'reader-outline' : 'code-slash-outline', rawOn ? 'Readable' : 'Raw', () => setRawOn((v) => !v)) : null,
    s.taskId && !s.nodeId ? chip('checkbox-outline', 'Task', () => onTask(s)) : null,
    s.group === 'subagent' && !s.nodeId ? chip('git-network-outline', 'Mesh map', () => onMesh(s)) : null,
    running ? chip('stop-circle-outline', 'Stop', () => setConfirm(true), colors.error) : null,
  ].filter(Boolean);

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.root, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}
    >
      <View style={[styles.head, { borderBottomColor: colors.borderSubtle }]}>
        <CliMark backend={s.backend} size={28} />
        <View style={styles.flex}>
          <Text style={[type.h3, { color: colors.text }]} numberOfLines={1} accessibilityRole="header">{s.label}</Text>
          <SessionMeta session={s} store={store} model={out?.model} />
        </View>
        <IconButton icon="close" onPress={onClose} accessibilityLabel="Close" />
      </View>
      {chips.length ? <View style={styles.chipBar}><ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled">{chips}</ScrollView></View> : null}
      {s.reason && s.state !== 'verified' ? <Text style={[type.small, styles.why, { color: s.state === 'waiting' ? colors.warning : colors.textSecondary }]}>{s.reason}</Text> : null}
      <View style={styles.flex}>
        <ScrollView
          ref={scroll}
          style={styles.flex}
          contentContainerStyle={styles.feed}
          scrollEventThrottle={64}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => follow.current && scroll.current?.scrollToEnd({ animated: false })}
          onScrollBeginDrag={() => { follow.current = false; }}
          onScroll={({ nativeEvent: e }) => {
            const end = e.contentSize.height - e.contentOffset.y - e.layoutMeasurement.height < 48;
            if (end) follow.current = true;
            setBehind(!end && !follow.current);
          }}
        >
          {body}
        </ScrollView>
        {behind ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => { follow.current = true; setBehind(false); scroll.current?.scrollToEnd({ animated: true }); }}
            style={[styles.latest, { backgroundColor: colors.glassSheet, borderColor: colors.border }]}
          >
            <Text style={[type.smallStrong, { color: colors.text }]}>Jump to latest</Text>
          </Pressable>
        ) : null}
      </View>
      {note ? <Text accessibilityLiveRegion="polite" style={[type.small, styles.why, { color: note.bad ? colors.error : colors.success }]}>{note.text}</Text> : null}
      <View style={{ paddingBottom: Math.max(insets.bottom, SPACE.sm) }}>
        {confirm && running ? (
          <View style={[styles.dock, { borderTopColor: colors.borderSubtle }]}>
            <Text style={[type.small, styles.flex, { color: colors.text }]}>Stop this run? Files it already changed stay as they are.</Text>
            <Button title="Keep" variant="ghost" size="sm" onPress={() => setConfirm(false)} />
            <Button title="Stop run" variant="danger" size="sm" loading={busy} onPress={stop} />
          </View>
        ) : running ? (
          <View style={[styles.dock, { borderTopColor: colors.borderSubtle }]}>
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder="Tell this agent something…"
              placeholderTextColor={colors.textSecondary}
              accessibilityLabel="Message this agent"
              multiline
              style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: withAlpha(colors.text, 0.05) }]}
            />
            <Button title="Send" size="md" loading={busy} disabled={!draft.trim()} onPress={send} />
          </View>
        ) : null}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = themedStyles(() => ({
  root: { flex: 1 },
  flex: { flex: 1, minWidth: 0 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: SPACE.lg, paddingRight: SPACE.xs, minHeight: 56, borderBottomWidth: StyleSheet.hairlineWidth },
  chipBar: { flexGrow: 0 },
  chips: { gap: SPACE.sm, paddingHorizontal: SPACE.lg, paddingVertical: SPACE.sm },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: RADIUS.pill, borderWidth: 1 },
  why: { paddingHorizontal: SPACE.lg, paddingTop: SPACE.sm },
  feed: { gap: 10, padding: SPACE.lg, flexGrow: 1, width: '100%', maxWidth: 860, alignSelf: 'center' },
  latest: { position: 'absolute', bottom: 12, alignSelf: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, borderRadius: RADIUS.pill, borderWidth: 1 },
  dock: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, paddingHorizontal: SPACE.md, paddingTop: SPACE.sm, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, minHeight: 44, maxHeight: 120, fontSize: 16, lineHeight: 21, paddingHorizontal: 14, paddingVertical: 11, borderRadius: RADIUS.lg, borderWidth: 1 },
}));
