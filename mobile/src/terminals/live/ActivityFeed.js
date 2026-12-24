/** A run's live activity as readable lines: messages, tool calls, edits, errors. */
import React, { memo } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { SPACE } from '../../ui-kit/tokens';
import { useTones } from './tones';
import { formatElapsed } from './model';
import { themedStyles } from '../../theme/themed-styles';

const ICON = {
  run: 'terminal-outline', read: 'document-text-outline', edit: 'create-outline', search: 'search-outline',
  web: 'globe-outline', agent: 'people-outline', plan: 'checkbox-outline', tool: 'extension-puzzle-outline',
};

export const ActivityLine = memo(function ActivityLine({ item, last, over, full }) {
  const { colors, type } = useTones();
  const dim = { color: colors.textSecondary };
  switch (item.kind) {
    case 'message':
      return <Text selectable={full} style={[type.small, { color: colors.text }]} numberOfLines={full ? undefined : 7}>{item.text}</Text>;
    case 'tool': {
      const running = item.status === 'running' && !over;
      const bad = item.status === 'error';
      return (
        <View>
          <View style={styles.tool}>
            <Ionicons name={ICON[item.group] || ICON.tool} size={14} color={colors.textSecondary} />
            <Text style={[type.smallStrong, { color: colors.text }]}>{item.tool}</Text>
            <Text style={[type.monoSmall, styles.flex, dim]} numberOfLines={full ? 4 : 1}>{item.text}</Text>
            {item.added ? <Text style={[type.monoSmall, { color: colors.success }]}>+{item.added}</Text> : null}
            {item.removed ? <Text style={[type.monoSmall, { color: colors.error }]}>−{item.removed}</Text> : null}
            {running && item.elapsed ? <Text style={[type.caption, dim]}>{formatElapsed(item.elapsed * 1000)}</Text> : null}
            {running ? <ActivityIndicator size={12} color={colors.success} accessibilityLabel="Running" /> : null}
            {bad ? <Text style={[type.caption, { color: colors.error }]}>failed</Text> : null}
          </View>
          {item.output ? (
            <Text selectable={full} style={[type.monoSmall, styles.out, { color: bad ? colors.error : colors.textSecondary }]} numberOfLines={full ? undefined : 3}>
              {item.output}
            </Text>
          ) : null}
        </View>
      );
    }
    case 'thinking':
      if (!item.text && !last) return null;
      return <Text style={[type.small, styles.think, dim]} numberOfLines={full ? 12 : 2}>{item.text || 'Thinking…'}</Text>;
    case 'output':
      return <Text style={[type.monoSmall, dim]} numberOfLines={full ? undefined : 6}>{item.text}</Text>;
    case 'error':
      return <Text style={[type.small, { color: colors.error }]} numberOfLines={full ? undefined : 5}>{item.text}</Text>;
    default:
      return (
        <View style={styles.divide}>
          <View style={[styles.rule, { backgroundColor: colors.borderSubtle }]} />
          <Text style={[type.caption, dim]}>{item.text}</Text>
          <View style={[styles.rule, { backgroundColor: colors.borderSubtle }]} />
        </View>
      );
  }
});

const styles = themedStyles(() => ({
  flex: { flex: 1 },
  tool: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  out: { marginLeft: 20, marginTop: 2 },
  think: { fontStyle: 'italic' },
  divide: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm },
  rule: { flex: 1, height: StyleSheet.hairlineWidth },
}));
