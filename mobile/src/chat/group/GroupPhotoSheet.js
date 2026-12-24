/**
 * GroupPhotoSheet — "Change photo" for a group chat on mobile (twin of the
 * web's ib-group-photo-dialog): library / camera with the OS square crop,
 * an agent's avatar, or Remove photo (back to the member collage). The
 * gateway validates (no SVG, real raster bytes) and re-encodes to a 512 px
 * WebP, so the phone only sends a compressed square.
 */
import React, { useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Modal } from '../../lib/layout/use-layout';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useChatTokens } from '../chat-tokens';
import { tap } from '../../utils/haptics';
import { clearGroupPhoto, groupPhotoErrorText, groupPhotoUrl, setGroupPhoto, useGroupPhotosVersion } from './group-photo';
import { AvatarStack } from './GroupAvatar';
import { themedStyles } from '../../theme/themed-styles';
import { ModalGlass } from '../../ui-kit/Glass';

const MAX_BYTES = 6 * 1024 * 1024;

async function urlToDataUrl(url) {
  const res = await fetch(url);
  const blob = await res.blob();
  if (/svg/i.test(blob.type)) throw new Error("SVG images aren't allowed.");
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("That avatar couldn't be loaded."));
    r.readAsDataURL(blob);
  });
}

export function GroupPhotoSheet({ visible, onClose, groupKey, members = [], agents = [] }) {
  const t = useChatTokens();
  const insets = useSafeAreaInsets();
  useGroupPhotosVersion();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [picking, setPicking] = useState(false);
  const current = groupPhotoUrl(groupKey);

  const save = async (dataUrl) => {
    setBusy(true);
    setError(null);
    try {
      await setGroupPhoto(groupKey, dataUrl);
      onClose?.();
    } catch (err) {
      setError(groupPhotoErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const pick = async (fromCamera) => {
    tap();
    setError(null);
    try {
      if (Platform.OS !== 'web') {
        const perm = fromCamera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (perm.status !== 'granted') {
          setError(fromCamera ? 'Allow camera access to take a photo.' : 'Allow photo access to pick a picture.');
          return;
        }
      }
      // allowsEditing + aspect 1:1 = the OS square crop; quality keeps it small.
      const opts = { allowsEditing: true, aspect: [1, 1], quality: 0.6, base64: true, exif: false };
      const res = fromCamera
        ? await ImagePicker.launchCameraAsync(opts)
        : await ImagePicker.launchImageLibraryAsync({ ...opts, mediaTypes: ['images'] });
      const asset = !res.canceled && res.assets?.[0];
      if (!asset?.base64) return;
      const mime = asset.mimeType || 'image/jpeg';
      if (/svg/i.test(mime)) {
        setError("SVG images aren't allowed. Use a PNG, JPEG or WebP.");
        return;
      }
      if (asset.base64.length * 0.75 > MAX_BYTES) {
        setError('That image is too big (max 6 MB). Try a smaller one.');
        return;
      }
      await save(`data:${mime};base64,${asset.base64}`);
    } catch (err) {
      setError(groupPhotoErrorText(err));
    }
  };

  const fromAgent = async (url) => {
    tap();
    try {
      await save(url.startsWith('data:') ? url : await urlToDataUrl(url));
    } catch (err) {
      setError(groupPhotoErrorText(err));
    }
  };

  const remove = async () => {
    tap();
    setBusy(true);
    setError(null);
    try {
      await clearGroupPhoto(groupKey);
      onClose?.();
    } catch (err) {
      setError(groupPhotoErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const avatarAgents = (agents || []).filter((a) => {
    const url = a?.identity?.avatarUrl || a?.avatarUrl;
    return url && !/\.svg(\?|$)|^data:image\/svg/i.test(url);
  });

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close" />
      <View style={[styles.sheet, { borderColor: 'transparent', paddingBottom: insets.bottom + 16 }]} testID="group-photo-sheet">
        <ModalGlass sheet radius={18} />
        <View style={styles.head}>
          <Text style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 16 }}>Group photo</Text>
          <View style={{ flex: 1 }} />
          <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close" size={20} color={t.muted} />
          </Pressable>
        </View>
        <View style={[styles.preview, { borderColor: t.borderStrong, backgroundColor: t.surface }]}>
          {current ? (
            <Image source={{ uri: current }} style={styles.previewImg} accessibilityLabel="Current group photo" />
          ) : (
            <AvatarStack members={members} size={44} max={3} />
          )}
        </View>
        <Text style={{ color: t.muted, fontSize: 12, textAlign: 'center', marginTop: 6 }}>
          {current ? 'Everyone in the group sees this photo.' : 'No photo yet. The chat shows its members.'}
        </Text>
        <View style={styles.actions}>
          {Platform.OS !== 'web' ? (
            <Btn t={t} icon="camera-outline" label="Camera" onPress={() => pick(true)} disabled={busy} />
          ) : null}
          <Btn t={t} icon="images-outline" label={Platform.OS === 'web' ? 'Upload' : 'Library'} onPress={() => pick(false)} disabled={busy} testID="group-photo-library" />
          <Btn t={t} icon="people-outline" label="Agent avatars" onPress={() => { tap(); setPicking((v) => !v); }} on={picking} disabled={busy} />
        </View>
        {picking ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pick}>
            {avatarAgents.length ? avatarAgents.map((a) => (
              <Pressable key={a.id} onPress={() => fromAgent(a.identity?.avatarUrl || a.avatarUrl)} style={styles.pickItem} accessibilityRole="button" accessibilityLabel={`Use ${a.identity?.name || a.name || a.id}'s avatar`}>
                <Image source={{ uri: a.identity?.avatarUrl || a.avatarUrl }} style={styles.pickImg} />
                <Text numberOfLines={1} style={{ color: t.text, fontSize: 12, maxWidth: 64 }}>{a.identity?.name || a.name || a.id}</Text>
              </Pressable>
            )) : <Text style={{ color: t.muted, fontSize: 12 }}>None of your agents has a picture yet.</Text>}
          </ScrollView>
        ) : null}
        {error ? <Text style={{ color: t.danger, fontSize: 12.5, textAlign: 'center', marginTop: 10 }} accessibilityRole="alert">{error}</Text> : null}
        <View style={styles.foot}>
          {busy ? <ActivityIndicator color={t.accent} /> : null}
          {current ? (
            <Pressable onPress={remove} disabled={busy} style={[styles.remove, { borderColor: t.borderNeutral }]} accessibilityRole="button" testID="group-photo-remove">
              <Ionicons name="trash-outline" size={16} color={t.danger} />
              <Text style={{ color: t.danger, fontSize: 14, fontFamily: t.font.medium }}>Remove photo</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

function Btn({ t, icon, label, onPress, disabled, on, testID }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      testID={testID}
      accessibilityRole="button"
      style={({ pressed }) => [styles.btn, { borderColor: on ? t.accent : t.borderNeutral, backgroundColor: pressed ? t.accentSoft : t.surface, opacity: disabled ? 0.5 : 1 }]}
    >
      <Ionicons name={icon} size={18} color={t.accent} />
      <Text style={{ color: t.textStrong, fontSize: 13.5, fontFamily: t.font.medium }}>{label}</Text>
    </Pressable>
  );
}

const styles = themedStyles(() => ({
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.55)' },
  sheet: { position: 'absolute', bottom: 0, alignSelf: 'center', width: '100%', maxWidth: 640, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderWidth: 1, padding: 16 },
  head: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  preview: { alignSelf: 'center', width: 132, height: 132, borderRadius: 66, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  previewImg: { width: 132, height: 132 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center', marginTop: 14 },
  btn: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1 },
  pick: { gap: 12, paddingVertical: 12, paddingHorizontal: 4 },
  pickItem: { alignItems: 'center', gap: 4, minWidth: 56, minHeight: 44 },
  pickImg: { width: 48, height: 48, borderRadius: 24, backgroundColor: '#111' },
  foot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 14 },
  remove: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1 },
}));
