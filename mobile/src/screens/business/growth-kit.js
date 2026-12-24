/** Shared parts of the growth pages: titled blocks, forms from a field list, loading states. */
import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import * as Clipboard from 'expo-clipboard';

import { Field, SPACE } from '../../ui-kit';
import { useBiz } from './context';
import { Check, ErrorBar, Loading, Picker, T } from './kit';
import { SheetFrame, styles as frame } from './sheet-frame';

export function Block({ title, right, hint, children }) {
  return (
    <View style={{ gap: SPACE.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.sm }}><T v="h3" style={{ flex: 1 }} accessibilityRole="header">{title}</T>{right}</View>
      {hint ? <T v="small" tone="muted" style={{ marginTop: -4 }}>{hint}</T> : null}
      {children}
    </View>
  );
}

/** The page while its first read is running or has failed. Null once there is data. */
export function notReady(q, title) {
  if (q.data) return null;
  return <SheetFrame title={title}>{q.error ? <ErrorBar text={q.error} onRetry={q.retry} /> : <Loading rows={5} />}</SheetFrame>;
}

const KEYBOARD = { num: { keyboardType: 'numeric' }, url: { keyboardType: 'url', autoCapitalize: 'none', autoCorrect: false }, email: { keyboardType: 'email-address', autoCapitalize: 'none', autoCorrect: false }, code: { autoCapitalize: 'none', autoCorrect: false }, secret: { secureTextEntry: true, autoCapitalize: 'none', autoCorrect: false, autoComplete: 'off' } };
/** Fields as data: { k, label, type }, and an array puts two side by side. */
export function Form({ fields, v, set }) {
  const one = (f, half) => {
    if (!f) return null;
    const { k, label, type, options, hint, rows, ...rest } = f;
    const change = (x) => set(k, x);
    if (type === 'check') return <Check key={k} label={label} hint={hint} value={v[k]} onChange={change} />;
    if (type === 'pick') return <Picker key={k} label={label} options={options} value={v[k]} onChange={change} />;
    return <Field key={k} label={label} value={v[k]} onChangeText={change} helper={hint} style={half ? frame.half : undefined} {...(type === 'area' ? { multiline: true, rows: rows || 3 } : KEYBOARD[type])} {...rest} />;
  };
  return fields.filter(Boolean).map((f, i) => (Array.isArray(f) ? <View key={i} style={frame.fields}>{f.filter(Boolean).map((x) => one(x, true))}</View> : one(f)));
}
/** Form state with one setter: set('name', value). */
export function useForm(start) {
  const [v, setV] = useState(start);
  return [v, (k, x) => setV((p) => ({ ...p, [k]: x })), setV];
}

export function useCopy() {
  const { store } = useBiz();
  return async (text, what) => {
    try { await Clipboard.setStringAsync(text); store.toast(`${what} copied`); } catch { store.toast('Copy is not available here', 'err'); }
  };
}
/** Ask again every few seconds while a job runs. */
export function usePoll(on, fn, ms = 3000) {
  useEffect(() => { if (!on) return undefined; const t = setInterval(fn, ms); return () => clearInterval(t); }, [on, ms]); // eslint-disable-line react-hooks/exhaustive-deps
}
export const useBusy = () => { const { state } = useBiz(); return (method) => Boolean(state.busy[`act:${method}`]); };
