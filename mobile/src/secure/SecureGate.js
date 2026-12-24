/**
 * SecureGate — the local unlock screen + privacy shield in front of Secure
 * Files (state machine: ./secure-lock.js, unlock checks: ./secure-pin.js).
 *
 *   native  → expo-local-authentication (Face ID / Touch ID / fingerprint,
 *             with the device passcode as the OS fallback); an app PIN only
 *             when the phone has neither
 *   web     → the gateway password the web UI signs in with (password-mode
 *             gateways), else an app PIN set on first use. Never skipped.
 *
 * useSecureGate() wires the lock to the world:
 *   · AppState 'inactive' / 'background' (and web visibilitychange / pagehide)
 *     → locks at once and paints an opaque shield, so the app switcher
 *     snapshot shows nothing
 *   · touches / keys / scrolls → touch() (idle timer), 1 s heartbeat → tick()
 *   · leaving the screen → lock('leave')
 *   · native: screenshots + screen recording blocked (expo-screen-capture),
 *     iOS app-switcher blur on top of our own shield
 *   · the secure temp dir is swept on mount, unlock, lock and unmount
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform, StyleSheet, Text, TextInput, View, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { Button, Card, SPACE, RADIUS, useUIKit } from '../ui-kit';
import { withAlpha } from '../theme/color-utils';
import { LOCK_REASONS, lockReasonText, sharedSecureLock } from './secure-lock';
import {
  chooseUnlockMethod,
  lockoutLeft,
  makePinRecord,
  recordFailure,
  validatePin,
  verifyGatewayPassword,
  verifyPin,
} from './secure-pin';
import { secureShareActive, wipeSecureTemp } from './secure-temp';
import { themedStyles } from '../theme/themed-styles';

const isWeb = Platform.OS === 'web';
const PIN_KEY = 'ib.securefiles.pin.v1';
const THROTTLE_KEY = 'ib.securefiles.throttle.v1';

let FS = null;
function fsMod() {
  if (isWeb) return null;
  if (FS === null) { try { FS = require('expo-file-system'); } catch { FS = false; } }
  return FS || null;
}
export function sweepSecureTemp({ force = false } = {}) {
  if (!force && secureShareActive()) return 0;
  return wipeSecureTemp(fsMod());
}

// ── tiny persistent store (SecureStore natively, localStorage on web) ──

async function storeGet(key) {
  try {
    if (isWeb) return window.localStorage.getItem(key);
    const SS = require('expo-secure-store');
    return await SS.getItemAsync(key);
  } catch { return null; }
}
async function storeSet(key, value) {
  try {
    if (isWeb) window.localStorage.setItem(key, value);
    else await require('expo-secure-store').setItemAsync(key, value);
  } catch { /* ignore */ }
}
const readJson = async (k) => { try { const v = await storeGet(k); return v ? JSON.parse(v) : null; } catch { return null; } };

// ── capability probe ───────────────────────────────────────────────────

async function probeCaps() {
  const caps = { platform: Platform.OS, hasHardware: false, enrolled: false, securityLevel: 0, authMode: null, hasSecret: false, secret: null, biometricLabel: 'Biometrics' };
  if (!isWeb) {
    try {
      const LA = require('expo-local-authentication');
      const [hw, en, lvl, types] = await Promise.all([
        LA.hasHardwareAsync(), LA.isEnrolledAsync(), LA.getEnrolledLevelAsync ? LA.getEnrolledLevelAsync() : 0, LA.supportedAuthenticationTypesAsync(),
      ]);
      caps.hasHardware = !!hw;
      caps.enrolled = !!en;
      caps.securityLevel = Number(lvl) || 0;
      const T = LA.AuthenticationType || {};
      caps.biometricLabel = (types || []).includes(T.FACIAL_RECOGNITION) ? (Platform.OS === 'ios' ? 'Face ID' : 'Face unlock')
        : (types || []).includes(T.FINGERPRINT) ? (Platform.OS === 'ios' ? 'Touch ID' : 'Fingerprint') : 'Passcode';
    } catch { /* no module → PIN */ }
  } else {
    try {
      const { getActiveProfile } = require('../connection/profile-store');
      const p = await getActiveProfile();
      caps.authMode = p?.authMode || null;
      caps.secret = p?.secret || null;
      caps.hasSecret = !!p?.secret;
    } catch { /* PIN */ }
  }
  caps.method = chooseUnlockMethod(caps);
  caps.pin = await readJson(PIN_KEY);
  return caps;
}

// ── hook ───────────────────────────────────────────────────────────────

export function useSecureGate({ navigation } = {}) {
  const lock = sharedSecureLock();
  const [snap, setSnap] = useState(() => lock.getState());
  const [hidden, setHidden] = useState(false);
  const [remaining, setRemaining] = useState(0);

  useEffect(() => lock.subscribe(setSnap), [lock]);

  // Every entry starts locked; leaving locks again.
  useEffect(() => {
    lock.lock(LOCK_REASONS.start);
    sweepSecureTemp();
    return () => {
      lock.lock(LOCK_REASONS.leave);
      sweepSecureTemp();
    };
  }, [lock]);

  useEffect(() => {
    if (!navigation?.addListener) return undefined;
    const off = navigation.addListener('blur', () => { lock.lock(LOCK_REASONS.leave); sweepSecureTemp(); });
    return off;
  }, [navigation, lock]);

  // App switcher / background.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      setHidden(next !== 'active');
      lock.appState(next);
      if (next !== 'active') sweepSecureTemp();
    });
    let offWeb = () => {};
    if (isWeb && typeof document !== 'undefined') {
      const onVis = () => {
        const h = document.visibilityState === 'hidden';
        setHidden(h);
        lock.appState(h ? 'background' : 'active');
      };
      const onHide = () => { setHidden(true); lock.appState('background'); };
      document.addEventListener('visibilitychange', onVis);
      window.addEventListener('pagehide', onHide);
      offWeb = () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('pagehide', onHide); };
    }
    return () => { sub?.remove?.(); offWeb(); };
  }, [lock]);

  // Screenshot / recording block + iOS app-switcher blur while mounted.
  useEffect(() => {
    if (isWeb) return undefined;
    let SC = null;
    try { SC = require('expo-screen-capture'); } catch { SC = null; }
    if (!SC) return undefined;
    SC.preventScreenCaptureAsync?.('ib-secure-files').catch(() => {});
    if (Platform.OS === 'ios') SC.enableAppSwitcherProtectionAsync?.(1).catch(() => {});
    return () => {
      SC.allowScreenCaptureAsync?.('ib-secure-files').catch(() => {});
      if (Platform.OS === 'ios') SC.disableAppSwitcherProtectionAsync?.().catch(() => {});
    };
  }, []);

  // Heartbeat: idle / max-session deadlines + countdown.
  const unlocked = snap.state === 'unlocked';
  useEffect(() => {
    if (!unlocked) { setRemaining(0); return undefined; }
    const beat = () => { lock.tick(); setRemaining(lock.remainingMs()); };
    beat();
    const t = setInterval(beat, 1000);
    return () => clearInterval(t);
  }, [unlocked, lock]);

  // Web: keyboard + wheel count as activity too.
  useEffect(() => {
    if (!isWeb || !unlocked || typeof window === 'undefined') return undefined;
    const fn = () => lock.touch();
    window.addEventListener('keydown', fn);
    window.addEventListener('wheel', fn, { passive: true });
    window.addEventListener('pointerdown', fn, { passive: true });
    return () => { window.removeEventListener('keydown', fn); window.removeEventListener('wheel', fn); window.removeEventListener('pointerdown', fn); };
  }, [unlocked, lock]);

  useEffect(() => { if (snap.state === 'locked') sweepSecureTemp(); }, [snap.state]);

  const touch = useCallback(() => { lock.touch(); }, [lock]);
  const lockNow = useCallback((why = LOCK_REASONS.manual) => { lock.lock(why); sweepSecureTemp(); }, [lock]);

  return { lock, snap, unlocked: unlocked && lock.isUnlocked(), hidden, remaining, touch, lockNow };
}

// ── privacy shield ─────────────────────────────────────────────────────

export function PrivacyShield({ visible }) {
  const { colors, type } = useUIKit();
  if (!visible) return null;
  return (
    <View style={[StyleSheet.absoluteFill, st.shield, { backgroundColor: colors.background }]} testID="secure-privacy-shield" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Ionicons name="shield-checkmark-outline" size={44} color={colors.primary} />
      <Text style={[type.h3, { color: colors.text, marginTop: SPACE.md }]}>Secure Files hidden</Text>
    </View>
  );
}

// ── lock screen ────────────────────────────────────────────────────────

export function SecureLockScreen({ gate, onBack }) {
  const { colors, type } = useUIKit();
  const { lock, snap } = gate;
  const [caps, setCaps] = useState(null);
  const [value, setValue] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [throttle, setThrottle] = useState({ failures: 0, until: 0 });
  const [, force] = useState(0);
  const autoTried = useRef(false);

  useEffect(() => {
    let live = true;
    Promise.all([probeCaps(), readJson(THROTTLE_KEY)]).then(([c, t]) => {
      if (!live) return;
      setCaps(c);
      if (t) setThrottle(t);
    });
    return () => { live = false; };
  }, []);

  const left = lockoutLeft(throttle);
  useEffect(() => {
    if (!left) return undefined;
    const t = setInterval(() => force((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [left]);

  const failed = async (msg) => {
    const t = recordFailure(throttle);
    setThrottle(t);
    await storeSet(THROTTLE_KEY, JSON.stringify(t));
    setError(lockoutLeft(t) ? `${msg} Too many tries — wait ${Math.ceil(lockoutLeft(t) / 1000)} s.` : msg);
  };
  const passed = async (token) => {
    const t = { failures: 0, until: 0 };
    setThrottle(t);
    await storeSet(THROTTLE_KEY, JSON.stringify(t));
    setValue('');
    setConfirmPin('');
    setError(null);
    lock.succeed(token);
  };

  const biometric = useCallback(async () => {
    const token = lock.begin();
    setBusy(true);
    setError(null);
    try {
      const LA = require('expo-local-authentication');
      const r = await LA.authenticateAsync({ promptMessage: 'Unlock Secure Files', cancelLabel: 'Cancel', disableDeviceFallback: false, fallbackLabel: 'Use passcode' });
      if (r?.success) await passed(token);
      else {
        lock.fail(token, null);
        setError(r?.error === 'user_cancel' || r?.error === 'system_cancel' ? 'Unlock cancelled.' : 'Couldn’t verify it’s you — try again.');
      }
    } catch {
      lock.fail(token, null);
      setError('Biometric unlock isn’t available right now.');
    } finally {
      setBusy(false);
    }
  }, [lock]); // eslint-disable-line react-hooks/exhaustive-deps

  // Native: prompt straight away on entry (one automatic try).
  useEffect(() => {
    if (caps?.method === 'biometric' && !autoTried.current && AppState.currentState === 'active') {
      autoTried.current = true;
      void biometric();
    }
  }, [caps, biometric]);

  const submit = async () => {
    if (!caps || busy) return;
    if (lockoutLeft(throttle)) return;
    const token = lock.begin();
    setBusy(true);
    try {
      if (caps.method === 'password') {
        if (verifyGatewayPassword(value, caps.secret)) await passed(token);
        else { lock.fail(token, null); await failed('That isn’t your InfiniBot password.'); }
        return;
      }
      if (!caps.pin) {
        const bad = validatePin(value);
        if (bad) { lock.fail(token, null); setError(bad); return; }
        if (value !== confirmPin) { lock.fail(token, null); setError('The two PINs don’t match.'); return; }
        const rec = makePinRecord(value);
        await storeSet(PIN_KEY, JSON.stringify(rec));
        setCaps({ ...caps, pin: rec });
        await passed(token);
        return;
      }
      if (verifyPin(value, caps.pin)) await passed(token);
      else { lock.fail(token, null); await failed('Wrong PIN.'); }
    } finally {
      setBusy(false);
      setValue((v) => (lock.isUnlocked() ? '' : v));
    }
  };

  const reason = snap.reason && snap.reason !== LOCK_REASONS.start ? lockReasonText(snap.reason) : null;
  const method = caps?.method;
  const settingPin = method === 'pin' && caps && !caps.pin;

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={st.lockWrap} keyboardShouldPersistTaps="handled" testID="secure-lock-screen">
      <Card padded={SPACE.lg} glow cornerAccents style={st.lockCard}>
        <View style={[st.lockIcon, { borderColor: withAlpha(colors.primary, 0.5), backgroundColor: withAlpha(colors.primary, 0.08) }]}>
          <Ionicons name="lock-closed" size={30} color={colors.primary} />
        </View>
        <Text style={[type.h2, { color: colors.text, textAlign: 'center', marginTop: SPACE.md }]}>Secure Files are locked</Text>
        <Text style={[type.small, { color: colors.textSecondary, textAlign: 'center', marginTop: SPACE.xs }]}>
          {method === 'biometric' ? `Unlock with ${caps.biometricLabel} to open your encrypted files.`
            : method === 'password' ? 'Enter your InfiniBot password to open your encrypted files.'
            : settingPin ? 'Set a Secure Files PIN for this device. You’ll need it every time you open Secure Files.'
            : method === 'pin' ? 'Enter your Secure Files PIN.' : 'Checking how this device can unlock…'}
        </Text>
        {reason ? <Text style={[type.caption, { color: colors.textMuted, textAlign: 'center', marginTop: SPACE.sm }]} testID="secure-lock-reason">{reason}</Text> : null}

        {method === 'password' || method === 'pin' ? (
          <View style={{ marginTop: SPACE.lg }}>
            <TextInput
              value={value}
              onChangeText={(v) => { setValue(method === 'pin' ? v.replace(/\D/g, '').slice(0, 12) : v); setError(null); }}
              placeholder={method === 'password' ? 'InfiniBot password' : settingPin ? 'New PIN (4–12 digits)' : 'PIN'}
              placeholderTextColor={colors.textMuted}
              secureTextEntry
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              textContentType={method === 'password' ? 'password' : 'oneTimeCode'}
              keyboardType={method === 'pin' ? 'number-pad' : 'default'}
              onSubmitEditing={settingPin ? undefined : submit}
              style={[type.body, st.input, { color: colors.text, borderColor: withAlpha(colors.primary, 0.35) }]}
              accessibilityLabel={method === 'password' ? 'InfiniBot password' : 'Secure Files PIN'}
              testID="secure-unlock-input"
            />
            {settingPin ? (
              <TextInput
                value={confirmPin}
                onChangeText={(v) => { setConfirmPin(v.replace(/\D/g, '').slice(0, 12)); setError(null); }}
                placeholder="Repeat the PIN"
                placeholderTextColor={colors.textMuted}
                secureTextEntry
                keyboardType="number-pad"
                onSubmitEditing={submit}
                style={[type.body, st.input, { color: colors.text, borderColor: withAlpha(colors.primary, 0.35), marginTop: SPACE.sm }]}
                accessibilityLabel="Repeat the PIN"
                testID="secure-unlock-confirm"
              />
            ) : null}
            <Button
              title={left ? `Wait ${Math.ceil(left / 1000)} s` : settingPin ? 'Set PIN & unlock' : 'Unlock'}
              icon="lock-open-outline"
              variant="primary"
              onPress={submit}
              loading={busy}
              disabled={!value || !!left}
              fullWidth
              style={{ marginTop: SPACE.md }}
              testID="secure-unlock-submit"
            />
          </View>
        ) : method === 'biometric' ? (
          <Button title={`Unlock with ${caps.biometricLabel}`} icon={caps.biometricLabel.includes('Face') ? 'scan-outline' : 'finger-print-outline'} variant="primary" onPress={biometric} loading={busy} fullWidth style={{ marginTop: SPACE.lg }} testID="secure-unlock-biometric" />
        ) : null}

        {error ? <Text style={[type.small, { color: colors.error, textAlign: 'center', marginTop: SPACE.sm }]} testID="secure-unlock-error">{error}</Text> : null}
        <Text style={[type.caption, { color: colors.textMuted, textAlign: 'center', marginTop: SPACE.lg }]}>
          Locks again after 2 minutes idle, when you leave, or when the app goes to the background.
        </Text>
        {onBack ? <Button title="Back" variant="ghost" onPress={onBack} style={{ marginTop: SPACE.sm, alignSelf: 'center' }} /> : null}
      </Card>
    </ScrollView>
  );
}

const st = themedStyles(() => ({
  shield: { alignItems: 'center', justifyContent: 'center', zIndex: 1000, elevation: 1000 },
  lockWrap: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: SPACE.lg, paddingVertical: SPACE.sm },
  lockCard: { alignSelf: 'center', width: '100%', maxWidth: 420 },
  lockIcon: { alignSelf: 'center', width: 64, height: 64, borderRadius: 32, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  input: { borderWidth: 1, borderRadius: RADIUS.md, paddingHorizontal: SPACE.md, minHeight: 48, outlineStyle: 'none' },
}));
