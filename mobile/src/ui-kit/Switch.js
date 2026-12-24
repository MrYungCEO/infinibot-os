/** Switch — the platform switch in theme colours, the same on every page. */
import React from 'react';
import { Platform, Switch as NativeSwitch } from 'react-native';

import { useTheme } from '../theme/ThemeProvider';
import { withAlpha } from '../theme/color-utils';

export function Switch(props) {
  const { colors } = useTheme();
  const off = withAlpha(colors.text, 0.24);
  const on = withAlpha(colors.primary, 0.55);
  // iOS draws its own white knob; Android and web take the theme colour.
  const knob = Platform.OS === 'ios' ? undefined : props.value ? colors.primary : colors.isLight ? '#ffffff' : '#d7d9de';
  return (
    <NativeSwitch
      {...props}
      trackColor={{ true: Platform.OS === 'ios' ? colors.primary : on, false: off }}
      ios_backgroundColor={off}
      thumbColor={knob}
      {...(Platform.OS === 'web' ? { activeThumbColor: colors.primary, activeTrackColor: on } : null)}
    />
  );
}

export default Switch;
