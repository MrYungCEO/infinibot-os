/**
 * Background & glass, for this phone.
 *
 * By default the phone shows the account's background photo and glass settings
 * (the ones set on the web under Appearance). Here it can use its own photo,
 * a built-in one, or none, and its own blur, dim and glass clarity. Every
 * change shows at once on the whole app and stays on this phone.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Slider from '@react-native-community/slider';
import * as ImagePicker from 'expo-image-picker';
import { Ionicons } from '@expo/vector-icons';

import { Card, RADIUS, SegmentedControl, SPACE, useUIKit } from '../../ui-kit';
import { PhotoLayer, useAppearance } from '../../components/ScreenBackdrop';
import { GlassLayer } from '../../ui-kit/Glass';
import { withAlpha } from '../../theme/color-utils';
import { BUILTIN_BACKGROUNDS, builtinPhoto } from '../../theme/appearance/backgrounds';
import { resetDeviceAppearance, setDeviceAppearance, setOwnPhoto } from '../../theme/appearance/appearance-store';
import { tap } from '../../utils/haptics';

const SOURCES = [
  { key: 'web', label: 'Same as web' },
  { key: 'phone', label: 'This phone' },
  { key: 'off', label: 'Off' },
];

const HINT = {
  web: 'Follows Appearance on the web, live.',
  phone: 'Only on this phone. The web stays as it is.',
  off: 'No photo: soft light in your theme colour.',
};

const SLIDERS = [
  { key: 'blur', label: 'Photo blur', max: 40, web: 'backgroundBlur', unit: '', low: 'sharp' },
  { key: 'dim', label: 'Dim', max: 80, web: 'backgroundDim', unit: '%' },
  { key: 'clarity', label: 'Glass clarity', max: 100, web: 'glassClarity', unit: '%' },
];

/** One slider row. Moves freely under the finger; the app follows at most ~12 times a second. */
function LevelRow({ item, value, own, onChange, onReset }) {
  const { colors, type } = useUIKit();
  const [live, setLive] = useState(value);
  const last = useRef(0);
  const moving = useRef(false);
  useEffect(() => { if (!moving.current) setLive(value); }, [value]);
  const shown = Math.round(live);
  return (
    <View style={styles.level}>
      <View style={styles.levelHead}>
        <Text style={[type.smallStrong, { color: colors.text, flex: 1 }]}>{item.label}</Text>
        {own ? (
          <Pressable
            onPress={() => { tap(); onReset(item.key); }}
            hitSlop={{ top: 14, bottom: 14, left: 14, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel={`${item.label}: same as web again`}
          >
            <Text style={[type.small, { color: colors.primary }]}>Same as web</Text>
          </Pressable>
        ) : null}
        <Text style={[type.monoSmall, styles.levelValue, { color: colors.textSecondary }]}>
          {shown === 0 && item.low ? item.low : `${shown}${item.unit}`}
        </Text>
      </View>
      <Slider
        style={styles.slider}
        minimumValue={0}
        maximumValue={item.max}
        step={1}
        value={value}
        onSlidingStart={() => { moving.current = true; }}
        onValueChange={(v) => {
          setLive(v);
          const now = Date.now();
          if (now - last.current > 80) { last.current = now; onChange(item.key, v); }
        }}
        onSlidingComplete={(v) => { moving.current = false; setLive(v); onChange(item.key, v); }}
        minimumTrackTintColor={colors.primary}
        maximumTrackTintColor={withAlpha(colors.text, 0.28)}
        thumbTintColor={Platform.OS === 'ios' ? undefined : colors.primary}
        accessibilityLabel={item.label}
        testID={`bg-${item.key}`}
      />
    </View>
  );
}

function Thumb({ label, on, onPress, children, busy, testID }) {
  const { colors, type } = useUIKit();
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      style={({ pressed }) => [styles.thumbWrap, pressed && { opacity: 0.75 }]}
      accessibilityRole="button"
      accessibilityState={{ selected: on, busy }}
      accessibilityLabel={label}
      testID={testID}
    >
      <View style={[styles.thumb, { borderColor: on ? colors.primary : colors.borderStrong, borderWidth: on ? 2 : 1, backgroundColor: colors.glassThin }]}>
        {children}
        {on ? (
          <View style={[styles.tick, { backgroundColor: colors.primary }]}>
            <Ionicons name="checkmark" size={12} color={colors.background} />
          </View>
        ) : null}
      </View>
      <Text numberOfLines={1} style={[type.caption, { color: on ? colors.primary : colors.textSecondary, textAlign: 'center' }]}>{label}</Text>
    </Pressable>
  );
}

export function BackgroundPanel() {
  const { colors, type } = useUIKit();
  const a = useAppearance();
  const { device, record } = a;
  const [busy, setBusy] = useState(false);
  const [box, setBox] = useState(0);
  const set = useCallback((key, v) => setDeviceAppearance({ [key]: v == null ? null : Math.round(v) }), []);

  const pickOwn = useCallback(async () => {
    tap();
    setBusy(true);
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('Photos are off', 'Allow photo access in your phone settings to choose a background.');
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.85, base64: true, exif: false });
      const img = !res.canceled && res.assets?.[0];
      if (!img) return;
      // The picker re-saves photos as JPEG but may still name the original type.
      const mime = img.base64?.startsWith('/9j/') ? 'image/jpeg' : img.mimeType || 'image/jpeg';
      await setOwnPhoto(String(img.uri).startsWith('data:') ? img.uri : `data:${mime};base64,${img.base64}`);
    } catch (err) {
      Alert.alert('Could not use that photo', String(err?.message || err));
    } finally {
      setBusy(false);
    }
  }, []);

  const choose = (key) => {
    tap();
    if (key !== 'phone') { setDeviceAppearance({ source: key }); return; }
    // Start from something: the phone's last choice, else its own photo, else what is showing.
    const photo = device.photo || (a.ownPhoto ? 'own' : /^builtin:/.test(record.backgroundPhoto || '') ? record.backgroundPhoto : 'builtin:lounge');
    setDeviceAppearance({ source: 'phone', photo });
  };

  const values = { blur: a.blur, dim: Math.round(a.dim * 100), clarity: Math.round(a.clarity * 100) };
  const changed = device.source !== 'web' || device.blur != null || device.dim != null || device.clarity != null;
  const status = device.source === 'web' && a.status === 'unsupported'
    ? 'This gateway is too old to share its background. Update it, or choose a photo for this phone.'
    : device.source === 'web' && a.status === 'error'
      ? 'Showing the last background this phone saw. It updates when the connection is back.'
      : HINT[device.source];

  return (
    <Card style={styles.card} padded>
      <View
        style={[styles.preview, { backgroundColor: colors.background, borderColor: colors.border }]}
        onLayout={(e) => setBox(e.nativeEvent.layout.width)}
        accessible
        accessibilityRole="image"
        accessibilityLabel={a.photo ? 'Preview of your background and glass' : 'Preview: no background photo'}
      >
        {a.photo && box ? <PhotoLayer photo={a.photo} blur={a.blur} width={box} height={148} /> : null}
        <View style={styles.previewGlass}>
          <GlassLayer radius={RADIUS.md} />
          <Text style={[type.smallStrong, { color: colors.text }]}>Glass preview</Text>
          <Text style={[type.small, { color: colors.textSecondary }]} numberOfLines={1}>Text stays readable on any photo.</Text>
        </View>
      </View>

      <SegmentedControl options={SOURCES} value={device.source} onChange={choose} testID="bg-source" />
      <Text style={[type.small, styles.hint, { color: colors.textMuted }]} accessibilityLiveRegion="polite">{status}</Text>

      {device.source === 'phone' ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.stripIn}>
          <Thumb label={a.ownPhoto ? 'My photo' : 'Add photo'} on={device.photo === 'own'} busy={busy} testID="bg-own"
            onPress={() => (a.ownPhoto && device.photo !== 'own' ? (tap(), setDeviceAppearance({ source: 'phone', photo: 'own' })) : pickOwn())}>
            {a.ownPhoto ? <Image source={a.ownPhoto.source} style={styles.fill} resizeMode="cover" resizeMethod="resize" /> : null}
            {busy ? <ActivityIndicator color={colors.primary} />
              : device.photo === 'own' ? <View style={styles.change}><Text style={[type.caption, { color: '#ffffff' }]}>Change</Text></View>
                : a.ownPhoto ? null : <Ionicons name="add" size={24} color={colors.primary} />}
          </Thumb>
          {BUILTIN_BACKGROUNDS.map((b) => {
            const ref = `builtin:${b.id}`;
            return (
              <Thumb key={b.id} label={b.label} on={device.photo === ref} testID={`bg-${b.id}`} onPress={() => { tap(); setDeviceAppearance({ source: 'phone', photo: ref }); }}>
                <Image source={builtinPhoto(ref).source} style={styles.fill} resizeMode="cover" resizeMethod="resize" />
              </Thumb>
            );
          })}
        </ScrollView>
      ) : null}

      {SLIDERS.filter((s) => a.photo || s.key === 'clarity').map((s) => (
        <LevelRow key={s.key} item={s} value={values[s.key]} own={device[s.key] != null} onChange={set} onReset={(k) => set(k, null)} />
      ))}

      {changed ? (
        <Pressable
          onPress={() => {
            tap();
            const go = () => resetDeviceAppearance();
            if (Platform.OS === 'web' || !a.ownPhoto) go();
            else Alert.alert('Same as web', 'Use the web background and settings again? Your own photo is removed from this app.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Use web settings', onPress: go }]);
          }}
          style={({ pressed }) => [styles.reset, { borderColor: colors.borderStrong }, pressed && { opacity: 0.7 }]}
          accessibilityRole="button"
          testID="bg-reset"
        >
          <Ionicons name="refresh" size={16} color={colors.primary} />
          <Text style={[type.smallStrong, { color: colors.primary }]}>Reset all to same as web</Text>
        </Pressable>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: SPACE.md },
  fill: { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%' },
  preview: { height: 148, borderRadius: RADIUS.md, borderWidth: 1, overflow: 'hidden', justifyContent: 'flex-end', padding: SPACE.md, marginBottom: SPACE.md },
  previewGlass: { borderRadius: RADIUS.md, paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm, gap: 2 },
  hint: { marginTop: SPACE.sm },
  strip: { marginTop: SPACE.md, marginHorizontal: -SPACE.lg },
  stripIn: { paddingHorizontal: SPACE.lg, gap: SPACE.sm },
  thumbWrap: { width: 76, gap: 4 },
  thumb: { width: 76, height: 96, borderRadius: RADIUS.md, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  tick: { position: 'absolute', right: 5, top: 5, width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  change: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingVertical: 3, alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.62)' },
  level: { marginTop: SPACE.md },
  levelHead: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md },
  levelValue: { minWidth: 44, textAlign: 'right' },
  slider: { width: '100%', height: 44 },
  reset: { marginTop: SPACE.sm, minHeight: 44, borderRadius: RADIUS.md, borderWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: SPACE.sm },
});

export default BackgroundPanel;
