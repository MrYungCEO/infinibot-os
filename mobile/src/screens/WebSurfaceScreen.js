/**
 * WebSurfaceScreen — "Full InfiniBot": the in-app browser on the real web app,
 * for every page that is not one of the native core pages.
 *
 * Bar: close, back, forward, address (opens the page picker), reload, share.
 * Route params: { path, title }. Navigating here again opens the new path.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, BackHandler, Linking, Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { useLayout } from '../lib/layout/use-layout';
import { useUIKit, HIT, SPACE, RADIUS } from '../ui-kit';
import { withAlpha } from '../theme/color-utils';
import { WebSurface } from '../lib/web-surface';
import { webPageUrl } from '../lib/web-base';
import { secureStep } from '../lib/web-problem';
import { SecureNote } from '../components/connection/SecureAddress';
import { titleForWebPath } from '../navigation/web-routes';
import { useBrowserSections } from '../plugins/plugin-store';
import { PagePicker } from '../components/browser/PagePicker';
import { themedStyles } from '../theme/themed-styles';

function BarButton({ icon, label, onPress, disabled, colors, size = 22, compact }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      style={({ pressed }) => [styles.btn, compact && styles.btnCompact, pressed && { backgroundColor: withAlpha(colors.text, 0.1) }]}
    >
      <Ionicons name={icon} size={size} color={disabled ? withAlpha(colors.text, 0.28) : colors.text} />
    </Pressable>
  );
}

// "Not now" lasts until the app is opened again.
let noteDismissed = false;

export default function WebSurfaceScreen({ route, navigation, gateway }) {
  const { path = '/dashboard', title } = route?.params || {};
  const { colors } = useUIKit();
  const insets = useSafeAreaInsets();
  const { compactHeight: compact } = useLayout(); // landscape phone: a 40 px toolbar
  const web = useRef(null);
  const sections = useBrowserSections();
  const [nav, setNav] = useState({ path, canGoBack: false, canGoForward: false });
  const [cfg, setCfg] = useState(null);
  const [picker, setPicker] = useState(false);
  const [note, setNote] = useState(!noteDismissed);
  const [fixing, setFixing] = useState(false);
  const [failedPage, setFailedPage] = useState(false); // the problem page says it all
  const [saved, setSaved] = useState(false);
  const [fixError, setFixError] = useState(null);

  // ── progress bar ──
  const progress = useRef(new Animated.Value(0)).current;
  const [loading, setLoading] = useState(true);
  const onProgress = useCallback((p) => {
    setLoading(p < 1);
    Animated.timing(progress, { toValue: Math.max(0.06, p), duration: 160, useNativeDriver: false }).start(() => {
      if (p >= 1) progress.setValue(0);
    });
  }, [progress]);

  // Opened again for another page (a link, a deep link) while already mounted.
  useEffect(() => { setNav((n) => ({ ...n, path })); }, [path, route?.params?._ts]);
  const firstTs = useRef(route?.params?._ts);
  useEffect(() => {
    if (route?.params?._ts === firstTs.current) return;
    firstTs.current = route?.params?._ts;
    web.current?.open(path);
  }, [route?.params?._ts, path]);

  // Android back: the page's own history first, then leave the browser.
  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!navigation.isFocused() || !nav.canGoBack) return false;
      web.current?.goBack();
      return true;
    });
    return () => sub.remove();
  }, [nav.canGoBack, navigation]);

  const shown = nav.path || path;
  const name = useMemo(
    () => titleForWebPath(shown, sections) || (nav.path === path && title) || 'InfiniBot',
    [shown, nav.path, path, title, sections],
  );
  const currentUrl = () => web.current?.url() || (cfg ? webPageUrl(cfg, shown) : '');
  const origin = cfg ? cfg.base : '';

  // The page came from the computer's secure address, but the app itself still
  // connects to the old one: offer to switch. Or the page needs that address.
  const step = cfg?.limited ? secureStep(cfg.fix) : null;
  const offer = saved
    ? { text: 'Saved. This connection now uses your secure address.' }
    : cfg?.secureUrl
      ? { text: 'This page uses your computer’s secure address. Use it for the whole app too?', label: 'Switch', kind: 'switch' }
      : cfg?.limited
        ? { text: fixError || step?.body || 'This page needs a secure address to sign in. On your computer, turn on Setup › Remote access.', label: step && step.action.kind !== 'retry' ? step.action.label : null, kind: step?.action.kind }
        : null;
  const takeOffer = async () => {
    setFixing(true);
    const failed = await web.current?.fix(offer.kind);
    setFixing(false);
    setFixError(failed || null);
    if (!failed) setSaved(true);
  };
  useEffect(() => {
    if (!saved) return undefined;
    const t = setTimeout(() => setNote(false), 4000);
    return () => clearTimeout(t);
  }, [saved]);

  const openPage = (p) => {
    setPicker(false);
    setNav((n) => ({ ...n, path: p }));
    web.current?.open(p);
  };
  const share = async () => {
    const url = currentUrl();
    if (!url) return;
    try { await Share.share(Platform.OS === 'ios' ? { url } : { message: url }); } catch { /* dismissed */ }
  };

  return (
    <View style={styles.root}>
      <View
        style={[styles.bar, {
          paddingTop: insets.top, paddingLeft: insets.left + 4, paddingRight: insets.right + 4,
          backgroundColor: colors.glassPanel, borderBottomColor: colors.borderSubtle,
        }]}
      >
        <BarButton compact={compact} icon="close" label="Close browser" size={24} colors={colors} onPress={() => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('MainTabs'))} />
        <BarButton compact={compact} icon="chevron-back" label="Back" colors={colors} disabled={!nav.canGoBack} onPress={() => web.current?.goBack()} />
        <BarButton compact={compact} icon="chevron-forward" label="Forward" colors={colors} disabled={!nav.canGoForward} onPress={() => web.current?.goForward()} />
        <View style={[styles.address, compact && styles.compactH, { backgroundColor: withAlpha(colors.text, 0.07) }]}>
          <Pressable
            onPress={() => setPicker(true)}
            style={[styles.addressMain, compact && styles.compactH]}
            accessibilityRole="button"
            accessibilityLabel={`${name}. Choose another page`}
          >
            <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>{name}</Text>
            <Ionicons name="chevron-down" size={14} color={colors.textMuted} />
          </Pressable>
          <Pressable onPress={() => web.current?.reload()} style={[styles.reload, compact && styles.btnCompact]} accessibilityRole="button" accessibilityLabel="Reload">
            <Ionicons name="refresh" size={19} color={colors.textSecondary} />
          </Pressable>
        </View>
        <BarButton compact={compact} icon="share-outline" label="Share this page" colors={colors} onPress={share} />
        {loading ? (
          <Animated.View
            style={[styles.progress, { backgroundColor: colors.primary, width: progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }]}
            accessibilityRole="progressbar"
          />
        ) : null}
      </View>

      {offer && note && !failedPage ? (
        <SecureNote testID="secure-note" text={offer.text} actionLabel={offer.label} busy={fixing} onAction={takeOffer} onDismiss={() => { noteDismissed = true; setNote(false); }} />
      ) : null}

      <View style={{ flex: 1, paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: insets.bottom }}>
        <WebSurface ref={web} path={path} onNav={setNav} onProgress={onProgress} onConfig={setCfg} onProblem={setFailedPage} sendReq={gateway?.sendReq} onConnections={() => navigation.navigate('ConnectionsModal')} />
      </View>

      <PagePicker
        visible={picker}
        onClose={() => setPicker(false)}
        sections={sections}
        currentPath={shown}
        origin={origin}
        onOpenPath={openPage}
        onOpenExternal={(url) => { setPicker(false); Linking.openURL(url || currentUrl()).catch(() => {}); }}
        currentUrl={currentUrl}
      />
    </View>
  );
}

const styles = themedStyles(() => ({
  root: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  btnCompact: { width: 44, height: 40 },
  compactH: { height: 36 },
  btn: { width: HIT.min, height: HIT.min, borderRadius: RADIUS.md, alignItems: 'center', justifyContent: 'center' },
  address: { flex: 1, minWidth: 0, height: 36, overflow: 'hidden', borderRadius: RADIUS.md, flexDirection: 'row', alignItems: 'center' },
  addressMain: { flex: 1, minWidth: 0, height: HIT.min, paddingLeft: SPACE.md, flexDirection: 'row', alignItems: 'center', gap: 4 },
  name: { flexShrink: 1, fontSize: 15, fontWeight: '600' },
  reload: { width: HIT.min, height: HIT.min, alignItems: 'center', justifyContent: 'center' },
  progress: { position: 'absolute', left: 0, bottom: -1, height: 2 },
}));
