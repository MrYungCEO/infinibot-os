/** Small building blocks the calendar sheets share. */
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { withAlpha } from '../../theme/color-utils';
import { BottomSheet, Button, useUIKit } from '../../ui-kit';
import { themedStyles } from '../../theme/themed-styles';

/** Icon + text line in a details sheet. */
export function Line({ icon, children, sub, color, onPress, right, testID }) {
  const { colors, type } = useUIKit();
  const Body = onPress ? Pressable : View;
  return (
    <Body onPress={onPress} accessibilityRole={onPress ? 'button' : undefined} style={[styles.line, onPress && { minHeight: 44 }]} testID={testID}>
      <Ionicons name={icon} size={18} color={color || colors.textMuted} style={{ marginTop: 1 }} />
      <View style={styles.flex}>
        <Text style={[type.body, { color: color || colors.text }]} selectable={!onPress}>{children}</Text>
        {sub ? <Text style={[type.small, { color: colors.textSecondary }]}>{sub}</Text> : null}
      </View>
      {right || (onPress ? <Ionicons name="chevron-forward" size={16} color={colors.textMuted} /> : null)}
    </Body>
  );
}
export function Act({ icon, label, onPress, tone, busy, disabled, testID }) {
  const { colors, type } = useUIKit();
  const c = tone === 'danger' ? colors.error : colors.text;
  return (
    <Pressable onPress={onPress} disabled={busy || disabled} accessibilityRole="button" accessibilityLabel={label} aria-busy={!!busy} aria-disabled={!!disabled} testID={testID} style={({ pressed }) => [styles.act, { backgroundColor: withAlpha(colors.text, pressed ? 0.1 : 0.05), opacity: busy || disabled ? 0.45 : 1 }]}>
      <Ionicons name={icon} size={19} color={tone === 'main' ? colors.primary : c} />
      <Text numberOfLines={1} style={[type.caption, { color: tone === 'main' ? colors.primary : c }]}>{label}</Text>
    </Pressable>
  );
}
/** Wrapping pick-one (or pick-many) chips, 44 px tall to touch, 34 to look at. */
export function Picks({ options, value, onChange, many, label }) {
  const { colors, type } = useUIKit();
  const on = (k) => (many ? value.includes(k) : value === k);
  return (
    <View style={styles.picks} accessibilityRole={many ? undefined : 'radiogroup'} accessibilityLabel={label}>
      {options.map(([k, text, icon, color]) => (
        <Pressable key={String(k)} onPress={() => onChange(many ? (on(k) ? value.filter((x) => x !== k) : [...value, k]) : k)} accessibilityRole={many ? 'checkbox' : 'radio'} aria-checked={on(k)} accessibilityLabel={text} testID={`pick-${k}`} style={styles.pick}>
          <View style={[styles.pickIn, { borderColor: on(k) ? withAlpha(colors.primary, 0.65) : withAlpha(colors.text, 0.14), backgroundColor: on(k) ? withAlpha(colors.primary, 0.13) : 'transparent' }]}>
            {color ? <View style={[styles.swatch, { backgroundColor: color }]} /> : icon ? <Ionicons name={icon} size={15} color={on(k) ? colors.primary : colors.textSecondary} /> : null}
            <Text numberOfLines={1} style={[type.smallStrong, { color: on(k) ? colors.primary : colors.textSecondary, flexShrink: 1 }]}>{text}</Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}
export function Group({ label, children, right }) {
  const { colors, type } = useUIKit();
  return (
    <View style={{ gap: 2 }}>
      <View style={styles.groupHead}><Text style={[type.smallStrong, { color: colors.textMuted, flex: 1 }]}>{label}</Text>{right}</View>
      {children}
    </View>
  );
}

/** A question with clear answers: which runs change, who is told, what is deleted. */
export function ConfirmSheet({ ask, onPick, onClose, side }) {
  const { colors, type } = useUIKit();
  const last = useRef(ask);
  if (ask) last.current = ask;
  const a = ask || last.current;
  return (
    <BottomSheet visible={!!ask} onClose={onClose} side={side} testID="cal-confirm">
      {a?.title ? <Text style={[type.h2, { color: colors.text }]} accessibilityRole="header">{a.title}</Text> : null}
      {a?.body ? <Text style={[type.body, { color: colors.textSecondary }]}>{a.body}</Text> : null}
      {a?.warn ? <Line icon="people-outline">{a.warn}</Line> : null}
      <View style={{ gap: 8, marginTop: 4 }}>
        {(a?.choices || []).map((c, i) => <Button key={c.key} title={c.label} variant={c.danger ? 'danger' : i === 0 ? 'primary' : 'outline'} fullWidth onPress={() => onPick(c)} testID={`cal-confirm-${c.key}`} />)}
        <Button title="Keep as it is" variant="ghost" fullWidth onPress={onClose} testID="cal-confirm-no" />
      </View>
    </BottomSheet>
  );
}

/** One line at the bottom, with Undo when the change can be taken back. */
export function Toast({ toast, onUndo, onClose, bottom }) {
  const { colors, type } = useUIKit();
  const a = useRef(new Animated.Value(0)).current;
  const [shown, setShown] = useState(null);
  useEffect(() => {
    if (toast) { setShown(toast); Animated.timing(a, { toValue: 1, duration: 180, useNativeDriver: true }).start(); }
    else Animated.timing(a, { toValue: 0, duration: 140, useNativeDriver: true }).start(() => setShown(null));
    if (!toast) return undefined;
    const t = setTimeout(onClose, toast.undo ? 7000 : toast.tone === 'error' ? 6000 : 3800);
    return () => clearTimeout(t);
  }, [toast]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!shown) return null;
  const bad = shown.tone === 'error';
  return (
    <Animated.View pointerEvents="box-none" style={[styles.toastWrap, { bottom, opacity: a, transform: [{ translateY: a.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) }] }]}>
      <View style={[styles.toast, { backgroundColor: colors.glassSheet, borderColor: withAlpha(bad ? colors.error : colors.text, bad ? 0.5 : 0.16) }]} accessibilityLiveRegion="polite" accessibilityRole="alert" testID="cal-toast">
        <Ionicons name={bad ? 'alert-circle' : shown.icon || 'checkmark-circle'} size={18} color={bad ? colors.error : colors.primary} />
        <Text style={[type.smallStrong, { color: colors.text, flex: 1 }]} numberOfLines={3}>{shown.text}</Text>
        {shown.undo ? <Pressable onPress={onUndo} accessibilityRole="button" accessibilityLabel="Undo" hitSlop={8} style={styles.undo} testID="cal-undo"><Text style={[type.bodyStrong, { color: colors.primary }]}>Undo</Text></Pressable> : null}
        {shown.action ? <Pressable onPress={shown.action.run} accessibilityRole="button" hitSlop={8} style={styles.undo}><Text style={[type.bodyStrong, { color: colors.primary }]}>{shown.action.label}</Text></Pressable> : null}
      </View>
    </Animated.View>
  );
}

const styles = themedStyles(() => ({
  flex: { flex: 1, minWidth: 0 },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 5 },
  act: { flex: 1, minWidth: 60, height: 58, borderRadius: 14, alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 4 },
  picks: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 6 },
  pick: { height: 44, justifyContent: 'center', maxWidth: '100%' },
  pickIn: { height: 34, borderRadius: 17, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12 },
  swatch: { width: 9, height: 9, borderRadius: 4.5 },
  groupHead: { flexDirection: 'row', alignItems: 'center', minHeight: 24 },
  toastWrap: { position: 'absolute', left: 12, right: 12, alignItems: 'center', zIndex: 30 },
  toast: { maxWidth: 460, minHeight: 48, borderRadius: 16, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 8, shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 14 },
  undo: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 6 },
}));
