/**
 * Imported FIRST by index.js: wraps react-native's <Text> so every label in
 * the native app translates (see ./index.js). No-op on web (DOM translator).
 */
import * as RN from 'react-native';
import { initI18n, installNativeText } from './index';

installNativeText(require('react-native'));
void initI18n();
export default RN;
