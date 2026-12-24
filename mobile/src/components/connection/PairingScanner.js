/** Full-screen camera for the pairing code: a clear window in a dimmed picture, one line of help, Cancel. */
import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { CameraView } from 'expo-camera';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Modal } from '../../lib/layout/use-layout';
import { Button, RADIUS, SPACE, useReducedMotion, useUIKit } from '../../ui-kit';
import { ModalGlass } from '../../ui-kit/Glass';
import { withAlpha } from '../../theme/color-utils';

const DIM = 'rgba(4,5,8,0.66)';

export function PairingScanner({ visible, onScanned, onClose }) {
  return (
    <Modal visible={visible} animationType="fade" onRequestClose={onClose}>
      <Finder onScanned={onScanned} onClose={onClose} />
    </Modal>
  );
}

function Finder({ onScanned, onClose }) {
  const { colors, type } = useUIKit();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const reduced = useReducedMotion();
  const box = Math.min(width - 88, height - 380, 320);
  const top = Math.max(insets.top + 84, (height - box) * 0.36);
  const sweep = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduced) { sweep.setValue(0.5); return undefined; }
    const to = (toValue) => Animated.timing(sweep, { toValue, duration: 1800, easing: Easing.inOut(Easing.quad), useNativeDriver: true });
    const loop = Animated.loop(Animated.sequence([to(1), to(0)]));
    loop.start();
    return () => loop.stop();
  }, [reduced, sweep]);
  const corner = (pos, sides) => (
    <View key={Object.keys(pos).join()} style={[styles.corner, pos, Object.fromEntries(sides.map((k) => [`border${k}Width`, 3])), { [`border${sides.join('')}Radius`]: 22, borderColor: colors.primary }]} />
  );
  return (
    <View style={styles.root} testID="pairing-scanner">
      <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={onScanned} />
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <View style={{ height: top, backgroundColor: DIM }} />
        <View style={{ height: box, flexDirection: 'row' }}>
          <View style={{ flex: 1, backgroundColor: DIM }} />
          <View style={{ width: box }}>
            {corner({ left: 0, top: 0 }, ['Top', 'Left'])}
            {corner({ right: 0, top: 0 }, ['Top', 'Right'])}
            {corner({ left: 0, bottom: 0 }, ['Bottom', 'Left'])}
            {corner({ right: 0, bottom: 0 }, ['Bottom', 'Right'])}
            <Animated.View style={[styles.sweep, { transform: [{ translateY: sweep.interpolate({ inputRange: [0, 1], outputRange: [18, box - 22] }) }] }]}>
              <LinearGradient colors={[withAlpha(colors.primary, 0), colors.primary, withAlpha(colors.primary, 0)]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ flex: 1 }} />
            </Animated.View>
          </View>
          <View style={{ flex: 1, backgroundColor: DIM }} />
        </View>
        <View style={{ flex: 1, backgroundColor: DIM }} />
      </View>
      <View style={[styles.panel, { left: insets.left + SPACE.lg, right: insets.right + SPACE.lg, bottom: insets.bottom + SPACE.lg }]}>
        <ModalGlass radius={RADIUS.xl} />
        <Text style={[type.h2, styles.center, { color: colors.text }]} accessibilityRole="header">Scan pairing code</Text>
        <Text style={[type.body, styles.center, { color: colors.textSecondary }]}>On your computer, open InfiniBot › Setup › Mobile and point your phone at the code.</Text>
        <Button size="lg" fullWidth variant="secondary" title="Cancel" onPress={onClose} style={{ marginTop: SPACE.sm }} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  corner: { position: 'absolute', width: 40, height: 40 },
  sweep: { position: 'absolute', left: 14, right: 14, top: 0, height: 2 },
  panel: { position: 'absolute', maxWidth: 480, alignSelf: 'center', padding: SPACE.xl - 4, gap: 6, borderRadius: RADIUS.xl, marginHorizontal: 'auto' },
  center: { textAlign: 'center' },
});
