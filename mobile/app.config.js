// Dynamic Expo config. app.json holds the neutral base (and is the marker the
// gateway uses to find this Expo project); this file overlays the identifiers
// that belong to whoever builds the app: EAS project, Expo owner, bundle ids.
//
// Values come from process.env first, then from an optional dotenv file:
//   INFINIBOT_MOBILE_ENV_FILE=/path/to/file  (explicit), else ./.env.owner
// Both .env.owner and google-services.json are gitignored. See README.md.
// Optional: INFINIBOT_CLERK_PUBLISHABLE_KEY + INFINIBOT_CLOUD_ORCHESTRATOR_URL
// (InfiniBot Cloud sign-in), INFINIBOT_APP_LINK_HOSTS (https alert links).
const fs = require('fs');
const path = require('path');

const DEFAULT_BUNDLE_ID = 'com.example.infinibot';

function readEnvFile(file) {
  const out = {};
  if (!file || !fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

const envFile =
  process.env.INFINIBOT_MOBILE_ENV_FILE || path.join(__dirname, '.env.owner');
const fileEnv = readEnvFile(envFile);
const env = (key) => {
  const v = process.env[key] ?? fileEnv[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
};

// The web export is served by the gateway under /mobile-web/ (and through
// Tailscale Serve as https://<host>/mobile-web/). Expo emits absolute asset
// URLs (/_expo/static/...), which would hit the control UI there instead, so a
// WEB export gets baseUrl=/mobile-web. Native / update exports are untouched.
// INFINIBOT_WEB_BASE_URL overrides ('' = serve from the domain root).
function webExportBaseUrl() {
  if (process.env.INFINIBOT_WEB_BASE_URL !== undefined) return process.env.INFINIBOT_WEB_BASE_URL || undefined;
  const argv = process.argv.join(' ');
  const exporting = /\bexport\b/.test(argv);
  const web = /(?:--platform|-p)[ =]web\b/.test(argv);
  return exporting && web ? '/mobile-web' : undefined;
}

// A self-hosted gateway is plain ws:// on the user's own network or tailnet
// (ws://192.168.x.x:18789, ws://100.x.y.z:18789). Android blocks cleartext
// traffic in release builds by default, so without this those addresses only
// work in dev builds. The iOS half is NSAppTransportSecurity in app.json.
function withCleartextGateways(config) {
  const { withAndroidManifest } = require('expo/config-plugins');
  return withAndroidManifest(config, (c) => {
    const app = c.modResults.manifest.application?.[0];
    if (app) app.$['android:usesCleartextTraffic'] = 'true';
    return c;
  });
}

// Without extra.cloud the app silently drops "InfiniBot Cloud" from the first
// screen (that shipped in 1.1.0 (7)). So a build people will install stops here
// instead. eas.json sets INFINIBOT_REQUIRE_CLOUD=1 on preview and production;
// the values come from the EAS "production" environment. A clone building its
// own self-hosted-only app sets INFINIBOT_REQUIRE_CLOUD=0.
// Only on the build machine (EAS_BUILD=true): `eas build` first reads this file
// on your computer with nothing but the profile's own env, before it has
// fetched the EAS environment, and a throw there would stop every build.
function requireCloudConfig({ clerkPublishableKey, orchestratorUrl }) {
  const flag = env('INFINIBOT_REQUIRE_CLOUD');
  const profile = process.env.EAS_BUILD_PROFILE;
  const required = flag ? flag === '1' : profile === 'preview' || profile === 'production';
  if (!required || process.env.EAS_BUILD !== 'true') return;
  const missing = [
    !clerkPublishableKey && 'INFINIBOT_CLERK_PUBLISHABLE_KEY',
    !orchestratorUrl && 'INFINIBOT_CLOUD_ORCHESTRATOR_URL',
  ].filter(Boolean);
  if (!missing.length) return;
  throw new Error(
    `InfiniBot Cloud is not configured: ${missing.join(' and ')} missing. ` +
      'The app would ship without the Cloud option. Set them in the EAS "production" environment ' +
      '(eas env:list --environment production) and keep "environment": "production" on this eas.json profile, ' +
      'or set INFINIBOT_REQUIRE_CLOUD=0 for a self-hosted-only build.',
  );
}

module.exports = ({ config }) => {
  const iosBundleId = env('INFINIBOT_IOS_BUNDLE_ID') || DEFAULT_BUNDLE_ID;
  const androidPackage = env('INFINIBOT_ANDROID_PACKAGE') || iosBundleId;
  const easProjectId = env('INFINIBOT_EAS_PROJECT_ID');
  const owner = env('INFINIBOT_EXPO_OWNER');
  const slug = env('INFINIBOT_EXPO_SLUG');

  // FCM push needs a real google-services.json for *your* Firebase project.
  // Only wire it when one exists, so a clean clone still builds.
  const googleServicesFile =
    env('INFINIBOT_GOOGLE_SERVICES_FILE') ||
    (fs.existsSync(path.join(__dirname, 'google-services.json'))
      ? './google-services.json'
      : undefined);

  const extra = { ...(config.extra || {}) };
  if (easProjectId) extra.eas = { ...(extra.eas || {}), projectId: easProjectId };

  // InfiniBot Cloud (optional). Both values are public: a Clerk *publishable*
  // key and the fleet orchestrator origin. Without them the connection chooser
  // only offers "Self-hosted gateway".
  const clerkPublishableKey = env('INFINIBOT_CLERK_PUBLISHABLE_KEY');
  const orchestratorUrl = env('INFINIBOT_CLOUD_ORCHESTRATOR_URL');
  // INFINIBOT_CLOUD_WEB_URL = the Cloud website (in-app browser, account
  // deletion, reports);
  // INFINIBOT_IOS_APPLE_SIGNIN=1 once Sign in with Apple is enabled in Clerk.
  const cloudWebUrl = env('INFINIBOT_CLOUD_WEB_URL');
  const appleSignIn = env('INFINIBOT_IOS_APPLE_SIGNIN') === '1';
  requireCloudConfig({ clerkPublishableKey, orchestratorUrl });
  if (clerkPublishableKey || orchestratorUrl) {
    extra.cloud = {
      ...(extra.cloud || {}),
      clerkPublishableKey,
      orchestratorUrl,
      ...(cloudWebUrl ? { webUrl: cloudWebUrl } : {}),
      appleSignIn,
    };
  }

  // App Store policy for the iOS app (src/lib/store-policy.js). Defaults:
  // no digital purchases, finance/trading plugins hidden. Web/Android ignore it.
  //   INFINIBOT_IOS_PURCHASES = none | external-link (needs Apple's US
  //   External Purchase Link entitlement first — not enabled by default)
  //   INFINIBOT_IOS_SHOW_TRADING = 1 to show trading/crypto plugins on iOS
  extra.storePolicy = {
    iosPurchases: env('INFINIBOT_IOS_PURCHASES') === 'external-link' ? 'external-link' : 'none',
    iosShowTrading: env('INFINIBOT_IOS_SHOW_TRADING') === '1',
  };

  // Universal / App Link hosts for https://<host>/m/<path> alert links
  // (docs/mobile/DEEP-LINKS.md). Comma-separated; defaults to app.json's.
  const linkHosts = (env('INFINIBOT_APP_LINK_HOSTS') || '')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean);
  const intentFilters = linkHosts.length
    ? [
        ...(config.android?.intentFilters || []).filter(
          (f) => !(f.data || []).some((d) => d.scheme === 'https'),
        ),
        {
          action: 'VIEW',
          autoVerify: true,
          category: ['BROWSABLE', 'DEFAULT'],
          data: linkHosts.map((host) => ({ scheme: 'https', host, pathPrefix: '/m/' })),
        },
      ]
    : config.android?.intentFilters;
  const associatedDomains = linkHosts.length
    ? linkHosts.map((h) => `applinks:${h}`)
    : config.ios?.associatedDomains;

  // INFINIBOT_IOS_NO_ASSOCIATED_DOMAINS=1 (set in eas.json): the stored
  // provisioning profiles predate the Associated Domains capability, and a
  // build that asks for it fails to sign. Remove the flag once the profiles
  // are regenerated with it; until then https alert links open in Safari.
  const ios = { ...config.ios, bundleIdentifier: iosBundleId };
  if (associatedDomains && env('INFINIBOT_IOS_NO_ASSOCIATED_DOMAINS') !== '1') {
    ios.associatedDomains = associatedDomains;
  } else {
    delete ios.associatedDomains;
  }

  const baseUrl = webExportBaseUrl();

  return {
    ...config,
    plugins: [...(config.plugins || []), withCleartextGateways],
    ...(baseUrl ? { experiments: { ...(config.experiments || {}), baseUrl } } : {}),
    ...(slug ? { slug } : {}),
    ...(owner ? { owner } : {}),
    ios,
    android: {
      ...config.android,
      package: androidPackage,
      ...(intentFilters ? { intentFilters } : {}),
      ...(googleServicesFile ? { googleServicesFile } : {}),
    },
    extra,
  };
};
