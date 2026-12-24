/**
 * InlinePromptCards — an agent's ask_user question INLINE in the chat it was
 * asked from: the native twin of the web's <ib-user-input-card>
 * (ui/src/ui/user-input/user-input-card.ts).
 *
 *   single   tap a pill = answer      multi  toggle pills + Send
 *   confirm  Yes / No                 text   short box + Send
 *   + "Other" when allowed, "Open in a dialog", "Decline"
 *
 * Answering calls user_input.answer, which resolves the waiting ask_user tool
 * call — that answer IS the reply, so nothing is posted into the transcript.
 * A question shown here doesn't also pop the global sheet (like the web).
 */
import React, { memo, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { useChatTokens } from '../chat/chat-tokens';
import { tap } from '../utils/haptics';
import { usePrompts } from './usePrompts';
import { answerReady, defaultAnswer, finalAnswer, inlineQuestions, questionOptions, toggleMulti } from './user-input-model';
import { answerRequest, declineRequest, focusRequest, laterRequest } from './user-input-store';
import { themedStyles } from '../theme/themed-styles';

const MIN_TAP = 44;
/** Question ids already shown inline (the sheet stays closed for them). */
const inlined = new Set();


function answerLabel(answer, q) {
  const opts = questionOptions(q);
  const label = (v) => opts.find((o) => o.value === v)?.label || v;
  return Array.isArray(answer) ? answer.map(label).join(', ') : label(answer);
}

const QuestionCard = memo(function QuestionCard({ rec, busy, onAnswered }) {
  const t = useChatTokens();
  const q = rec.question || { type: 'text' };
  const [answer, setAnswer] = useState(() => defaultAnswer(q));
  const [other, setOther] = useState('');
  const [sending, setSending] = useState(false);
  useEffect(() => { setAnswer(defaultAnswer(q)); setOther(''); }, [rec.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const opts = questionOptions(q);
  const final = finalAnswer(q, answer, other);
  const disabled = busy || sending;

  const submit = async (value) => {
    if (disabled || !answerReady(q, value)) return;
    tap();
    setSending(true);
    const ok = await answerRequest(rec.id, value);
    setSending(false);
    if (ok) onAnswered?.({ id: rec.id, title: rec.title, answer: answerLabel(value, q) });
  };
  const tapToSend = q.type === 'single' || q.type === 'confirm';

  return (
    <View style={[styles.card, { borderColor: t.borderStrong, backgroundColor: t.surface }]} testID="inline-question" accessibilityLabel={`Question: ${rec.title}`}>
      <View style={styles.head}>
        <View style={[styles.ico, { backgroundColor: t.accentSoft, borderColor: t.borderStrong }]}>
          <Ionicons name="help-circle-outline" size={16} color={t.accent} />
        </View>
        <View style={styles.flex}>
          <Text style={[styles.kicker, { color: t.accent }]}>QUESTION</Text>
          <Text style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 14.5 }} numberOfLines={2}>{rec.title}</Text>
        </View>
        {sending ? <ActivityIndicator size="small" color={t.accent} /> : null}
      </View>
      {rec.prompt && rec.prompt !== rec.title ? <Text style={{ color: t.text, fontSize: 13.5, lineHeight: 20, marginBottom: 10 }}>{rec.prompt}</Text> : null}

      {q.type === 'text' ? (
        <View style={styles.row}>
          <TextInput
            testID="inline-question-input"
            value={typeof answer === 'string' ? answer : ''}
            onChangeText={setAnswer}
            multiline={q.multiline === true}
            placeholder={q.placeholder || 'Your answer'}
            placeholderTextColor={t.mutedStrong}
            onSubmitEditing={() => submit(final)}
            style={[styles.input, { color: t.text, borderColor: t.borderNeutral, fontFamily: t.font.regular }, q.multiline ? { minHeight: 80, textAlignVertical: 'top', paddingTop: 10 } : null]}
          />
          <Pressable onPress={() => submit(final)} disabled={disabled || !answerReady(q, final)} style={[styles.send, { backgroundColor: t.accent, opacity: disabled || !answerReady(q, final) ? 0.45 : 1 }]} accessibilityRole="button" accessibilityLabel="Send answer" testID="inline-question-send">
            <Ionicons name="arrow-up" size={18} color={t.accentForeground} />
          </Pressable>
        </View>
      ) : (
        <View style={styles.opts}>
          {opts.map((o) => {
            const on = q.type === 'multi' ? Array.isArray(answer) && answer.includes(o.value) : answer === o.value;
            return (
              <Pressable
                key={o.value}
                testID={`inline-opt-${o.value}`}
                disabled={disabled}
                onPress={() => (tapToSend ? submit(o.value) : (tap(), setAnswer(toggleMulti(answer, o.value))))}
                accessibilityRole={q.type === 'multi' ? 'checkbox' : 'button'}
                accessibilityState={{ checked: q.type === 'multi' ? on : undefined, disabled }}
                style={({ pressed }) => [
                  styles.opt,
                  { borderColor: on ? t.accent : q.type === 'confirm' && o.value === 'yes' ? t.borderStrong : t.borderNeutral, backgroundColor: on ? t.accentSoft : pressed ? t.rowHover : 'transparent' },
                ]}
              >
                {q.type === 'multi' ? <Ionicons name={on ? 'checkbox' : 'square-outline'} size={15} color={on ? t.accent : t.muted} /> : null}
                <View style={styles.optText}>
                  <Text style={{ color: on ? t.accent : t.textStrong, fontFamily: t.font.medium, fontSize: 13.5 }}>{o.label || o.value}</Text>
                  {o.description ? <Text style={{ color: t.muted, fontSize: 11.5 }}>{o.description}</Text> : null}
                </View>
              </Pressable>
            );
          })}
        </View>
      )}
      {q.allowOther && q.type !== 'text' ? (
        <View style={[styles.row, { marginTop: 10 }]}>
          <TextInput value={other} onChangeText={setOther} placeholder="Other…" placeholderTextColor={t.mutedStrong} style={[styles.input, { color: t.text, borderColor: t.borderNeutral }]} onSubmitEditing={() => submit(final)} />
          <Pressable onPress={() => submit(final)} disabled={disabled || !other.trim()} style={[styles.send, { backgroundColor: t.accent, opacity: disabled || !other.trim() ? 0.45 : 1 }]} accessibilityRole="button" accessibilityLabel="Send other answer">
            <Ionicons name="arrow-up" size={18} color={t.accentForeground} />
          </Pressable>
        </View>
      ) : null}
      {q.type === 'multi' ? (
        <Pressable onPress={() => submit(final)} disabled={disabled || !answerReady(q, final)} style={[styles.go, { backgroundColor: t.accent, opacity: disabled || !answerReady(q, final) ? 0.45 : 1 }]} accessibilityRole="button" testID="inline-question-send">
          <Text style={{ color: t.accentForeground, fontFamily: t.font.semiBold, fontSize: 14 }}>Send</Text>
        </Pressable>
      ) : null}
      <View style={styles.foot}>
        <Pressable onPress={() => focusRequest(rec.id)} style={styles.link} accessibilityRole="button" hitSlop={6}>
          <Text style={{ color: t.muted, fontSize: 12 }}>Open in a dialog</Text>
        </Pressable>
        <Pressable onPress={() => declineRequest(rec.id)} disabled={disabled} style={styles.link} accessibilityRole="button" hitSlop={6}>
          <Text style={{ color: t.muted, fontSize: 12 }}>Decline</Text>
        </Pressable>
      </View>
    </View>
  );
});

/** All open questions for this chat, plus a short "You answered …" after answering. */
export function InlinePromptCards({ sessionKey, groupId = null, style }) {
  const t = useChatTokens();
  const st = usePrompts();
  const questions = useMemo(() => inlineQuestions(st, { sessionKey, groupId }).map((r) => r.item), [st, sessionKey, groupId]);
  const [answered, setAnswered] = useState(null);

  useEffect(() => {
    for (const r of questions) {
      if (inlined.has(r.id)) continue;
      inlined.add(r.id);
      if (!st.dismissed.includes(r.id) && st.focusId !== r.id) laterRequest(r.id);
    }
  }, [questions]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!answered) return undefined;
    const id = setTimeout(() => setAnswered(null), 6000);
    return () => clearTimeout(id);
  }, [answered]);

  if (!questions.length && !answered) return null;
  return (
    <View style={[styles.wrap, style]}>
      {questions.map((r) => <QuestionCard key={r.id} rec={r} busy={st.busy} onAnswered={setAnswered} />)}
      {st.error && questions.length ? <Text style={{ color: t.danger, fontSize: 12 }}>{st.error}</Text> : null}
      {answered && !questions.some((r) => r.id === answered.id) ? (
        <View style={[styles.done, { borderColor: t.borderNeutral, backgroundColor: t.surface }]} accessibilityRole="text" testID="inline-question-done">
          <Ionicons name="checkmark-circle" size={15} color={t.accent} />
          <Text style={{ color: t.text, fontSize: 12.5, flex: 1 }} numberOfLines={2}>
            You answered <Text style={{ color: t.accent, fontFamily: t.font.semiBold }}>{answered.answer}</Text> — {answered.title}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = themedStyles(() => ({
  wrap: { gap: 10, marginBottom: 10 },
  flex: { flex: 1, minWidth: 0 },
  card: { borderWidth: 1, borderRadius: 16, padding: 14 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 },
  ico: { width: 30, height: 30, borderRadius: 9, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  kicker: { fontSize: 10, letterSpacing: 1.6, fontWeight: '700' },
  opts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  opt: { flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 8, minHeight: MIN_TAP, maxWidth: '100%' },
  optText: { flexShrink: 1, gap: 1 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  input: { flex: 1, minHeight: MIN_TAP, borderWidth: 1, borderRadius: 11, paddingHorizontal: 12, fontSize: 14 },
  send: { width: MIN_TAP, height: MIN_TAP, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  go: { marginTop: 10, minHeight: MIN_TAP, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  foot: { flexDirection: 'row', gap: 16, marginTop: 8 },
  link: { minHeight: 32, justifyContent: 'center' },
  done: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, minHeight: 40 },
}));
