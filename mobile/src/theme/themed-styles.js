/**
 * themedStyles(() => ({ … })) — StyleSheet.create that follows the theme.
 *
 * A plain StyleSheet copies COLORS once, when the file loads, so it keeps the
 * start-up palette after the account's theme arrives. This builds the sheet
 * when it is first read and again after each theme change. Use it like any
 * stylesheet: `styles.card`.
 */
import { StyleSheet } from 'react-native';

import { getThemeVersion } from './runtime';

export function themedStyles(make) {
  let version = -1;
  let sheet = null;
  const current = () => {
    const v = getThemeVersion();
    if (v !== version) {
      sheet = StyleSheet.create(make());
      version = v;
    }
    return sheet;
  };
  return new Proxy({}, {
    get: (_, key) => current()[key],
    has: (_, key) => key in current(),
    ownKeys: () => Reflect.ownKeys(current()),
    getOwnPropertyDescriptor: (_, key) => (key in current() ? { enumerable: true, configurable: true, value: current()[key] } : undefined),
  });
}

export default themedStyles;
