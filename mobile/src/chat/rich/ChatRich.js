/**
 * ChatRich — native twin of the web's <ib-chat-rich> (ui/src/ui/chat/rich-content.ts):
 * what an assistant reply points at, rendered inline under its markdown.
 *
 *   images   gallery → full-screen lightbox (swipe ‹ ›, share/save)
 *   video    expo-video player (native controls), audio → compact player
 *   pdf      preview card (iframe on web / WebView on iOS) + Open
 *   html     card + Open;  other files → chips (tap = download + share sheet)
 *   links    preview cards from /api/chat/unfurl
 *   sources  numbered chips
 *   choices  ```choices block / trailing numbered options → quick replies
 *
 * Every gateway file loads with the connection's Bearer header (rich-http.js),
 * never a cookie, so remote access over Tailscale works.
 */
import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { blockedByStorePolicy } from '../../lib/store-policy';
import {
  ActivityIndicator,
  Image,
  Linking,

  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { Modal } from '../../lib/layout/use-layout';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useChatTokens } from '../chat-tokens';
import { tap } from '../../utils/haptics';
import VideoPlayerView from '../../components/VideoPlayerView';
import { fileExists, openGatewayFile, unfurl, useAuthedSource } from './rich-http';
import { choiceIsOn, choiceUsed, hostOf, isPrivateUrl, markChoiceUsed, richBlocks } from './rich-model';
import { COLORS } from '../../constants/theme';
import { themedStyles } from '../../theme/themed-styles';

const MIN_TAP = 44;

// ── shared: authed image ───────────────────────────────────────────────────

export const AuthedImage = memo(function AuthedImage({ url, style, resizeMode = 'cover', onError, onLoad, label }) {
  const t = useChatTokens();
  const { source, error } = useAuthedSource(url);
  useEffect(() => {
    if (error) onError?.(error);
  }, [error]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!source) {
    return (
      <View style={[style, styles.center, { backgroundColor: t.surface }]}>
        {error ? <Ionicons name="image-outline" size={22} color={t.muted} /> : <ActivityIndicator size="small" color={t.accent} />}
      </View>
    );
  }
  return (
    <Image
      source={source}
      style={style}
      resizeMode={resizeMode}
      onError={(e) => onError?.(e?.nativeEvent?.error || 'load failed')}
      onLoad={onLoad}
      accessibilityLabel={label}
    />
  );
});

function errText(e) {
  return String(e?.message || e || 'Failed').replace(/^Error:\s*/, '');
}

async function openFile(m, setBusy, setErr) {
  setBusy?.(true);
  setErr?.(null);
  try {
    await openGatewayFile(m.url, m.name);
  } catch (e) {
    setErr?.(errText(e));
  } finally {
    setBusy?.(false);
  }
}

// ── images + lightbox ──────────────────────────────────────────────────────

function Lightbox({ items, index, onClose }) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [i, setI] = useState(index);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  useEffect(() => setI(index), [index]);
  const item = items[i];
  if (!item) return null;
  const go = (d) => setI((x) => Math.max(0, Math.min(items.length - 1, x + d)));
  return (
    <Modal visible animationType="fade" transparent={false} onRequestClose={onClose} statusBarTranslucent>
      <View style={[styles.lb, { paddingTop: insets.top }]} testID="rich-lightbox">
        <View style={styles.lbBar}>
          <Pressable onPress={onClose} style={styles.lbBtn} accessibilityRole="button" accessibilityLabel="Close image" testID="rich-lightbox-close">
            <Ionicons name="close" size={24} color="#fff" />
          </Pressable>
          <Text style={styles.lbTitle} numberOfLines={1}>{item.name}{items.length > 1 ? `  ·  ${i + 1}/${items.length}` : ''}</Text>
          <Pressable onPress={() => openFile(item, setBusy, setErr)} style={styles.lbBtn} accessibilityRole="button" accessibilityLabel={Platform.OS === 'web' ? 'Download image' : 'Share or save image'}>
            {busy ? <ActivityIndicator color="#fff" /> : <Ionicons name={Platform.OS === 'web' ? 'download-outline' : 'share-outline'} size={22} color="#fff" />}
          </Pressable>
        </View>
        <View style={styles.lbBody}>
          <AuthedImage key={item.url} url={item.url} style={{ width, height: height - insets.top - insets.bottom - 120 }} resizeMode="contain" label={item.name} />
          {i > 0 ? (
            <Pressable onPress={() => go(-1)} style={[styles.lbNav, { left: 8 }]} accessibilityRole="button" accessibilityLabel="Previous image">
              <Ionicons name="chevron-back" size={26} color="#fff" />
            </Pressable>
          ) : null}
          {i < items.length - 1 ? (
            <Pressable onPress={() => go(1)} style={[styles.lbNav, { right: 8 }]} accessibilityRole="button" accessibilityLabel="Next image">
              <Ionicons name="chevron-forward" size={26} color="#fff" />
            </Pressable>
          ) : null}
        </View>
        {err ? <Text style={styles.lbErr}>{err}</Text> : null}
        <Text style={[styles.lbPath, { marginBottom: insets.bottom + 10 }]} numberOfLines={1}>{item.path || hostOf(item.url)}</Text>
      </View>
    </Modal>
  );
}

const ImageGallery = memo(function ImageGallery({ items }) {
  const t = useChatTokens();
  const [open, setOpen] = useState(-1);
  const [broken, setBroken] = useState(() => new Set());
  const shown = items.filter((m) => !broken.has(m.url));
  if (!shown.length) return null;
  const single = shown.length === 1;
  return (
    <View style={[styles.gallery, single ? null : styles.galleryGrid]} testID="rich-images">
      {shown.map((m, i) => (
        <Pressable
          key={m.url}
          onPress={() => { tap(); setOpen(i); }}
          accessibilityRole="imagebutton"
          accessibilityLabel={`Open image ${m.name}`}
          style={[single ? styles.imgOne : styles.imgTile, { borderColor: t.borderNeutral, backgroundColor: t.surface }]}
          testID="rich-image"
        >
          <AuthedImage url={m.url} style={StyleSheet.absoluteFill} label={m.name} onError={() => setBroken((b) => new Set(b).add(m.url))} />
        </Pressable>
      ))}
      {open >= 0 ? <Lightbox items={shown} index={open} onClose={() => setOpen(-1)} /> : null}
    </View>
  );
});

// ── video / audio ──────────────────────────────────────────────────────────

function MediaHead({ m, icon }) {
  const t = useChatTokens();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  return (
    <View style={styles.mediaHead}>
      <Ionicons name={icon} size={14} color={t.accent} />
      <Text style={[styles.mediaName, { color: t.text, fontFamily: t.font.medium }]} numberOfLines={1}>{err || m.name}</Text>
      <Pressable onPress={() => openFile(m, setBusy, setErr)} hitSlop={8} style={styles.mediaAct} accessibilityRole="button" accessibilityLabel={`Open ${m.name}`}>
        {busy ? <ActivityIndicator size="small" color={t.accent} /> : <Ionicons name={Platform.OS === 'web' ? 'download-outline' : 'share-outline'} size={17} color={t.muted} />}
      </Pressable>
    </View>
  );
}

const VideoBlock = memo(function VideoBlock({ m, audio = false }) {
  const t = useChatTokens();
  const { source, error } = useAuthedSource(m.url);
  const [failed, setFailed] = useState(null);
  return (
    <View style={[styles.media, { borderColor: t.borderNeutral, backgroundColor: t.surface, borderRadius: t.radius.panel }]} testID={audio ? 'rich-audio' : 'rich-video'}>
      <MediaHead m={m} icon={audio ? 'musical-notes-outline' : 'videocam-outline'} />
      <View style={audio ? styles.audioBox : styles.videoBox}>
        {source && !failed ? (
          <VideoPlayerView uri={source.uri} headers={source.headers} style={StyleSheet.absoluteFill} onError={(e) => setFailed(errText(e))} />
        ) : (
          <View style={[StyleSheet.absoluteFill, styles.center]}>
            {error || failed ? <Text style={{ color: t.muted, fontSize: 12 }}>{error || failed}</Text> : <ActivityIndicator color={t.accent} />}
          </View>
        )}
      </View>
    </View>
  );
});

// ── pdf / html / files ─────────────────────────────────────────────────────

function PdfPreview({ m }) {
  const { source } = useAuthedSource(m.url);
  if (!source) return <View style={[styles.pdfBox, styles.center]}><ActivityIndicator /></View>;
  if (Platform.OS === 'web') {
    return <View style={styles.pdfBox}>{React.createElement('iframe', { src: source.uri, title: m.name, style: { border: 0, width: '100%', height: '100%', background: '#111' } })}</View>;
  }
  if (Platform.OS === 'ios') {
    const { WebView } = require('react-native-webview');
    return <View style={styles.pdfBox}><WebView source={source} style={{ flex: 1, backgroundColor: COLORS.glassPanel }} originWhitelist={['*']} /></View>;
  }
  return null; // Android WebView has no PDF renderer: the card's Open hands it to a viewer app.
}

const DocBlock = memo(function DocBlock({ m }) {
  const t = useChatTokens();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const pdf = m.kind === 'pdf';
  return (
    <View style={[styles.media, { borderColor: t.borderNeutral, backgroundColor: t.surface, borderRadius: t.radius.panel }]} testID={pdf ? 'rich-pdf' : 'rich-html'}>
      {pdf && Platform.OS !== 'android' ? <PdfPreview m={m} /> : null}
      <Pressable onPress={() => { tap(); openFile(m, setBusy, setErr); }} style={styles.docRow} accessibilityRole="button" accessibilityLabel={`Open ${m.name}`}>
        <View style={[styles.docIcon, { backgroundColor: t.accentSoft }]}>
          <Ionicons name={pdf ? 'document-text-outline' : 'globe-outline'} size={18} color={t.accent} />
        </View>
        <View style={styles.flex}>
          <Text style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 13.5 }} numberOfLines={1}>{m.name}</Text>
          <Text style={{ color: err ? t.danger : t.muted, fontSize: 12 }} numberOfLines={1}>{err || (pdf ? 'PDF document' : 'Web page')}</Text>
        </View>
        {busy ? <ActivityIndicator size="small" color={t.accent} /> : <Text style={{ color: t.accent, fontFamily: t.font.semiBold, fontSize: 13 }}>Open</Text>}
      </Pressable>
    </View>
  );
});

function FileChip({ m }) {
  const t = useChatTokens();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  return (
    <Pressable
      onPress={() => { tap(); openFile(m, setBusy, setErr); }}
      style={({ pressed }) => [styles.chip, { borderColor: err ? t.danger : t.border, backgroundColor: pressed ? t.accentSoft : t.surface }]}
      accessibilityRole="button"
      accessibilityLabel={`Open file ${m.name}`}
      testID="rich-file"
    >
      {busy ? <ActivityIndicator size="small" color={t.accent} /> : <Ionicons name="document-attach-outline" size={15} color={t.accent} />}
      <Text style={{ color: t.text, fontSize: 12.5, maxWidth: 220, fontFamily: t.font.medium }} numberOfLines={1}>{err || m.name}</Text>
    </Pressable>
  );
}

// ── links + sources ────────────────────────────────────────────────────────

function openUrl(url) {
  tap();
  if (blockedByStorePolicy(url)) return; // iOS: no external purchase links (3.1.1)
  Linking.openURL(url).catch(() => {});
}

const LinkCard = memo(function LinkCard({ url }) {
  const t = useChatTokens();
  const [d, setD] = useState(null);
  useEffect(() => {
    let alive = true;
    if (isPrivateUrl(url)) setD({ ok: false, url, error: 'local' });
    else unfurl(url).then((x) => { if (alive) setD(x); });
    return () => { alive = false; };
  }, [url]);
  const ok = d && d.ok;
  return (
    <Pressable
      onPress={() => openUrl(d?.finalUrl || url)}
      style={({ pressed }) => [styles.link, { borderColor: t.borderNeutral, backgroundColor: pressed ? t.surfaceStrong : t.surface, borderRadius: t.radius.panel }]}
      accessibilityRole="link"
      accessibilityLabel={`Open link ${ok && d.title ? d.title : url}`}
      testID="rich-link"
    >
      {ok && d.image ? <Image source={{ uri: d.image }} style={styles.linkImg} resizeMode="cover" /> : null}
      <View style={styles.linkBody}>
        <View style={styles.linkSite}>
          {ok && d.favicon ? <Image source={{ uri: d.favicon }} style={styles.favicon} /> : <Ionicons name="link-outline" size={13} color={t.accent} />}
          <Text style={{ color: t.muted, fontSize: 12 }} numberOfLines={1}>{(ok && d.siteName) || hostOf(url)}</Text>
        </View>
        {!d ? <View style={[styles.skel, { backgroundColor: t.surfaceStrong }]} /> : null}
        <Text style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 13.5 }} numberOfLines={2}>{(ok && d.title) || url}</Text>
        {ok && d.description ? <Text style={{ color: t.muted, fontSize: 12, lineHeight: 16 }} numberOfLines={2}>{d.description}</Text> : null}
      </View>
    </Pressable>
  );
});

function Sources({ items }) {
  const t = useChatTokens();
  return (
    <View style={styles.sources} testID="rich-sources">
      <Text style={[styles.kicker, { color: t.muted }]}>SOURCES</Text>
      <View style={styles.wrapRow}>
        {items.map((s) => (
          <Pressable
            key={s.n}
            onPress={() => openUrl(s.url)}
            style={({ pressed }) => [styles.source, { borderColor: t.borderNeutral, backgroundColor: pressed ? t.accentSoft : t.surface }]}
            accessibilityRole="link"
            accessibilityLabel={`Source ${s.n}: ${s.label}`}
          >
            <View style={[styles.sourceN, { backgroundColor: t.accentSoft }]}><Text style={{ color: t.accent, fontSize: 12, fontFamily: t.font.bold }}>{s.n}</Text></View>
            <Text style={{ color: t.text, fontSize: 12, maxWidth: 170 }} numberOfLines={1}>{s.label !== s.url ? s.label : hostOf(s.url)}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

// ── quick replies ──────────────────────────────────────────────────────────

export const QuickReplies = memo(function QuickReplies({ text, spec, interactive, onReply }) {
  const t = useChatTokens();
  const [picked, setPicked] = useState([]);
  const [typed, setTyped] = useState('');
  const [used, setUsed] = useState(() => choiceUsed(text));
  const off = Boolean(used) || !interactive || typeof onReply !== 'function';
  const send = useCallback((reply) => {
    const r = String(reply || '').trim();
    if (!r || off) return;
    tap();
    markChoiceUsed(text, r);
    setUsed(r);
    onReply(r);
  }, [off, onReply, text]);
  const opts = spec.type === 'confirm' ? (spec.options.length ? spec.options : ['Yes', 'No']) : spec.options;
  return (
    <View style={[styles.qrs, { borderColor: t.borderStrong, backgroundColor: t.surface, borderRadius: t.radius.panel }]} testID="rich-choices" accessibilityRole="radiogroup" accessibilityLabel={spec.prompt || 'Quick replies'}>
      {spec.prompt ? <Text style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 13.5, marginBottom: 8 }}>{spec.prompt}</Text> : null}
      {spec.type === 'text' ? (
        <View style={styles.qrRow}>
          <TextInput
            value={used || typed}
            onChangeText={setTyped}
            editable={!off}
            placeholder={spec.placeholder || 'Type a reply…'}
            placeholderTextColor={t.mutedStrong}
            onSubmitEditing={() => send(typed)}
            returnKeyType="send"
            style={[styles.qrInput, { color: t.text, borderColor: t.borderNeutral, fontFamily: t.font.regular }]}
          />
          <Pressable onPress={() => send(typed)} disabled={off || !typed.trim()} style={[styles.qrSend, { backgroundColor: t.accent, opacity: off || !typed.trim() ? 0.45 : 1 }]} accessibilityRole="button" accessibilityLabel="Send reply">
            <Ionicons name="arrow-up" size={18} color={t.accentForeground} />
          </Pressable>
        </View>
      ) : (
        <View style={styles.wrapRow}>
          {opts.map((o) => {
            const on = choiceIsOn(used, picked, o);
            return (
              <Pressable
                key={o}
                disabled={off}
                onPress={() => (spec.type === 'multi' ? (tap(), setPicked((p) => (p.includes(o) ? p.filter((x) => x !== o) : [...p, o]))) : send(o))}
                style={({ pressed }) => [
                  styles.qr,
                  {
                    borderColor: on ? t.accent : t.border,
                    backgroundColor: on ? t.accentSoft : pressed ? t.rowHover : t.surfaceStrong,
                    opacity: off && !on ? 0.5 : 1,
                  },
                ]}
                accessibilityRole={spec.type === 'multi' ? 'checkbox' : 'button'}
                accessibilityState={{ checked: spec.type === 'multi' ? on : undefined, disabled: off, selected: on }}
                testID="rich-choice"
              >
                {spec.type === 'multi' ? <Ionicons name={on ? 'checkbox' : 'square-outline'} size={15} color={on ? t.accent : t.muted} /> : null}
                <Text style={{ color: on ? t.accent : t.text, fontFamily: t.font.medium, fontSize: 13.5 }}>{o}</Text>
              </Pressable>
            );
          })}
          {spec.type === 'multi' ? (
            <Pressable onPress={() => send(picked.join(', '))} disabled={off || !picked.length} style={[styles.qr, styles.qrGo, { backgroundColor: t.accent, borderColor: t.accent, opacity: off || !picked.length ? 0.45 : 1 }]} accessibilityRole="button" accessibilityLabel="Send selected">
              <Ionicons name="arrow-up" size={15} color={t.accentForeground} />
              <Text style={{ color: t.accentForeground, fontFamily: t.font.semiBold, fontSize: 13.5 }}>Send</Text>
            </Pressable>
          ) : null}
        </View>
      )}
      {used ? <Text style={[styles.qrHint, { color: t.muted }]}>Sent: {used}</Text> : !interactive ? <Text style={[styles.qrHint, { color: t.muted }]}>Earlier question</Text> : null}
    </View>
  );
});

// ── tentative paths (bare paths with spaces) show once they exist ─────────

function useConfirmed(blocks) {
  const tentative = useMemo(() => {
    const out = [];
    for (const b of blocks) for (const m of b.items || (b.item ? [b.item] : [])) if (m && m.tentative) out.push(m.url);
    return out;
  }, [blocks]);
  const [ok, setOk] = useState(() => new Set());
  useEffect(() => {
    let alive = true;
    for (const u of tentative) fileExists(u).then((yes) => { if (alive && yes) setOk((s) => new Set(s).add(u)); });
    return () => { alive = false; };
  }, [tentative]);
  return (m) => !m.tentative || ok.has(m.url);
}

// ── the block ──────────────────────────────────────────────────────────────

/**
 * Props: text (raw reply), mode 'full' | 'media', streaming, interactive
 * (quick replies clickable — the latest reply only), onReply(text), exclude.
 */
export const ChatRich = memo(function ChatRich({ text, mode = 'full', streaming = false, interactive = true, onReply, exclude = '' }) {
  const blocks = useMemo(() => richBlocks(text, { mode, streaming, exclude }), [text, mode, streaming, exclude]);
  const visible = useConfirmed(blocks);
  if (!blocks.length) return null;
  const out = [];
  blocks.forEach((b, i) => {
    if (b.type === 'images') {
      const items = b.items.filter(visible);
      if (items.length) out.push(<ImageGallery key={`i${i}`} items={items} />);
    } else if (b.type === 'video' || b.type === 'audio') {
      if (visible(b.item)) out.push(<VideoBlock key={`v${i}`} m={b.item} audio={b.type === 'audio'} />);
    } else if (b.type === 'pdf' || b.type === 'html') {
      if (visible(b.item)) out.push(<DocBlock key={`d${i}`} m={b.item} />);
    } else if (b.type === 'files') {
      const items = b.items.filter(visible);
      if (items.length) out.push(<View key={`f${i}`} style={styles.wrapRow}>{items.map((m) => <FileChip key={m.url} m={m} />)}</View>);
    } else if (b.type === 'links') {
      out.push(<View key={`l${i}`} style={styles.links}>{b.urls.map((u) => <LinkCard key={u} url={u} />)}</View>);
    } else if (b.type === 'sources') {
      out.push(<Sources key={`s${i}`} items={b.items} />);
    } else if (b.type === 'choices') {
      out.push(<QuickReplies key={`c${i}`} text={text} spec={b.spec} interactive={interactive} onReply={onReply} />);
    }
  });
  if (!out.length) return null;
  return <View style={styles.rc} testID="chat-rich">{out}</View>;
});

const styles = themedStyles(() => ({
  flex: { flex: 1, minWidth: 0 },
  center: { alignItems: 'center', justifyContent: 'center' },
  rc: { gap: 10, marginBottom: 10 },
  gallery: { gap: 6 },
  galleryGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  imgOne: { width: '100%', maxWidth: 520, aspectRatio: 4 / 3, borderRadius: 12, overflow: 'hidden', borderWidth: 1 },
  imgTile: { width: '48.5%', aspectRatio: 1, borderRadius: 10, overflow: 'hidden', borderWidth: 1 },
  lb: { flex: 1, backgroundColor: '#000' },
  lbBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, height: 56 },
  lbBtn: { width: MIN_TAP, height: MIN_TAP, alignItems: 'center', justifyContent: 'center' },
  lbTitle: { flex: 1, color: '#fff', fontSize: 14, fontWeight: '600', textAlign: 'center' },
  lbBody: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  lbNav: { position: 'absolute', top: '45%', width: MIN_TAP, height: MIN_TAP, borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  lbErr: { color: '#f87171', textAlign: 'center', fontSize: 12 },
  lbPath: { color: 'rgba(255,255,255,0.55)', fontSize: 12, textAlign: 'center', paddingHorizontal: 16 },
  media: { borderWidth: 1, overflow: 'hidden' },
  mediaHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, paddingRight: 2, minHeight: MIN_TAP },
  mediaName: { flex: 1, fontSize: 12.5 },
  mediaAct: { width: MIN_TAP, height: MIN_TAP, alignItems: 'center', justifyContent: 'center' },
  videoBox: { width: '100%', aspectRatio: 16 / 9, backgroundColor: '#000' },
  audioBox: { width: '100%', height: 64, backgroundColor: '#000' },
  pdfBox: { width: '100%', height: 360, backgroundColor: '#111' },
  docRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, minHeight: 56 },
  docIcon: { width: 34, height: 34, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, minHeight: MIN_TAP },
  links: { gap: 8 },
  link: { borderWidth: 1, overflow: 'hidden', flexDirection: 'row' },
  linkImg: { width: 92, minHeight: 92, backgroundColor: '#111' },
  linkBody: { flex: 1, minWidth: 0, padding: 10, gap: 3, minHeight: 64 },
  linkSite: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  favicon: { width: 13, height: 13, borderRadius: 3 },
  skel: { height: 10, width: '70%', borderRadius: 5 },
  sources: { gap: 6 },
  kicker: { fontSize: 10, letterSpacing: 1.2, fontWeight: '700' },
  source: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 999, paddingLeft: 4, paddingRight: 12, minHeight: 36 },
  sourceN: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  qrs: { borderWidth: 1, padding: 12 },
  qr: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, minHeight: MIN_TAP },
  qrGo: { borderWidth: 1 },
  qrRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  qrInput: { flex: 1, minHeight: MIN_TAP, borderWidth: 1, borderRadius: 11, paddingHorizontal: 12, fontSize: 14 },
  qrSend: { width: MIN_TAP, height: MIN_TAP, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  qrHint: { fontSize: 12, marginTop: 8 },
}));
