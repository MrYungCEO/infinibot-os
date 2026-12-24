/**
 * PluginPanelBody — native renderer for chat panel kinds contributed by
 * manifest-v2 plugins ("<pluginId>.<kind>"), the phone twin of the web's
 * ui/src/ui/chat-panels/plugin-panel.ts. A plugin ships no UI: its resolver
 * returns data in generic blocks and this draws them:
 *
 *   alert · progress · tiles · media · fields · grid (list layout, thumbs,
 *   badges, per-item actions, tap → detail) · actions · notes
 *
 * Buttons may open a link (http(s) or in-app "/path") or call one of the
 * PLUGIN'S OWN RPCs (method must start with "<pluginId>."), optionally after a
 * confirm; the gateway still enforces scopes. Used by the CMO chat cards and
 * Content Studio › Growth on the phone.
 */
import React, { memo, useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Image, Linking, Platform, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { useChatTokens } from '../chat-tokens';
import { useAuthedSource } from './rich-http';
import { actionMethodAllowed, arr, isPluginKind, s, safeHref } from './plugin-panel-model';
import { COLORS } from '../../constants/theme';
import { themedStyles } from '../../theme/themed-styles';

export { actionMethodAllowed, isPluginKind, safeHref };

function toneColor(t, tone) {
  if (tone === 'ok') return t.success || '#4ade80';
  if (tone === 'danger') return t.danger;
  if (tone === 'warn') return t.warning || '#f59e0b';
  if (tone === 'gold') return t.accent;
  return t.muted;
}

const Thumb = memo(function Thumb({ url, style }) {
  const { source } = useAuthedSource(url);
  if (!source) return <View style={[style, { backgroundColor: COLORS.glassThin }]} />;
  return <Image source={source} style={style} resizeMode="cover" />;
});

function Badge({ label, tone, t }) {
  const c = toneColor(t, tone);
  return (
    <View style={[styles.badge, { borderColor: c }]}>
      <Text style={[styles.badgeText, { color: c }]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

function ActionButton({ action, kind, busy, onRun, t }) {
  const primary = action.tone === 'primary';
  return (
    <Pressable
      disabled={action.disabled || busy}
      onPress={() => onRun(action)}
      accessibilityRole="button"
      accessibilityLabel={action.label}
      style={({ pressed }) => [
        styles.btn,
        {
          borderColor: primary ? t.accent : t.borderStrong,
          backgroundColor: primary ? t.accent : pressed ? t.surfaceStrong : 'transparent',
          opacity: action.disabled ? 0.5 : 1,
        },
      ]}
    >
      {busy ? <ActivityIndicator size="small" color={primary ? '#0b0a08' : t.accent} /> : null}
      <Text style={{ color: primary ? '#0b0a08' : t.text, fontSize: 12.5, fontFamily: t.font.semiBold }} numberOfLines={1}>{action.label}</Text>
    </Pressable>
  );
}

export function PluginPanelBody({ kind, data, sendReq, onChanged, onOpenLink, testID }) {
  const t = useChatTokens();
  const d = data && typeof data === 'object' ? data : {};
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState(null);

  const run = useCallback(
    async (action) => {
      const href = safeHref(action.href);
      if (href) {
        if (href.startsWith('/')) onOpenLink?.({ path: href, label: action.label });
        else Linking.openURL(href).catch(() => {});
        return;
      }
      const rpc = action.rpc;
      if (!rpc || !actionMethodAllowed(kind, rpc.method) || typeof sendReq !== 'function') return;
      const go = async () => {
        setBusy(action.id);
        setNote(null);
        try {
          await sendReq(rpc.method, rpc.params || {});
          setNote(action.done || 'Done.');
          onChanged?.();
        } catch (err) {
          setNote(String(err?.message || err));
        } finally {
          setBusy(null);
        }
      };
      if (action.confirm) {
        if (Platform.OS === 'web') {
          if (typeof window !== 'undefined' && window.confirm(action.confirm)) go();
        } else {
          Alert.alert(action.label, action.confirm, [{ text: 'Cancel', style: 'cancel' }, { text: 'OK', onPress: go }]);
        }
        return;
      }
      go();
    },
    [kind, sendReq, onChanged, onOpenLink],
  );

  const alert = d.alert && typeof d.alert === 'object' ? d.alert : null;
  const tiles = arr(d.tiles);
  const fields = arr(d.fields);
  const media = arr(d.media).filter((m) => safeHref(m.url) || /^data:image\//.test(s(m.url)));
  const grid = d.grid && typeof d.grid === 'object' ? d.grid : null;
  const items = grid ? arr(grid.items) : [];
  const actions = arr(d.actions);
  const notes = Array.isArray(d.notes) ? d.notes.filter((n) => typeof n === 'string') : [];

  return (
    <View style={styles.body} testID={testID}>
      {d.progress ? (
        <View style={styles.row}>
          <ActivityIndicator size="small" color={t.accent} />
          <Text style={{ color: t.muted, fontSize: 12.5 }}>{s(d.progress.label) || 'Working…'}</Text>
        </View>
      ) : null}
      {alert ? (
        <View style={[styles.alert, { borderColor: toneColor(t, alert.tone) }]}>
          {alert.title ? <Text style={{ color: toneColor(t, alert.tone), fontFamily: t.font.semiBold, fontSize: 13 }}>{s(alert.title)}</Text> : null}
          <Text style={{ color: t.text, fontSize: 12.5, lineHeight: 18 }}>{s(alert.message)}</Text>
        </View>
      ) : null}
      {tiles.length ? (
        <View style={styles.tiles}>
          {tiles.map((x, i) => (
            <View key={i} style={[styles.tile, { borderColor: t.border, backgroundColor: t.surfaceStrong }]}>
              <Text style={{ color: t.muted, fontSize: 12 }} numberOfLines={1}>{s(x.label)}</Text>
              <Text style={{ color: x.tone ? toneColor(t, x.tone) : t.textStrong, fontSize: 16, fontFamily: t.font.bold }} numberOfLines={1}>{s(x.value)}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {media.slice(0, 2).map((m, i) => (
        <Thumb key={i} url={m.url} style={styles.media} />
      ))}
      {fields.map((f, i) => (
        <View key={i} style={styles.field}>
          <Text style={{ color: t.muted, fontSize: 12 }}>{s(f.label)}</Text>
          <Text style={{ color: t.text, fontSize: f.mono ? 11.5 : 13, lineHeight: 18, fontFamily: f.mono ? (Platform.OS === 'ios' ? 'Menlo' : 'monospace') : undefined }} numberOfLines={f.clamp ? 6 : undefined}>{s(f.value)}</Text>
        </View>
      ))}
      {items.map((it) => {
        const isOpen = open === it.id;
        const thumb = it.media && (safeHref(it.media.url) || '') ? it.media.url : null;
        return (
          <View key={s(it.id)} style={[styles.item, { borderColor: isOpen ? t.accent : t.border }]} testID={`panel-item-${s(it.id)}`}>
            <Pressable onPress={() => setOpen(isOpen ? null : it.id)} style={styles.itemRow} accessibilityRole="button">
              {thumb ? <Thumb url={thumb} style={styles.thumb} /> : null}
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text style={{ color: t.textStrong, fontSize: 13.5, fontFamily: t.font.semiBold, lineHeight: 18 }} numberOfLines={3}>{s(it.title)}</Text>
                {it.subtitle ? <Text style={{ color: t.muted, fontSize: 12, lineHeight: 16 }} numberOfLines={isOpen ? undefined : 2}>{s(it.subtitle)}</Text> : null}
                {arr(it.badges).length ? (
                  <View style={styles.badges}>{arr(it.badges).map((b, i) => <Badge key={i} label={s(b.label)} tone={b.tone} t={t} />)}</View>
                ) : null}
              </View>
              {it.detail ? <Ionicons name={isOpen ? 'chevron-up' : 'chevron-down'} size={16} color={t.muted} /> : null}
            </Pressable>
            {isOpen && it.detail ? (
              <View style={styles.detail}>
                {arr(it.detail.media).slice(0, 1).map((m, i) => <Thumb key={i} url={m.url} style={styles.sheet} />)}
                {arr(it.detail.fields).map((f, i) => (
                  <View key={i} style={styles.field}>
                    <Text style={{ color: t.accent, fontSize: 12, letterSpacing: 0.6 }}>{s(f.label)}</Text>
                    <Text style={{ color: t.text, fontSize: 12.5, lineHeight: 18 }}>{s(f.value)}</Text>
                  </View>
                ))}
              </View>
            ) : null}
            {arr(it.actions).length ? (
              <View style={styles.actions}>
                {arr(it.actions).map((a) => <ActionButton key={s(a.id)} action={a} kind={kind} busy={busy === a.id} onRun={run} t={t} />)}
              </View>
            ) : null}
          </View>
        );
      })}
      {grid && !items.length && grid.empty ? <Text style={{ color: t.muted, fontSize: 12.5 }}>{s(grid.empty)}</Text> : null}
      {actions.length ? (
        <View style={styles.actions}>{actions.map((a) => <ActionButton key={s(a.id)} action={a} kind={kind} busy={busy === a.id} onRun={run} t={t} />)}</View>
      ) : null}
      {note ? <Text style={{ color: t.accent, fontSize: 12.5 }}>{note}</Text> : null}
      {notes.map((n, i) => (
        <Text key={i} style={{ color: t.muted, fontSize: 12, lineHeight: 16 }}>• {n}</Text>
      ))}
    </View>
  );
}

const styles = themedStyles(() => ({
  body: { gap: 8, paddingTop: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  alert: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 3 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tile: { minWidth: 92, flexGrow: 1, flexBasis: '30%', borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, gap: 2 },
  media: { width: '100%', aspectRatio: 3, borderRadius: 10 },
  field: { gap: 2 },
  item: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  itemRow: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10 },
  thumb: { width: 46, height: 82, borderRadius: 8 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  badge: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 1 },
  badgeText: { fontSize: 12 },
  detail: { paddingHorizontal: 10, paddingBottom: 8, gap: 8 },
  sheet: { width: '100%', aspectRatio: 1.7, borderRadius: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 10, paddingBottom: 10, paddingTop: 2 },
  btn: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, minHeight: 34 },
}));

export default PluginPanelBody;
