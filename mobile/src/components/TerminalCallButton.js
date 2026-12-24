/**
 * TerminalCallButton — header voice button on terminal-style screens
 * (TerminalsScreen, FederationTerminalScreen, ChatScreen via ChatHeader).
 *
 * Opens the InfiniBot call page (local voice by default, or the user's own
 * provider keys) — the same
 * destination as the More/Launchpad "Voice" item.
 *
 * Hidden when there is no session id, matching where it used to appear.
 */

import React from 'react';
import { TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { useTheme } from '../theme/ThemeProvider';
import { openVoice } from '../navigation/screen-registry';
import { themedStyles } from '../theme/themed-styles';

export function TerminalCallButton({ terminalSessionId, size = 17, style }) {
  const { colors } = useTheme();
  const navigation = useNavigation();

  if (!terminalSessionId) return null;

  return (
    <TouchableOpacity
      onPress={() => openVoice(navigation)}
      hitSlop={8}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel="Voice"
      accessibilityHint="Opens a voice call with InfiniBot"
      style={[styles.btn, style]}
    >
      <Ionicons name="mic-outline" size={size} color={colors.textMuted} />
    </TouchableOpacity>
  );
}

const styles = themedStyles(() => ({
  btn: {
    width: 44,
    height: 44,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
}));
