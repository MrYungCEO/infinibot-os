/**
 * PinnedAgentsRail — the pinned agents as glass circles on the call screen.
 * Tap = talk to that agent (switches the call target, then listens).
 * Same list and order as the chat sidebar and the desktop hotkey orb.
 */
import React from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';

import { GLASS } from './Glass';
import { pinnedRailItems } from './pinned-rail-model';
import { themedStyles } from '../theme/themed-styles';

export function PinnedAgentsRail({ contacts, activeId, onPick, size = 48, style, textStyle, testID = 'infini-pinned-rail' }) {
  const items = pinnedRailItems(contacts);
  if (!items.length) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={style}
      contentContainerStyle={styles.row}
      testID={testID}
      accessibilityLabel="Pinned agents"
    >
      {items.map((a) => {
        const active = a.id === activeId;
        return (
          <Pressable
            key={a.id}
            onPress={() => onPick?.(a)}
            accessibilityRole="button"
            accessibilityLabel={`Talk to ${a.name}`}
            accessibilityState={{ selected: active }}
            testID={`infini-pinned-${a.id}`}
            style={({ pressed }) => [styles.item, { width: size + 22, opacity: pressed ? 0.75 : 1, transform: [{ scale: pressed ? 0.95 : 1 }] }]}
          >
            <View
              style={[
                styles.circle,
                { width: size, height: size, borderRadius: size / 2 },
                active ? styles.circleActive : null,
              ]}
            >
              {a.avatarUrl ? (
                <Image source={{ uri: a.avatarUrl }} style={{ width: size - 4, height: size - 4, borderRadius: (size - 4) / 2 }} />
              ) : (
                <Text style={[styles.initials, { fontSize: size * 0.32 }]}>{a.initials}</Text>
              )}
              {a.working ? <View style={styles.working} /> : null}
            </View>
            <Text numberOfLines={1} style={[textStyle, styles.label, active ? { color: GLASS.goldHi } : null]}>
              {a.name}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = themedStyles(() => ({
  row: { gap: 4, paddingHorizontal: 4, alignItems: 'flex-start' },
  item: { alignItems: 'center', gap: 4 },
  circle: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: GLASS.fill,
    borderWidth: 1.5,
    borderColor: GLASS.hairline,
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
  },
  circleActive: { borderColor: GLASS.gold, shadowColor: GLASS.gold, shadowOpacity: 0.55, shadowRadius: 12 },
  initials: { color: GLASS.gold, fontWeight: '700', letterSpacing: 0.6 },
  label: { color: GLASS.textMuted, fontSize: 12, maxWidth: 70, textAlign: 'center' },
  working: { position: 'absolute', right: 1, top: 1, width: 10, height: 10, borderRadius: 5, backgroundColor: GLASS.gold, borderWidth: 2, borderColor: '#0b0906' },
}));

export default PinnedAgentsRail;
