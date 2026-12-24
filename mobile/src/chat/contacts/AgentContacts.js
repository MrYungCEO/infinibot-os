/**
 * Agent contacts on the phone — the web sidebar's "Agents" section
 * (ui/src/ui/chat/agent-contacts.ts) for the chats drawer.
 *
 *   AgentContactsSection  header "Agents" + "+"; empty until you pin someone;
 *                         rows: avatar, name, live dot, last message, unread.
 *                         Tap = that agent's one stable chat (agent:<id>:contact);
 *                         long-press / ⋯ = Unpin.
 *   AgentPinModal         searchable, grouped catalog with checkboxes; Save
 *                         applies the diff (agentContacts.pin / .unpin).
 */
import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Pressable, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import { Modal } from '../../lib/layout/use-layout';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useChatTokens } from '../chat-tokens';
import { navStatusFor, useNavStatusVersion } from '../nav-status';
import { NavStatusAvatar, NavStatusLine, navStatusA11y } from '../NavStatusAvatar';
import { relTime } from '../session-sync';
import { tap } from '../../utils/haptics';
import { applySelection, contactTitle, groupCatalog, unpinContact, useAgentContacts } from './agent-contacts-store';
import { themedStyles } from '../../theme/themed-styles';
import { ModalGlass } from '../../ui-kit/Glass';

const MIN_TAP = 44;

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

export const ContactAvatar = memo(function ContactAvatar({ name, emoji, url, size = 34, working = false }) {
  const t = useChatTokens();
  return (
    <View style={{ width: size, height: size }}>
      <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2, borderColor: t.borderStrong, backgroundColor: t.accentSoft }]}>
        {url ? (
          <Image source={{ uri: url }} style={{ width: size, height: size }} />
        ) : emoji ? (
          <Text style={{ fontSize: size * 0.5 }}>{emoji}</Text>
        ) : (
          <Text style={{ color: t.accent, fontFamily: t.font.bold, fontSize: size * 0.38 }}>{initials(name)}</Text>
        )}
      </View>
      {working ? <View style={[styles.liveDot, { backgroundColor: t.ok, borderColor: t.side }]} accessibilityLabel="working" /> : null}
    </View>
  );
});

function preview(c) {
  if (!c.available) return 'Agent removed from config';
  if (c.working) return 'Working…';
  if (c.lastMessagePreview) return `${c.lastMessageRole === 'user' ? 'You: ' : ''}${c.lastMessagePreview}`;
  return 'Say hello';
}

// `navVersion` re-renders the memoised row when its live status changes.
// eslint-disable-next-line no-unused-vars
const ContactRow = memo(function ContactRow({ c, catalogEntry, active, onOpen, onMenu, navVersion }) {
  const t = useChatTokens();
  const title = contactTitle(c);
  const status = c.available === false ? null : navStatusFor(c.sessionKey, { running: c.working, unread: c.unread });
  const a11y = status ? navStatusA11y(status) : '';
  return (
    <Pressable
      onPress={() => onOpen(c)}
      onLongPress={() => onMenu(c)}
      delayLongPress={350}
      style={({ pressed }) => [styles.row, { backgroundColor: active ? t.accentSoft : pressed ? t.rowHover : 'transparent', borderColor: active ? t.activeRowBorder : 'transparent' }]}
      accessibilityRole="button"
      accessibilityLabel={`${title}${a11y ? `, ${a11y}` : ''}`}
      accessibilityState={{ selected: active }}
      testID="agent-contact-row"
    >
      {status ? (
        <NavStatusAvatar status={status} size={34} showUnread={false}>
          <ContactAvatar name={title} emoji={catalogEntry?.emoji} url={catalogEntry?.avatarUrl} />
        </NavStatusAvatar>
      ) : (
        <ContactAvatar name={title} emoji={catalogEntry?.emoji} url={catalogEntry?.avatarUrl} working={c.working} />
      )}
      <View style={styles.flex}>
        <View style={styles.rowTop}>
          <Text style={{ flex: 1, color: c.unread ? t.textStrong : t.text, fontFamily: c.unread ? t.font.bold : t.font.semiBold, fontSize: 14 }} numberOfLines={1}>{title}</Text>
          {c.updatedAt ? <Text style={{ color: t.muted, fontSize: 12 }}>{relTime(c.updatedAt)}</Text> : null}
        </View>
        {status && status.kind !== 'idle' ? (
          <NavStatusLine status={status} />
        ) : (
          <Text style={{ color: c.unread ? t.text : t.muted, fontSize: 12 }} numberOfLines={1}>{preview({ ...c, working: false })}</Text>
        )}
      </View>
      {c.unread ? (
        <View style={[styles.badge, { backgroundColor: t.accent }]} testID="contact-unread">
          <Text style={{ color: t.accentForeground, fontSize: 12, fontFamily: t.font.bold }}>{c.unread > 99 ? '99+' : c.unread}</Text>
        </View>
      ) : null}
      <Pressable onPress={() => onMenu(c)} hitSlop={6} style={styles.more} accessibilityRole="button" accessibilityLabel={`More for ${title}`}>
        <Ionicons name="ellipsis-horizontal" size={16} color={t.muted} />
      </Pressable>
    </Pressable>
  );
});

function RowMenu({ c, onClose }) {
  const t = useChatTokens();
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState(false);
  if (!c) return null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close menu" />
      <View style={[styles.menu, { borderColor: 'transparent', paddingBottom: insets.bottom + 12 }]}>
        <ModalGlass sheet radius={22} />
        <Text style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 15, marginBottom: 8 }} numberOfLines={1}>{contactTitle(c)}</Text>
        <Pressable
          onPress={async () => { tap(); setBusy(true); try { await unpinContact(c.agentId); } catch { /* refresh restores */ } setBusy(false); onClose(); }}
          style={({ pressed }) => [styles.menuItem, { backgroundColor: pressed ? t.rowHover : 'transparent' }]}
          accessibilityRole="button"
          testID="agent-contact-unpin"
        >
          {busy ? <ActivityIndicator size="small" color={t.accent} /> : <Ionicons name="remove-circle-outline" size={18} color={t.danger} />}
          <View style={styles.flex}>
            <Text style={{ color: t.text, fontSize: 14, fontFamily: t.font.medium }}>Unpin from Agents</Text>
            <Text style={{ color: t.muted, fontSize: 12 }}>The chat is kept — pin again to pick it up.</Text>
          </View>
        </Pressable>
        <Pressable onPress={onClose} style={[styles.menuItem, { justifyContent: 'center' }]} accessibilityRole="button">
          <Text style={{ color: t.muted, fontSize: 14 }}>Cancel</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

/** The drawer section. `onOpen(sessionKey)` opens the chat; `activeKey` highlights it. */
export function AgentContactsSection({ activeKey, onOpen, connected = true }) {
  const t = useChatTokens();
  const st = useAgentContacts();
  const navVersion = useNavStatusVersion();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [menu, setMenu] = useState(null);
  const byId = useMemo(() => new Map(st.catalog.map((a) => [a.id, a])), [st.catalog]);
  const open = useCallback((c) => { tap(); onOpen?.(c.sessionKey, c); }, [onOpen]);
  if (!st.supported) return null;
  return (
    <View style={styles.section} testID="agent-contacts">
      <View style={styles.secHead}>
        <Text style={[styles.secTitle, { color: t.mutedStrong, fontFamily: t.font.semiBold }]}>Agents</Text>
        <View style={styles.flex} />
        <Pressable
          onPress={() => { tap(); setPickerOpen(true); }}
          disabled={!connected}
          style={({ pressed }) => [styles.addBtn, { borderColor: t.borderStrong, backgroundColor: pressed ? t.accentSoft : 'transparent', opacity: connected ? 1 : 0.5 }]}
          accessibilityRole="button"
          accessibilityLabel="Pin agents"
          testID="agent-contacts-add"
        >
          <Ionicons name="add" size={18} color={t.accent} />
        </Pressable>
      </View>
      {!st.loaded ? (
        <ActivityIndicator size="small" color={t.accent} style={{ marginVertical: 8 }} />
      ) : st.contacts.length === 0 ? (
        <Pressable onPress={() => { tap(); setPickerOpen(true); }} disabled={!connected} style={[styles.empty, { borderColor: t.borderNeutral }]} accessibilityRole="button" testID="agent-contacts-empty">
          <Ionicons name="people-outline" size={16} color={t.accent} />
          <Text style={{ color: t.muted, fontSize: 12.5, flex: 1 }}>Pin the agents you talk to — each keeps one chat, on every device.</Text>
        </Pressable>
      ) : (
        st.contacts.map((c) => (
          <ContactRow key={c.agentId} c={c} catalogEntry={byId.get(c.agentId)} active={c.sessionKey === activeKey} onOpen={open} onMenu={setMenu} navVersion={navVersion} />
        ))
      )}
      {st.error ? <Text style={{ color: t.danger, fontSize: 12, paddingHorizontal: 8 }}>{st.error}</Text> : null}
      <AgentPinModal visible={pickerOpen} onClose={() => setPickerOpen(false)} />
      <RowMenu c={menu} onClose={() => setMenu(null)} />
    </View>
  );
}

export function AgentPinModal({ visible, onClose }) {
  const t = useChatTokens();
  const insets = useSafeAreaInsets();
  const st = useAgentContacts();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!visible) return;
    setQuery('');
    setError(null);
    setSelected(new Set(st.contacts.map((c) => c.agentId)));
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const sections = useMemo(() => groupCatalog(st.catalog, query).map((g) => ({ title: g.label, key: g.id, data: g.agents })), [st.catalog, query]);
  const pinnedCount = st.contacts.length;
  const changed = useMemo(() => {
    const cur = new Set(st.contacts.map((c) => c.agentId));
    if (cur.size !== selected.size) return true;
    for (const id of selected) if (!cur.has(id)) return true;
    return false;
  }, [st.contacts, selected]);
  const toggle = (id) => {
    tap();
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await applySelection(selected);
      onClose();
    } catch (e) {
      setError(String(e?.message || e).replace(/^Error:\s*/, ''));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close" />
      <View style={[styles.sheet, { borderColor: 'transparent', paddingBottom: insets.bottom + 10, maxHeight: '88%' }]} testID="agent-pin-modal">
        <ModalGlass sheet radius={22} />
        <View style={[styles.grab, { backgroundColor: t.borderNeutral }]} />
        <View style={styles.sheetHead}>
          <View style={styles.flex}>
            <Text style={{ color: t.textStrong, fontFamily: t.font.bold, fontSize: 17 }}>Pin agents</Text>
            <Text style={{ color: t.muted, fontSize: 12 }}>{selected.size} selected{pinnedCount ? ` · ${pinnedCount} pinned now` : ''}</Text>
          </View>
          <Pressable onPress={onClose} style={styles.iconBtn} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close" size={20} color={t.muted} />
          </Pressable>
        </View>
        <View style={[styles.search, { borderColor: t.borderNeutral, backgroundColor: t.surface }]}>
          <Ionicons name="search" size={15} color={t.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search agents"
            placeholderTextColor={t.mutedStrong}
            autoCorrect={false}
            autoCapitalize="none"
            style={[styles.searchInput, { color: t.text, fontFamily: t.font.regular }]}
            accessibilityLabel="Search agents"
            testID="agent-pin-search"
          />
          {query ? (
            <Pressable onPress={() => setQuery('')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear search">
              <Ionicons name="close-circle" size={16} color={t.muted} />
            </Pressable>
          ) : null}
        </View>
        <SectionList
          sections={sections}
          keyExtractor={(a) => a.id}
          stickySectionHeadersEnabled={false}
          keyboardShouldPersistTaps="handled"
          style={styles.list}
          renderSectionHeader={({ section }) => (
            <Text style={[styles.groupTitle, { color: t.accent, fontFamily: t.font.semiBold }]}>{section.title.toUpperCase()}</Text>
          )}
          renderItem={({ item: a }) => {
            const on = selected.has(a.id);
            return (
              <Pressable
                onPress={() => toggle(a.id)}
                style={({ pressed }) => [styles.pick, { borderColor: on ? t.borderStrong : 'transparent', backgroundColor: on ? t.accentSoft : pressed ? t.rowHover : 'transparent' }]}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                accessibilityLabel={a.name}
                testID={`agent-pin-${a.id}`}
              >
                <ContactAvatar name={a.name} emoji={a.emoji} url={a.avatarUrl} size={32} />
                <View style={styles.flex}>
                  <Text style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 14 }} numberOfLines={1}>{a.name}</Text>
                  {a.description ? <Text style={{ color: t.muted, fontSize: 12 }} numberOfLines={1}>{a.description}</Text> : null}
                </View>
                <Ionicons name={on ? 'checkbox' : 'square-outline'} size={20} color={on ? t.accent : t.muted} />
              </Pressable>
            );
          }}
          ListEmptyComponent={
            <Text style={{ color: t.muted, fontSize: 13, textAlign: 'center', paddingVertical: 24 }}>
              {st.catalog.length ? `No agents match “${query}”.` : 'No agents found on this gateway.'}
            </Text>
          }
        />
        {error ? <Text style={{ color: t.danger, fontSize: 12, marginTop: 6 }}>{error}</Text> : null}
        <Pressable
          onPress={save}
          disabled={saving || !changed}
          style={[styles.save, { backgroundColor: t.accent, opacity: saving || !changed ? 0.5 : 1 }]}
          accessibilityRole="button"
          testID="agent-pin-save"
        >
          {saving ? <ActivityIndicator color={t.accentForeground} /> : <Text style={{ color: t.accentForeground, fontFamily: t.font.bold, fontSize: 15 }}>Save</Text>}
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = themedStyles(() => ({
  flex: { flex: 1, minWidth: 0 },
  section: { paddingHorizontal: 8, paddingBottom: 6 },
  secHead: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, minHeight: MIN_TAP },
  secTitle: { fontSize: 12, letterSpacing: 0.8, textTransform: 'uppercase' },
  addBtn: { width: 36, height: 36, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  empty: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderStyle: 'dashed', borderRadius: 12, paddingHorizontal: 12, minHeight: 52, marginHorizontal: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 8, borderRadius: 12, borderWidth: 1, minHeight: 56 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  avatar: { borderWidth: 1, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  liveDot: { position: 'absolute', right: -1, bottom: -1, width: 11, height: 11, borderRadius: 6, borderWidth: 2 },
  badge: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  more: { width: 36, height: MIN_TAP, alignItems: 'center', justifyContent: 'center' },
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.55)' },
  menu: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopLeftRadius: 20, borderTopRightRadius: 20, borderWidth: 1, padding: 16 },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, borderRadius: 12, paddingHorizontal: 8 },
  sheet: { position: 'absolute', bottom: 0, alignSelf: 'center', width: '100%', maxWidth: 640, borderTopLeftRadius: 22, borderTopRightRadius: 22, borderWidth: 1, paddingHorizontal: 14, paddingTop: 8 },
  grab: { alignSelf: 'center', width: 38, height: 4, borderRadius: 2, marginBottom: 8 },
  sheetHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  iconBtn: { width: MIN_TAP, height: MIN_TAP, alignItems: 'center', justifyContent: 'center' },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, minHeight: MIN_TAP },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 8 },
  list: { marginTop: 6, flexGrow: 0 },
  groupTitle: { fontSize: 12, letterSpacing: 1.2, marginTop: 12, marginBottom: 4, paddingHorizontal: 6 },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 12, paddingHorizontal: 8, minHeight: 54 },
  save: { marginTop: 10, minHeight: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
}));
