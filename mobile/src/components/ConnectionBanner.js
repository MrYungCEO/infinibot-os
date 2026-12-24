/**
 * ConnectionBanner — the app-wide "am I connected?" answer.
 *
 * Hidden while connected (after a brief "Connected" confirmation when a
 * connection is (re)established). Shows when the socket has failed, or has
 * been trying for a few seconds, with the reason (useGateway().lastError) and
 * two ways out: Retry, or Change connection (opens the chooser with the
 * manual address + password form).
 *
 * When the gateway REJECTED the credential (authFailure from useGateway —
 * wrong password/token, pairing required) auto-reconnect is halted and the
 * banner says exactly that ("Wrong password for <host>") with
 * Edit connection / Retry, plus "Use this build's credentials" when the build
 * carries a secret for the same host (credentialOffer).
 */
import React, { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { describeAuthFailure } from '../connection/connection-logic';
import { GlassLayer, MOTION, SPACE, useReducedMotion, useUIKit } from '../ui-kit';
import { Notice } from './connection/parts';

const SLOW_MS = 6000;
const OK_MS = 2600;

export function ConnectionBanner({
  status, lastError, onRetry, onChange, authFailure, credentialOffer, onUseBuildCredentials, onEdit, topOffset = 0,
}) {
  const insets = useSafeAreaInsets();
  // topOffset: height of the 'Notifications are off' strip, so the card sits below it.
  const top = Math.max(insets.top, topOffset) + 6;
  const [slow, setSlow] = useState(false);
  const [justConnected, setJustConnected] = useState(false);
  const prev = useRef(status);

  useEffect(() => {
    let t;
    if (status === 'connecting' || status === 'disconnected') {
      t = setTimeout(() => setSlow(true), SLOW_MS);
    } else {
      setSlow(false);
    }
    if (status === 'connected' && prev.current !== 'connected') {
      setJustConnected(true);
      const ok = setTimeout(() => setJustConnected(false), OK_MS);
      prev.current = status;
      return () => {
        clearTimeout(ok);
        if (t) clearTimeout(t);
      };
    }
    prev.current = status;
    return () => t && clearTimeout(t);
  }, [status]);

  const failed = status === 'error' || ((status === 'connecting' || status === 'disconnected') && slow);
  if (authFailure && status !== 'connected' && status !== 'connecting') {
    return (
      <AuthFailureCard
        top={top}
        failure={authFailure}
        credentialOffer={credentialOffer}
        onUseBuildCredentials={onUseBuildCredentials}
        onEdit={onEdit || onChange}
        onRetry={onRetry}
      />
    );
  }
  if (!failed && !justConnected) return null;

  if (!failed) {
    return (
      <Drop top={top} testID="connection-ok" pointerEvents="none">
        <ConnectedPill />
      </Drop>
    );
  }

  const down = status === 'error';
  return (
    <Drop top={top} testID="connection-banner">
      <Notice
        floating
        style={styles.card}
        tone={down ? 'danger' : 'warning'}
        icon={down ? 'cloud-offline-outline' : 'time-outline'}
        title={down ? 'Not connected' : 'Still connecting…'}
        body={lastError || 'Your InfiniBot isn’t answering. Check that it’s running and this phone can reach it (same Wi-Fi, or Tailscale).'}
        actions={[
          { label: 'Retry', icon: 'refresh', onPress: onRetry, testID: 'connection-retry', accessibilityLabel: 'Retry connecting' },
          { label: 'Change connection', onPress: onChange, testID: 'connection-change' },
        ]}
      />
    </Drop>
  );
}

/** Slides in from the top edge; just appears under Reduce Motion. */
function Drop({ top, children, ...rest }) {
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduced) { v.setValue(1); return undefined; }
    const a = Animated.timing(v, { toValue: 1, duration: MOTION.enter, useNativeDriver: true });
    a.start();
    return () => a.stop();
  }, [reduced, v]);
  return (
    <Animated.View {...rest} style={[styles.wrap, { top, left: insets.left + 12, right: insets.right + 12, opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [-14, 0] }) }] }]}>
      {children}
    </Animated.View>
  );
}

function ConnectedPill() {
  const { colors, type } = useUIKit();
  return (
    <View style={styles.pill} accessibilityLiveRegion="polite">
      <GlassLayer tier="thick" radius={22} tone={colors.success} />
      <Ionicons name="checkmark-circle" size={18} color={colors.success} />
      <Text style={[type.smallStrong, { color: colors.text }]}>Connected to InfiniBot</Text>
    </View>
  );
}

function AuthFailureCard({ top, failure, credentialOffer, onUseBuildCredentials, onEdit, onRetry }) {
  const [busy, setBusy] = useState(false);
  const [offerError, setOfferError] = useState(null);
  const pairing = failure.kind === 'pairing';
  const mode = failure.authMode === 'token' ? 'token' : 'password';
  const detail = pairing
    ? 'Approve this phone on your computer (InfiniBot › Nodes), then tap Retry.'
    : `The ${mode} saved on this phone wasn’t accepted, so it stopped trying. Fix it under Edit connection.`;
  const useOffer = async () => {
    setBusy(true);
    setOfferError(null);
    const res = await onUseBuildCredentials?.();
    setBusy(false);
    if (res && !res.ok) setOfferError(res.error || 'Those credentials were rejected too.');
  };
  return (
    <Drop top={top} testID="connection-auth-failure">
      <Notice
        floating
        style={styles.card}
        tone={pairing ? 'warning' : 'danger'}
        icon={pairing ? 'phone-portrait-outline' : 'key-outline'}
        testID="connection-auth"
        title={describeAuthFailure(failure, { gatewayUrl: failure.host })}
        body={offerError || detail}
        actions={[
          ...(credentialOffer ? [{ label: 'Use this build’s credentials', onPress: useOffer, loading: busy, testID: 'connection-use-build-creds' }] : []),
          { label: pairing ? 'Retry' : 'Edit connection', onPress: pairing ? onRetry : onEdit, testID: pairing ? 'connection-retry' : 'connection-edit' },
          { label: pairing ? 'Edit connection' : 'Retry', onPress: pairing ? onEdit : onRetry, testID: pairing ? 'connection-edit' : 'connection-retry' },
        ]}
      />
    </Drop>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', alignItems: 'center', zIndex: 50 },
  card: { width: '100%', maxWidth: 520 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, paddingHorizontal: SPACE.lg, minHeight: 44, borderRadius: 22, boxShadow: '0px 14px 34px -10px rgba(0,0,0,0.6)' },
});
