/**
 * FloatingDock — glassmorphic floating tab bar.
 *
 * Drop this in as the `tabBar` prop of Tab.Navigator:
 *   <Tab.Navigator tabBar={(props) => <FloatingDock {...props} />}>
 *
 * The dock is absolutely positioned so it floats above content. On a phone on
 * its side it turns into a slim rail down the left edge, so it never takes
 * height; the navigator insets every tab scene past it (lib/layout).
 *
 * Screens add useDockSpace().bottom (+ insets.bottom) under scrolling content:
 * the pill's height in portrait, a small gap next to the rail.
 *
 * Design:
 *  - Pill shape, 24px gap from all 3 screen edges
 *  - The shared clear glass (ui-kit/Glass, tier "chrome")
 *  - Icon + label per tab; the active one sits in a lighter frosted pill
 */

import { CHAT_TABLET_MIN, CHAT_SIDE_WIDTH } from '../chat/layout';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  useWindowDimensions,
  Vibration,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { COLORS } from '../constants/theme';
import { useTheme } from '../theme/ThemeProvider';
import { GlassLayer } from '../ui-kit/Glass';
import { DockCustomizeModal, tabLabel } from './DockCustomizeModal';
import { launchpadStore } from '../services/launchpadStore';
import { InfinityGlyph } from '../infini/icons';
import { themedStyles } from '../theme/themed-styles';
import { DOCK_PILL_SPACE, useDockSpace } from '../lib/layout/use-layout';
import { RAIL_WIDTH, usesRail } from '../lib/layout/layout';

// ─── persistence ────────────────────────────────────────────────────────────
// Ordered array of route names that should appear in the dock. `null` (or
// missing) means DOCK_DEFAULT.
// `.v2`: layouts saved before the app was reduced to its core pages are ignored.
export const DOCK_SELECTION_STORAGE_KEY = '@infinibot/dock/quickNavItems.v2';
const DOCK_MAX_ITEMS = 5;
/** The tab bar out of the box. More holds the rest of the core pages. */
export const DOCK_DEFAULT = ['Chat', 'Agents', 'VoiceCall', 'Board', 'More'];

/**
 * The routes to show. More is always there: it is the only way to the pages
 * that are not in the dock.
 */
export function dockRoutes(routes, selection) {
  const byName = new Map(routes.map((r) => [r.name, r]));
  const pick = (names) => names.map((n) => byName.get(n)).filter(Boolean);
  let out = selection?.length ? pick(selection) : [];
  if (!out.some((r) => r.name !== 'More')) out = pick(DOCK_DEFAULT);
  const more = byName.get('More');
  if (more && !out.includes(more)) out = [...out.slice(0, DOCK_MAX_ITEMS - 1), more];
  return out;
}

// ─── sizing constants (exported so screens can add scroll padding) ──────────
export const DOCK_HEIGHT         = 66;
export const DOCK_H_MARGIN       = 22;   // left + right gap from screen edge
export const DOCK_V_MARGIN_BASE  = 20;   // minimum gap below dock from safe area
export const DOCK_RADIUS         = 34;   // pill shape

// Total bottom space a scrollable screen should pad by
// (actual safe-area insets are added at render time, so this is the fixed part)
// with the dock at the bottom (portrait). Orientation-aware: useDockSpace().
export const DOCK_BOTTOM_SPACE = DOCK_PILL_SPACE; // DOCK_HEIGHT + DOCK_V_MARGIN_BASE + 12
export { useDockSpace };

// ─── icon map ────────────────────────────────────────────────────────────────
// Exported so DockCustomizeModal can render the same icons for each route.
export const TAB_ICONS = {
  Chat:      { lib: 'ion', active: 'chatbubble-ellipses', inactive: 'chatbubble-ellipses-outline' },
  Agents:    { lib: 'ion', active: 'people-circle',       inactive: 'people-circle-outline' },
  Board:     { lib: 'ion', active: 'checkbox',            inactive: 'checkbox-outline' },
  Business:  { lib: 'ion', active: 'briefcase',           inactive: 'briefcase-outline' },
  VoiceCall: { lib: 'ion', active: 'mic',                 inactive: 'mic-outline' }, // InfiniBot call page (drawn as the gold ∞ orb)
  More:      { lib: 'ion', active: 'apps',                inactive: 'apps-outline' },
};

// ─── single tab button ───────────────────────────────────────────────────────
function DockTab({ route, isFocused, onPress, onLongPress, primary, rail }) {
  // The call button is the app's front door to InfiniBot: a gold ∞ orb.
  if (route.name === 'VoiceCall') {
    return (
      <TouchableOpacity
        onPress={onPress}
        onLongPress={onLongPress}
        activeOpacity={0.72}
        style={[styles.tabTouch, rail && styles.railTouch]}
        accessibilityRole="button"
        accessibilityLabel="Talk to InfiniBot"
        testID="dock-infinibot"
      >
        <View style={[styles.tabInner, rail && styles.railInner]}>
          <LinearGradient
            colors={['#fbe6a2', '#e9b949', '#a8762c']}
            start={{ x: 0.2, y: 0 }}
            end={{ x: 0.8, y: 1 }}
            style={[styles.infiniOrb, rail && styles.railOrb]}
          >
            <InfinityGlyph size={rail ? 22 : 24} color="#1a1206" strokeWidth={2.4} />
          </LinearGradient>
        </View>
      </TouchableOpacity>
    );
  }
  const cfg   = TAB_ICONS[route.name] || { lib: 'ion', active: 'ellipse', inactive: 'ellipse-outline' };

  const IconLib = cfg.lib === 'mci' ? MaterialCommunityIcons : Ionicons;
  const iconName = isFocused ? cfg.active : cfg.inactive;
  const iconColor = isFocused ? primary : COLORS.textSecondary;

  return (
    <TouchableOpacity
      onPress={onPress}
      onLongPress={onLongPress}
      activeOpacity={0.72}
      style={[styles.tabTouch, rail && styles.railTouch]}
      accessibilityRole="tab"
      accessibilityState={{ selected: isFocused }}
      accessibilityLabel={tabLabel(route.name)}
    >
      <View style={[styles.pill, rail && styles.railPill, isFocused && { backgroundColor: COLORS.isLight ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.13)', borderColor: COLORS.borderStrong }]}>
        <IconLib name={iconName} size={22} color={iconColor} />
      </View>
      <Text style={[styles.tabLabel, { color: iconColor }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>
        {tabLabel(route.name)}
      </Text>
    </TouchableOpacity>
  );
}

// ─── dock container ──────────────────────────────────────────────────────────
export function FloatingDock({ state, descriptors, navigation }) {
  const insets = useSafeAreaInsets();
  // Live theme primary — re-renders when the palette swaps via branding.update.
  const { colors } = useTheme();
  const primary = colors?.primary || COLORS.primary;

  // Position: safe area bottom + fixed margin
  const dockBottom = Math.max(insets.bottom, 8) + DOCK_V_MARGIN_BASE;
  // Width follows the window (rotation, split view, tablets) instead of the
  // size the screen had at launch.
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const rail = usesRail(windowWidth, windowHeight);
  // On tablets the Chat tab docks its chats list on the left; centre the dock
  // in the conversation pane so it never covers that list.
  const sideInset =
    windowWidth >= CHAT_TABLET_MIN && state.routes[state.index]?.name === 'Chat' ? CHAT_SIDE_WIDTH : 0;
  const lane = windowWidth - insets.left - insets.right - sideInset;
  const dockWidth = Math.min(lane - DOCK_H_MARGIN * 2, DOCK_MAX_WIDTH);
  const dockLeft = insets.left + sideInset + (lane - dockWidth) / 2;

  // ─── customize: persisted ordered list of route names to show ──────────────
  // `null` until we load (or if nothing is saved), in which case we render
  // every registered route in its default order.
  const [selection, setSelection] = useState(null);
  const [modalVisible, setModalVisible] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(DOCK_SELECTION_STORAGE_KEY);
        if (!alive || !raw) return;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setSelection(parsed.filter((n) => typeof n === 'string'));
        }
      } catch (_) {
        // Corrupt entry — ignore and use defaults.
      }
    })();
    return () => { alive = false; };
  }, []);

  // Routes actually rendered in the dock: filter + reorder by `selection`.
  // Any saved name that's no longer a registered route is dropped silently
  // so removing a Tab.Screen doesn't leave a phantom slot.
  const visibleRoutes = useMemo(() => dockRoutes(state.routes, selection), [state.routes, selection]);

  // What the modal treats as "currently selected" — derived so it reflects
  // any future renames of the underlying routes.
  const effectiveSelection = useMemo(
    () => visibleRoutes.map((r) => r.name),
    [visibleRoutes],
  );

  const persistSelection = useCallback(async (next) => {
    setSelection(next);
    try {
      await AsyncStorage.setItem(DOCK_SELECTION_STORAGE_KEY, JSON.stringify(next));
    } catch (_) {}
  }, []);

  const handleReset = useCallback(async () => {
    setSelection(null);
    try {
      await AsyncStorage.removeItem(DOCK_SELECTION_STORAGE_KEY);
    } catch (_) {}
  }, []);

  const openCustomize = useCallback(() => {
    // Light tactile cue — Vibration ships with react-native (no extra dep).
    try { Vibration.vibrate(12); } catch (_) {}
    setModalVisible(true);
  }, []);

  const openLauncher = useCallback(() => {
    try { Vibration.vibrate(12); } catch (_) {}
    launchpadStore.open();
  }, []);

  const iconForRoute = useCallback((routeName) => TAB_ICONS[routeName] || null, []);

  // Track the focused route by key so filtering doesn't desync the highlight.
  const focusedRouteKey = state.routes[state.index]?.key;
  // A page that is not in the dock (Business) was opened from More.
  const highlightKey = visibleRoutes.some((r) => r.key === focusedRouteKey)
    ? focusedRouteKey
    : visibleRoutes.find((r) => r.name === 'More')?.key;

  // A screen can go immersive (React Navigation convention): the focused tab
  // sets tabBarStyle.display = 'none' — e.g. the Knowledge Graph in landscape.
  if (descriptors?.[focusedRouteKey]?.options?.tabBarStyle?.display === 'none') return null;

  return (
    // pointerEvents="box-none" lets taps on the transparent surroundings
    // fall through to the screen content behind the dock.
    <View
      style={[
        styles.positioner,
        rail
          ? { top: 0, bottom: 0, left: 0, width: insets.left + RAIL_WIDTH }
          : { bottom: dockBottom, width: dockWidth, left: dockLeft },
      ]}
      testID={rail ? 'dock-rail' : 'dock-pill'}
      pointerEvents="box-none"
    >
      {/* Shadow wrapper: has iOS shadow + elevation but NO overflow clip */}
      <View style={rail ? styles.railWrap : styles.shadowWrap}>
        {/* Clip wrapper: rounded pill, clips the BlurView blur effect */}
        <View style={[styles.clipWrap, rail && styles.railClip]}>
          <GlassLayer tier="chrome" radius={rail ? 0 : DOCK_RADIUS} flush={rail} />
          {rail ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.railBorder]} /> : null}

          {/* Tab row */}
          <View
            style={rail
              ? [styles.railColumn, { paddingLeft: insets.left, paddingTop: Math.max(insets.top, 6), paddingBottom: Math.max(insets.bottom, 6) }]
              : styles.tabRow}
          >
            {visibleRoutes.map((route) => {
              const isFocused = highlightKey === route.key;

              const onPress = () => {
                const event = navigation.emit({
                  type: 'tabPress',
                  target: route.key,
                  canPreventDefault: true,
                });
                if (focusedRouteKey !== route.key && !event.defaultPrevented) {
                  navigation.navigate({ name: route.name, merge: true });
                }
              };

              // Long-press: More opens the Launchpad (search every page from
              // anywhere), any other tab opens the customize sheet.
              return (
                <DockTab
                  key={route.key}
                  route={route}
                  isFocused={isFocused}
                  onPress={onPress}
                  onLongPress={route.name === 'More' ? openLauncher : openCustomize}
                  primary={primary}
                  rail={rail}
                />
              );
            })}
          </View>
        </View>
      </View>

      <DockCustomizeModal
        visible={modalVisible}
        onClose={() => setModalVisible(false)}
        allRoutes={state.routes}
        selection={effectiveSelection}
        onChange={persistSelection}
        onReset={handleReset}
        maxItems={DOCK_MAX_ITEMS}
        iconForRoute={iconForRoute}
      />
    </View>
  );
}

// Widest the dock grows on tablets; it stays centred.
export const DOCK_MAX_WIDTH = 560;

const styles = themedStyles(() => ({
  infiniOrb: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#e9b949',
    shadowOpacity: 0.55,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 0 },
    elevation: 6,
  },
  positioner: {
    position: 'absolute',
  },

  shadowWrap: {
    borderRadius: DOCK_RADIUS,
    boxShadow:    '0px 16px 36px -12px rgba(0,0,0,0.55)',
  },

  clipWrap: {
    height:       DOCK_HEIGHT,
    borderRadius: DOCK_RADIUS,
    overflow:     'hidden',
  },

  tabRow: {
    flexDirection: 'row',
    flex:          1,
    alignItems:    'center',
    paddingHorizontal: 8,
  },

  tabTouch: {
    flex: 1,
    alignItems:  'center',
    justifyContent: 'center',
    height: DOCK_HEIGHT,
  },

  // Side rail (landscape phones): the same glass, full height, flush with the edge.
  railWrap: { flex: 1 },
  railClip: { flex: 1, height: undefined, borderRadius: 0 },
  railBorder: { borderRightWidth: 1, borderRightColor: COLORS.border },
  railColumn: { flex: 1, flexDirection: 'column', alignItems: 'stretch' },
  railTouch: { height: undefined, minHeight: 40 },
  railInner: { width: 44, height: 44 },
  railOrb: { width: 38, height: 38, borderRadius: 19 },
  railPill: { width: 46, height: 28, borderRadius: 14 },

  tabInner: {
    width:  48,
    height: 48,
    alignItems:     'center',
    justifyContent: 'center',
    position: 'relative',
  },

  pill: {
    width: 52,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabLabel: { fontSize: 12, lineHeight: 14, fontWeight: '600', marginTop: 2 },
}));

export default FloatingDock;
