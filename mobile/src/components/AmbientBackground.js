/**
 * AmbientBackground — the app root. It paints the opaque base colour; each
 * screen draws the photo (or ambient light) itself, see ScreenBackdrop.
 */
import React from 'react';
import { View } from 'react-native';

import { useTheme } from '../theme/ThemeProvider';

export { useAmbientPause } from './ScreenBackdrop';

export function AmbientBackground({ children }) {
  const { colors } = useTheme();
  return <View style={{ flex: 1, backgroundColor: colors.background }}>{children}</View>;
}

export default AmbientBackground;
