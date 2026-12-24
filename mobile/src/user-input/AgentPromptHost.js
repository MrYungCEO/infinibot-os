/**
 * AgentPromptHost — the native twin of the web's <ib-user-input-modal> plus an
 * approval card. Mounted once at the app root so an agent's request shows on
 * any screen, whichever backend asked (API agent or any CLI brain via the
 * InfiniBot MCP tools ask_user / request_secret / request_approval).
 *
 *   secret    masked input + Show/Hide, provider hint, "Get a key", where it
 *             will be stored, Check key (providers), Store / Later / Decline.
 *             The value lives only in this component's state, is sent once
 *             and cleared after every attempt. Never logged.
 *   question  text / single / multi / yes-no, optional "Other".
 *   approval  title, summary, details, Approve / Always allow / Deny + note.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { Modal } from '../lib/layout/use-layout';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { usePromptGateway, usePrompts } from './usePrompts';
import {
  activePrompt, answerReady, APPROVAL_LABELS, defaultAnswer, questionOptions, safeHelpUrl, storageLabel, toggleMulti,
} from './user-input-model';
import {
  answerRequest, checkProviderKey, declineRequest, laterRequest, provideSecret, resolveApproval,
} from './user-input-store';
import { COLORS } from '../constants/theme';
import { withAlpha } from '../theme/color-utils';
import { themedStyles } from '../theme/themed-styles';
import { ModalGlass } from '../ui-kit/Glass';

const RISK = { get low() { return COLORS.success; }, get medium() { return COLORS.warning; }, high: '#f97316', get critical() { return COLORS.error; } };

function SecretBody({ rec, busy, check }) {
  const spec = rec.secret || {};
  const [value, setValue] = useState('');
  const [show, setShow] = useState(false);
  useEffect(() => { setValue(''); setShow(false); }, [rec.id]);
  const help = safeHelpUrl(spec.helpUrl);
  const isProvider = spec.target === 'provider';
  const send = async () => {
    const v = value;
    setValue(''); // never keep it after an attempt
    await provideSecret(rec.id, v, isProvider && spec.validate !== false ? true : undefined);
  };
  const doCheck = async () => {
    await checkProviderKey(rec.id, spec.provider, value);
  };
  return (
    <>
      <Text style={s.label}>{isProvider ? `${spec.provider || 'Provider'} API key` : spec.name || 'Secret'}</Text>
      <View style={s.secretRow}>
        <TextInput
          testID="prompt-secret-input"
          value={value}
          onChangeText={setValue}
          secureTextEntry={!show}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
          textContentType="none"
          spellCheck={false}
          placeholder={spec.hint || 'Paste it here'}
          placeholderTextColor={COLORS.textMuted}
          style={[s.input, { flex: 1 }]}
          accessibilityLabel="Secret value"
        />
        <Pressable onPress={() => setShow((x) => !x)} hitSlop={8} style={s.eye} accessibilityRole="button" accessibilityLabel={show ? 'Hide' : 'Show'}>
          <Ionicons name={show ? 'eye-off-outline' : 'eye-outline'} size={18} color={COLORS.primary} />
        </Pressable>
      </View>
      {spec.hint ? <Text style={s.hint}>{spec.hint}</Text> : null}
      {help ? (
        <Pressable onPress={() => Linking.openURL(help)} accessibilityRole="link">
          <Text style={s.link}>Get a key ↗</Text>
        </Pressable>
      ) : null}
      <Text style={s.where}>{storageLabel(spec, rec.requester?.agentId)}</Text>
      {check && check.id === rec.id ? <Text style={[s.hint, { color: check.ok ? COLORS.success : COLORS.error }]}>{check.message}</Text> : null}
      <View style={s.actions}>
        {isProvider ? (
          <Btn kind="alt" label="Check key" disabled={busy || !value.trim()} onPress={doCheck} testID="prompt-check" />
        ) : null}
        <Btn kind="go" label="Store" disabled={busy || !value.trim()} onPress={send} testID="prompt-store" />
        <Btn kind="alt" label="Later" disabled={busy} onPress={() => { setValue(''); laterRequest(rec.id); }} />
        <Btn kind="no" label="Decline" disabled={busy} onPress={() => { setValue(''); declineRequest(rec.id); }} />
      </View>
    </>
  );
}

function QuestionBody({ rec, busy }) {
  const q = rec.question || { type: 'text' };
  const [answer, setAnswer] = useState(() => defaultAnswer(q));
  const [other, setOther] = useState('');
  useEffect(() => { setAnswer(defaultAnswer(q)); setOther(''); }, [rec.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const opts = questionOptions(q);
  const final = q.allowOther && other.trim()
    ? (q.type === 'multi' ? [...(Array.isArray(answer) ? answer : []), other.trim()] : other.trim())
    : answer;
  return (
    <>
      {q.type === 'text' ? (
        <TextInput
          testID="prompt-answer-input"
          value={typeof answer === 'string' ? answer : ''}
          onChangeText={setAnswer}
          multiline={q.multiline === true}
          placeholder={q.placeholder || 'Your answer'}
          placeholderTextColor={COLORS.textMuted}
          style={[s.input, q.multiline ? { minHeight: 90, textAlignVertical: 'top' } : null]}
        />
      ) : (
        <View style={{ gap: 8 }}>
          {opts.map((o) => {
            const on = q.type === 'multi' ? Array.isArray(answer) && answer.includes(o.value) : answer === o.value;
            return (
              <Pressable
                key={o.value}
                testID={`prompt-opt-${o.value}`}
                onPress={() => setAnswer(q.type === 'multi' ? toggleMulti(answer, o.value) : o.value)}
                accessibilityRole={q.type === 'multi' ? 'checkbox' : 'radio'}
                accessibilityState={{ checked: on }}
                style={[s.opt, on && s.optOn]}
              >
                <Ionicons
                  name={q.type === 'multi' ? (on ? 'checkbox' : 'square-outline') : (on ? 'radio-button-on' : 'radio-button-off')}
                  size={18}
                  color={on ? COLORS.primary : 'rgba(255,255,255,0.5)'}
                />
                <View style={{ flex: 1 }}>
                  <Text style={s.optText}>{o.label || o.value}</Text>
                  {o.description ? <Text style={s.hint}>{o.description}</Text> : null}
                </View>
              </Pressable>
            );
          })}
          {q.allowOther ? (
            <TextInput value={other} onChangeText={setOther} placeholder="Other…" placeholderTextColor={COLORS.textMuted} style={s.input} />
          ) : null}
        </View>
      )}
      <View style={s.actions}>
        <Btn kind="go" label="Send answer" disabled={busy || !answerReady(q, final)} onPress={() => answerRequest(rec.id, final)} testID="prompt-answer" />
        <Btn kind="alt" label="Later" disabled={busy} onPress={() => laterRequest(rec.id)} />
        <Btn kind="no" label="Decline" disabled={busy} onPress={() => declineRequest(rec.id)} />
      </View>
    </>
  );
}

function ApprovalBody({ a, busy }) {
  const [note, setNote] = useState('');
  useEffect(() => setNote(''), [a.id]);
  return (
    <>
      <View style={s.metaRow}>
        <View style={[s.dot, { backgroundColor: RISK[a.risk] || COLORS.primary }]} />
        <Text style={s.meta}>{a.source || 'agent'} · {a.risk} risk</Text>
      </View>
      {a.summary ? <Text style={s.body}>{a.summary}</Text> : null}
      {a.details ? <Text style={s.details} selectable>{a.details}</Text> : null}
      <TextInput value={note} onChangeText={setNote} placeholder="Note (optional)" placeholderTextColor={COLORS.textMuted} style={s.input} />
      <View style={s.actions}>
        {a.options.map((o) => (
          <Btn
            key={o}
            kind={o === 'deny' ? 'no' : o === 'approve' ? 'go' : 'alt'}
            label={APPROVAL_LABELS[o] || o}
            disabled={busy}
            onPress={() => resolveApproval(a.id, o, note.trim() || undefined)}
            testID={`prompt-approval-${o}`}
          />
        ))}
        <Btn kind="alt" label="Later" disabled={busy} onPress={() => laterRequest(a.id)} />
      </View>
    </>
  );
}

function Btn({ kind, label, onPress, disabled, testID }) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed }) => [s.btn, kind === 'go' ? s.btnGo : kind === 'no' ? s.btnNo : s.btnAlt, (disabled || pressed) && { opacity: disabled ? 0.45 : 0.8 }]}
    >
      <Text style={[s.btnText, kind !== 'go' && { color: kind === 'no' ? COLORS.error : COLORS.primary }]}>{label}</Text>
    </Pressable>
  );
}

export function AgentPromptHost({ gateway }) {
  usePromptGateway(gateway);
  const st = usePrompts();
  const insets = useSafeAreaInsets();
  const p = useMemo(() => activePrompt(st), [st]);
  if (!p) return null;
  const rec = p.item;
  const who = rec.requester?.label || rec.requester?.agentId || 'An agent';
  const icon = p.kind === 'secret' ? 'key-outline' : p.kind === 'approval' ? 'hand-left-outline' : 'help-circle-outline';
  const heading = p.kind === 'secret' ? 'needs a secret' : p.kind === 'approval' ? 'needs your approval' : 'has a question';
  return (
    <Modal visible transparent animationType="slide" onRequestClose={() => laterRequest(p.id)}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={s.wrap}>
        <Pressable style={s.backdrop} onPress={() => laterRequest(p.id)} accessibilityLabel="Later" />
        <View testID={`prompt-${p.kind}`} style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 14) }]}>
          <ModalGlass sheet radius={20} />
          <View style={s.head}>
            <Ionicons name={icon} size={20} color={COLORS.primary} />
            <Text style={s.who} numberOfLines={1}>{who} {heading}</Text>
            {st.busy ? <ActivityIndicator size="small" color={COLORS.primary} /> : null}
          </View>
          <ScrollView style={{ maxHeight: 520, flexShrink: 1 }} contentContainerStyle={{ gap: 10 }} keyboardShouldPersistTaps="handled">
            <Text style={s.title}>{rec.title}</Text>
            {p.kind !== 'approval' && rec.prompt ? <Text style={s.body}>{rec.prompt}</Text> : null}
            {p.kind === 'secret' ? <SecretBody rec={rec} busy={st.busy} check={st.check} /> : null}
            {p.kind === 'question' ? <QuestionBody rec={rec} busy={st.busy} /> : null}
            {p.kind === 'approval' ? <ApprovalBody a={rec} busy={st.busy} /> : null}
            {st.error ? <Text style={s.err}>{st.error}</Text> : null}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const s = themedStyles(() => ({
  wrap: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.55)' },
  sheet: { width: '100%', maxWidth: 640, alignSelf: 'center', maxHeight: '96%', backgroundColor: 'transparent', borderTopLeftRadius: 20, borderTopRightRadius: 20, borderWidth: 1, borderColor: 'transparent', padding: 16, gap: 10 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  who: { flex: 1, color: COLORS.textMuted, fontSize: 12, fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase' },
  title: { color: COLORS.text, fontSize: 17, fontWeight: '700' },
  body: { color: COLORS.textSecondary, fontSize: 14, lineHeight: 20 },
  label: { color: COLORS.primary, fontSize: 12, fontWeight: '700', letterSpacing: 0.5 },
  secretRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  eye: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10, borderWidth: 1, borderColor: withAlpha(COLORS.primary, 0.3) },
  input: { color: COLORS.text, minHeight: 44, borderRadius: 10, borderWidth: 1, borderColor: withAlpha(COLORS.primary, 0.3), paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, backgroundColor: COLORS.glassThin },
  hint: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17 },
  where: { color: COLORS.textMuted, fontSize: 11.5, lineHeight: 16 },
  link: { color: COLORS.primary, fontSize: 13, fontWeight: '700' },
  opt: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: COLORS.border },
  optOn: { borderColor: withAlpha(COLORS.primary, 0.6), backgroundColor: withAlpha(COLORS.primary, 0.08) },
  optText: { color: COLORS.text, fontSize: 14, fontWeight: '600' },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  meta: { color: COLORS.textMuted, fontSize: 12 },
  details: { color: COLORS.textSecondary, fontSize: 12, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', backgroundColor: COLORS.glassThin, padding: 10, borderRadius: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  btn: { paddingHorizontal: 16, paddingVertical: 11, borderRadius: 10, minWidth: 84, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  btnGo: { backgroundColor: COLORS.primary },
  btnNo: { borderWidth: 1, borderColor: 'rgba(248,113,113,0.5)' },
  btnAlt: { borderWidth: 1, borderColor: withAlpha(COLORS.primary, 0.4) },
  btnText: { color: COLORS.onPrimary, fontWeight: '800', fontSize: 13 },
  err: { color: COLORS.error, fontSize: 13 },
}));

export default AgentPromptHost;
