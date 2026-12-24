/** Terminals | Subagents | All, with live counts. The choice is remembered. */
import React from 'react';
import { Pressable, Text, View } from 'react-native';

import { useUIKit, RADIUS, SPACE } from '../../ui-kit/tokens';
import { withAlpha } from '../../theme/color-utils';
import { themedStyles } from '../../theme/themed-styles';

export function ViewToggle({ live, terminals: panels = 0, style }) {
  const terminals = live.terminals ?? panels;
  const { colors, type } = useUIKit();
  const tabs = [
    ['terminals', 'Terminals', terminals],
    ['subagents', 'Subagents', live.running],
    ['all', 'All', terminals + live.running],
  ];
  return (
    <View
      style={[styles.track, { backgroundColor: withAlpha(colors.text, 0.06), borderColor: withAlpha(colors.text, 0.1) }, style]}
      accessibilityRole="tablist"
    >
      {tabs.map(([key, label, n]) => {
        const on = live.view === key;
        const waiting = key === 'subagents' && live.waiting > 0;
        return (
          <Pressable
            key={key}
            onPress={() => live.setView(key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={`${label}, ${n}${waiting ? `, ${live.waiting} waiting for you` : ''}`}
            style={({ pressed }) => [
              styles.seg,
              on && { backgroundColor: withAlpha(colors.text, 0.15), borderColor: withAlpha(colors.text, 0.2) },
              pressed && { opacity: 0.7 },
            ]}
          >
            <Text style={[type.smallStrong, { color: on ? colors.text : colors.textSecondary }]} numberOfLines={1}>{label}</Text>
            <Text style={[type.caption, styles.num, { color: on ? colors.text : colors.textSecondary }]}>{n}</Text>
            {waiting ? <View style={[styles.dot, { backgroundColor: colors.warning }]} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = themedStyles(() => ({
  track: { flexDirection: 'row', borderRadius: RADIUS.pill, borderWidth: 1, padding: 2 },
  seg: {
    flex: 1, minHeight: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
    paddingHorizontal: SPACE.xs, borderRadius: RADIUS.pill, borderWidth: 1, borderColor: 'transparent',
  },
  num: { fontVariant: ['tabular-nums'] },
  dot: { width: 7, height: 7, borderRadius: 4 },
}));
