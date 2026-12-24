// The build config itself: Cloud must be in every installable build, and the
// signing switches must do what they say.
const path = require('path');

const base = require('../../app.json').expo;
const saved = process.env;

function build(env) {
  process.env = { PATH: saved.PATH, INFINIBOT_MOBILE_ENV_FILE: path.join(__dirname, 'no-such-env-file'), ...env };
  let make;
  jest.isolateModules(() => { make = require('../../app.config.js'); });
  return make({ config: JSON.parse(JSON.stringify(base)) });
}
afterEach(() => { process.env = saved; });

test('the profile name alone is enough to demand Cloud; a self-hosted-only build can opt out', () => {
  expect(() => build({ EAS_BUILD: 'true', EAS_BUILD_PROFILE: 'production' })).toThrow(/not configured/);
  expect(build({ EAS_BUILD: 'true', EAS_BUILD_PROFILE: 'production', INFINIBOT_REQUIRE_CLOUD: '0' }).extra.cloud).toBeUndefined();
});

test('a clean clone still builds, without Cloud', () => {
  expect(build({}).extra.cloud).toBeUndefined();
});

test('associated domains return as soon as the switch is removed', () => {
  expect(build({ INFINIBOT_APP_LINK_HOSTS: 'a.example, b.example' }).ios.associatedDomains)
    .toEqual(['applinks:a.example', 'applinks:b.example']);
});

test('store review basics in app.json', () => {
  const { infoPlist, privacyManifests, icon } = base.ios;
  expect(infoPlist.UIBackgroundModes).toEqual(['remote-notification']);
  expect(privacyManifests.NSPrivacyTracking).toBe(false);
  expect(icon).toBe('./assets/icon-ios.png');
  // http is open only to the user's own network and tailnet. Arbitrary loads would
  // need a reason in App Review, and iOS ignores it next to NSAllowsLocalNetworking.
  const ats = infoPlist.NSAppTransportSecurity;
  expect(ats).not.toHaveProperty('NSAllowsArbitraryLoads');
  expect(ats.NSAllowsLocalNetworking).toBe(true);
  expect(Object.keys(ats.NSExceptionDomains).sort()).toEqual([
    '10.0.0.0/8', '100.64.0.0/10', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16', 'fd7a:115c:a1e0::/48', 'ts.net',
  ]);
});
