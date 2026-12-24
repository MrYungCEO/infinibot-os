/**
 * CliModeSwitcher — the chat composer's Agent | CLI switch on mobile (the web
 * chat's <chat-mode-switcher> as a bottom sheet). An icon button left of Send
 * shows who the thread talks to; tapping it opens a sheet: the InfiniBot agent,
 * the coding CLIs with a status dot (ready / needs sign-in / not installed),
 * and in CLI mode the working folder + model.
 *
 * CLI mode needs the gateway's chat.cli.* methods; on an older gateway the
 * CLIs show "After gateway update" and can't be picked.
 *
 * "CLI sessions" lists every session each CLI's own /resume would offer
 * (gateway cli.resume.list): CLI chips, search, open-now badges; tapping
 * one continues it in a chat bound to that session.
 */
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Modal } from '../lib/layout/use-layout';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useChatTokens } from './chat-tokens';
import { CLI_BACKENDS, CLI_LABELS, folderName } from './cli-route';
import { ProviderLogo } from '../utils/providerLogo';
import { tap } from '../utils/haptics';
import { filterSessions, groupSessionsByBackend, openBadge, sessionSubtitle } from './cli-sessions';
import { themedStyles } from '../theme/themed-styles';
import { ModalGlass } from '../ui-kit/Glass';

const LOGO = { 'claude-code': 'claude', codex: 'openai', opencode: 'opencode', gemini: 'gemini', grok: 'grok' };
const STATUS = { ready: 'Ready', login: 'Needs sign-in', unavailable: 'Not installed' };
const DOT = { ready: '#34d399', login: '#fbbf24', unavailable: '#6b7280', update: '#60a5fa' };

export function CliModeSwitcher({
  route, backends, cliModels = {}, cliSupported, folders = [], agentName, onChange, disabled,
  sessions = null, sessionsLoading = false, onLoadSessions, onPickSession, boundSession = null,
}) {
  const t = useChatTokens();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState(route?.cwd || '');
  const [model, setModel] = useState(route?.model || '');
  useEffect(() => {
    setFolder(route?.cwd || '');
    setModel(route?.model || '');
  }, [route?.mode, route?.backend, route?.cwd, route?.model]);

  const [sq, setSq] = useState({ backend: null, query: '', openOnly: false });
  useEffect(() => {
    if (!open || !onLoadSessions) return undefined;
    const h = setTimeout(() => onLoadSessions(sq), sq.query ? 250 : 0);
    return () => clearTimeout(h);
  }, [open, sq.backend, sq.query, sq.openOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  const cli = route?.mode === 'cli' ? route.backend : null;
  const pick = (next) => {
    tap();
    onChange?.(next);
  };
  const commitCli = (patch) => {
    if (!cli) return;
    const next = { mode: 'cli', backend: cli, ...(route.cwd ? { cwd: route.cwd } : {}), ...(route.model ? { model: route.model } : {}), ...patch };
    if (!next.cwd) delete next.cwd;
    if (!next.model) delete next.model;
    pick(next);
  };

  return (
    <>
      <Pressable
        onPress={() => { tap(); setOpen(true); }}
        disabled={disabled}
        hitSlop={6}
        style={styles.triggerTap}
        accessibilityRole="button"
        accessibilityLabel={cli ? `Chatting with ${CLI_LABELS[cli]}. Switch target` : `Chatting with ${agentName}. Switch to a coding CLI`}
        testID="chat-mode-switcher"
      >
        <View style={[styles.trigger, { borderColor: cli ? t.accent : t.borderStrong, backgroundColor: cli ? t.accentSoft : 'transparent' }]}>
          {cli ? <ProviderLogo provider={LOGO[cli]} size={16} color={t.accent} /> : <Ionicons name="terminal-outline" size={16} color={t.muted} />}
        </View>
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)} accessibilityLabel="Close" />
        <View style={[styles.sheet, { borderColor: 'transparent', paddingBottom: 14 + insets.bottom }]}>
          <ModalGlass sheet radius={20} />
          <View style={[styles.grab, { backgroundColor: t.borderStrong }]} />
          <ScrollView keyboardShouldPersistTaps="handled">
            <Text style={[styles.h, { color: t.muted }]}>CODING CLI · runs on your computer</Text>
            {CLI_BACKENDS.map((id) => {
              const b = backends.find((x) => x.id === id) || { id, status: 'unavailable' };
              const needsUpdate = !cliSupported && b.status !== 'unavailable';
              const blocked = needsUpdate || b.status === 'unavailable';
              const on = cli === id;
              return (
                <Pressable
                  key={id}
                  disabled={blocked}
                  onPress={() => pick({ mode: 'cli', backend: id, ...(route?.cwd ? { cwd: route.cwd } : {}) })}
                  style={[styles.row, on && { backgroundColor: t.accentSoft }, blocked && { opacity: 0.5 }]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on, disabled: blocked }}
                >
                  <View style={[styles.ico, { backgroundColor: t.surfaceStrong }]}>
                    <ProviderLogo provider={LOGO[id]} size={16} color={t.accent} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 15 }}>{on ? CLI_LABELS[id] : `Switch to ${CLI_LABELS[id]}`}</Text>
                    <View style={styles.sub}>
                      <View style={[styles.dot, { backgroundColor: DOT[needsUpdate ? 'update' : b.status] }]} />
                      <Text style={{ color: t.muted, fontSize: 12 }}>
                        {needsUpdate ? 'After gateway update' : STATUS[b.status]}{b.version ? ` · v${b.version}` : ''}
                      </Text>
                    </View>
                  </View>
                  {on ? <Ionicons name="checkmark" size={18} color={t.accent} /> : null}
                </Pressable>
              );
            })}
            {cli ? (
              <View style={[styles.cli, { borderColor: t.border }]}>
                <Text style={[styles.lbl, { color: t.muted }]}>Folder</Text>
                <TextInput
                  value={folder}
                  onChangeText={setFolder}
                  onEndEditing={() => commitCli({ cwd: folder.trim() })}
                  placeholder="Home folder (or /path/to/project)"
                  placeholderTextColor={t.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[styles.input, { color: t.textStrong, borderColor: t.borderStrong }]}
                />
                {folders.length ? (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 6 }}>
                    {folders.map((f) => (
                      <Pressable key={f} onPress={() => commitCli({ cwd: f })} style={[styles.chip, { borderColor: route.cwd === f ? t.accent : t.border }]}>
                        <Text style={{ color: t.text, fontSize: 12 }}>{folderName(f)}</Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                ) : null}
                <Text style={[styles.lbl, { color: t.muted, marginTop: 10 }]}>Model</Text>
                {(() => {
                  // Each CLI's own models (gateway chat.cli.models); Default = its catalogue default.
                  const entry = cliModels[cli];
                  const list = entry?.models || [];
                  if (!entry) return null;
                  const chip = (id, label) => {
                    const on = id ? route.model === id : !route.model;
                    return (
                      <Pressable
                        key={id || 'default'}
                        testID={`cli-model-${id || 'default'}`}
                        onPress={() => commitCli({ model: id || '' })}
                        style={[styles.chip, { borderColor: on ? t.accent : t.border, backgroundColor: on ? t.accentSoft : 'transparent' }]}
                      >
                        <Text style={{ color: on ? t.accent : t.text, fontSize: 12 }}>{label}</Text>
                      </Pressable>
                    );
                  };
                  return (
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 6 }}>
                      {chip('', `Default · ${entry.defaultLabel}`)}
                      {list.filter((m) => m.id !== entry.defaultModel).map((m) => chip(m.id, m.label))}
                    </ScrollView>
                  );
                })()}
                <TextInput
                  value={model}
                  onChangeText={setModel}
                  onEndEditing={() => commitCli({ model: model.trim() })}
                  placeholder={cliModels[cli]?.defaultLabel ? `Default (${cliModels[cli].defaultLabel})` : 'CLI default'}
                  placeholderTextColor={t.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[styles.input, { color: t.textStrong, borderColor: t.borderStrong }]}
                />
              </View>
            ) : null}
            <Text style={[styles.h, { color: t.muted, marginTop: 12 }]}>INFINIBOT AGENT</Text>
            <Pressable
              onPress={() => pick({ mode: 'agent' })}
              style={[styles.row, !cli && { backgroundColor: t.accentSoft }]}
              accessibilityRole="button"
              accessibilityState={{ selected: !cli }}
            >
              <View style={[styles.ico, { backgroundColor: t.surfaceStrong }]}>
                <Ionicons name="sparkles-outline" size={16} color={t.accent} />
              </View>
              <Text style={{ flex: 1, color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 15 }}>{cli ? `Switch to ${agentName}` : agentName}</Text>
              {!cli ? <Ionicons name="checkmark" size={18} color={t.accent} /> : null}
            </Pressable>
            {sessions ? (
              <View testID="cli-sessions">
                <Text style={[styles.h, { color: t.muted, marginTop: 12 }]}>
                  CLI SESSIONS · {sessions.backends.reduce((n, b) => n + b.total, 0)} on your computer
                </Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 6 }}>
                  {[{ backend: null, total: sessions.backends.reduce((n, b) => n + b.total, 0), open: 0 }, ...sessions.backends.filter((b) => b.total)].map((b) => {
                    const on = sq.backend === b.backend;
                    return (
                      <Pressable
                        key={b.backend || 'all'}
                        onPress={() => { tap(); setSq((q) => ({ ...q, backend: b.backend })); }}
                        style={[styles.chip, styles.chipRow, { borderColor: on ? t.accent : t.border, backgroundColor: on ? t.accentSoft : 'transparent' }]}
                      >
                        {b.backend ? <ProviderLogo provider={LOGO[b.backend]} size={12} color={t.accent} /> : null}
                        <Text style={{ color: t.text, fontSize: 12 }}>{b.backend ? CLI_LABELS[b.backend] : 'All'} {b.total}</Text>
                        {b.open ? <View style={[styles.dot, { backgroundColor: DOT.ready }]} /> : null}
                      </Pressable>
                    );
                  })}
                  <Pressable
                    onPress={() => { tap(); setSq((q) => ({ ...q, openOnly: !q.openOnly })); }}
                    style={[styles.chip, { borderColor: sq.openOnly ? t.accent : t.border, backgroundColor: sq.openOnly ? t.accentSoft : 'transparent' }]}
                  >
                    <Text style={{ color: t.text, fontSize: 12 }}>Open now</Text>
                  </Pressable>
                </ScrollView>
                <TextInput
                  value={sq.query}
                  onChangeText={(v) => setSq((q) => ({ ...q, query: v }))}
                  placeholder="Search sessions, prompts, folders…"
                  placeholderTextColor={t.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[styles.input, { color: t.textStrong, borderColor: t.borderStrong, marginBottom: 6 }]}
                />
                {groupSessionsByBackend(filterSessions(sessions.sessions, sq)).map((g) => (
                  <View key={g.backend}>
                    {sq.backend ? null : <Text style={[styles.lbl, { color: t.muted, marginTop: 6 }]}>{g.label}</Text>}
                    {g.sessions.map((s) => {
                      const badge = openBadge(s);
                      const on = boundSession?.backend === s.backend && boundSession?.id === s.id;
                      return (
                        <Pressable
                          key={`${s.backend}:${s.id}`}
                          testID={`cli-session-${s.backend}-${s.id}`}
                          onPress={() => { tap(); setOpen(false); onPickSession?.(s); }}
                          style={[styles.row, styles.sessRow, on && { backgroundColor: t.accentSoft }]}
                          accessibilityRole="button"
                          accessibilityLabel={`Continue ${CLI_LABELS[s.backend]} session ${s.title}`}
                        >
                          <View style={[styles.ico, { backgroundColor: t.surfaceStrong }]}>
                            <ProviderLogo provider={LOGO[s.backend]} size={14} color={t.accent} />
                          </View>
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text numberOfLines={1} style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 14 }}>{s.title}</Text>
                            <Text numberOfLines={1} style={{ color: t.muted, fontSize: 12, marginTop: 2 }}>{sessionSubtitle(s)}</Text>
                          </View>
                          {badge ? (
                            <View style={[styles.badge, { borderColor: badge.tone === 'busy' ? t.accent : DOT.ready }]}>
                              <Text style={{ color: badge.tone === 'busy' ? t.accent : DOT.ready, fontSize: 12 }}>{badge.text}</Text>
                            </View>
                          ) : null}
                          {on ? <Ionicons name="checkmark" size={16} color={t.accent} /> : null}
                        </Pressable>
                      );
                    })}
                  </View>
                ))}
                {!filterSessions(sessions.sessions, sq).length ? (
                  <Text style={{ color: t.muted, fontSize: 13, padding: 8 }}>{sessionsLoading ? 'Reading CLI sessions…' : 'No sessions match.'}</Text>
                ) : null}
                {sessions.nextOffset != null ? (
                  <Pressable onPress={() => onLoadSessions?.(sq, true)} style={[styles.chip, { alignSelf: 'center', marginTop: 6, borderColor: t.border }]}>
                    <Text style={{ color: t.text, fontSize: 12 }}>{sessionsLoading ? 'Loading…' : 'Show more'}</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            <Text style={[styles.foot, { color: t.muted }]}>Tip: type /cli codex or /agent in the message box.</Text>
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

const styles = themedStyles(() => ({
  triggerTap: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  trigger: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)' },
  sheet: { position: 'absolute', bottom: 0, alignSelf: 'center', width: '100%', maxWidth: 640, maxHeight: '82%', borderTopLeftRadius: 20, borderTopRightRadius: 20, borderWidth: 1, paddingHorizontal: 14, paddingTop: 6 },
  grab: { width: 40, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 10 },
  h: { fontSize: 12, letterSpacing: 0.6, fontWeight: '700', marginBottom: 6, marginTop: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingHorizontal: 8, borderRadius: 12 },
  ico: { width: 32, height: 32, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  sub: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  cli: { borderWidth: 1, borderRadius: 12, padding: 10, marginTop: 8 },
  lbl: { fontSize: 12, marginBottom: 4 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5, marginRight: 6 },
  foot: { fontSize: 12, marginTop: 12, textAlign: 'center' },
  chipRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  sessRow: { minHeight: 48 },
  badge: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2 },
}));
