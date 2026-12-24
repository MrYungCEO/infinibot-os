import { cloudSignInOptions } from '../connection/cloud-signin-options';

describe('cloudSignInOptions (App Review 4.8)', () => {
  test('iOS without Apple: own account system only (no Google)', () => {
    expect(cloudSignInOptions({ os: 'ios', cloud: {} })).toEqual({ password: true, emailCode: true, apple: false, google: false });
  });
  test('iOS with Apple enabled: Apple + Google', () => {
    expect(cloudSignInOptions({ os: 'ios', cloud: { appleSignIn: true } })).toEqual({ password: true, emailCode: true, apple: true, google: true });
  });
  test('Android / web keep Google, never show Apple', () => {
    for (const os of ['android', 'web', 'other']) {
      expect(cloudSignInOptions({ os, cloud: { appleSignIn: true } })).toMatchObject({ apple: false, google: true });
    }
  });
});
