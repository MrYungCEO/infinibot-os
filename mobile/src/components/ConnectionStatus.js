import React from 'react';
import { View, Text, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { PulsingDot } from './PulsingDot';
import { COLORS, FONTS, SPACING } from '../constants/theme';
import { themedStyles } from '../theme/themed-styles';

const STATUS_CONFIG = {
  disconnected: { color: COLORS.textMuted, label: 'OFFLINE', canReconnect: true },
  connecting: { color: COLORS.warning, label: 'CONNECTING...', canReconnect: false },
  connected: { color: COLORS.success, label: 'CONNECTED', canReconnect: false },
  error: { color: COLORS.error, label: 'ERROR', canReconnect: true },
};

export function ConnectionStatus({ status, onReconnect }) {
  const config = STATUS_CONFIG[status] || STATUS_CONFIG.disconnected;

  return (
    <TouchableOpacity
      style={styles.wrapper}
      onPress={config.canReconnect ? onReconnect : undefined}
      activeOpacity={config.canReconnect ? 0.7 : 1}
    >
      <View style={styles.blur}>
        <View style={styles.container}>
          <View style={styles.left}>
            <PulsingDot color={config.color} size={6} />
            <Text style={[styles.label, { color: config.color }]}>
              {config.label}
            </Text>
          </View>
          <View style={styles.right}>
            {config.canReconnect && (
              <Text style={styles.tapHint}>tap to reconnect</Text>
            )}
            {status === 'connected' && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Ionicons name="radio" size={10} color={COLORS.success} style={{ opacity: 0.5 }} />
                <Text style={styles.live}>LIVE</Text>
              </View>
            )}
          </View>
        </View>
      </View>
    </TouchableOpacity>
  );
}

const styles = themedStyles(() => ({
  wrapper: {
    overflow: 'hidden',
  },
  blur: {
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.lg,
    paddingVertical: 6,
    backgroundColor: COLORS.glassThin,
  },
  left: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  label: {
    ...FONTS.mono,
    fontWeight: '600',
    letterSpacing: 1.5,
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  tapHint: {
    ...FONTS.tiny,
    color: COLORS.textMuted,
    opacity: 0.6,
  },
  live: {
    ...FONTS.mono,
    color: COLORS.success,
    opacity: 0.5,
  },
}));
