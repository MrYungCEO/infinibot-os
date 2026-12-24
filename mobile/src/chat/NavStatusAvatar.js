/**
 * NavStatusAvatar / NavStatusLine — the mobile twin of the web's
 * nav-status-ui.ts: an avatar with its live status overlay (typing bubble,
 * working ring, waiting badge, error dot, unread count) and the row's status
 * text (+ stacked mini avatars of the group members that are active).
 *
 * Animations use the native driver (transform / opacity on the UI thread),
 * exist only while a row has a live status (idle rows mount nothing
 * animated), and stop under the OS "Reduce motion" setting.
 */
import React, { memo, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, Text, View } from 'react-native';

import { useChatTokens } from './chat-tokens';
import { withAlpha } from '../theme/color-utils';
import { themedStyles } from '../theme/themed-styles';

export function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled?.().then((v) => alive && setReduced(Boolean(v))).catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.('reduceMotionChanged', (v) => setReduced(Boolean(v)));
    return () => {
      alive = false;
      sub?.remove?.();
    };
  }, []);
  return reduced;
}

function useLoop(make, enabled) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!enabled) {
      v.setValue(0);
      return undefined;
    }
    const anim = Animated.loop(make(v));
    anim.start();
    return () => anim.stop();
  }, [enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return v;
}

const Ring = memo(function Ring({ size, color, reduced }) {
  const spin = useLoop((v) => Animated.timing(v, { toValue: 1, duration: 1100, easing: Easing.linear, useNativeDriver: true }), !reduced);
  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const d = size + 6;
  return (
    <Animated.View
      pointerEvents="none"
      testID="nav-status-ring"
      style={[
        styles.ring,
        {
          width: d,
          height: d,
          borderRadius: d / 2,
          borderColor: withAlpha(color, 0.2),
          borderTopColor: color,
          borderRightColor: reduced ? color : withAlpha(color, 0.55),
          transform: [{ rotate }],
        },
      ]}
    />
  );
});

const Dot = memo(function Dot({ delay, color, reduced }) {
  const v = useLoop(
    (val) => Animated.sequence([
      Animated.delay(delay),
      Animated.timing(val, { toValue: 1, duration: 300, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.timing(val, { toValue: 0, duration: 300, easing: Easing.in(Easing.quad), useNativeDriver: true }),
      Animated.delay(480 - delay),
    ]),
    !reduced,
  );
  return (
    <Animated.View
      style={[
        styles.dot,
        {
          backgroundColor: color,
          opacity: reduced ? 0.9 : v.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] }),
          transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [0, -2.5] }) }],
        },
      ]}
    />
  );
});

const Bubble = memo(function Bubble({ t, reduced }) {
  return (
    <View pointerEvents="none" testID="nav-status-typing" style={[styles.bubble, { backgroundColor: t.surfaceStrong || t.surface, borderColor: withAlpha(t.accent, 0.55) }]}>
      <Dot delay={0} color={t.accent} reduced={reduced} />
      <Dot delay={160} color={t.accent} reduced={reduced} />
      <Dot delay={320} color={t.accent} reduced={reduced} />
    </View>
  );
});

const Waiting = memo(function Waiting({ t, reduced }) {
  const v = useLoop((val) => Animated.timing(val, { toValue: 1, duration: 1600, easing: Easing.out(Easing.quad), useNativeDriver: true }), !reduced);
  return (
    <View pointerEvents="none" testID="nav-status-waiting" style={[styles.wait, { backgroundColor: t.accent, borderColor: t.side || t.bg }]}>
      {!reduced ? (
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            styles.waitPulse,
            {
              borderColor: t.accent,
              opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.8, 0] }),
              transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, 2.1] }) }],
            },
          ]}
        />
      ) : null}
      <Text style={[styles.waitMark, { color: t.accentForeground || '#14110a' }]}>!</Text>
    </View>
  );
});

/** status: from navStatusFor(). children: the row's own avatar (size × size). */
export const NavStatusAvatar = memo(function NavStatusAvatar({ status, size = 34, showUnread = true, children }) {
  const t = useChatTokens();
  const reduced = useReducedMotion();
  const k = status?.kind || 'idle';
  const unread = showUnread && status?.unread > 0 && k !== 'waiting';
  return (
    <View style={[styles.wrap, { width: size, height: size }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {k === 'working' ? <Ring size={size} color={t.accent} reduced={reduced} /> : null}
      {children}
      {k === 'typing' ? <Bubble t={t} reduced={reduced} /> : null}
      {k === 'waiting' ? <Waiting t={t} reduced={reduced} /> : null}
      {k === 'error' ? <View testID="nav-status-error" style={[styles.err, { backgroundColor: t.danger || '#e5484d', borderColor: t.side || t.bg }]} /> : null}
      {unread ? (
        <View style={[styles.unread, { backgroundColor: t.accent, borderColor: t.side || t.bg }]}>
          <Text style={[styles.unreadText, { color: t.accentForeground || '#14110a' }]}>{status.unread > 99 ? '99+' : status.unread}</Text>
        </View>
      ) : null}
    </View>
  );
});

/** The row's status text; groups get stacked mini avatars of the active members. */
export const NavStatusLine = memo(function NavStatusLine({ status, renderMini, fontSize = 12 }) {
  const t = useChatTokens();
  if (!status || status.kind === 'idle') return null;
  const color = status.kind === 'error' ? (t.danger || '#e5484d') : t.accent;
  return (
    <View style={styles.line} testID="nav-status-line">
      {status.members?.length && renderMini ? (
        <View style={styles.stack}>
          {status.members.slice(0, 3).map((m, i) => (
            <View key={m.agentId} style={[styles.mini, { marginLeft: i ? -5 : 0, borderColor: m.kind === 'typing' ? t.accent : (t.side || t.bg) }]}>
              {renderMini(m.agentId, m.name)}
            </View>
          ))}
        </View>
      ) : null}
      <Text numberOfLines={1} style={{ flexShrink: 1, color, fontSize, fontFamily: status.kind === 'waiting' ? t.font.semiBold : t.font.medium }}>
        {status.label}
      </Text>
    </View>
  );
});

export function navStatusA11y(status) {
  if (!status) return '';
  const parts = [];
  if (status.kind !== 'idle') parts.push(status.label.replace(/…$/, ''));
  if (status.unread > 0) parts.push(`${status.unread} unread`);
  return parts.join(', ');
}

const styles = themedStyles(() => ({
  wrap: { alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', borderWidth: 2 },
  bubble: {
    position: 'absolute',
    right: -9,
    bottom: -5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 4,
    paddingVertical: 3,
    borderWidth: 1,
    borderTopLeftRadius: 8,
    borderTopRightRadius: 8,
    borderBottomRightRadius: 8,
    borderBottomLeftRadius: 2,
  },
  dot: { width: 4, height: 4, borderRadius: 2 },
  wait: { position: 'absolute', right: -4, top: -4, width: 15, height: 15, borderRadius: 8, alignItems: 'center', justifyContent: 'center', borderWidth: 2 },
  waitPulse: { borderRadius: 8, borderWidth: 2 },
  waitMark: { fontSize: 9, fontWeight: '800', lineHeight: 11 },
  err: { position: 'absolute', right: -1, bottom: -1, width: 10, height: 10, borderRadius: 5, borderWidth: 2 },
  unread: { position: 'absolute', right: -6, top: -5, minWidth: 16, height: 16, paddingHorizontal: 4, borderRadius: 8, alignItems: 'center', justifyContent: 'center', borderWidth: 2 },
  unreadText: { fontSize: 9, fontWeight: '800' },
  line: { flexDirection: 'row', alignItems: 'center', gap: 5, minWidth: 0, flexShrink: 1 },
  stack: { flexDirection: 'row' },
  mini: { width: 16, height: 16, borderRadius: 8, overflow: 'hidden', borderWidth: 1.5 },
}));
