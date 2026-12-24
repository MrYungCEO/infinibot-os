/**
 * ConnectionChooserScreen — first run (and "add connection"): pick
 * InfiniBot Cloud (Clerk sign-in → tenant gateway via /fleet/resolve) or a
 * self-hosted gateway (address + password/token, or scan the pairing QR from
 * the web UI's Setup › Mobile page). A self-hosted profile is only saved after
 * a real `connect` handshake succeeds, so a wrong port/secret is caught here
 * instead of as a silently dead app.
 *
 * Props: onConnected(), onCancel?() (shown when other profiles exist),
 *        initialPairing? ({ url, token, password }) from an infinibot://connect link.
 *        initialSuggestion? ({ gatewayUrl, secret, authMode, source, error }) — the web
 *          export's guess (page origin when the gateway serves it, else
 *          EXPO_PUBLIC_GATEWAY_URL); prefills the self-hosted form.
 *        editProfile? — an existing self-hosted profile to edit in place (same id):
 *          prefilled, "Save & connect", and a two-tap Delete.
 *        authFailure? — the failure that sent the user here ({ authMode }) so the
 *          form can say which credential the gateway expects.
 *        onDeleted?() — after editProfile was deleted.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useCameraPermissions } from 'expo-camera';
import {
  GATEWAY_DEFAULT_PORT, gatewayHost, normalizeGatewayUrl, makeSelfHostedProfile, buildConnectAuth, parsePairingPayload, isTailscaleHost,
} from '../connection/connection-logic';
import { saveAndActivateProfile, removeProfile } from '../connection/profile-store';
import { findGateway, probeGateway } from '../connection/probe';
import { gatewayUrlCandidates } from '../connection/gateway-candidates';
import { isPrivateHost } from '../connection/secure-address';
import { loginWorkspaceUser } from '../connection/access-login';
import { getCloudConfig } from '../connection/cloud-config';
import { CloudSignIn } from '../connection/CloudAuth';
import { LEGAL_LINKS } from '../account/account-api';
import { ConnectStage, Rise } from '../components/connection/ConnectStage';
import { IconTile, Notice, OrLine, Panel } from '../components/connection/parts';
import { PairingScanner } from '../components/connection/PairingScanner';
import { Button, Field, GlassLayer, InsideGlass, RADIUS, SPACE, SegmentedControl, useUIKit } from '../ui-kit';
import { BrandTheme } from '../theme/ThemeProvider';
import { withAlpha } from '../theme/color-utils';

export function ConnectionChooserScreen(props) {
  return <BrandTheme><Chooser {...props} /></BrandTheme>;
}

function Chooser({
  onConnected, onCancel, onDeleted, initialPairing, initialSuggestion, editProfile, authFailure,
}) {
  const cloud = getCloudConfig();
  const { colors, type } = useUIKit();
  const editing = editProfile && editProfile.kind === 'self-hosted' ? editProfile : null;
  const suggested = editing
    ? { gatewayUrl: editing.gatewayUrl, secret: editing.secret, authMode: authFailure?.authMode || editing.authMode }
    : initialSuggestion?.gatewayUrl ? initialSuggestion : null;
  const [mode, setMode] = useState(initialPairing || suggested ? 'self' : 'choose'); // choose | cloud | self
  const [address, setAddress] = useState(suggested?.gatewayUrl || '');
  const [authMode, setAuthMode] = useState(suggested?.authMode || 'password');
  // In 'user' mode the field holds the user's PASSWORD (exchanged for a session
  // token on connect); an edited user profile starts empty.
  const [secret, setSecret] = useState(suggested?.authMode === 'user' ? '' : suggested?.secret || '');
  const [username, setUsername] = useState(editing?.username || '');
  const [code, setCode] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const [label, setLabel] = useState(editing ? editing.label : suggested?.source === 'origin' ? 'This gateway' : '');
  const [busy, setBusy] = useState(null); // null | 'Looking for your computer…' | 'Signing in…'
  const [error, setError] = useState(suggested?.error || null);
  const [showSecret, setShowSecret] = useState(false);
  // What the gateway said it expects (from the failed connect / test).
  const [expectedMode, setExpectedMode] = useState(authFailure?.authMode || null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [perm, requestPerm] = useCameraPermissions();

  useEffect(() => {
    if (!initialPairing) return;
    const p = parsePairingPayload(
      `infinibot://connect?${Object.entries(initialPairing).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`,
    );
    if (p) applyPairing(p);
  }, [initialPairing]);

  // Other addresses of the same gateway, from the pairing QR or the saved profile.
  const [altUrls, setAltUrls] = useState(editing?.altUrls || []);
  const candidates = useMemo(() => (normalizeGatewayUrl(address) ? gatewayUrlCandidates(address) : []), [address]);
  const onTailnet = candidates.some((u) => isTailscaleHost(u));
  // iPhone only opens web pages without https on the user's own network.
  const openNet = candidates.length > 0 && candidates.every((u) => u.startsWith('ws://') && !isPrivateHost(gatewayHost(u)));

  function applyPairing(p) {
    setAddress(p.gatewayUrl);
    setAltUrls(p.altUrls || []);
    if (p.secret) {
      setSecret(p.secret);
      setAuthMode(p.authMode);
    }
    setMode('self');
    setError(null);
  }

  const onScanned = ({ data }) => {
    if (!scanning) return;
    setScanning(false);
    const p = parsePairingPayload(data);
    if (p) applyPairing(p);
    else { setMode('self'); setError('That isn’t an InfiniBot pairing code. Open Setup › Mobile on your computer and scan the code there.'); }
  };

  const startScan = async () => {
    if (!perm?.granted) {
      const r = await requestPerm();
      if (!r.granted) {
        setCameraOff(true);
        setMode('self');
        return;
      }
    }
    setCameraOff(false);
    setError(null);
    setScanning(true);
  };

  const connectSelfHosted = async () => {
    if (busy) return;
    setError(null);
    let profile;
    let credential = secret;
    if (!candidates.length) {
      setError(`Enter your computer’s address, for example 192.168.1.20 or my-pc.tailnet.ts.net. The usual port is ${GATEWAY_DEFAULT_PORT}.`);
      return;
    }
    // First find an address that answers (no credential sent), then sign in once.
    setBusy('Looking for your computer…');
    const found = await findGateway(gatewayUrlCandidates(address, altUrls));
    setBusy(null);
    if (!found.ok) {
      setError(found.error);
      return;
    }
    if (authMode === 'user') {
      setBusy('Signing in…');
      const login = await loginWorkspaceUser({ gatewayUrl: found.url, username, password: secret, code: needsCode ? code : undefined });
      setBusy(null);
      if (!login.ok) {
        setError(login.error);
        if (login.needsCode) setNeedsCode(true);
        return;
      }
      credential = login.token;
    }
    try {
      profile = makeSelfHostedProfile({
        gatewayUrl: found.url, secret: credential, authMode, label, username, altUrls: [...found.alive, ...altUrls],
      });
    } catch (e) {
      setError(e.message);
      return;
    }
    if (editing) profile = { ...profile, id: editing.id };
    setBusy('Signing in…');
    const res = await probeGateway(profile.gatewayUrl, buildConnectAuth(profile));
    setBusy(null);
    if (!res.ok) {
      setError(res.error);
      if (res.failure?.authMode) {
        setExpectedMode(res.failure.authMode);
        if (res.failure.authMode !== authMode) setAuthMode(res.failure.authMode);
      }
      return;
    }
    await saveAndActivateProfile(profile);
    onConnected?.();
  };

  const deleteEdited = async () => {
    if (!editing) return;
    if (!confirmDelete) { setConfirmDelete(true); return; }
    await removeProfile(editing.id);
    onDeleted?.();
  };

  const scanner = <PairingScanner visible={scanning} onScanned={onScanned} onClose={() => setScanning(false)} />;

  if (mode === 'cloud' && cloud.enabled) {
    return (
      <CloudSignIn onConnected={onConnected} onBack={() => setMode('choose')} onSelfHosted={() => { setMode('self'); setError(null); }} />
    );
  }

  if (mode === 'choose') {
    const first = !onCancel;
    return (
      <>
        <ConnectStage
          onBack={onCancel}
          backLabel="Cancel"
          eyebrow={first ? undefined : 'Connections'}
          title={first ? 'Welcome to InfiniBot' : 'Add a connection'}
          subtitle={first ? 'Your AI team, wherever you are.' : 'Where does this InfiniBot run?'}
          footer={<Legal />}
          testID="connect-chooser"
        >
          <Rise index={1}>
            <CloudCard enabled={cloud.enabled} onPress={() => setMode('cloud')} />
          </Rise>
          <Rise index={2}>
            <OrLine />
            <OwnComputerRow onPress={() => setMode('self')} onScan={startScan} />
          </Rise>
        </ConnectStage>
        {scanner}
      </>
    );
  }

  const secretName = authMode === 'token' ? 'Token' : 'Password';
  return (
    <>
      <ConnectStage
        compact
        busy={Boolean(busy)}
        onBack={editing ? onCancel : () => { setMode('choose'); setError(null); setCameraOff(false); }}
        backLabel={editing ? 'Cancel' : 'Back'}
        eyebrow="Your computer"
        title={editing ? `Edit ${editing.label}` : 'Connect your computer'}
        subtitle={editing ? 'Fix the address or password, then save.' : 'Scan its code, or type its address.'}
        testID="connect-self"
      >
        {editing && authFailure ? (
          <Rise index={1} style={{ marginBottom: SPACE.md }}>
            <Notice testID="gw-auth-note" title={`Your saved ${authFailure.authMode || editing.authMode || 'password'} wasn’t accepted`} body="Enter it again below. Tap the eye to check what you type." />
          </Rise>
        ) : null}

        {editing || suggested?.source === 'origin' ? null : (
          <Rise index={1}>
            <Pressable onPress={startScan} accessibilityRole="button" accessibilityLabel="Scan pairing code" accessibilityHint="Opens the camera" testID="gw-scan"
              style={({ pressed }) => [st.scan, { boxShadow: '0px 16px 36px -12px rgba(0,0,0,0.5)' }, pressed && st.pressed]}>
              <GlassLayer tier="regular" radius={RADIUS.xl} tone={colors.primary} />
              <IconTile icon="qr-code-outline" size={52} />
              <View style={{ flex: 1 }}>
                <Text style={[type.bodyStrong, { color: colors.text }]}>Scan pairing code</Text>
                <Text style={[type.small, { color: colors.textSecondary, marginTop: 2 }]}>On your computer, open InfiniBot › Setup › Mobile.</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
            </Pressable>
            {cameraOff ? (
              <Notice style={{ marginTop: SPACE.md }} tone="warning" icon="camera-outline" title="The camera is off for InfiniBot" body="Allow it in Settings to scan, or type the address below."
                actions={Platform.OS === 'web' ? [] : [{ label: 'Open Settings', variant: 'secondary', onPress: () => Linking.openSettings?.() }]} />
            ) : null}
            <OrLine label="or type it in" />
          </Rise>
        )}

        <Rise index={2}>
          <Panel>
            {suggested?.source === 'origin' ? (
              <Text style={[type.small, { color: colors.textSecondary }]} testID="gw-origin-hint">
                This page comes from your InfiniBot at {suggested.gatewayUrl}. Enter the password you use for its web app. It stays on this device.
              </Text>
            ) : null}
            <View>
              <Field
                size="lg" icon="laptop-outline" label="Computer address" value={address} inputTestID="gw-address"
                onChangeText={(v) => { setAddress(v); setAltUrls([]); setError(null); }}
                placeholder="192.168.1.20 or my-pc.ts.net" autoCapitalize="none" autoCorrect={false} keyboardType="url"
              />
              {candidates.length ? (
                <Text style={[type.monoSmall, st.under, { color: colors.textSecondary }]} testID="gw-candidates">
                  {onTailnet ? 'Tailscale: ' : 'Connects to '}{candidates.join(', then ')}
                </Text>
              ) : (
                <Text style={[type.small, st.under, { color: colors.textSecondary }]}>At home, use its 192.168 address. Away from home, turn on Tailscale on both devices and use its .ts.net name.</Text>
              )}
              {openNet ? <Text style={[type.small, st.under, { color: colors.warning }]} testID="gw-open-net">This address is on the open internet without https, so web pages won’t open on iPhone. Use an https address.</Text> : null}
            </View>

            <View style={{ gap: SPACE.sm }}>
              <Text style={[type.label, { color: colors.textSecondary }]}>Sign in with</Text>
              <SegmentedControl
                value={authMode} onChange={(m) => { setAuthMode(m); setError(null); }}
                options={[{ key: 'password', label: 'Password', testID: 'gw-mode-password' }, { key: 'token', label: 'Token', testID: 'gw-mode-token' }, { key: 'user', label: 'Account', testID: 'gw-mode-user' }]}
              />
              {expectedMode ? (
                <Text style={[type.small, { color: colors.textSecondary }]} testID="gw-mode-hint">
                  This computer expects a {expectedMode === 'token' ? 'token' : 'password'}
                  {expectedMode !== authMode ? `. Switch to ${expectedMode === 'token' ? 'Token' : 'Password'}` : ''}.
                </Text>
              ) : null}
            </View>

            {authMode === 'user' ? (
              <Field size="lg" icon="person-outline" label="Username or email" value={username} onChangeText={(v) => { setUsername(v); setError(null); }}
                inputTestID="gw-username" autoCapitalize="none" autoCorrect={false} textContentType="username" placeholder="you@company.com"
                helper="Use the account your admin invited you to." />
            ) : null}
            <Field
              size="lg" icon="key-outline" label={secretName} value={secret} onChangeText={(v) => { setSecret(v); setError(null); }} inputTestID="gw-secret"
              secureTextEntry={!showSecret} autoCapitalize="none" autoCorrect={false} returnKeyType="go" onSubmitEditing={connectSelfHosted}
              placeholder={authMode === 'token' ? 'Paste your token' : 'Your InfiniBot password'}
              rightIcon={showSecret ? 'eye-off-outline' : 'eye-outline'} rightLabel={showSecret ? 'Hide password' : 'Show password'} onRightPress={() => setShowSecret((v) => !v)}
            />
            {authMode === 'user' && needsCode ? (
              <Field size="lg" icon="shield-checkmark-outline" label="6-digit code" mono value={code} onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
                inputTestID="gw-totp" keyboardType="number-pad" textContentType="oneTimeCode" maxLength={6} placeholder="123456" />
            ) : null}
            {editing ? <Field size="lg" icon="pricetag-outline" label="Name" value={label} onChangeText={setLabel} placeholder="Home PC" /> : null}

            {error ? (
              <Rise>
                <Notice title="Couldn’t connect" body={error} testID="gw-error"
                  actions={editing || suggested?.source === 'origin' ? [] : [{ label: 'Scan the code instead', icon: 'qr-code-outline', variant: 'secondary', onPress: startScan }]} />
              </Rise>
            ) : null}
            {busy ? (
              <View style={[st.busy, { borderColor: withAlpha(colors.primary, 0.4) }]} accessibilityRole="progressbar" accessibilityLabel={busy} accessibilityLiveRegion="polite" testID="gw-busy">
                <ActivityIndicator size="small" color={colors.primary} />
                <Text style={[type.bodyStrong, { color: colors.text }]}>{busy}</Text>
              </View>
            ) : (
              <Button size="lg" fullWidth title={editing ? 'Save and connect' : 'Connect'} onPress={connectSelfHosted} disabled={!address} testID="gw-connect" />
            )}
            {editing ? (
              <Button fullWidth variant="danger" icon="trash-outline" title={confirmDelete ? 'Tap again to delete' : 'Delete connection'} onPress={deleteEdited}
                accessibilityLabel={confirmDelete ? 'Confirm delete connection' : 'Delete connection'} testID="gw-delete" />
            ) : null}
          </Panel>
        </Rise>
      </ConnectStage>
      {scanner}
    </>
  );
}

/** InfiniBot Cloud: the first and strongest choice. */
function CloudCard({ enabled, onPress }) {
  const { colors, type } = useUIKit();
  return (
    <View style={[st.cloud, { boxShadow: `0px 26px 60px -18px rgba(0,0,0,0.75), 0px 0px 48px -14px ${withAlpha(colors.primary, enabled ? 0.45 : 0)}` }]}>
      <GlassLayer tier="chrome" radius={24} tone={enabled ? colors.primary : undefined} />
      <InsideGlass.Provider value>
        <View style={st.cloudHead}>
          <IconTile icon="cloud-outline" size={52} />
          <View style={{ flex: 1 }}>
            <Text style={[type.h2, { color: colors.text }]}>InfiniBot Cloud</Text>
            <Text style={[type.small, { color: colors.textSecondary, marginTop: 3 }]}>
              {enabled ? 'Runs online, day and night.' : 'This version of the app was made without Cloud.'}
            </Text>
          </View>
        </View>
        {enabled ? (
          <View style={st.points}>
            {['Nothing to install', 'Works from anywhere', 'Always up to date'].map((x) => (
              <View key={x} style={st.point}>
                <Ionicons name="checkmark-circle-outline" size={18} color={colors.primary} />
                <Text style={[type.small, { color: colors.text }]}>{x}</Text>
              </View>
            ))}
          </View>
        ) : null}
        <Button size="lg" fullWidth title="Sign in to Cloud" iconRight="arrow-forward" onPress={onPress} disabled={!enabled} testID="choose-cloud" />
      </InsideGlass.Provider>
    </View>
  );
}

function OwnComputerRow({ onPress, onScan }) {
  const { colors, type } = useUIKit();
  return (
    <View style={st.own}>
      <GlassLayer tier="regular" radius={RADIUS.xl} />
      <Pressable onPress={onPress} testID="choose-self" accessibilityRole="button" accessibilityLabel="Connect my own computer" style={({ pressed }) => [st.ownMain, pressed && st.pressed]}>
        <IconTile icon="laptop-outline" size={44} tone={colors.text} />
        <View style={{ flex: 1 }}>
          <Text style={[type.bodyStrong, { color: colors.text }]}>My own computer</Text>
          <Text style={[type.small, { color: colors.textSecondary, marginTop: 1 }]}>Your Mac, PC or server</Text>
        </View>
      </Pressable>
      <View style={[st.ownLine, { backgroundColor: colors.borderStrong }]} />
      <Pressable onPress={onScan} testID="choose-scan" accessibilityRole="button" accessibilityLabel="Scan pairing code" style={({ pressed }) => [st.ownScan, pressed && st.pressed]}>
        <Ionicons name="qr-code-outline" size={21} color={colors.primary} />
        <Text style={[type.caption, { color: colors.text }]}>Scan</Text>
      </Pressable>
    </View>
  );
}

function Legal() {
  const { colors, type } = useUIKit();
  const link = (label, url) => (
    <Pressable onPress={() => Linking.openURL(url).catch(() => {})} accessibilityRole="link" accessibilityLabel={label} style={st.legalLink}>
      <Text style={[type.caption, { color: colors.text, textDecorationLine: 'underline' }]}>{label}</Text>
    </Pressable>
  );
  return <View style={st.legal}>{link('Terms', LEGAL_LINKS.terms)}{link('Privacy', LEGAL_LINKS.privacy)}</View>;
}

const st = StyleSheet.create({
  pressed: { opacity: 0.8, transform: [{ scale: 0.985 }] },
  cloud: { borderRadius: 24, padding: SPACE.xl - 4, gap: SPACE.lg },
  cloudHead: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md + 2 },
  points: { gap: SPACE.sm },
  point: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm },
  own: { borderRadius: RADIUS.xl, flexDirection: 'row', alignItems: 'stretch', boxShadow: '0px 14px 30px -14px rgba(0,0,0,0.6)' },
  ownMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: SPACE.md, padding: SPACE.md + 2, minHeight: 72 },
  ownLine: { width: StyleSheet.hairlineWidth, marginVertical: SPACE.md + 2 },
  ownScan: { width: 72, alignItems: 'center', justifyContent: 'center', gap: 4 },
  scan: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md + 2, padding: SPACE.lg, borderRadius: RADIUS.xl },
  under: { marginTop: 6 },
  busy: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: SPACE.md - 2, minHeight: 52, borderRadius: RADIUS.md, borderWidth: 1 },
  legal: { flexDirection: 'row', justifyContent: 'center', gap: SPACE.sm },
  legalLink: { minHeight: 44, minWidth: 64, alignItems: 'center', justifyContent: 'center' },
});

export default ConnectionChooserScreen;
