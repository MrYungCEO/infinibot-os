/**
 * FilesSheets — rows, tiles, breadcrumbs, sheets and the upload pipeline shared
 * by FilesScreen and SecureFilesScreen.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { BottomSheet, Button, Card, Chip, HeaderAction, ListRow, ProgressBar, SPACE, RADIUS, useUIKit } from '../../ui-kit';
import { withAlpha } from '../../theme/color-utils';
import {
  FILTERS,
  SORTS,
  assetName,
  formatBytes,
  iconFor,
  itemSubtitle,
  kindOf,
  uploadProgress,
  uploadSummary,
} from './files-model';
import { fsMod, loadThumb, readAssetBase64 } from './files-api';
import { themedStyles } from '../../theme/themed-styles';

// ── Thumbnail ──────────────────────────────────────────────────────────

export function Thumb({ item, sendReq, size = 40, secure = false }) {
  const { colors } = useUIKit();
  const [uri, setUri] = useState(null);
  const isImg = !secure && kindOf(item) === 'image' && item.path;
  useEffect(() => {
    let live = true;
    if (isImg && sendReq) loadThumb(sendReq, item).then((u) => { if (live) setUri(u); });
    return () => { live = false; };
  }, [isImg, sendReq, item.path, item.modified]);
  const box = { width: size, height: size, borderRadius: RADIUS.sm, backgroundColor: withAlpha(colors.text, 0.06), borderColor: withAlpha(colors.primary, item.isDirectory ? 0.35 : 0.14) };
  if (uri) return <Image source={{ uri }} style={[st.thumb, box]} resizeMode="cover" accessibilityIgnoresInvertColors />;
  return (
    <View style={[st.thumb, box]}>
      <Ionicons name={secure ? (kindOf(item) === 'image' ? 'image-outline' : iconFor(item)) : iconFor(item)} size={Math.round(size * 0.5)} color={item.isDirectory ? colors.primary : colors.textSecondary} />
    </View>
  );
}

// ── Row / tile ─────────────────────────────────────────────────────────

export function FileRow({ item, sendReq, selected, selecting, onPress, onLongPress, onMore, secure = false, meta = null, subtitle }) {
  const { colors } = useUIKit();
  return (
    <ListRow
      leading={<Thumb item={item} sendReq={sendReq} secure={secure} />}
      title={item.name}
      subtitle={subtitle ?? itemSubtitle(item)}
      meta={meta}
      selected={selected}
      onPress={onPress}
      onLongPress={onLongPress}
      chevron={false}
      trailing={selecting ? (
        <Ionicons name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={22} color={selected ? colors.primary : colors.textMuted} />
      ) : onMore ? (
        <Pressable onPress={onMore} hitSlop={10} style={st.more} accessibilityRole="button" accessibilityLabel={`Actions for ${item.name}`}>
          <Ionicons name="ellipsis-horizontal" size={18} color={colors.textSecondary} />
        </Pressable>
      ) : null}
      accessibilityLabel={`${item.isDirectory ? 'Folder' : 'File'} ${item.name}`}
      testID={`file-row-${item.name}`}
    />
  );
}

export function FileTile({ item, sendReq, width, selected, selecting, onPress, onLongPress, secure = false }) {
  const { colors, type } = useUIKit();
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [st.tile, { width, borderColor: selected ? colors.primary : withAlpha(colors.primary, 0.14), backgroundColor: withAlpha(colors.text, selected ? 0.09 : 0.04), opacity: pressed ? 0.85 : 1 }]}
      accessibilityRole="button"
      accessibilityLabel={`${item.isDirectory ? 'Folder' : 'File'} ${item.name}`}
    >
      <Thumb item={item} sendReq={sendReq} size={width - SPACE.md * 2} secure={secure} />
      <Text style={[type.caption, { color: colors.text, marginTop: SPACE.xs }]} numberOfLines={1}>{item.name}</Text>
      <Text style={[type.caption, { color: colors.textMuted }]} numberOfLines={1}>{item.isDirectory ? 'Folder' : formatBytes(item.size)}</Text>
      {selecting ? <Ionicons name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={20} color={selected ? colors.primary : colors.textMuted} style={st.tileCheck} /> : null}
    </Pressable>
  );
}

// ── Breadcrumbs ────────────────────────────────────────────────────────

export function Breadcrumbs({ trail, onPick }) {
  const { colors, type } = useUIKit();
  const ref = useRef(null);
  return (
    <ScrollView ref={ref} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.crumbs} onContentSizeChange={() => ref.current?.scrollToEnd?.({ animated: false })} testID="files-breadcrumbs">
      {trail.map((c, i) => {
        const last = i === trail.length - 1;
        return (
          <View key={`${c.path}-${i}`} style={st.crumbWrap}>
            {i > 0 ? <Ionicons name="chevron-forward" size={14} color={colors.textMuted} /> : null}
            <Pressable onPress={() => !last && onPick(c.path)} hitSlop={8} style={st.crumb} accessibilityRole="button" accessibilityLabel={`Go to ${c.label}`} disabled={last}>
              {i === 0 ? <Ionicons name="home-outline" size={14} color={last ? colors.primary : colors.textSecondary} style={{ marginRight: 4 }} /> : null}
              <Text style={[type.smallStrong, { color: last ? colors.primary : colors.textSecondary }]} numberOfLines={1}>{c.label}</Text>
            </Pressable>
          </View>
        );
      })}
    </ScrollView>
  );
}

// ── Filter + sort strip ────────────────────────────────────────────────

export function FilterStrip({ filter, onFilter, sort, dir, onSort, filters = FILTERS }) {
  const { colors } = useUIKit();
  const sortLabel = SORTS.find((s) => s.key === sort)?.label || 'Name';
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.chips}>
      {onSort ? <Chip label={`${sortLabel} ${dir === 'desc' ? '↓' : '↑'}`} icon="swap-vertical-outline" onPress={onSort} size="sm" accessibilityLabel="Change sort" color={colors.primary} testID="files-sort" /> : null}
      {filters.map((f) => (
        <Chip key={f.key} label={f.label} selected={filter === f.key} onPress={() => onFilter(f.key)} size="sm" accessibilityLabel={`Show ${f.label}`} />
      ))}
    </ScrollView>
  );
}

export function SortSheet({ visible, sort, dir, onClose, onPick }) {
  return (
    <BottomSheet visible={visible} onClose={onClose} title="Sort by">
      {SORTS.map((s) => (
        <ListRow
          key={s.key}
          icon={s.key === 'name' ? 'text-outline' : s.key === 'size' ? 'resize-outline' : s.key === 'kind' ? 'shapes-outline' : 'time-outline'}
          title={s.label}
          subtitle={sort === s.key ? (dir === 'asc' ? 'Ascending — tap to flip' : 'Descending — tap to flip') : undefined}
          selected={sort === s.key}
          chevron={false}
          onPress={() => onPick(s.key, sort === s.key ? (dir === 'asc' ? 'desc' : 'asc') : s.key === 'name' || s.key === 'kind' ? 'asc' : 'desc')}
          accessibilityLabel={`Sort by ${s.label}`}
        />
      ))}
    </BottomSheet>
  );
}

// ── Actions sheet ──────────────────────────────────────────────────────

export function ActionsSheet({ visible, title, subtitle, actions, onClose }) {
  return (
    <BottomSheet visible={visible} onClose={onClose} title={title} subtitle={subtitle}>
      {(actions || []).filter(Boolean).map((a) => (
        <ListRow
          key={a.key}
          icon={a.icon}
          iconTone={a.danger ? 'danger' : undefined}
          title={a.label}
          subtitle={a.hint}
          chevron={false}
          onPress={() => { onClose(); setTimeout(a.run, 60); }}
          accessibilityLabel={a.label}
          testID={`files-action-${a.key}`}
        />
      ))}
    </BottomSheet>
  );
}

// ── Upload sources ─────────────────────────────────────────────────────

export function UploadSheet({ visible, onClose, onPick, secure = false, target }) {
  const sources = [
    { key: 'camera', icon: 'camera-outline', label: 'Take a photo or video', hint: Platform.OS === 'web' ? 'Uses this device’s camera' : 'Camera' },
    { key: 'library', icon: 'images-outline', label: 'Photo library', hint: 'Pick one or more photos and videos' },
    { key: 'document', icon: 'document-attach-outline', label: 'Files & documents', hint: 'PDFs, docs, anything' },
  ];
  return (
    <BottomSheet visible={visible} onClose={onClose} title={secure ? 'Add to Secure Files' : 'Upload'} subtitle={target ? `Into ${target}` : undefined}>
      {sources.map((s) => (
        <ListRow key={s.key} icon={s.icon} title={s.label} subtitle={s.hint} chevron={false} onPress={() => { onClose(); setTimeout(() => onPick(s.key), 80); }} accessibilityLabel={s.label} testID={`upload-${s.key}`} />
      ))}
      {secure ? <SecureUploadNote /> : null}
    </BottomSheet>
  );
}

function SecureUploadNote() {
  const { colors, type } = useUIKit();
  return (
    <Text style={[type.caption, { color: colors.textMuted, marginTop: SPACE.sm }]}>
      Encrypted into your vault on InfiniBot. The picker’s temporary copy on this phone is deleted after the upload.
    </Text>
  );
}

/** Ask the OS for files. → assets [{ uri, name, size, mimeType, file? }] or null when cancelled. */
export async function pickAssets(source) {
  if (source === 'document') {
    const DocumentPicker = require('expo-document-picker');
    const res = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true, type: '*/*' });
    if (res.canceled || !res.assets?.length) return null;
    return res.assets.map((a) => ({ uri: a.uri, name: a.name, size: a.size, mimeType: a.mimeType, file: a.file }));
  }
  const ImagePicker = require('expo-image-picker');
  if (source === 'camera') {
    if (Platform.OS !== 'web') {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (perm && perm.granted === false) throw new Error('Camera access is off — enable it in Settings to take a photo.');
    }
    const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images', 'videos'], quality: 0.9 });
    if (res.canceled || !res.assets?.length) return null;
    return res.assets.map((a) => ({ uri: a.uri, name: a.fileName, size: a.fileSize, mimeType: a.mimeType, type: a.type, file: a.file }));
  }
  if (Platform.OS !== 'web') {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (perm && perm.granted === false) throw new Error('Photo library access is off — enable it in Settings to upload.');
  }
  const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], allowsMultipleSelection: true, quality: 1 });
  if (res.canceled || !res.assets?.length) return null;
  return res.assets.map((a) => ({ uri: a.uri, name: a.fileName, size: a.fileSize, mimeType: a.mimeType, type: a.type, file: a.file }));
}

/** Delete the picker's own cache copy of an asset (native) — used after secure uploads. */
export function discardPickedCopy(asset) {
  if (Platform.OS === 'web') {
    try { if (String(asset?.uri || '').startsWith('blob:')) URL.revokeObjectURL(asset.uri); } catch { /* ignore */ }
    return false;
  }
  const fs = fsMod();
  const cache = fs?.Paths?.cache?.uri || '';
  const uri = String(asset?.uri || '');
  if (!fs?.File || !cache || !uri.startsWith(cache)) return false;
  try {
    const f = new fs.File(uri);
    if (f.exists) f.delete();
    return true;
  } catch {
    return false;
  }
}

/**
 * Upload pipeline with progress. `send(name, base64)` does the RPC.
 * onChange(batch) fires on every state change; resolves to the final batch.
 */
export async function runUploads(assets, { maxBytes, send, onChange, after }) {
  const batch = { items: assets.map((a) => ({ name: assetName(a), size: Number(a.size) || 0, state: 'queued', error: null })) };
  const emit = () => onChange && onChange({ items: batch.items.map((i) => ({ ...i })) });
  emit();
  for (let i = 0; i < assets.length; i += 1) {
    const it = batch.items[i];
    if (maxBytes && it.size > maxBytes) {
      it.state = 'skipped';
      it.error = `Larger than ${formatBytes(maxBytes)}`;
      emit();
      if (after) after(assets[i]);
      continue;
    }
    try {
      it.state = 'reading';
      emit();
      let b64 = await readAssetBase64(assets[i]);
      if (!it.size) it.size = Math.floor((b64.length * 3) / 4);
      if (maxBytes && it.size > maxBytes) throw new Error(`Larger than ${formatBytes(maxBytes)}`);
      it.state = 'sending';
      emit();
      it.result = await send(it.name, b64);
      b64 = null;
      it.state = 'done';
    } catch (err) {
      it.state = 'failed';
      it.error = String(err?.message || err);
    } finally {
      if (after) after(assets[i]);
    }
    emit();
  }
  return batch;
}

export function UploadProgressCard({ batch, onDismiss }) {
  const { colors, type } = useUIKit();
  if (!batch?.items?.length) return null;
  const p = uploadProgress(batch);
  const busy = batch.items.some((i) => i.state === 'queued' || i.state === 'reading' || i.state === 'sending');
  const failed = batch.items.filter((i) => i.state === 'failed' || i.state === 'skipped');
  return (
    <Card padded={SPACE.md} style={{ marginBottom: SPACE.sm }} testID="files-upload-progress">
      <View style={st.upHead}>
        {busy ? <ActivityIndicator size="small" color={colors.primary} /> : <Ionicons name={failed.length ? 'alert-circle-outline' : 'checkmark-circle-outline'} size={18} color={failed.length ? colors.warning : colors.success} />}
        <Text style={[type.smallStrong, { color: colors.text, flex: 1, marginLeft: SPACE.sm }]} numberOfLines={1}>{uploadSummary(batch)}</Text>
        <Text style={[type.monoSmall, { color: colors.textMuted }]}>{`${Math.round(p * 100)}%`}</Text>
        {!busy && onDismiss ? (
          <Pressable onPress={onDismiss} hitSlop={10} style={{ marginLeft: SPACE.sm }} accessibilityRole="button" accessibilityLabel="Dismiss upload status">
            <Ionicons name="close" size={18} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>
      <ProgressBar value={p} style={{ marginTop: SPACE.sm }} />
      {failed.slice(0, 3).map((f, i) => (
        <Text key={i} style={[type.caption, { color: colors.warning, marginTop: SPACE.xs }]} numberOfLines={1}>{`${f.name}: ${f.error}`}</Text>
      ))}
    </Card>
  );
}

// ── Header actions (AppHeader nav variant only has one right slot) ──

export function HeaderActions({ actions }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      {actions.filter(Boolean).map((a) => (
        <HeaderAction key={a.key} icon={a.icon} onPress={a.disabled ? undefined : a.onPress} label={a.label} size={21} plain disabled={a.disabled} />
      ))}
    </View>
  );
}

/** Root chips: "Kingly Vault" twice → "Kingly Vault · app" / "Kingly Vault · site". */
export function rootLabels(roots, basenameFn) {
  const name = (r) => r.name || basenameFn(r.path);
  const count = {};
  for (const r of roots) count[name(r)] = (count[name(r)] || 0) + 1;
  return roots.map((r) => {
    const n = name(r);
    if (count[n] < 2) return n;
    const parts = String(r.path).split('/').filter(Boolean);
    return `${n} · ${parts.slice(-2).join('/')}`;
  });
}

// ── Flash ──────────────────────────────────────────────────────────────

export function useFlash() {
  const [msg, setMsg] = useState(null);
  const t = useRef(null);
  const flash = useCallback((m) => {
    setMsg(m);
    if (t.current) clearTimeout(t.current);
    t.current = setTimeout(() => setMsg(null), 3200);
  }, []);
  useEffect(() => () => t.current && clearTimeout(t.current), []);
  return [msg, flash];
}

export function FlashBar({ msg }) {
  const { colors, type } = useUIKit();
  if (!msg) return null;
  return (
    <View pointerEvents="none" style={[st.flash, { backgroundColor: colors.glassSheet, borderColor: withAlpha(colors.primary, 0.4) }]} testID="files-flash">
      <Text style={[type.small, { color: colors.text }]}>{msg}</Text>
    </View>
  );
}

// ── Selection bar ──────────────────────────────────────────────────────

export function SelectionBar({ count, actions, onClear }) {
  const { colors, type } = useUIKit();
  return (
    <View style={[st.selBar, { backgroundColor: colors.glassSheet, borderColor: withAlpha(colors.primary, 0.35) }]} testID="files-selection-bar">
      <Pressable onPress={onClear} hitSlop={8} style={st.selBtn} accessibilityRole="button" accessibilityLabel="Clear selection">
        <Ionicons name="close" size={20} color={colors.textSecondary} />
      </Pressable>
      <Text style={[type.smallStrong, { color: colors.text, flex: 1 }]}>{`${count} selected`}</Text>
      {actions.filter(Boolean).map((a) => (
        <Pressable key={a.key} onPress={a.run} hitSlop={6} style={st.selBtn} accessibilityRole="button" accessibilityLabel={a.label} disabled={a.disabled}>
          <Ionicons name={a.icon} size={20} color={a.disabled ? colors.textMuted : a.danger ? colors.error : colors.primary} />
        </Pressable>
      ))}
    </View>
  );
}

export function SheetFooter({ children }) {
  return <View style={st.footer}>{children}</View>;
}

export { Button };

const st = themedStyles(() => ({
  thumb: { alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  more: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  tile: { borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.md, padding: SPACE.md, margin: SPACE.xs },
  tileCheck: { position: 'absolute', top: SPACE.sm, right: SPACE.sm },
  crumbs: { alignItems: 'center', paddingVertical: SPACE.xs, paddingRight: SPACE.lg },
  crumbWrap: { flexDirection: 'row', alignItems: 'center' },
  crumb: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: SPACE.xs, minHeight: 44 },
  chips: { gap: SPACE.sm, paddingVertical: SPACE.xs, paddingRight: SPACE.lg },
  upHead: { flexDirection: 'row', alignItems: 'center' },
  flash: { position: 'absolute', left: SPACE.lg, right: SPACE.lg, bottom: SPACE.xl, borderWidth: 1, borderRadius: RADIUS.md, padding: SPACE.md },
  selBar: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: RADIUS.lg, paddingHorizontal: SPACE.sm, marginHorizontal: SPACE.lg, marginBottom: SPACE.sm, minHeight: 52 },
  selBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  footer: { flexDirection: 'row', justifyContent: 'flex-end', gap: SPACE.sm },
}));
