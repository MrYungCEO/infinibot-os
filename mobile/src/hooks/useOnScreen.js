/**
 * True while the surrounding screen is the one being looked at and the app is
 * in front. Tabs stay mounted behind each other, so anything that animates by
 * itself should hold still when this is false. Safe outside a navigator.
 */
import { useContext, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { NavigationContext } from '@react-navigation/native';

export function useOnScreen() {
  const navigation = useContext(NavigationContext);
  const [focused, setFocused] = useState(() => navigation?.isFocused?.() ?? true);
  const [front, setFront] = useState(() => AppState.currentState !== 'background');
  useEffect(() => {
    if (!navigation) return undefined;
    setFocused(navigation.isFocused());
    const subs = [navigation.addListener('focus', () => setFocused(true)), navigation.addListener('blur', () => setFocused(false))];
    return () => subs.forEach((off) => off());
  }, [navigation]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => setFront(st !== 'background'));
    return () => sub?.remove?.();
  }, []);
  return focused && front;
}
