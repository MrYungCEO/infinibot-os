/**
 * The glass pieces of the connection screens.
 *
 *   Panel      a glass card with soft shadow (fields go here)
 *   IconTile   a lit square behind an icon
 *   Notice     what went wrong or what to do, with one or two buttons
 *   Steps      progress through a few named steps
 *   OrLine     "or" between two choices
 */
import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';

import { Button, Card, GlassLayer, RADIUS, SPACE, resolveTint, useUIKit } from '../../ui-kit';
import { legible } from '../../ui-kit/contrast';
import { withAlpha } from '../../theme/color-utils';

export function Panel({ children, style, gap = SPACE.lg, tint = 'neutral', testID }) {
  return (
    <Card depth={2} radius={RADIUS.xl} tint={tint} padded={SPACE.xl - 4} style={style} testID={testID}>
      <View style={{ gap }}>{children}</View>
    </Card>
  );
}

export function IconTile({ icon, size = 48, tone }) {
  const { colors } = useUIKit();
  const c = tone || colors.primary;
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.3, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderWidth: 1, borderColor: withAlpha(c, 0.4), borderTopColor: withAlpha(c, 0.75) }}>
      <LinearGradient colors={[withAlpha(c, 0.3), withAlpha(c, 0.06)]} start={{ x: 0.2, y: 0 }} end={{ x: 0.8, y: 1 }} style={StyleSheet.absoluteFill} />
      <Ionicons name={icon} size={Math.round(size * 0.48)} color={legible(colors, c, 3)} />
    </View>
  );
}

/** actions: [{ label, onPress, variant?, icon?, loading?, testID? }] */
export function Notice({ tone = 'danger', icon = 'alert-circle-outline', title, body, actions = [], floating = false, style, testID }) {
  const { colors, type } = useUIKit();
  const c = resolveTint(tone, colors);
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      testID={testID}
      style={[styles.notice, floating && { boxShadow: '0px 18px 44px -10px rgba(0,0,0,0.6)' }, style]}
    >
      <GlassLayer tier={floating ? 'thick' : 'thin'} radius={RADIUS.lg} tone={c} />
      <View style={styles.noticeRow}>
        <Ionicons name={icon} size={20} color={legible(colors, c)} style={{ marginTop: 1 }} />
        <View style={{ flex: 1, gap: 3 }}>
          {title ? <Text style={[type.bodyStrong, { color: colors.text }]} testID={testID && `${testID}-title`}>{title}</Text> : null}
          {body ? <Text style={[type.small, { color: colors.textSecondary }]}>{body}</Text> : null}
        </View>
      </View>
      {actions.length ? (
        <View style={styles.actions}>
          {actions.map((a, i) => (
            <Button key={a.label} title={a.label} icon={a.icon} onPress={a.onPress} loading={a.loading} testID={a.testID}
              accessibilityLabel={a.accessibilityLabel} variant={a.variant || (i ? 'secondary' : 'primary')} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** steps: [{ label, detail?, state: 'done' | 'now' | 'next' }] */
export function Steps({ steps }) {
  const { colors, type } = useUIKit();
  return (
    <View accessibilityRole="progressbar" accessibilityLiveRegion="polite" accessibilityLabel={steps.find((x) => x.state === 'now')?.label}>
      {steps.map((x, i) => (
        <View key={x.label} style={styles.step}>
          <View style={styles.rail}>
            <View style={[styles.dot, { borderColor: x.state === 'next' ? colors.borderStrong : colors.primary, backgroundColor: x.state === 'done' ? colors.primary : 'transparent' }]}>
              {x.state === 'done' ? <Ionicons name="checkmark" size={15} color={colors.onPrimary} />
                : x.state === 'now' ? <ActivityIndicator size="small" color={colors.primary} style={{ transform: [{ scale: 0.8 }] }} /> : null}
            </View>
            {i < steps.length - 1 ? <View style={[styles.line, { backgroundColor: x.state === 'done' ? withAlpha(colors.primary, 0.6) : colors.borderStrong }]} /> : null}
          </View>
          <View style={styles.stepText}>
            <Text style={[x.state === 'next' ? type.body : type.bodyStrong, { color: x.state === 'next' ? colors.textSecondary : colors.text }]}>{x.label}</Text>
            {x.detail && x.state === 'now' ? <Text style={[type.small, { color: colors.textSecondary, marginTop: 2 }]}>{x.detail}</Text> : null}
          </View>
        </View>
      ))}
    </View>
  );
}

export function OrLine({ label = 'or' }) {
  const { colors, type } = useUIKit();
  const line = { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: colors.borderStrong };
  return (
    <View style={styles.or}>
      <View style={line} />
      <Text style={[type.small, { color: colors.text }]}>{label}</Text>
      <View style={line} />
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { borderRadius: RADIUS.lg, padding: SPACE.lg - 2, gap: SPACE.md },
  noticeRow: { flexDirection: 'row', gap: SPACE.md - 2 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.sm },
  step: { flexDirection: 'row', gap: SPACE.md },
  rail: { alignItems: 'center' },
  dot: { width: 28, height: 28, borderRadius: 14, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  line: { width: 1.5, flex: 1, minHeight: 16, marginVertical: 3 },
  stepText: { flex: 1, paddingTop: 3, paddingBottom: SPACE.lg },
  or: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md, marginVertical: SPACE.md },
});
