/**
 * FileViewer — full-screen preview for Files and Secure Files (web parity:
 * ui/src/ui/components/file-viewer.ts).
 *
 *   image   → data: URI (full file ≤ 8 MB, else the 1024px files.thumb render;
 *             heic / tiff / svg always via the thumb so every platform shows it)
 *   video / audio → expo-video (web: Blob URL; native: a cache file that is
 *             deleted when the viewer closes)
 *   pdf     → web: Blob URL in an <iframe>; native: the system previewer, and
 *             the locally extracted text inline
 *   text / code / markdown → files.read, syntax-highlighted, virtualized lines
 *   office & everything else → the locally extracted markdown
 *             (files.context.get — the OCR / markitdown sidecar), with an
 *             "Analyse" action that queues it when it isn't there yet
 *
 * secure = true (Secure Files): bytes come from files.secure.download and stay
 * in memory — data: URIs / Blob URLs only, revoked + dropped on close. Native
 * video / audio / PDF never get a temp file here; the person uses Share, which
 * goes through src/secure/secure-temp.js (wiped right after). Nothing about the
 * file is logged.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,

  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Modal as RNModal } from '../../lib/layout/use-layout';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Markdown from 'react-native-markdown-display';

import { Button, Chip, EmptyState, IconButton, MONO_FAMILY, RADIUS, SPACE, useUIKit } from '../../ui-kit';
import { withAlpha } from '../../theme/color-utils';
import VideoPlayerView from '../../components/VideoPlayerView';
import { base64ToBytes, bytesToBase64, extOf, formatBytes, isRenderableImage, kindOf, mimeOf, relTime, utf8Decode } from './files-model';
import { clearPreviewFiles, fsMod, secureApi, writePreviewFile } from './files-api';
import { langOf, tokenizeText } from './highlight';
import { themedStyles } from '../../theme/themed-styles';

const INLINE_IMAGE_MAX = 8 * 1024 * 1024;
const INLINE_MEDIA_MAX = 50 * 1024 * 1024;
const TEXT_MAX = 2 * 1024 * 1024;

const isWeb = Platform.OS === 'web';

function tokenColor(t, colors) {
  switch (t) {
    case 'kw': return colors.primary;
    case 'str': return colors.success;
    case 'com': return colors.textMuted;
    case 'num': return colors.info;
    case 'key': return colors.info;
    case 'type': return colors.warning;
    case 'pun': return colors.textSecondary;
    default: return colors.text;
  }
}

function CodeView({ text, ext, colors }) {
  const lang = langOf(ext);
  const { lines, total, capped } = useMemo(() => tokenizeText(text, lang, 6000), [text, lang]);
  const gutter = String(lines.length).length;
  return (
    <FlatList
      data={lines}
      keyExtractor={(_, i) => String(i)}
      initialNumToRender={60}
      maxToRenderPerBatch={80}
      windowSize={9}
      removeClippedSubviews={!isWeb}
      contentContainerStyle={{ padding: SPACE.md, paddingBottom: SPACE.xxl }}
      ListFooterComponent={capped ? (
        <Text style={[st.mono, { color: colors.textMuted, marginTop: SPACE.md }]}>{`Showing the first ${lines.length} of ${total} lines — share the file to read the rest.`}</Text>
      ) : null}
      renderItem={({ item, index }) => (
        <View style={st.codeLine}>
          <Text style={[st.mono, st.gutter, { color: colors.textMuted, width: gutter * 8 + 12 }]} selectable={false}>{index + 1}</Text>
          <Text style={[st.mono, { color: colors.text, flex: 1 }]} selectable>
            {item.length ? item.map((tk, i) => <Text key={i} style={{ color: tokenColor(tk.t, colors) }}>{tk.v}</Text>) : ' '}
          </Text>
        </View>
      )}
    />
  );
}

function markdownStyles(colors, type) {
  return {
    body: { ...type.body, color: colors.text },
    heading1: { ...type.h1, color: colors.text, marginTop: SPACE.md },
    heading2: { ...type.h2, color: colors.text, marginTop: SPACE.md },
    heading3: { ...type.h3, color: colors.text, marginTop: SPACE.sm },
    link: { color: colors.primary },
    code_inline: { fontFamily: MONO_FAMILY, color: colors.primary, backgroundColor: withAlpha(colors.text, 0.07) },
    code_block: { fontFamily: MONO_FAMILY, color: colors.text, backgroundColor: withAlpha(colors.text, 0.06), borderRadius: RADIUS.sm, padding: SPACE.sm },
    fence: { fontFamily: MONO_FAMILY, color: colors.text, backgroundColor: withAlpha(colors.text, 0.06), borderRadius: RADIUS.sm, padding: SPACE.sm },
    blockquote: { borderLeftColor: colors.primary, borderLeftWidth: 2, paddingLeft: SPACE.sm, backgroundColor: 'transparent' },
    hr: { backgroundColor: colors.borderSubtle },
    table: { borderColor: colors.borderSubtle },
    tr: { borderColor: colors.borderSubtle },
  };
}

/**
 * Viewer stage loader. Returns { kind, ...payload } and a cleanup function
 * (revoke Blob URLs, delete preview files, zero buffers).
 */
async function loadStage({ item, secure, sendReq }) {
  const kind = kindOf(item);
  const ext = extOf(item.fileName || item.name);
  const cleanups = [];
  const cleanup = () => { for (const fn of cleanups.splice(0)) { try { fn(); } catch { /* ignore */ } } };
  const blobUrl = (bytes, mime) => {
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    cleanups.push(() => URL.revokeObjectURL(url));
    return url;
  };

  // Bytes for this file (secure: decrypted by the gateway, in memory only).
  let bytesCache = null;
  const getBytes = async () => {
    if (bytesCache) return bytesCache;
    const r = secure
      ? await sendReq('files.secure.download', { id: item.id })
      : await sendReq('files.download', { path: item.path });
    bytesCache = base64ToBytes(r?.content || '');
    const ref = bytesCache;
    cleanups.push(() => { try { ref.fill(0); } catch { /* ignore */ } });
    return bytesCache;
  };
  const contextMd = async () => {
    try {
      const ref = secure ? { id: item.id, secure: true } : { path: item.path };
      const ctx = await sendReq('files.context.get', ref);
      const md = ctx?.sidecar?.markdown?.trim();
      return md || null;
    } catch {
      return null;
    }
  };
  const size = Number(item.size) || 0;

  try {
    if (kind === 'image') {
      const needsThumb = !isRenderableImage({ name: item.fileName || item.name }, Platform.OS) || ext === 'svg' && !isWeb;
      if (!secure && (needsThumb || size > INLINE_IMAGE_MAX)) {
        const t = await sendReq('files.thumb', { path: item.path, size: 1024 });
        if (t?.content) return { stage: { kind: 'image', uri: `data:${t.mime || 'image/webp'};base64,${t.content}`, note: size > INLINE_IMAGE_MAX ? 'Preview size — share for the original.' : null }, cleanup };
      }
      if (secure && !isRenderableImage({ name: item.fileName || item.name }, Platform.OS)) {
        const md = await contextMd();
        return { stage: md ? { kind: 'markdown', md, source: 'ocr' } : { kind: 'none', reason: 'This image format can’t be shown here — share it to open it in another app.' }, cleanup };
      }
      const bytes = await getBytes();
      const mime = item.mime || mimeOf(item.fileName || item.name);
      // A data: URI keeps the image in memory (no file, no cache entry).
      return { stage: { kind: 'image', uri: isWeb ? blobUrl(bytes, mime) : `data:${mime};base64,${bytesToBase64(bytes)}` }, cleanup };
    }

    if (kind === 'video' || kind === 'audio') {
      if (size > INLINE_MEDIA_MAX) return { stage: { kind: 'none', reason: 'This file is too large to stream to your phone — share it instead.' }, cleanup };
      if (secure && !isWeb) {
        let poster = null;
        if (kind === 'video') { try { poster = await secureApi(sendReq).videoFrame(item.id); } catch { poster = null; } }
        return { stage: { kind: 'secure-media', poster, media: kind }, cleanup };
      }
      const bytes = await getBytes();
      const mime = item.mime || mimeOf(item.fileName || item.name);
      if (isWeb) return { stage: { kind: 'media', uri: blobUrl(bytes, mime), media: kind }, cleanup };
      const uri = writePreviewFile(item.name, bytes);
      cleanups.push(() => clearPreviewFiles());
      return { stage: uri ? { kind: 'media', uri, media: kind } : { kind: 'none', reason: 'File access is unavailable in this build.' }, cleanup };
    }

    if (kind === 'pdf') {
      if (isWeb) {
        if (size > INLINE_MEDIA_MAX) return { stage: { kind: 'none', reason: 'This PDF is too large to open inline.' }, cleanup };
        const bytes = await getBytes();
        return { stage: { kind: 'pdf', uri: blobUrl(bytes, 'application/pdf') }, cleanup };
      }
      const md = await contextMd();
      return { stage: { kind: 'pdf-native', md }, cleanup };
    }

    if (kind === 'code' || kind === 'text' || kind === 'markdown') {
      if (size > TEXT_MAX) {
        const md = await contextMd();
        return { stage: md ? { kind: 'markdown', md, source: 'ocr' } : { kind: 'none', reason: 'This file is too large to preview — share it to read it.' }, cleanup };
      }
      let text;
      if (secure) text = utf8Decode(await getBytes());
      else text = (await sendReq('files.read', { path: item.path }))?.content ?? '';
      if (kind === 'markdown') return { stage: { kind: 'markdown', md: text, source: 'file' }, cleanup };
      return { stage: { kind: 'code', text, ext }, cleanup };
    }

    const md = await contextMd();
    if (md) return { stage: { kind: 'markdown', md, source: 'ocr' }, cleanup };
    return { stage: { kind: 'none', reason: kind === 'office' ? 'The text of this document hasn’t been extracted yet.' : 'No inline preview for this file type.', canAnalyse: !secure && kind !== 'archive' }, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

export function FileViewer({ visible, item, secure = false, sendReq, onClose, onShare, onRename, onDelete, onInfo, shield = null, onActivity }) {
  const { colors, type } = useUIKit();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [stage, setStage] = useState({ kind: 'loading' });
  const [busy, setBusy] = useState(null);
  const cleanupRef = useRef(null);
  const seq = useRef(0);

  const release = useCallback(() => {
    const fn = cleanupRef.current;
    cleanupRef.current = null;
    if (fn) fn();
  }, []);

  const load = useCallback(async () => {
    if (!item || !sendReq) return;
    const my = ++seq.current;
    release();
    setStage({ kind: 'loading' });
    try {
      const { stage: s, cleanup } = await loadStage({ item, secure, sendReq });
      if (my !== seq.current) { cleanup(); return; }
      cleanupRef.current = cleanup;
      setStage(s);
    } catch (err) {
      if (my === seq.current) setStage({ kind: 'none', reason: String(err?.message || err || 'Could not open this file.') });
    }
  }, [item, secure, sendReq, release]);

  useEffect(() => {
    if (visible && item) void load();
    return () => { seq.current += 1; release(); setStage({ kind: 'loading' }); };
  }, [visible, item, load, release]);

  const analyse = async () => {
    setBusy('analyse');
    try {
      await sendReq('files.ocr.rerun', { path: item.path });
      setStage({ kind: 'none', reason: 'Analysing on your InfiniBot — open the file again in a minute.' });
    } catch (err) {
      setStage({ kind: 'none', reason: String(err?.message || err) });
    } finally {
      setBusy(null);
    }
  };

  const openSystem = async () => {
    // Native PDF / office: hand off through the share path (secure: wiped temp file).
    if (onShare) await onShare(item);
  };

  if (!visible || !item) return null;
  const k = kindOf(item);
  const meta = [formatBytes(item.size), relTime(item.modified)].filter(Boolean).join(' · ');

  let body;
  if (stage.kind === 'loading') {
    body = <View style={st.center}><ActivityIndicator color={colors.primary} /><Text style={[type.small, { color: colors.textMuted, marginTop: SPACE.sm }]}>{secure ? 'Decrypting in memory…' : 'Loading preview…'}</Text></View>;
  } else if (stage.kind === 'image') {
    body = (
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={st.center}
        maximumZoomScale={5}
        minimumZoomScale={1}
        centerContent
        testID="file-viewer-image"
      >
        <Image source={{ uri: stage.uri }} style={{ width, height: height - insets.top - insets.bottom - 140 }} resizeMode="contain" accessibilityLabel={item.name} />
        {stage.note ? <Text style={[type.caption, { color: colors.textMuted }]}>{stage.note}</Text> : null}
      </ScrollView>
    );
  } else if (stage.kind === 'media') {
    body = (
      <View style={[st.center, { padding: SPACE.md }]}>
        <VideoPlayerView uri={stage.uri} style={{ width: width - SPACE.lg * 2, height: stage.media === 'audio' ? 120 : Math.min(height * 0.6, (width - SPACE.lg * 2) * 0.75) }} />
        {stage.media === 'audio' ? <Text style={[type.small, { color: colors.textMuted, marginTop: SPACE.md }]}>{item.name}</Text> : null}
      </View>
    );
  } else if (stage.kind === 'secure-media') {
    body = (
      <View style={[st.center, { padding: SPACE.lg }]}>
        {stage.poster ? <Image source={{ uri: stage.poster }} style={{ width: width - SPACE.lg * 2, height: (width - SPACE.lg * 2) * 0.56, borderRadius: RADIUS.md }} resizeMode="contain" /> : null}
        <EmptyState
          icon={stage.media === 'video' ? 'film-outline' : 'musical-notes-outline'}
          title="Plays only through Share"
          message="Playing it here would need a decrypted copy on the phone. Share it to an app you trust — the temporary copy is wiped right after."
          actionLabel="Share securely"
          onAction={openSystem}
          compact
        />
      </View>
    );
  } else if (stage.kind === 'pdf') {
    body = React.createElement('iframe', { src: stage.uri, title: item.name, style: { flex: 1, width: '100%', height: '100%', border: 0, background: '#fff' }, 'data-testid': 'file-viewer-pdf' });
  } else if (stage.kind === 'pdf-native') {
    body = (
      <ScrollView contentContainerStyle={{ padding: SPACE.lg, paddingBottom: SPACE.xxl }}>
        <Button title={secure ? 'Open securely' : 'Open PDF'} icon="open-outline" variant="secondary" onPress={openSystem} />
        {stage.md ? (
          <View style={{ marginTop: SPACE.lg }}>
            <Chip label="Extracted text" icon="scan-outline" tone="info" size="sm" />
            <Markdown style={markdownStyles(colors, type)}>{stage.md}</Markdown>
          </View>
        ) : <Text style={[type.small, { color: colors.textMuted, marginTop: SPACE.lg }]}>The text of this PDF hasn’t been extracted yet.</Text>}
      </ScrollView>
    );
  } else if (stage.kind === 'markdown') {
    body = (
      <ScrollView contentContainerStyle={{ padding: SPACE.lg, paddingBottom: SPACE.xxl }} testID="file-viewer-markdown">
        {stage.source === 'ocr' ? <Chip label="Extracted text" icon="scan-outline" tone="info" size="sm" style={{ alignSelf: 'flex-start', marginBottom: SPACE.sm }} /> : null}
        <Markdown style={markdownStyles(colors, type)}>{stage.md}</Markdown>
      </ScrollView>
    );
  } else if (stage.kind === 'code') {
    body = <View style={{ flex: 1 }} testID="file-viewer-code"><CodeView text={stage.text} ext={stage.ext} colors={colors} /></View>;
  } else {
    body = (
      <View style={[st.center, { padding: SPACE.lg }]}>
        <EmptyState
          icon="eye-off-outline"
          title="No preview"
          message={stage.reason}
          actionLabel={stage.canAnalyse ? (busy === 'analyse' ? 'Queuing…' : 'Analyse on InfiniBot') : onShare ? (secure ? 'Share securely' : 'Share') : undefined}
          onAction={stage.canAnalyse ? analyse : onShare ? openSystem : undefined}
          compact
        />
      </View>
    );
  }

  return (
    <RNModal visible={visible} animationType="slide" onRequestClose={onClose} transparent={false} supportedOrientations={['portrait', 'landscape']}>
      <View
        style={[st.root, { backgroundColor: colors.background, paddingTop: insets.top, paddingBottom: insets.bottom }]}
        onTouchStart={onActivity}
        testID={secure ? 'secure-file-viewer' : 'file-viewer'}
      >
        <View style={[st.bar, { borderBottomColor: withAlpha(colors.primary, 0.18) }]}>
          <IconButton icon="close" onPress={onClose} accessibilityLabel="Close preview" />
          <View style={{ flex: 1, minWidth: 0, marginHorizontal: SPACE.sm }}>
            <Text style={[type.bodyStrong, { color: colors.text }]} numberOfLines={1}>{item.name}</Text>
            <Text style={[type.caption, { color: colors.textMuted }]} numberOfLines={1}>{[secure ? 'Secure' : null, k.toUpperCase(), meta].filter(Boolean).join(' · ')}</Text>
          </View>
          {onShare ? <IconButton icon={isWeb ? 'download-outline' : 'share-outline'} onPress={() => onShare(item)} accessibilityLabel={isWeb ? 'Download' : 'Share'} /> : null}
          {onRename ? <IconButton icon="pencil-outline" onPress={() => onRename(item)} accessibilityLabel="Rename" /> : null}
          {onInfo ? <IconButton icon="pricetags-outline" onPress={() => onInfo(item)} accessibilityLabel="Organize" /> : null}
          {onDelete ? <IconButton icon="trash-outline" tone={colors.error} onPress={() => onDelete(item)} accessibilityLabel="Delete" /> : null}
        </View>
        <View style={{ flex: 1 }}>{body}</View>
        {shield}
      </View>
    </RNModal>
  );
}

/** Native: is there a temp-file free previewer for this file? (Used to label actions.) */
export function canSystemPreview() {
  return !isWeb && !!fsMod()?.File;
}

const st = themedStyles(() => ({
  root: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderBottomWidth: StyleSheet.hairlineWidth },
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  codeLine: { flexDirection: 'row', alignItems: 'flex-start' },
  gutter: { textAlign: 'right', paddingRight: SPACE.sm },
  mono: { fontFamily: MONO_FAMILY, fontSize: 12, lineHeight: 18 },
}));
