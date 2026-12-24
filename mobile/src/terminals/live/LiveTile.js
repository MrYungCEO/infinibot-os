/** One running subagent (or a terminal, view only) as a live glass tile. */
import React, { memo, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SvgXml } from 'react-native-svg';

import { Card } from '../../ui-kit/Card';
import { RADIUS, SPACE } from '../../ui-kit/tokens';
import { useTones } from './tones';
import { withAlpha } from '../../theme/color-utils';
import { ActivityLine } from './ActivityFeed';
import { CLI_LOGOS } from './cli-logos';
import { CLI_NAME, STATE_LABEL, formatAgo, formatElapsed, formatModel, screenText, stateTone } from './model';
import { useLiveOutput } from './useLiveSessions';
import { themedStyles } from '../../theme/themed-styles';

export function CliMark({ backend, size = 26 }) {
  const { colors } = useTones();
  const logo = CLI_LOGOS[backend];
  return (
    <View style={[styles.mark, { width: size + 8, height: size + 8, backgroundColor: withAlpha(colors.text, 0.07), borderColor: withAlpha(colors.text, 0.12) }]}>
      {logo
        ? <SvgXml xml={logo.xml} width={size * 0.72} height={size * 0.72} color={colors.text} />
        : <Ionicons name="terminal-outline" size={size * 0.68} color={colors.textSecondary} />}
    </View>
  );
}

function useSecond(on) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!on) return undefined;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [on]);
}

export function SessionMeta({ session: s, store, model, on = true }) {
  const { colors, type } = useTones();
  useSecond(on && !s.finished);
  const now = store.now();
  const tone = colors[stateTone(s.state)];
  const where = s.branch || (s.cwd || '').split('/').pop();
  const bits = [
    s.startedAt ? formatElapsed((s.endedAt || now) - s.startedAt) : null,
    s.lastActivityAt && !s.finished ? formatAgo(now - s.lastActivityAt) : null,
    formatModel(model || s.model) || CLI_NAME[s.backend] || null,
    s.nodeName || null,
    where || null,
  ].filter(Boolean);
  return (
    <View style={styles.meta}>
      <View style={[styles.dot, { backgroundColor: tone }]} />
      <Text style={[type.caption, { color: tone }]}>{STATE_LABEL[s.state]}</Text>
      <Text style={[type.caption, styles.flex, { color: colors.textSecondary }]} numberOfLines={1}>{bits.join('  ·  ')}</Text>
    </View>
  );
}

export const LiveTile = memo(function LiveTile({ session: s, store, visible, height, onOpen }) {
  const { colors, type } = useTones();
  const out = useLiveOutput(store, s.id, visible && s.source !== 'none');
  const waiting = s.state === 'waiting';
  const showReason = s.reason && s.state !== 'verified';
  return (
    <Card
      radius={RADIUS.lg}
      tint="neutral"
      onPress={() => onOpen(s)}
      accessibilityLabel={`${s.label}. ${CLI_NAME[s.backend] || 'Terminal'}. ${STATE_LABEL[s.state]}. Open full size`}
      style={[{ height }, waiting && { borderWidth: 1.5, borderColor: withAlpha(colors.warning, 0.7), borderRadius: RADIUS.lg }]}
    >
      <View style={styles.fill}>
        <View style={[styles.head, { borderBottomColor: colors.borderSubtle }]}>
          <CliMark backend={s.backend} />
          <View style={styles.flex}>
            <Text style={[type.smallStrong, { color: colors.text }]} numberOfLines={1}>{s.label}</Text>
            <SessionMeta session={s} store={store} model={out?.model} on={visible} />
          </View>
          <Ionicons name="expand-outline" size={16} color={colors.textSecondary} />
        </View>
        {showReason ? (
          <Text style={[type.caption, styles.why, { color: waiting ? colors.warning : colors.textSecondary }]} numberOfLines={2}>{s.reason}</Text>
        ) : null}
        <TileBody session={s} out={out} />
      </View>
    </Card>
  );
});

function TileBody({ session: s, out }) {
  const { colors, type } = useTones();
  if (s.source === 'none') return <Hint text={s.group === 'subagent' ? "This run's output isn't recorded, so there is nothing to show live." : "This session can't be viewed from here."} />;
  if (!out) return <Hint busy text="Opening live output…" />;
  if (out.screen !== undefined) {
    const text = screenText(out.screen);
    if (!text) return <Hint text="Nothing on screen yet." />;
    return (
      <View style={styles.tail}>
        <Text style={[type.monoSmall, { color: colors.text }]}>{text.split('\n').slice(-24).join('\n')}</Text>
      </View>
    );
  }
  if (!out.items.length) return <Hint busy={!s.finished} text={s.finished ? 'This run ended without any output.' : 'Started. Waiting for its first step…'} />;
  const items = out.items.slice(-12);
  // Bottom-anchored: the newest line is always in view without scrolling.
  return (
    <View style={styles.tail}>
      {items.map((i, at) => <ActivityLine key={i.n} item={i} last={at === items.length - 1} over={s.finished} />)}
    </View>
  );
}

export function Hint({ text, busy }) {
  const { colors, type } = useTones();
  return (
    <View style={styles.hint}>
      {busy ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null}
      <Text style={[type.small, { color: colors.textSecondary, textAlign: 'center' }]}>{text}</Text>
    </View>
  );
}

/** Finished runs and other tmux sessions: one quiet line, opens the same view. */
export function SessionRow({ session: s, store, onOpen }) {
  const { colors, type } = useTones();
  const now = store.now();
  const when = s.endedAt || s.lastActivityAt;
  const sub = s.group === 'subagent'
    ? (s.reason && s.state !== 'verified' ? s.reason : [CLI_NAME[s.backend], when && formatAgo(now - when)].filter(Boolean).join('  ·  '))
    : s.cwd;
  return (
    <Pressable
      onPress={() => onOpen(s)}
      accessibilityRole="button"
      accessibilityLabel={`${s.label}, ${STATE_LABEL[s.state]}`}
      style={({ pressed }) => [styles.row, { borderColor: colors.borderSubtle, backgroundColor: pressed ? withAlpha(colors.text, 0.12) : colors.glassPanel }]}
    >
      <CliMark backend={s.backend} size={24} />
      <View style={styles.flex}>
        <Text style={[type.smallStrong, { color: colors.text }]} numberOfLines={1}>{s.label}</Text>
        <Text style={[type.caption, { color: colors.textSecondary }]} numberOfLines={1}>{sub}</Text>
      </View>
      {s.group === 'subagent' ? <Text style={[type.caption, { color: colors[stateTone(s.state)] }]}>{STATE_LABEL[s.state]}</Text> : null}
    </Pressable>
  );
}

const styles = themedStyles(() => ({
  flex: { flex: 1, minWidth: 0 },
  mark: { alignItems: 'center', justifyContent: 'center', borderRadius: 9, borderWidth: 1 },
  fill: { flex: 1, overflow: 'hidden', borderRadius: RADIUS.lg },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: SPACE.md, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  why: { paddingHorizontal: SPACE.md, paddingTop: SPACE.sm },
  tail: { flex: 1, overflow: 'hidden', justifyContent: 'flex-end', gap: 7, paddingHorizontal: SPACE.md, paddingVertical: 10 },
  hint: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: SPACE.sm, padding: SPACE.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, paddingHorizontal: SPACE.md, borderRadius: RADIUS.md, borderWidth: 1 },
}));
