/**
 * AgentVoice — how the agent sounds on calls: its voice personas. The native
 * counterpart of the web's voice persona panel, on the same voice.persona.*
 * calls. Every save answers with the full saved state, which replaces ours.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import Slider from '@react-native-community/slider';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';

import { Button, Chip, Field, SPACE, RADIUS, SegmentedControl, SkeletonRow, useUIKit } from '../../ui-kit';
import { withAlpha } from '../../theme/color-utils';
import {
  LIST_LIMIT, MAX_PERSONAS, PACING, REWRITE_OPTIONS, SENTENCES, STYLE_SLIDERS, activateCall, explainVoiceError, fromLines, isPrivatePersona,
  optionCall, personaFromPreset, personaProblem, setCall, toLines, uniqueId, voiceChoices,
} from '../../lib/agents/voice-model';
import { Muted, Notice, Panel, PickerDialog, Section, SelectRow, ToggleRow } from './parts';
import { themedStyles } from '../../theme/themed-styles';

const ENGINES = [
  { key: 'chatterbox', label: 'Chatterbox' },
  { key: 'kokoro', label: 'Kokoro' },
  { key: 'auto', label: 'Setup default' },
];
const cap = (s) => s[0].toUpperCase() + s.slice(1);

/** One clip at a time; stops when the tab closes. */
function usePlayer() {
  const ref = useRef(null);
  const [playing, setPlaying] = useState('');
  const stop = useCallback(() => {
    const p = ref.current;
    ref.current = null;
    setPlaying('');
    if (!p) return;
    try { p.sub?.remove(); p.player.pause(); p.player.remove(); } catch { /* already gone */ }
    if (p.file) try { p.file.delete(); } catch { /* cache */ }
  }, []);
  useEffect(() => stop, [stop]);
  const play = useCallback(async (key, base64, mime) => {
    stop();
    let uri = `data:${mime || 'audio/mpeg'};base64,${base64}`;
    let file = null;
    if (Platform.OS !== 'web') {
      // eslint-disable-next-line global-require
      const { File, Paths } = require('expo-file-system');
      file = new File(Paths.cache, `persona-${Date.now()}.${/wav/.test(mime || '') ? 'wav' : 'mp3'}`);
      file.create({ overwrite: true });
      await file.write(base64, { encoding: 'base64' });
      uri = file.uri;
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
    }
    const player = createAudioPlayer(uri);
    const sub = player.addListener('playbackStatusUpdate', (st) => { if (st.didJustFinish) stop(); });
    ref.current = { player, sub, file };
    setPlaying(key);
    player.play();
  }, [stop]);
  return { playing, play, stop };
}

export function AgentVoice({ data, view: agent, entry, onDirty, ask, onCall }) {
  const { colors, type } = useUIKit();
  const { req, connected } = data;
  const agentId = agent.id;
  const [view, setView] = useState(null);
  const [presets, setPresets] = useState([]);
  const [draft, setDraft] = useState([]);
  const [activeId, setActiveId] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState('load');
  const [notice, setNotice] = useState(null);
  const [library, setLibrary] = useState(false);
  const [idea, setIdea] = useState('');
  const [question, setQuestion] = useState('Give me a quick status on my day.');
  const [reply, setReply] = useState('');
  const [pick, setPick] = useState(null);
  const audio = usePlayer();
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);

  const adopt = (v) => {
    setView((old) => ({ ...v, voices: v.voices || old?.voices }));
    setDraft(JSON.parse(JSON.stringify(v.personas || [])));
    setActiveId(v.activePersonaId || v.personas?.[0]?.id || '');
    setDirty(false);
  };
  const work = async (key, fn) => {
    setBusy(key);
    setNotice(null);
    try { await fn(); return true; } catch (e) { if (alive.current) setNotice({ kind: 'err', text: explainVoiceError(e) }); return false; } finally { if (alive.current) setBusy(''); }
  };
  const load = () => work('load', async () => {
    const [v, pr] = await Promise.all([req('voice.persona.get', { agentId, voices: true }), req('voice.persona.presets', {})]);
    if (!alive.current) return;
    adopt(v);
    setPresets(pr?.presets || []);
  });
  const usable = !!entry;
  useEffect(() => { if (usable && connected) void load(); }, [agentId, usable, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!usable) return <Muted style={styles.top}>{agent.virtual ? 'Command-line coders have no voice of their own.' : 'This agent is not in this InfiniBot’s config.'}</Muted>;
  if (!view) {
    return (
      <View style={styles.top} testID="agent-voice">
        {notice ? <><Notice {...notice} /><Button title="Try again" variant="secondary" onPress={load} style={styles.gap} /></> : <><SkeletonRow /><SkeletonRow avatar={false} /><SkeletonRow avatar={false} /></>}
      </View>
    );
  }

  const p = draft.find((x) => x.id === activeId) || draft[0] || null;
  const patch = (fn) => {
    setDraft((list) => list.map((x) => {
      if (x.id !== p.id) return x;
      const copy = JSON.parse(JSON.stringify(x));
      fn(copy);
      return copy;
    }));
    setDirty(true);
  };
  const switchTo = (id) => {
    if (id === p?.id) return;
    const before = activeId;
    setActiveId(id);
    if (dirty) return; // saved together with the open edits
    void work(`switch:${id}`, async () => {
      const call = activateCall(agentId, id);
      adopt(await req(call.method, call.params));
      setNotice({ kind: 'ok', text: `${draft.find((x) => x.id === id)?.name || 'This persona'} speaks on calls now.` });
    }).then((ok) => { if (!ok && alive.current) setActiveId(before); });
  };
  const problem = draft.map(personaProblem).find(Boolean) || null;
  const save = (extra = {}) => work('save', async () => {
    if (problem) throw new Error(problem);
    const call = setCall(agentId, draft, activeId, extra);
    adopt(await req(call.method, call.params));
    setNotice({ kind: 'ok', text: 'Saved. It applies from the next call turn.' });
  });
  const option = (extra) => {
    if (dirty) { void save(extra); return; }
    const before = view;
    setView({ ...view, ...extra });
    void work('option', async () => {
      const call = optionCall(agentId, extra);
      adopt(await req(call.method, call.params));
    }).then((ok) => { if (!ok && alive.current) setView(before); });
  };
  const add = (persona) => {
    setDraft((l) => [...l, persona]);
    setActiveId(persona.id);
    setDirty(true);
    setLibrary(false);
  };
  const preview = (key, params) => {
    if (audio.playing === key) { audio.stop(); return; }
    void work(`preview:${key}`, async () => {
      const r = await req('voice.persona.preview', params);
      if (!alive.current) return;
      await audio.play(key, r.audioBase64, r.mime);
      if (r.fellBack) setNotice({ kind: 'warn', text: `The chosen voice was not available, so this is ${r.engine}${r.voice ? `, ${r.voice}` : ''}.` });
    });
  };
  const generate = () => work('draft', async () => {
    const r = await req('voice.persona.draft', { description: idea.trim(), agentId });
    add({ ...r.persona, id: uniqueId(r.persona.id, draft) });
    setIdea('');
    setNotice({ kind: 'ok', text: r.note || 'Here is a draft. Change what you like, listen to it, then save.' });
  });
  const isPrivate = isPrivatePersona(p, view, presets);
  const test = () => work('test', async () => {
    setReply('');
    const r = await req('voice.persona.test', { agentId, message: question.trim(), persona: p, ...(isPrivate ? { asOwner: true } : {}) });
    setReply(r.reply);
  });
  const removeActive = () => ask({
    title: `Remove ${p.name}?`,
    body: 'It is gone once you save.',
    action: 'Remove',
    danger: true,
    run: async () => {
      const rest = draft.filter((x) => x.id !== p.id);
      setDraft(rest);
      setActiveId(rest[0]?.id || '');
      setDirty(true);
    },
  });
  const full = draft.length >= MAX_PERSONAS;
  const suggested = view.source === 'suggested' && !dirty;

  return (
    <View testID="agent-voice" style={styles.top}>
      {notice ? <Notice {...notice} onClose={() => setNotice(null)} /> : null}
      <Panel style={styles.panel}>
        <ToggleRow title="Persona on calls" detail={p ? `${view.agentName || agent.name} speaks as ${p.name}.` : 'No persona yet. Add one below.'} value={view.enabled} disabled={!!busy} onChange={(on) => option({ enabled: on })} testID="voice-enabled" />
        <ToggleRow title="Same style in text chat" value={view.inChat} disabled={!!busy} onChange={(on) => option({ inChat: on })} testID="voice-inchat" />
        <View style={styles.gapSm}>
          <Muted>Style check on replies</Muted>
          <SegmentedControl options={REWRITE_OPTIONS} value={view.rewrite} onChange={(v) => v !== view.rewrite && option({ rewrite: v })} size="sm" />
          <Muted>{view.rewrite === 'llm' ? 'An AI pass keeps replies in character. Adds a moment.' : view.rewrite === 'filter' ? 'Catches words the persona should not say. No delay.' : 'Replies are spoken as written.'}</Muted>
        </View>
      </Panel>

      <Section title="Personas" note={view.source === 'suggested' ? 'suggested, not saved yet' : undefined}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} accessibilityRole="radiogroup">
          {draft.map((x) => <Chip key={x.id} label={isPrivatePersona(x, view, presets) ? `${x.name} (18+)` : x.name} selected={x.id === p?.id} onPress={() => switchTo(x.id)} />)}
          <Chip label="Add a preset" icon={library ? 'chevron-up' : 'add'} onPress={() => setLibrary(!library)} />
        </ScrollView>
        {library || !draft.length ? (
          <View style={styles.gapSm}>
            {full ? <Muted>You have the maximum of {MAX_PERSONAS} personas.</Muted> : null}
            {presets.map((x) => (
              <View key={x.id} style={[styles.preset, { borderColor: colors.border, backgroundColor: colors.glassThin }]}>
                <View style={styles.flex}>
                  <Text style={[type.bodyStrong, { color: colors.text }]}>{x.name}{x.privateOnly ? ` (${x.badge || view.privateLabel || '18+'})` : ''}</Text>
                  <Muted>{x.blurb}</Muted>
                </View>
                <Button title={audio.playing === `preset:${x.id}` ? 'Stop' : 'Listen'} size="sm" variant="ghost" loading={busy === `preview:preset:${x.id}`} disabled={!!busy} onPress={() => preview(`preset:${x.id}`, { presetId: x.id })} />
                <Button title="Use" size="sm" variant="secondary" disabled={full} onPress={() => add(personaFromPreset(x, draft))} />
              </View>
            ))}
          </View>
        ) : null}
        {isPrivate ? <Notice kind="warn" text={`${p.name} only speaks in your own calls and app chat. Channels, emails and videos never get it.`} /> : null}
        <Field label="Or describe one" value={idea} onChangeText={setIdea} placeholder="A laid-back surfer who explains things simply" testID="voice-idea" />
        <Button title="Write it for me" icon="sparkles-outline" variant="secondary" loading={busy === 'draft'} disabled={idea.trim().length < 3 || full || !!busy} onPress={generate} />
      </Section>

      {p ? (
        <PersonaEditor
          key={p.id}
          p={p}
          view={view}
          patch={patch}
          onPick={setPick}
          preview={(
            <View style={styles.pair}>
              <Button title={audio.playing === `active:${p.id}` ? 'Stop' : 'Listen'} icon={audio.playing === `active:${p.id}` ? 'stop' : 'play'} variant="secondary" style={styles.flex} loading={busy === `preview:active:${p.id}`} disabled={!!busy} onPress={() => preview(`active:${p.id}`, { persona: p, text: p.greeting })} testID="voice-preview" />
              <Button title="Test call" icon="call-outline" variant="secondary" style={styles.flex} onPress={onCall} disabled={dirty} />
            </View>
          )}
        />
      ) : null}
      {p && dirty ? <Muted>Save first to hear your changes on a test call.</Muted> : null}

      {p ? (
        <Section title="Try a reply">
          <Field value={question} onChangeText={setQuestion} label="Ask it something" />
          <Button title="Answer in character" variant="secondary" loading={busy === 'test'} disabled={!question.trim() || !!busy} onPress={test} />
          {reply ? <View style={[styles.reply, { borderColor: colors.border, backgroundColor: colors.glassPanel }]}><Text style={[type.body, { color: colors.text }]}>{reply}</Text></View> : null}
        </Section>
      ) : null}

      {problem && dirty ? <Notice kind="err" text={problem} /> : null}
      <View style={[styles.pair, styles.gap]}>
        {p ? <Button title="Remove" icon="trash-outline" variant="ghost" style={styles.flex} onPress={removeActive} disabled={!!busy} /> : null}
        <Button title={suggested ? 'Keep these personas' : 'Save'} style={styles.flex2} loading={busy === 'save'} disabled={!!busy || (!dirty && view.source === 'config') || (!draft.length && !dirty) || !!problem} onPress={() => save()} testID="voice-save" />
      </View>
      {dirty ? <Button title="Undo all edits" variant="ghost" onPress={() => adopt(view)} disabled={!!busy} /> : null}
      <PickerDialog visible={!!pick} {...(pick || { options: [] })} onPick={(v) => pick.save(v)} onClose={() => setPick(null)} />
    </View>
  );
}

function StyleSlider({ def, value, onChange }) {
  const { colors, type } = useUIKit();
  return (
    <View>
      <View style={styles.ends}>
        <Text style={[type.small, { color: colors.textMuted }]}>{def.left}</Text>
        <Text style={[type.small, { color: colors.text }]}>{def.label}</Text>
        <Text style={[type.small, { color: colors.textMuted }]}>{def.right}</Text>
      </View>
      <Slider
        style={styles.slider}
        minimumValue={def.min ?? 0}
        maximumValue={def.max ?? 100}
        step={def.step ?? 5}
        value={value}
        onSlidingComplete={onChange}
        minimumTrackTintColor={colors.primary}
        maximumTrackTintColor={withAlpha(colors.text, 0.25)}
        thumbTintColor={colors.primary}
        accessibilityLabel={`${def.label}, from ${def.left} to ${def.right}`}
      />
    </View>
  );
}

/** Keeps the typed text (blank lines included) while the persona gets clean lines. */
function LinesField({ label, value, limit, onChange }) {
  const [text, setText] = useState(() => toLines(value));
  return <Field label={label} helper={`One per line, up to ${limit}`} multiline rows={3} value={text} onChangeText={(v) => { setText(v); onChange(fromLines(v).slice(0, limit)); }} />;
}

function PersonaEditor({ p, view, patch, onPick, preview }) {
  const { colors, type } = useUIKit();
  const [lang, setLang] = useState([p.language, p.accent].filter(Boolean).join(' / '));
  const custom = p.voiceMode === 'custom' && !!p.tts;
  const tts = p.tts || p.suggestedTts || { engine: 'auto' };
  const engine = tts.engine === 'chatterbox' || tts.engine === 'kokoro' ? tts.engine : 'auto';
  const fallback = tts.fallback || { engine: 'kokoro', voice: 'af_heart' };
  const own = view.userVoice?.label || 'the voice in Setup';
  const setTts = (part) => patch((x) => { x.tts = { ...(x.tts || { engine: 'auto' }), ...part }; });
  const voices = voiceChoices(view, engine, tts.voice);
  const kokoro = voiceChoices(view, 'kokoro', fallback.voice);
  const nameOf = (list, v) => list.find((o) => o.value === v)?.label || v || 'Default';
  return (
    <>
      <Section title="Character">
        <Field label="Name" value={p.name} onChangeText={(v) => patch((x) => { x.name = v; })} maxLength={60} testID="voice-name" />
        <Field label="Who they are" value={p.card} onChangeText={(v) => patch((x) => { x.card = v; })} multiline rows={4} maxLength={900} />
        <Field label="Language and accent" value={lang} placeholder="English / British" maxLength={80}
          onChangeText={(v) => { setLang(v); const [l, a] = v.split('/').map((s) => s.trim()); patch((x) => { x.language = l || undefined; x.accent = a || undefined; }); }} />
      </Section>
      <Section title="How they talk">
        {STYLE_SLIDERS.map((d) => <StyleSlider key={d.key} def={d} value={p.style?.[d.key] ?? 50} onChange={(v) => patch((x) => { x.style = { ...x.style, [d.key]: Math.round(v) }; })} />)}
        <Muted>Pace</Muted>
        <SegmentedControl options={PACING.map((k) => ({ key: k, label: cap(k) }))} value={p.style?.pacing} onChange={(v) => patch((x) => { x.style = { ...x.style, pacing: v }; })} size="sm" />
        <Muted>Sentences</Muted>
        <SegmentedControl options={SENTENCES.map((k) => ({ key: k, label: cap(k) }))} value={p.style?.sentenceLength} onChange={(v) => patch((x) => { x.style = { ...x.style, sentenceLength: v }; })} size="sm" />
        <LinesField label="Rules" value={p.rules} limit={LIST_LIMIT.rules} onChange={(v) => patch((x) => { x.rules = v; })} />
        <LinesField label="Catchphrases" value={p.catchphrases} limit={LIST_LIMIT.catchphrases} onChange={(v) => patch((x) => { x.catchphrases = v; })} />
        <LinesField label="Never say" value={p.avoid} limit={LIST_LIMIT.avoid} onChange={(v) => patch((x) => { x.avoid = v; })} />
        <LinesField label="Words it may use" value={p.vocabulary} limit={LIST_LIMIT.vocabulary} onChange={(v) => patch((x) => { x.vocabulary = v; })} />
        <Field label="Greeting" value={p.greeting || ''} onChangeText={(v) => patch((x) => { x.greeting = v || undefined; })} maxLength={200} />
        <Field label="Sign-off" value={p.signOff || ''} onChangeText={(v) => patch((x) => { x.signOff = v || undefined; })} maxLength={200} />
      </Section>
      <Section title="Voice" note={view.voices ? (view.voices.chatterbox?.ok ? 'Chatterbox is online' : 'Chatterbox is offline, Kokoro speaks') : undefined}>
        <SegmentedControl
          options={[{ key: 'user', label: 'My voice' }, { key: 'custom', label: 'Custom voice' }]}
          value={custom ? 'custom' : 'user'}
          onChange={(m) => patch((x) => {
            x.voiceMode = m;
            if (m === 'custom') x.tts = x.tts || JSON.parse(JSON.stringify(x.suggestedTts || view.userVoice?.binding || { engine: 'auto' }));
          })}
          testID="voice-mode"
        />
        <Text style={[type.small, { color: colors.textSecondary }]}>{custom ? `Speaks with ${nameOf(voices, tts.voice)}.` : `Speaks with ${own}. The persona changes the words, not the voice.`}</Text>
        {!custom && p.suggestedTts?.voice ? <Button title={`Use ${p.suggestedTts.voice}, suggested for this character`} size="sm" variant="ghost" onPress={() => patch((x) => { x.voiceMode = 'custom'; x.tts = JSON.parse(JSON.stringify(x.suggestedTts)); })} /> : null}
        {custom ? (
          <>
            <SegmentedControl options={ENGINES} value={engine} size="sm" onChange={(e) => setTts({ engine: e, voice: e === 'kokoro' ? 'af_heart' : e === 'chatterbox' ? 'default' : undefined, fallback })} />
            {engine !== 'auto' ? <SelectRow label="Voice" value={nameOf(voices, tts.voice)} onPress={() => onPick({ title: 'Choose a voice', options: voices, value: tts.voice, save: (v) => setTts({ voice: v }), emptyText: 'No voices found for this engine.' })} /> : null}
            <SelectRow label="If that voice is not available" value={nameOf(kokoro, fallback.voice)} onPress={() => onPick({ title: 'Choose a backup voice', options: kokoro, value: fallback.voice, save: (v) => setTts({ fallback: { engine: 'kokoro', voice: v, speed: tts.speed } }) })} />
            <StyleSlider def={{ label: `Speed ${(tts.speed ?? 1).toFixed(2)}x`, left: 'Slower', right: 'Faster', min: 0.7, max: 1.4, step: 0.05 }} value={tts.speed ?? 1} onChange={(v) => setTts({ speed: Math.round(v * 100) / 100 })} />
          </>
        ) : null}
        {preview}
      </Section>
    </>
  );
}

const styles = themedStyles(() => ({
  flex: { flex: 1 },
  flex2: { flex: 2 },
  top: { marginTop: SPACE.xs },
  gap: { marginTop: SPACE.lg },
  gapSm: { gap: SPACE.sm },
  panel: { paddingBottom: SPACE.md },
  pair: { flexDirection: 'row', gap: SPACE.md },
  chips: { gap: SPACE.sm, alignItems: 'center' },
  preset: { flexDirection: 'row', alignItems: 'center', gap: SPACE.xs, borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.md, padding: SPACE.md },
  reply: { borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.md, padding: SPACE.md },
  ends: { flexDirection: 'row', justifyContent: 'space-between' },
  slider: { width: '100%', height: 44 },
}));

export default AgentVoice;
