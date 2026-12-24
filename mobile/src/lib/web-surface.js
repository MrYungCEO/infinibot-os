// web-surface.js — the real InfiniBot web app in a WebView, signed in with the
// app's own connection. The in-app browser (screens/WebSurfaceScreen.js) is
// this plus browser controls.
//
// How auth works: the web app reads its gateway credential from localStorage
// `infinibot.control.settings.v1` = {password, gatewayUrl, token}, and shows a
// profile picker unless `infinibot.profiles.gateEnabled.v1` is "0". We seed both
// before the page's own scripts run (web-auth-seed.js), so it boots straight
// into the requested route. Which address to load is lib/web-base.js.
//
// InfiniBot Cloud is different: the web app is the cloud site, with its own
// Clerk session. Nothing is seeded; the user signs in there once and the
// WebView keeps that session.

import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { View, Text, ActivityIndicator, StyleSheet, Platform, Pressable, Linking } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { WebView } from 'react-native-webview';
import { getGatewayUrl, getAuthToken } from '../utils/storage';
import { activeAuthHeaders, adoptSecureUrl, getActiveProfile, getCloudToken } from '../connection/profile-store';
import { setUpSecureAddress } from '../connection/secure-address';
import { getCloudConfig } from '../connection/cloud-config';
import { COLORS } from '../constants/theme';
import { buildBeforeContentJS, wsToHttp } from './web-auth-seed';
import { navigationPolicy, originOnly, pageBridgeJS, parsePageMessage, pathFromUrl, resolveWebBase, webPageUrl } from './web-base';
import { webProblem } from './web-problem';
import { WebPageProblem } from '../components/connection/SecureAddress';
import { themedStyles } from '../theme/themed-styles';
import { storePolicy, blockedByStorePolicy, buildPurchaseHideJS } from './store-policy';

export { wsToHttp, buildBeforeContentJS };

const SETTINGS_KEY = 'infinibot.control.settings.v1';
const PROFILE_GATE_KEY = 'infinibot.profiles.gateEnabled.v1';

async function activeCredential() {
  const profile = await getActiveProfile();
  const cloud = profile?.kind === 'cloud';
  return {
    cloud,
    token: cloud ? await getCloudToken() : await getAuthToken(),
    authMode: cloud ? 'token' : profile?.authMode || null,
  };
}

/**
 * The active gateway's HTTP origin + credential for embedded views (the 3D
 * mesh, the knowledge graph): { httpBase, wsUrl, token, authMode }, or null
 * with no gateway URL.
 */
export async function resolveWebSurfaceConfig() {
  const wsUrl = await getGatewayUrl();
  const httpBase = originOnly(wsUrl);
  if (!httpBase) return null;
  const { token, authMode } = await activeCredential();
  return { httpBase, wsUrl, token, authMode };
}

// Looking for the secure address can take seconds when it is out of reach, so
// the answer is kept for a minute. "Try again" looks afresh.
const KEEP_MS = 60_000;
let lastBase = null; // { key, at, value }

/** Where the in-app browser loads the web app from, and what to sign it in with. */
async function resolveBrowserConfig(sendReq, afresh) {
  const wsUrl = await getGatewayUrl();
  const profile = await getActiveProfile();
  const cred = await activeCredential();
  const key = `${profile?.id}|${wsUrl}`;
  const kept = !afresh && lastBase?.key === key && Date.now() - lastBase.at < KEEP_MS ? lastBase.value : null;
  const at = kept || await resolveWebBase({
    wsUrl,
    altUrls: profile?.altUrls,
    sendReq,
    cloud: cred.cloud,
    cloudWebUrl: getCloudConfig().webUrl,
    headers: await activeAuthHeaders().catch(() => ({})),
  });
  if (!at) return null;
  if (!kept) lastBase = { key, at: Date.now(), value: at };
  // The web export can only show pages of its own origin; the gateway that
  // serves this page also serves the web app there.
  if (Platform.OS === 'web' && !at.cloud && at.base !== originOnly(wsUrl)) {
    const own = originOnly(wsUrl);
    return { ...at, base: own, wsUrl: own.replace(/^http/, 'ws'), limited: false, ...cred };
  }
  return { ...at, ...cred };
}

/**
 * @param path        web-app path, e.g. '/workflows?id=x'
 * @param onNav       ({ path, url, title, canGoBack, canGoForward }) on every page change
 * @param onProgress  0..1 while loading, 1 when done
 * @param onConfig    the resolved { base, cloud, limited, secureUrl, fix }
 * @param sendReq     the signed-in gateway connection; finds its secure address
 * @param onProblem   (true | false) the problem page is showing
 * @param onConnections  opens the saved connections
 * @param ref         { goBack, goForward, reload, open(path), url(), fix(kind) }
 */
export const WebSurface = React.forwardRef(function WebSurface({ path, style, onNav, onProgress, onConfig, sendReq, onConnections, onProblem }, ref) {
  const [cfg, setCfg] = useState(null);
  // Nothing to load at all (no saved address).
  const [err, setErr] = useState(null);
  // A failed page load { code, description } or { status }; lib/web-problem.js words it.
  const [loadErr, setLoadErr] = useState(null);
  const [fixing, setFixing] = useState(false);
  const [fixErr, setFixErr] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [target, setTarget] = useState(path);
  const webRef = useRef(null);
  const frameRef = useRef(null);
  const urlRef = useRef('');
  const navRef = useRef({ canGoBack: false, canGoForward: false });
  const cbs = useRef({});
  cbs.current = { onNav, onProgress, onConfig, sendReq, onConnections };

  useEffect(() => {
    let alive = true;
    setErr(null);
    resolveBrowserConfig(cbs.current.sendReq, attempt > 0)
      .then((c) => {
        if (!alive) return;
        if (!c) { setErr({ icon: 'link-outline', title: 'No computer connected', body: 'Add your computer or InfiniBot Cloud in Connections.', action: { kind: 'connections', label: 'Open Connections' } }); return; }
        setCfg(c);
        cbs.current.onConfig?.(c);
      })
      .catch((e) => alive && setErr(webProblem({ description: e?.message })));
    return () => { alive = false; };
  }, [attempt]);

  useEffect(() => { setTarget(path); setLoadErr(null); }, [path]);

  const broken = Boolean(err || loadErr);
  useEffect(() => { onProblem?.(broken); }, [broken, onProblem]);

  const uri = cfg ? webPageUrl(cfg, target) : null;
  const beforeJS = useMemo(
    () => (cfg ? `${cfg.cloud ? '' : buildBeforeContentJS(cfg.wsUrl, cfg.token, cfg.authMode)}\n${pageBridgeJS()}` : ''),
    [cfg],
  );
  // iOS (App Review 3.1.1): no buy / upgrade / checkout inside the app.
  const policy = storePolicy();
  const afterJS = useMemo(() => buildPurchaseHideJS(policy) || undefined, [policy]);

  const report = useCallback((url, title, nav) => {
    urlRef.current = url;
    if (nav) navRef.current = { canGoBack: Boolean(nav.canGoBack), canGoForward: Boolean(nav.canGoForward) };
    cbs.current.onNav?.({ url, title, path: pathFromUrl(cfg, url), ...navRef.current });
  }, [cfg]);

  const reload = useCallback(() => {
    setLoadErr(null);
    if (Platform.OS === 'web') {
      cbs.current.onProgress?.(0.2);
      try { frameRef.current?.contentWindow?.location.reload(); } catch { setAttempt((n) => n + 1); }
    } else if (webRef.current) webRef.current.reload();
    else setAttempt((n) => n + 1);
  }, []);

  const retry = useCallback(() => { setFixErr(null); setLoadErr(null); setErr(null); setCfg(null); setAttempt((n) => n + 1); }, []);

  /** The one-tap fixes: use, or first set up, the computer's secure address. Returns an error text or null. */
  const fix = useCallback(async (kind) => {
    if (kind === 'connections') { cbs.current.onConnections?.(); return null; }
    if (kind !== 'switch' && kind !== 'setup') { retry(); return null; }
    setFixing(true);
    setFixErr(null);
    try {
      const got = kind === 'setup' ? await setUpSecureAddress({ sendReq: cbs.current.sendReq }) : { ok: true, url: cfg?.secureUrl };
      if (!got.ok) { setFixErr(got.error); return got.error; }
      await adoptSecureUrl(got.url);
      // Already showing the page from that address: nothing to reload.
      if (originOnly(got.url) !== cfg?.base) retry();
      return null;
    } finally {
      setFixing(false);
    }
  }, [cfg, retry]);

  useImperativeHandle(ref, () => ({
    fix,
    goBack: () => (Platform.OS === 'web' ? frameRef.current?.contentWindow?.history.back() : webRef.current?.goBack()),
    goForward: () => (Platform.OS === 'web' ? frameRef.current?.contentWindow?.history.forward() : webRef.current?.goForward()),
    reload,
    /** Open another page. The same page again is a reload. */
    open: (p) => {
      setLoadErr(null);
      if (p === target && cfg) {
        const u = JSON.stringify(webPageUrl(cfg, p));
        if (Platform.OS === 'web') { if (frameRef.current) frameRef.current.contentWindow.location.href = webPageUrl(cfg, p); } else webRef.current?.injectJavaScript(`location.href=${u};true;`);
      } else setTarget(p);
    },
    url: () => urlRef.current || uri || '',
  }), [reload, target, cfg, uri, fix]);

  const onMessage = useCallback((raw, nav) => {
    const m = parsePageMessage(raw);
    if (m?.type === 'refresh') reload();
    else if (m?.type === 'nav') report(m.url, m.title, nav);
  }, [reload, report]);

  // ── Web export: a same-origin frame ───────────────────────────────────────
  const sameOrigin = Platform.OS === 'web' && cfg && typeof window !== 'undefined' && window.location.origin.toLowerCase() === cfg.base.toLowerCase();
  if (sameOrigin) {
    // This browser may already be signed in to the same gateway: never overwrite that.
    try {
      if (!window.localStorage.getItem(SETTINGS_KEY)) {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({
          password: cfg.authMode === 'password' || !cfg.authMode ? cfg.token || '' : '',
          gatewayUrl: cfg.wsUrl || '',
          token: cfg.authMode === 'password' ? '' : cfg.token || '',
        }));
        if (window.localStorage.getItem(PROFILE_GATE_KEY) == null) window.localStorage.setItem(PROFILE_GATE_KEY, '0');
      }
    } catch { /* storage blocked */ }
  }
  useEffect(() => {
    if (!sameOrigin) return undefined;
    const depth = { n: 0 };
    const on = (e) => {
      if (e.source !== frameRef.current?.contentWindow || e.origin !== window.location.origin) return;
      const m = parsePageMessage(e.data);
      if (m?.type === 'nav' && m.url !== urlRef.current) depth.n += 1;
      onMessage(e.data, { canGoBack: depth.n > 1, canGoForward: true });
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, [sameOrigin, onMessage]);

  if (err || loadErr) {
    return (
      <View style={[styles.problem, style]}>
        <WebPageProblem problem={err || webProblem({ ...loadErr, cfg })} busy={fixing} error={fixErr} onAction={fix} onRetry={retry} />
      </View>
    );
  }
  if (!uri) {
    return <View style={[styles.fill, style]}><ActivityIndicator color={COLORS.primary} /></View>;
  }

  if (Platform.OS === 'web') {
    if (sameOrigin) {
      return React.createElement('iframe', {
        key: attempt,
        ref: frameRef,
        src: uri,
        title: 'InfiniBot web app',
        allow: 'microphone; camera; clipboard-write; fullscreen',
        style: { flex: 1, width: '100%', height: '100%', border: 0, backgroundColor: COLORS.bg },
        onLoad: () => {
          cbs.current.onProgress?.(1);
          try { frameRef.current.contentWindow.eval(pageBridgeJS()); } catch { /* frame navigated away */ }
        },
      });
    }
    // A cross-origin page cannot be signed in from here.
    return (
      <View style={[styles.fill, style]}>
        <Ionicons name="globe-outline" size={30} color={COLORS.primary} />
        <Text style={styles.noteTitle}>Open this page in a tab</Text>
        <Text style={styles.errText}>In the phone app it opens right here. This browser preview can only show pages from its own address.</Text>
        <Pressable style={styles.retry} onPress={() => Linking.openURL(uri)} accessibilityRole="link">
          <Text style={styles.retryText}>Open {String(target || '').split('?')[0]}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <WebView
      key={attempt}
      ref={webRef}
      source={{ uri }}
      style={[styles.web, style]}
      originWhitelist={['http://*', 'https://*', 'about:*', 'blob:*', 'data:*']}
      injectedJavaScriptBeforeContentLoaded={beforeJS}
      injectedJavaScript={afterJS}
      onMessage={(e) => onMessage(e.nativeEvent.data, e.nativeEvent)}
      onNavigationStateChange={(n) => { if (n?.url && n.url !== 'about:blank') report(n.url, n.title, n); }}
      onShouldStartLoadWithRequest={(req) => {
        // Purchase and trading pages never load in the iOS store app, and are
        // not handed to the phone's browser either.
        if (blockedByStorePolicy(req.url, policy)) return false;
        if (req.isTopFrame === false) return true;
        const what = navigationPolicy(cfg, req.url);
        if (what === 'external') Linking.openURL(req.url).catch(() => {});
        return what === 'stay';
      }}
      // target=_blank / window.open: our pages stay here, other sites leave the app.
      setSupportMultipleWindows
      onOpenWindow={(e) => {
        const url = e.nativeEvent?.targetUrl;
        if (blockedByStorePolicy(url, policy)) return;
        const what = navigationPolicy(cfg, url);
        if (what === 'stay') webRef.current?.injectJavaScript(`location.href=${JSON.stringify(url)};true;`);
        else if (what === 'external') Linking.openURL(url).catch(() => {});
      }}
      onLoadStart={() => cbs.current.onProgress?.(0.05)}
      onLoadProgress={(e) => cbs.current.onProgress?.(e.nativeEvent.progress)}
      onLoadEnd={() => cbs.current.onProgress?.(1)}
      onError={(e) => setLoadErr({ code: e?.nativeEvent?.code, description: e?.nativeEvent?.description })}
      onHttpError={(e) => {
        const code = e?.nativeEvent?.statusCode;
        if (code === 401 || code === 403 || code >= 500) setLoadErr({ status: code });
      }}
      // iOS stops the page process under memory pressure and leaves it blank.
      onContentProcessDidTerminate={() => webRef.current?.reload()}
      onRenderProcessGone={() => setAttempt((n) => n + 1)}
      domStorageEnabled
      javaScriptEnabled
      sharedCookiesEnabled
      thirdPartyCookiesEnabled
      allowsBackForwardNavigationGestures
      allowsInlineMediaPlayback
      mediaPlaybackRequiresUserAction={false}
      // Calls on the Voice page need the mic (getUserMedia).
      mediaCapturePermissionGrantType="grantIfSameHostElsePrompt"
      startInLoadingState
      renderLoading={() => <View style={styles.center}><ActivityIndicator color={COLORS.primary} /></View>}
    />
  );
});

const styles = themedStyles(() => ({
  problem: { flex: 1 },
  web: { flex: 1, backgroundColor: COLORS.bg },
  fill: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.bg, paddingVertical: 24 },
  center: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.bg },
  errText: { color: COLORS.textMuted, textAlign: 'center', paddingHorizontal: 28, fontSize: 14, lineHeight: 20, maxWidth: 380 },
  noteTitle: { color: COLORS.text, fontSize: 17, fontWeight: '700', marginTop: 12, marginBottom: 6 },
  retry: { marginTop: 16, minHeight: 44, paddingHorizontal: 20, borderRadius: 12, borderWidth: 1, borderColor: COLORS.primaryMuted, alignItems: 'center', justifyContent: 'center' },
  retryText: { color: COLORS.primary, fontSize: 15, fontWeight: '700' },
}));
