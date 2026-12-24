/**
 * PagePicker — the in-app browser's address field and list of web pages.
 * Type a page name to filter, or an address ("/mesh", a link to this InfiniBot)
 * and press Go. Sections come from navigation/web-routes.js browserSections().
 */
import React, { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Modal } from '../../lib/layout/use-layout';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';

import { useUIKit, HIT, SPACE, RADIUS } from '../../ui-kit';
import { withAlpha } from '../../theme/color-utils';
import { filterScreens } from '../../navigation/screen-registry';
import { resolveAddressInput } from '../../navigation/web-routes';
import { themedStyles } from '../../theme/themed-styles';

export function PagePicker({ visible, onClose, sections, currentPath, origin, onOpenPath, onOpenExternal, currentUrl }) {
  const { colors } = useUIKit();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (visible) { setText(''); setCopied(false); } }, [visible]);

  const found = useMemo(() => filterScreens(text, sections), [text, sections]);
  // A name that matches a page wins; anything that looks like an address is opened as one.
  const address = /[/?]|^https?:/i.test(text.trim()) ? resolveAddressInput(text, origin) : null;

  const go = () => {
    if (address?.external) onOpenExternal(address.external);
    else if (address?.path) onOpenPath(address.path);
    else if (found.flat.length && text.trim()) onOpenPath(found.flat[0].webPath);
  };
  const copy = async () => {
    try { await Clipboard.setStringAsync(currentUrl()); setCopied(true); } catch { /* clipboard blocked */ }
  };

  const line = { borderBottomColor: withAlpha(colors.text, 0.08) };
  const action = (icon, label, onPress) => (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [styles.action, { borderColor: withAlpha(colors.text, 0.14) }, pressed && { backgroundColor: withAlpha(colors.text, 0.08) }]}>
      <Ionicons name={icon} size={17} color={colors.text} />
      <Text style={[styles.actionText, { color: colors.text }]} numberOfLines={1}>{label}</Text>
    </Pressable>
  );

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1, backgroundColor: colors.background, paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }}
      >
        <View style={styles.head}>
          <View style={[styles.field, { borderColor: withAlpha(colors.primary, 0.45), backgroundColor: withAlpha(colors.text, 0.06) }]}>
            <Ionicons name="search" size={18} color={colors.textMuted} />
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder="Page name or address"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType={Platform.OS === 'ios' ? 'web-search' : 'default'}
              returnKeyType="go"
              onSubmitEditing={go}
              accessibilityLabel="Page name or address"
              style={[styles.input, { color: colors.text }]}
            />
          </View>
          <Pressable onPress={onClose} style={styles.done} accessibilityRole="button" accessibilityLabel="Close page list">
            <Text style={[styles.doneText, { color: colors.primary }]}>Done</Text>
          </Pressable>
        </View>

        <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: SPACE.lg, paddingBottom: insets.bottom + SPACE.xl }}>
          {text.trim() ? null : (
            <View style={styles.actions}>
              {action(copied ? 'checkmark' : 'copy-outline', copied ? 'Copied' : 'Copy link', copy)}
              {action('open-outline', 'Phone browser', () => onOpenExternal())}
            </View>
          )}
          {address ? (
            <Pressable onPress={go} accessibilityRole="button" style={[styles.row, line]}>
              <Ionicons name="arrow-forward-circle-outline" size={21} color={colors.primary} />
              <Text style={[styles.rowText, { color: colors.text }]} numberOfLines={1}>Open {address.external || address.path}</Text>
            </Pressable>
          ) : null}
          {found.sections.map((sec) => (
            <View key={sec.title}>
              <Text style={[styles.section, { color: sec.accent || colors.primary }]} accessibilityRole="header">{sec.title}</Text>
              {sec.items.map((it) => {
                const here = it.webPath === currentPath;
                return (
                  <Pressable
                    key={it.key}
                    onPress={() => onOpenPath(it.webPath)}
                    accessibilityRole="button"
                    accessibilityLabel={it.title}
                    accessibilityState={{ selected: here }}
                    style={({ pressed }) => [styles.row, line, pressed && { backgroundColor: withAlpha(colors.text, 0.06) }]}
                  >
                    <Ionicons name={it.icon} size={20} color={here ? colors.primary : colors.textSecondary} />
                    <Text style={[styles.rowText, { color: here ? colors.primary : colors.text }]} numberOfLines={1}>{it.title}</Text>
                    {here ? <Ionicons name="checkmark" size={18} color={colors.primary} /> : null}
                  </Pressable>
                );
              })}
            </View>
          ))}
          {!found.flat.length && !address ? (
            <Text style={[styles.none, { color: colors.textMuted }]}>No page called “{text.trim()}”.</Text>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = themedStyles(() => ({
  head: { flexDirection: 'row', alignItems: 'center', paddingLeft: SPACE.lg, paddingVertical: SPACE.sm },
  field: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, paddingHorizontal: SPACE.md, borderRadius: RADIUS.md, borderWidth: 1 },
  input: { flex: 1, minWidth: 0, minHeight: HIT.min + 2, fontSize: 16, outlineStyle: 'none' },
  done: { minHeight: HIT.min, minWidth: 64, alignItems: 'center', justifyContent: 'center', paddingHorizontal: SPACE.md },
  doneText: { fontSize: 16, fontWeight: '600' },
  actions: { flexDirection: 'row', gap: SPACE.sm, marginTop: SPACE.sm },
  action: { flex: 1, minHeight: HIT.min, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: SPACE.sm, borderWidth: 1, borderRadius: RADIUS.md },
  actionText: { fontSize: 14, fontWeight: '600' },
  section: { fontSize: 14, fontWeight: '700', marginTop: SPACE.xl, marginBottom: SPACE.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md, minHeight: 48, borderBottomWidth: StyleSheet.hairlineWidth },
  rowText: { flex: 1, minWidth: 0, fontSize: 16 },
  none: { fontSize: 15, textAlign: 'center', marginTop: 40 },
}));
