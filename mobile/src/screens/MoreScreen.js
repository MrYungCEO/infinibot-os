/**
 * MoreScreen — every core page as a tile, the Full InfiniBot browser, and the
 * app's own controls (connections, alerts, approvals, app settings).
 *
 * The catalogue comes from src/navigation/screen-registry.js, the same source
 * the Launchpad uses. Typing in the search also finds the web pages that open
 * in the in-app browser (src/navigation/web-routes.js).
 */
import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useDockSpace, useLayout } from '../lib/layout/use-layout';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { columnsFor } from '../lib/layout/layout';
import { APP_UTILITIES, CORE_PAGES, FULL_WEB_ENTRY, filterScreens, navigateToScreen } from '../navigation/screen-registry';
import { useSearchableSections } from '../plugins/plugin-store';
import { useTheme } from '../theme/ThemeProvider';
import { withAlpha } from '../theme/color-utils';
import { FONT_FAMILY } from '../hooks/useFonts';
import { tap } from '../utils/haptics';

const PAD = 16;
const GAP = 10;

function tileColumns(width, landscape) {
  if (landscape && width < 1100) return columnsFor(width - PAD * 2, 128, { gap: GAP, least: 3, max: 6 });
  if (width >= 1100) return 5;
  if (width >= 700) return 3;
  return 2;
}

export function MoreScreen({ navigation, gateway, notifications }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, landscape } = useLayout();
  const dock = useDockSpace();
  const [query, setQuery] = useState('');
  const searchable = useSearchableSections();
  const results = useMemo(() => filterScreens(query, searchable), [query, searchable]);
  const searching = Boolean(query.trim());

  const cols = tileColumns(width, landscape);
  const usable = width - insets.left - insets.right - PAD * 2;
  const tileWidth = Math.floor((usable - GAP * (cols - 1)) / cols);

  const open = useCallback((item) => {
    tap();
    navigateToScreen(navigation.getParent(), item, { gateway, notifications, switchSession: gateway?.switchSession });
  }, [navigation, gateway, notifications]);

  const s = useMemo(() => makeStyles(colors), [colors]);

  const row = (item) => (
    <Pressable
      key={item.key}
      onPress={() => open(item)}
      accessibilityRole="button"
      accessibilityLabel={item.title}
      accessibilityHint={item.desc}
      style={({ pressed }) => [s.row, pressed && s.pressed]}
    >
      <View style={s.icon}><Ionicons name={item.icon} size={20} color={withAlpha(colors.text, 0.8)} /></View>
      <View style={s.info}>
        <Text numberOfLines={1} style={s.title}>{item.title}</Text>
        {item.desc ? <Text numberOfLines={1} style={s.desc}>{item.desc}</Text> : null}
      </View>
      <Ionicons name={item.webPath ? 'globe-outline' : 'chevron-forward'} size={16} color={withAlpha(colors.text, 0.4)} />
    </Pressable>
  );

  return (
    <ScrollView
      style={s.screen}
      contentContainerStyle={{ paddingTop: 12, paddingLeft: PAD + insets.left, paddingRight: PAD + insets.right, paddingBottom: dock.bottom + insets.bottom + 16 }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
    >
      <View style={s.search}>
        <Ionicons name="search" size={18} color={colors.textMuted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search pages"
          placeholderTextColor={colors.textMuted}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="go"
          onSubmitEditing={() => { if (searching && results.flat.length) open(results.flat[0]); }}
          accessibilityLabel="Search pages"
          style={s.searchInput}
        />
        {query ? (
          <Pressable onPress={() => setQuery('')} style={s.clear} accessibilityRole="button" accessibilityLabel="Clear search">
            <Ionicons name="close-circle" size={18} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>

      {searching ? (
        results.flat.length ? (
          results.sections.map((sec) => (
            <View key={sec.title}>
              <Text style={s.sectionTitle} accessibilityRole="header">{sec.title}</Text>
              <View style={s.list}>{sec.items.map(row)}</View>
            </View>
          ))
        ) : (
          <View style={s.empty}>
            <Ionicons name="search" size={26} color={colors.textMuted} />
            <Text style={s.emptyTitle}>No pages match “{query.trim()}”</Text>
            <Text style={s.emptyText}>Try a shorter word.</Text>
          </View>
        )
      ) : (
        <>
          <View style={s.grid}>
            {CORE_PAGES.map((item) => (
              <Pressable
                key={item.key}
                onPress={() => open(item)}
                accessibilityRole="button"
                accessibilityLabel={item.title}
                accessibilityHint={item.desc}
                style={({ pressed }) => [s.tile, { width: tileWidth }, pressed && s.pressed]}
              >
                <Ionicons name={item.icon} size={22} color={colors.primary} />
                <Text numberOfLines={1} style={s.tileTitle}>{item.title}</Text>
              </Pressable>
            ))}
          </View>

          <Pressable
            onPress={() => open(FULL_WEB_ENTRY)}
            accessibilityRole="button"
            accessibilityLabel={FULL_WEB_ENTRY.title}
            accessibilityHint={FULL_WEB_ENTRY.desc}
            style={({ pressed }) => [s.web, pressed && s.pressed]}
          >
            <Ionicons name={FULL_WEB_ENTRY.icon} size={24} color={colors.primary} />
            <View style={s.info}>
              <Text style={s.title}>{FULL_WEB_ENTRY.title}</Text>
              <Text style={[s.desc, { lineHeight: 18 }]}>Dashboard, mesh, workflows, research, settings, plugins and every other page</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.primary} />
          </Pressable>

          <Text style={s.sectionTitle} accessibilityRole="header">This app</Text>
          <View style={s.list}>{APP_UTILITIES.map(row)}</View>
        </>
      )}
    </ScrollView>
  );
}

function makeStyles(colors) {
  const line = colors.border;
  const panel = colors.glassPanel;
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: 'transparent' },
    search: {
      flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingLeft: 14, marginBottom: 14,
      borderRadius: 14, borderWidth: 1, borderColor: withAlpha(colors.text, 0.12), backgroundColor: panel,
    },
    searchInput: { flex: 1, minHeight: 46, color: colors.text, fontFamily: FONT_FAMILY.regular, fontSize: 16, outlineStyle: 'none' },
    clear: { width: 44, height: 46, alignItems: 'center', justifyContent: 'center' },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP },
    tile: {
      minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14,
      borderRadius: 14, borderWidth: 1, borderColor: line, backgroundColor: panel,
    },
    tileTitle: { flex: 1, minWidth: 0, fontFamily: FONT_FAMILY.semiBold, fontSize: 15, color: colors.text },
    web: {
      flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 76, marginTop: GAP, paddingHorizontal: 14, paddingVertical: 12,
      borderRadius: 14, borderWidth: 1, borderColor: withAlpha(colors.primary, 0.4), backgroundColor: panel,
    },
    pressed: { backgroundColor: withAlpha(colors.text, 0.12) },
    sectionTitle: { marginTop: 22, marginBottom: 8, marginLeft: 2, fontFamily: FONT_FAMILY.semiBold, fontSize: 14, color: withAlpha(colors.text, 0.7) },
    list: { borderRadius: 14, borderWidth: 1, borderColor: line, backgroundColor: panel, overflow: 'hidden' },
    row: { flexDirection: 'row', alignItems: 'center', minHeight: 60, paddingHorizontal: 14, gap: 12 },
    icon: { width: 24, alignItems: 'center' },
    info: { flex: 1, minWidth: 0 },
    title: { fontFamily: FONT_FAMILY.semiBold, fontSize: 15, color: colors.text },
    desc: { fontSize: 13, color: colors.textMuted, marginTop: 2 },
    empty: { alignItems: 'center', gap: 6, paddingTop: 48, paddingHorizontal: 24 },
    emptyTitle: { color: colors.text, fontSize: 16, fontWeight: '600', marginTop: 4, textAlign: 'center' },
    emptyText: { color: colors.textMuted, fontSize: 14, textAlign: 'center' },
  });
}

export default MoreScreen;
