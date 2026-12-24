import { useUIKit } from '../../ui-kit/tokens';

// The palette's status colours are tuned for dark glass; on a light page they
// are too pale to read as text.
const LIGHT = { success: '#15803d', warning: '#a14a06', error: '#c81e1e', info: '#1d4ed8' };

export function useTones() {
  const kit = useUIKit();
  return kit.mode === 'light' ? { ...kit, colors: { ...kit.colors, ...LIGHT } } : kit;
}
