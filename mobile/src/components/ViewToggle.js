import React from 'react';
import { View, StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS } from '../constants/theme';
import { themedStyles } from '../theme/themed-styles';
import { GlassLayer } from '../ui-kit/Glass';

const MODES = [
  { key: 'board',   icon: 'apps-outline' },
  { key: 'gallery', icon: 'images-outline' },
  { key: 'list',    icon: 'list-outline' },
];

function alpha(hex, a) {
  if (!hex) return `rgba(255,255,255,${a})`;
  if (hex.startsWith('rgba') || hex.startsWith('rgb')) return hex;
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
}

// 3-way segmented control: Board / Gallery / List.
// Self-contained — does not depend on parent styles.
// Pass `accent` (the active-state color) and `muted` (inactive icon color).
export function ViewToggle({ viewMode, setViewMode, accent = COLORS.primary, muted = '#71717A', compact = true }) {
  return (
    <View style={styles.wrap}>
      <GlassLayer tier="thin" radius={10} />
      <View style={styles.row}>
        {MODES.map(mode => {
          const active = viewMode === mode.key;
          return (
            <TouchableOpacity
              key={mode.key}
              onPress={() => setViewMode(mode.key)}
              activeOpacity={0.75}
              style={[
                styles.btn,
                compact && styles.btnCompact,
                active && { backgroundColor: alpha(accent, 0.22), borderColor: alpha(accent, 0.4) },
              ]}
              hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${mode.key} view`}
            >
              <Ionicons
                name={mode.icon}
                size={17}
                color={active ? accent : muted}
              />
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const styles = themedStyles(() => ({
  wrap: {
    borderRadius: 10,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    padding: 0,
  },
  btn: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnCompact: {
    width: 44,
    height: 44,
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
}));

export default ViewToggle;
