// Which Cloud sign-in buttons to show. Pure (tested in cloud-signin.test.js).
//
// App Review 4.8: an iOS app that offers a third-party social login (Google)
// must also offer Sign in with Apple. Until Apple is enabled in Clerk
// (extra.cloud.appleSignIn, owner step), iOS shows email + password and an
// emailed one-time code only — the company's own account system, which 4.8
// exempts. Android and web keep Google.
export function cloudSignInOptions({ os, cloud } = {}) {
  const ios = os === 'ios';
  const apple = ios && cloud?.appleSignIn === true;
  return {
    password: true,
    emailCode: true,
    apple,
    google: !ios || apple,
  };
}
