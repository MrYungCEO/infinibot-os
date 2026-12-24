/**
 * CloudAuth — Clerk for InfiniBot Cloud.
 *
 * <CloudAuthProvider> wraps the app in ClerkProvider when this build has a
 * cloud config, and bridges Clerk's `getToken` into the profile store so
 * every gateway request (WS connect + every HTTP call) gets a FRESH session
 * token. Builds without a cloud config render children untouched (the
 * chooser then only offers self-hosted).
 *
 * <CloudSignIn> — the whole Cloud sign-in page: email + password or an emailed
 * code (plus Apple / Google where offered), then it finds the workspace through
 * /fleet/resolve, starting it when it is asleep.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { ClerkProvider, useAuth, useSignIn, useSSO, useUser } from '@clerk/clerk-expo';
import { getCloudConfig } from './cloud-config';
import {
  activateProfile, ensureCloudGatewayUrl, getActiveProfile, listProfiles, removeProfile, saveAndActivateProfile, setCloudTokenGetter,
} from './profile-store';
import { makeCloudProfile } from './connection-logic';
import { Button, Field, MONO_FAMILY, RADIUS, SPACE, useUIKit } from '../ui-kit';
import { ConnectStage, Rise } from '../components/connection/ConnectStage';
import { Notice, OrLine, Panel, Steps } from '../components/connection/parts';
import { storePolicy, MANAGE_PLAN_TEXT } from '../lib/store-policy';
import { cloudSignInOptions } from './cloud-signin-options';

WebBrowser.maybeCompleteAuthSession();

// Clerk's client token lives in the platform keystore, not AsyncStorage.
const tokenCache = {
  getToken: (key) => SecureStore.getItemAsync(key).catch(() => null),
  saveToken: (key, value) => SecureStore.setItemAsync(key, value).catch(() => {}),
  clearToken: (key) => SecureStore.deleteItemAsync(key).catch(() => {}),
};

function TokenBridge() {
  const { isSignedIn, getToken } = useAuth();
  useEffect(() => {
    if (isSignedIn) setCloudTokenGetter((opts) => getToken(opts || undefined));
    else setCloudTokenGetter(null);
    return () => setCloudTokenGetter(null);
  }, [isSignedIn, getToken]);
  return null;
}

export function CloudAuthProvider({ children }) {
  const cfg = getCloudConfig();
  if (!cfg.clerkPublishableKey) return children;
  return (
    <ClerkProvider publishableKey={cfg.clerkPublishableKey} tokenCache={tokenCache}>
      <TokenBridge />
      {children}
    </ClerkProvider>
  );
}

/** Sign out of Clerk (cloud profiles only). Safe to call without Clerk. */
export function useCloudSignOut() {
  const cfg = getCloudConfig();
  if (!cfg.clerkPublishableKey) return async () => {};
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const { signOut } = useAuth();
  return signOut;
}

const RESEND_AFTER_S = 30;
const clerkError = (e, fallback) => e?.errors?.[0]?.longMessage || e?.errors?.[0]?.message || e?.message || fallback;

/** Six boxes drawn over one real text field, so autofill from Messages / Mail works. */
function CodeInput({ value, onChange, onDone, disabled }) {
  const { colors } = useUIKit();
  const [focused, setFocused] = useState(false);
  return (
    <View style={s.codeRow}>
      {[0, 1, 2, 3, 4, 5].map((i) => {
        const here = focused && i === Math.min(value.length, 5);
        return (
          <View key={i} style={[s.codeBox, { backgroundColor: colors.inputBg, borderColor: here ? colors.primary : colors.borderStrong }]}>
            <Text style={[s.codeDigit, { color: colors.text }]}>{value[i] || ''}</Text>
          </View>
        );
      })}
      <TextInput
        style={s.codeField} value={value} editable={!disabled} autoFocus caretHidden maxLength={6}
        onChangeText={(v) => { const d = v.replace(/\D/g, '').slice(0, 6); onChange(d); if (d.length === 6) onDone(d); }}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code"
        accessibilityLabel="6-digit code" testID="cloud-code"
      />
    </View>
  );
}

export function CloudSignIn({ onConnected, onBack, onSelfHosted }) {
  const cfg = getCloudConfig();
  const { colors, type } = useUIKit();
  const { isSignedIn, signOut } = useAuth();
  const { user } = useUser();
  const { signIn, setActive, isLoaded } = useSignIn();
  const { startSSOFlow } = useSSO();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState('');
  const [step, setStep] = useState('credentials'); // credentials | code | resolving | failed
  const [busy, setBusy] = useState(null); // which button is working
  const [error, setError] = useState(null);
  const [waking, setWaking] = useState(false);
  const [resendIn, setResendIn] = useState(0);
  const sendAgain = useRef(null);
  const round = useRef(0); // goes up when the user cancels, so a late answer is ignored
  const passwordRef = useRef(null);
  const opts = cloudSignInOptions({ os: storePolicy().ios ? 'ios' : 'other', cloud: cfg });

  const resolveAndConnect = useCallback(async (userEmail) => {
    const mine = ++round.current;
    setStep('resolving');
    setWaking(false);
    setError(null);
    const before = await getActiveProfile();
    const fresh = makeCloudProfile({ orchestratorUrl: cfg.orchestratorUrl, email: userEmail || null });
    // Signing in again updates the saved Cloud connection instead of adding a second one.
    const known = (await listProfiles()).find((p) => p.kind === fresh.kind && p.orchestratorUrl === fresh.orchestratorUrl && (p.email || null) === (fresh.email || null));
    const profile = known || fresh;
    await saveAndActivateProfile(profile);
    const out = await ensureCloudGatewayUrl({ force: true, onWaking: () => setWaking(true) });
    const cancelled = mine !== round.current;
    if (out.state === 'ready' && !cancelled) {
      onConnected?.();
      return;
    }
    // Nothing to open: leave the connections as they were.
    if (!known) await removeProfile(profile.id);
    if (before && before.id !== profile.id) await activateProfile(before.id);
    if (cancelled) return;
    if (out.state === 'serverless') {
      setError(storePolicy().noDigitalPurchases
        // iOS (3.1.1): no upgrade call to action, no link.
        ? `Your plan runs InfiniBot Cloud without a dedicated gateway, which the mobile app needs. ${MANAGE_PLAN_TEXT}, or connect your own computer.`
        : 'Your plan runs InfiniBot Cloud without a dedicated gateway. The mobile app needs one. Upgrade to Pro in the web dashboard, or connect your own computer.');
    } else {
      setError(out.message || 'InfiniBot Cloud didn’t answer. Check your internet connection and try again.');
    }
    setStep('failed');
  }, [cfg.orchestratorUrl, onConnected]);

  // Already signed in (returning user / after SSO): go straight to resolve.
  useEffect(() => {
    if (isSignedIn && (step === 'credentials' || step === 'code')) {
      resolveAndConnect(user?.primaryEmailAddress?.emailAddress || email.trim());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSignedIn]);

  useEffect(() => {
    if (!resendIn) return undefined;
    const t = setTimeout(() => setResendIn((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  /** Runs one sign-in action; `name` puts the spinner on its button. */
  const run = async (name, fallback, fn) => {
    setBusy(name);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(clerkError(e, fallback));
    } finally {
      setBusy(null);
    }
  };

  const goToCode = async (send) => {
    await send();
    sendAgain.current = send;
    setCode('');
    setResendIn(RESEND_AFTER_S);
    setStep('code');
  };

  const submitPassword = () => {
    if (!isLoaded || !email.trim() || !password) return;
    run('password', 'Sign-in failed', async () => {
      const res = await signIn.create({ identifier: email.trim(), password });
      if (res.status === 'complete') {
        await setActive({ session: res.createdSessionId });
      } else if (res.status === 'needs_second_factor' || res.status === 'needs_first_factor') {
        const factor = (res.supportedSecondFactors || res.supportedFirstFactors || []).find((f) => f.strategy === 'email_code');
        if (!factor) throw new Error('This account needs a sign-in method the app does not support yet. Use the web dashboard.');
        await goToCode(() => (res.status === 'needs_second_factor'
          ? signIn.prepareSecondFactor({ strategy: 'email_code' })
          : signIn.prepareFirstFactor({ strategy: 'email_code', emailAddressId: factor.emailAddressId })));
      } else {
        throw new Error(`Sign-in incomplete (${res.status}).`);
      }
    });
  };

  const submitCode = (value = code) => {
    if (busy) return;
    run('verify', 'That code did not work.', async () => {
      const attempt = signIn.status === 'needs_second_factor'
        ? await signIn.attemptSecondFactor({ strategy: 'email_code', code: value })
        : await signIn.attemptFirstFactor({ strategy: 'email_code', code: value });
      if (attempt.status !== 'complete') throw new Error('That code did not work. Check the newest email.');
      await setActive({ session: attempt.createdSessionId });
    });
  };

  // Passwordless: a one-time code by email (also how members who signed up
  // with Google on the web get in when Google is not offered here).
  const emailCode = () => {
    if (!isLoaded || !email.trim()) { setError('Enter your email first, then we’ll send you a code.'); return; }
    run('email', 'Could not send a code', async () => {
      const res = await signIn.create({ identifier: email.trim() });
      const factor = (res.supportedFirstFactors || []).find((f) => f.strategy === 'email_code');
      if (!factor) throw new Error('Email codes are not enabled for this account. Sign in with your password.');
      await goToCode(() => signIn.prepareFirstFactor({ strategy: 'email_code', emailAddressId: factor.emailAddressId }));
    });
  };

  // Sign in with Apple (App Review 4.8): offered whenever a third-party
  // social login is offered on iOS. Needs Apple enabled in Clerk.
  const sso = (strategy, fallback) => run(strategy, fallback, async () => {
    const { createdSessionId, setActive: setSSOActive } = await startSSOFlow({ strategy });
    if (createdSessionId) await setSSOActive({ session: createdSessionId });
  });

  if (step === 'resolving') {
    return (
      <ConnectStage eyebrow="InfiniBot Cloud" busy title="Almost there" subtitle="Opening your InfiniBot workspace." testID="cloud-resolving">
        <Rise index={1}>
          <Panel>
            <Steps steps={[
              { label: 'Signed in', state: 'done' },
              { label: 'Finding your workspace', state: waking ? 'done' : 'now' },
              { label: 'Starting it up', state: waking ? 'now' : 'next', detail: 'It was asleep. This takes a few seconds.' },
            ]} />
            <Button fullWidth variant="secondary" title="Cancel" onPress={() => { round.current += 1; onBack?.(); }} testID="cloud-cancel" />
          </Panel>
        </Rise>
      </ConnectStage>
    );
  }

  if (step === 'failed') {
    return (
      <ConnectStage compact eyebrow="InfiniBot Cloud" onBack={onBack} title="Couldn’t open your workspace" testID="cloud-failed">
        <Rise index={1}>
          <Panel gap={SPACE.md}>
            <Text style={[type.body, { color: colors.text }]} accessibilityLiveRegion="polite">{error}</Text>
            <Button size="lg" fullWidth title="Try again" icon="refresh" onPress={() => resolveAndConnect(user?.primaryEmailAddress?.emailAddress || email.trim())} />
            {onSelfHosted ? <Button size="lg" fullWidth variant="secondary" title="Connect my own computer" icon="laptop-outline" onPress={onSelfHosted} /> : null}
            <Button fullWidth variant="ghost" title="Use a different account" onPress={async () => { await signOut().catch(() => {}); setError(null); setPassword(''); setStep('credentials'); }} />
          </Panel>
        </Rise>
      </ConnectStage>
    );
  }

  if (step === 'code') {
    return (
      <ConnectStage compact eyebrow="InfiniBot Cloud" onBack={() => { setStep('credentials'); setError(null); }} title="Check your email" subtitle={`We sent a 6-digit code to ${email.trim()}`} testID="cloud-code-step">
        <Rise index={1}>
          <Panel gap={SPACE.lg}>
            <CodeInput value={code} onChange={(v) => { setCode(v); setError(null); }} onDone={submitCode} disabled={Boolean(busy)} />
            {error ? <Notice title={error} testID="cloud-error" /> : null}
            <Button size="lg" fullWidth title="Verify" onPress={() => submitCode()} disabled={code.length < 6} loading={busy === 'verify'} />
            <Button fullWidth variant="ghost" title={resendIn ? `Send a new code in ${resendIn}s` : 'Send a new code'} disabled={resendIn > 0} loading={busy === 'email'}
              onPress={() => run('email', 'Could not send a code', () => goToCode(sendAgain.current))} />
          </Panel>
        </Rise>
      </ConnectStage>
    );
  }

  return (
    <ConnectStage compact eyebrow="InfiniBot Cloud" onBack={onBack} title="Sign in to Cloud" subtitle="Use the email from your InfiniBot account." testID="cloud-signin">
      <Rise index={1}>
        <Panel gap={SPACE.lg - 2}>
          <Field
            size="lg" icon="mail-outline" label="Email" value={email} onChangeText={(v) => { setEmail(v); setError(null); }} invalid={Boolean(error)} inputTestID="cloud-email"
            autoCapitalize="none" autoCorrect={false} keyboardType="email-address" textContentType="username" autoComplete="email"
            placeholder="you@company.com" returnKeyType="next" onSubmitEditing={() => passwordRef.current?.focus()} blurOnSubmit={false}
          />
          <Field
            size="lg" icon="lock-closed-outline" label="Password" value={password} onChangeText={(v) => { setPassword(v); setError(null); }}
            invalid={Boolean(error && password)} inputRef={passwordRef} inputTestID="cloud-password" secureTextEntry={!showPassword} autoCapitalize="none" autoCorrect={false}
            textContentType="password" autoComplete="current-password" placeholder="Your password" returnKeyType="go" onSubmitEditing={submitPassword}
            rightIcon={showPassword ? 'eye-off-outline' : 'eye-outline'} rightLabel={showPassword ? 'Hide password' : 'Show password'} onRightPress={() => setShowPassword((v) => !v)}
          />
          {error ? (
            <Rise>
              <Notice title={error} testID="cloud-error" body={password ? 'Forgot your password? We can email you a code.' : undefined}
                actions={password ? [{ label: 'Email me a code', icon: 'mail-open-outline', variant: 'secondary', onPress: emailCode, loading: busy === 'email' }] : []} />
            </Rise>
          ) : null}
          <Button size="lg" fullWidth title="Sign in" onPress={submitPassword} loading={busy === 'password'} disabled={!email.trim() || !password || Boolean(busy && busy !== 'password')} testID="cloud-submit" />
        </Panel>
      </Rise>
      <Rise index={2}>
        {error && password && !opts.apple && !opts.google ? null : <OrLine />}
        <View style={{ gap: SPACE.sm + 2 }}>
          {error && password ? null : <Button size="lg" fullWidth variant="secondary" icon="mail-open-outline" title="Email me a sign-in code" onPress={emailCode} loading={busy === 'email'} disabled={Boolean(busy && busy !== 'email')} testID="cloud-email-code" />}
          {opts.apple ? (
            <Pressable style={({ pressed }) => [s.apple, pressed && { opacity: 0.85 }]} onPress={() => sso('oauth_apple', 'Sign in with Apple failed')} disabled={Boolean(busy)}
              accessibilityRole="button" accessibilityLabel="Sign in with Apple">
              <Ionicons name="logo-apple" size={19} color="#000" />
              <Text style={s.appleText}>Sign in with Apple</Text>
            </Pressable>
          ) : null}
          {opts.google ? (
            <Button size="lg" fullWidth variant="secondary" icon="logo-google" title="Continue with Google" onPress={() => sso('oauth_google', 'Google sign-in failed')} loading={busy === 'oauth_google'} disabled={Boolean(busy && busy !== 'oauth_google')} />
          ) : null}
        </View>
      </Rise>
    </ConnectStage>
  );
}

const s = StyleSheet.create({
  // Apple HIG: white button, black logo + text.
  apple: { minHeight: 52, borderRadius: RADIUS.md, backgroundColor: '#fff', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  appleText: { color: '#000', fontWeight: '600', fontSize: 17 },
  codeRow: { flexDirection: 'row', gap: SPACE.sm, justifyContent: 'center' },
  codeBox: { flex: 1, maxWidth: 52, height: 58, borderRadius: RADIUS.md, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  codeDigit: { fontFamily: MONO_FAMILY, fontSize: 24 },
  codeField: {
    position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, color: 'transparent', fontSize: 16, letterSpacing: 30,
    ...(Platform.OS === 'web' ? { outlineStyle: 'none', caretColor: 'transparent' } : null),
  },
});
