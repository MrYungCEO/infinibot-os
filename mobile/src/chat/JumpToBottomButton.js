/**
 * JumpToBottomButton — floating "back to the latest message" control for the
 * chat lists (regular, contact and group chats). Dark glass disc, gold
 * hairline chevron (infini/icons, no emoji), gold unread pill, 48px target.
 * Placed by the caller just above the composer (`bottom`), right-aligned.
 */
import React, { useEffect, useRef } from 'react';
import { Animated, Platform, Pressable, Text, View } from 'react-native';

import { ChevronDownIcon } from '../infini/icons';
import { useChatTokens } from './chat-tokens';
import { unreadLabel } from './scroll-follow';
import { themedStyles } from '../theme/themed-styles';

const SIZE = 48;

export function JumpToBottomButton({ visible, unread = 0, onPress, bottom = 16, right = 16 }) {
  const t = useChatTokens();
  const anim = useRef(new Animated.Value(visible ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(anim, { toValue: visible ? 1 : 0, duration: 160, useNativeDriver: Platform.OS !== 'web' }).start();
  }, [visible, anim]);
  const label = unreadLabel(unread);
  return (
    <Animated.View
      pointerEvents={visible ? 'box-none' : 'none'}
      style={[
        styles.wrap,
        { bottom, right, opacity: anim, transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] },
      ]}
    >
      <Pressable
        testID="chat-jump-bottom"
        onPress={onPress}
        disabled={!visible}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={label ? `Jump to latest message, ${label} new` : 'Jump to latest message'}
        style={({ pressed }) => [
          styles.btn,
          {
            backgroundColor: pressed ? t.surfaceStrong : t.side,
            borderColor: t.borderStrong,
            shadowColor: '#000',
          },
          Platform.OS === 'web' ? { backdropFilter: 'blur(10px)', boxShadow: `0 6px 20px rgba(0,0,0,0.55), 0 0 0 1px ${t.accentSoft}` } : null,
        ]}
      >
        <ChevronDownIcon size={22} color={t.accent} strokeWidth={2} />
        {label ? (
          <View testID="chat-jump-bottom-count" style={[styles.badge, { backgroundColor: t.accent, borderColor: t.side }]}>
            <Text style={[styles.badgeText, { color: t.accentForeground, fontFamily: t.font?.bold }]}>{label}</Text>
          </View>
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

const styles = themedStyles(() => ({
  wrap: { position: 'absolute', zIndex: 20 },
  btn: {
    width: SIZE, height: SIZE, borderRadius: SIZE / 2, borderWidth: 1,
    alignItems: 'center', justifyContent: 'center',
    shadowOpacity: 0.5, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },
  badge: {
    position: 'absolute', top: -6, right: -6, minWidth: 22, height: 22, borderRadius: 11,
    paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center', borderWidth: 2,
  },
  badgeText: { fontSize: 12, lineHeight: 14 },
}));
