/**
 * ScreenErrorBoundary — keeps one screen's render error from unmounting the
 * whole app. Wrapped around every screen by the navigators (`screenLayout`).
 * Shows what failed, lets the user retry or leave.
 */
import React from 'react';
import { KeyboardAvoidingView, Platform, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { COLORS } from '../constants/theme';
import { themedStyles } from '../theme/themed-styles';
import { SceneFrame } from '../lib/layout/use-layout';

export class ScreenErrorBoundary extends React.Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.warn('[screen-error]', this.props.name || '', error?.message, info?.componentStack?.split('\n').slice(0, 4).join(' '));
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const { navigation } = this.props;
    return (
      <View style={styles.wrap} accessibilityRole="alert">
        <View style={styles.badge}>
          <Ionicons name="alert-circle-outline" size={28} color={COLORS.primary} />
        </View>
        <Text style={styles.title}>This screen hit a problem</Text>
        <Text style={styles.text} numberOfLines={4}>{String(error?.message || error)}</Text>
        <View style={styles.row}>
          <Pressable style={[styles.btn, styles.primary]} onPress={() => this.setState({ error: null })} accessibilityRole="button">
            <Text style={styles.primaryText}>Try again</Text>
          </Pressable>
          {navigation?.canGoBack?.() ? (
            <Pressable style={styles.btn} onPress={() => navigation.goBack()} accessibilityRole="button">
              <Text style={styles.btnText}>Go back</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  }
}

// Full-bleed surfaces that own their keyboard behaviour (terminal emulator,
// WebViews, pan/zoom canvases): the wrapper below must not resize them.
const SELF_MANAGED_KEYBOARD = new Set(['TerminalsModal', 'WebSurfaceModal', 'GridModal', 'NeuralMeshModal']);

// Canvases that draw edge to edge and inset their own controls. Every other
// screen is kept clear of the landscape notch by <SceneFrame>.
const FULL_BLEED = /^(InfiniCallModal|KnowledgeGraphModal|NeuralMeshModal|.*Office.*)$/;

/**
 * `screenLayout` for the stack navigators: error boundary + keyboard
 * avoidance. Many screens have inputs low on the page and no keyboard handling
 * of their own; padding the screen by the keyboard height (edge-to-edge Android
 * does not resize the window) keeps the focused field visible everywhere. A
 * screen with its own KeyboardAvoidingView is unaffected — once this one has
 * shrunk the frame, the inner one finds no overlap left.
 */
export function screenErrorLayout({ children, navigation, route }) {
  const boundary = (
    <ScreenErrorBoundary navigation={navigation} name={route?.name}>
      {children}
    </ScreenErrorBoundary>
  );
  // The tab navigator frames each of its own scenes (see TabScene).
  if (route?.name === 'MainTabs') return boundary;
  return (
    <SceneFrame bleed={FULL_BLEED.test(route?.name || '')}>
      {Platform.OS === 'web' || SELF_MANAGED_KEYBOARD.has(route?.name) ? boundary : (
        <KeyboardAvoidingView style={styles.scene} behavior="padding">
          {boundary}
        </KeyboardAvoidingView>
      )}
    </SceneFrame>
  );
}

/**
 * Tab scenes are transparent (the page behind them shows through). Native
 * detaches inactive tabs; react-native-web keeps them painted, so on web the
 * other tabs, headers included, must be hidden. Read from the navigator's own
 * state: focus/blur events miss a tab change made while a page covers the tabs.
 */
export function tabSceneStyle({ navigation, route }, os = Platform.OS) {
  if (os !== 'web') return undefined;
  const { routes, index } = navigation.getState();
  return routes[index]?.key === route.key ? undefined : HIDDEN;
}
const HIDDEN = { display: 'none' };

function TabScene({ navigation, route, options, children }) {
  return (
    <View style={styles.scene}>
      <SceneFrame dock hidden={options?.tabBarStyle?.display === 'none'}>
        <ScreenErrorBoundary navigation={navigation} name={route?.name}>
          {children}
        </ScreenErrorBoundary>
      </SceneFrame>
    </View>
  );
}

export function tabScreenLayout(props) {
  return <TabScene {...props} />;
}

const styles = themedStyles(() => ({
  scene: { flex: 1 },
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 10 },
  badge: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.glassThin, borderWidth: 1, borderColor: COLORS.border },
  title: { color: COLORS.text, fontSize: 17, fontWeight: '700', marginTop: 6 },
  text: { color: COLORS.textMuted, fontSize: 13, lineHeight: 19, textAlign: 'center', maxWidth: 320 },
  row: { flexDirection: 'row', gap: 10, marginTop: 10 },
  btn: { minHeight: 44, paddingHorizontal: 18, borderRadius: 12, borderWidth: 1, borderColor: COLORS.borderStrong, alignItems: 'center', justifyContent: 'center' },
  btnText: { color: '#fff', fontSize: 14, fontWeight: '600' },
  primary: { backgroundColor: COLORS.glassThin },
  primaryText: { color: '#fff', fontSize: 14, fontWeight: '700' },
}));
