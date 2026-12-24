/**
 * SecureFilesScreen — native Secure Files (web parity:
 * ui/src/ui/views/files-secure.ts + components/secure-organize.ts).
 *
 * Two locks, both required:
 *   1. LOCAL — SecureGate: biometrics / device passcode (web: the gateway
 *      password or an app PIN) on EVERY entry, auto-lock on background,
 *      2 min idle, 15 min max, or leaving the screen.
 *   2. GATEWAY — Secure Mode (secure.status / secure.set): the vault key on
 *      the InfiniBot machine. Every files.secure.* call fails closed with
 *      SECURE_MODE_LOCKED while it is off; this screen never bypasses it.
 *
 * Once both are open: collections (create / rename / delete, nested), tags,
 * search (names + the encrypted content index), upload (camera / library /
 * documents, into the open collection), preview (in memory only), share
 * (a temp file wiped right after — src/secure/secure-temp.js), rename,
 * organize (collection, tags, notes), bulk move / tag / delete, delete.
 *
 * Locking drops every entry, hit and preview from memory. Nothing about the
 * files is logged.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Platform, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { AppHeader, BottomSheet, Button, Card, Chip, EmptyState, ListRow, SkeletonRow, SPACE, RADIUS, useUIKit } from '../../ui-kit';
import { withAlpha } from '../../theme/color-utils';
import { ConfirmModal, PromptModal } from '../documents/DocumentsSheets';
import { useSecureLane, useSecureMode } from '../../secure/useSecureMode';
import { SECURE_LOCKED_CODE } from '../../secure/secure-logic';
import { LOCK_REASONS } from '../../secure/secure-lock';
import { PrivacyShield, SecureLockScreen, useSecureGate } from '../../secure/SecureGate';
import { withSecureTempFile } from '../../secure/secure-temp';
import {
  SECURE_UPLOAD_MAX_BYTES,
  base64ToBytes,
  collectionRows,
  errorText,
  mimeOf,
  parseTags,
  pruneSelected,
  secureRow,
  secureVisible,
  toggleSelected,
} from './files-model';
import { fsMod, secureApi, sharingMod, webDownload } from './files-api';
import {
  ActionsSheet,
  FileRow,
  FilterStrip,
  FlashBar,
  HeaderActions,
  SelectionBar,
  SortSheet,
  UploadProgressCard,
  UploadSheet,
  discardPickedCopy,
  pickAssets,
  runUploads,
  useFlash,
} from './FilesSheets';
import { FileViewer } from './FileViewer';
import { themedStyles } from '../../theme/themed-styles';

const isWeb = Platform.OS === 'web';
const fmtClock = (ms) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

const isLocked = (err) => err?.code === SECURE_LOCKED_CODE || /Secure Mode is locked|SECURE_MODE_LOCKED/i.test(String(err?.message || err || ''));

// ── Organize sheet ─────────────────────────────────────────────────────

function OrganizeSheet({ row, collections, onClose, onSave }) {
  const { colors, type } = useUIKit();
  const [name, setName] = useState('');
  const [col, setCol] = useState(null);
  const [tags, setTags] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!row) return;
    setName(row.name || '');
    setCol(row.collectionId || null);
    setTags((row.tags || []).join(', '));
    setNotes(row.notes || '');
  }, [row]);
  const input = [type.body, st.input, { color: colors.text, borderColor: withAlpha(colors.primary, 0.3) }];
  return (
    <BottomSheet
      visible={!!row}
      onClose={onClose}
      title="Organize"
      subtitle={row?.fileName}
      footer={
        <View style={st.footerRow}>
          <Button title="Cancel" variant="ghost" onPress={onClose} />
          <Button
            title="Save"
            variant="primary"
            loading={busy}
            onPress={async () => {
              setBusy(true);
              await onSave(row, { name: name.trim() || null, collectionId: col, tags: parseTags(tags), notes: notes.trim() || null });
              setBusy(false);
            }}
            testID="secure-organize-save"
          />
        </View>
      }
    >
      <Text style={[type.label, st.lbl, { color: colors.textMuted }]}>Display name</Text>
      <TextInput value={name} onChangeText={setName} placeholder={row?.fileName} placeholderTextColor={colors.textMuted} style={input} accessibilityLabel="Display name" />
      <Text style={[type.label, st.lbl, { color: colors.textMuted }]}>Collection</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.chips}>
        <Chip label="Unfiled" selected={!col} onPress={() => setCol(null)} size="sm" accessibilityLabel="Unfiled" />
        {collectionRows(collections).map((c) => (
          <Chip key={c.id} label={`${'· '.repeat(c.depth)}${c.name}`} selected={col === c.id} onPress={() => setCol(c.id)} size="sm" accessibilityLabel={`Collection ${c.name}`} />
        ))}
      </ScrollView>
      <Text style={[type.label, st.lbl, { color: colors.textMuted }]}>Tags</Text>
      <TextInput value={tags} onChangeText={setTags} placeholder="tax, 2025, passport" placeholderTextColor={colors.textMuted} autoCapitalize="none" style={input} accessibilityLabel="Tags, comma separated" />
      <Text style={[type.label, st.lbl, { color: colors.textMuted }]}>Notes</Text>
      <TextInput value={notes} onChangeText={setNotes} placeholder="Only stored in your vault" placeholderTextColor={colors.textMuted} multiline style={[input, { minHeight: 80, textAlignVertical: 'top', paddingTop: SPACE.sm }]} accessibilityLabel="Notes" />
    </BottomSheet>
  );
}

// ── Collections sheet ──────────────────────────────────────────────────

function CollectionsSheet({ visible, collections, rootCount, total, scope, onPick, onCreate, onRename, onDelete, onClose, pickOnly = false, title }) {
  const { colors } = useUIKit();
  const rows = collectionRows(collections);
  return (
    <BottomSheet visible={visible} onClose={onClose} title={title || 'Collections'} subtitle={pickOnly ? 'Pick a destination' : `${total} file${total === 1 ? '' : 's'} in the vault`}
      footer={onCreate ? <View style={st.footerRow}><Button title="New collection" icon="add" variant="secondary" onPress={() => onCreate(null)} testID="secure-new-collection" /></View> : null}
    >
      {!pickOnly ? <ListRow icon="albums-outline" title="All files" value={String(total)} selected={scope === 'all'} chevron={false} onPress={() => onPick('all')} accessibilityLabel="All files" /> : null}
      <ListRow icon="file-tray-outline" title="Unfiled" value={pickOnly ? undefined : String(rootCount)} selected={scope === 'root'} chevron={false} onPress={() => onPick(pickOnly ? null : 'root')} accessibilityLabel="Unfiled" />
      {rows.map((c) => (
        <ListRow
          key={c.id}
          icon={c.depth ? 'return-down-forward-outline' : 'folder'}
          iconTone="primary"
          title={c.name}
          subtitle={c.depth ? c.path : undefined}
          value={pickOnly ? undefined : String(c.count ?? 0)}
          selected={scope === c.id}
          chevron={false}
          onPress={() => onPick(c.id)}
          onLongPress={pickOnly ? undefined : () => onRename(c)}
          style={{ paddingLeft: c.depth * SPACE.md }}
          trailing={pickOnly ? null : (
            <View style={{ flexDirection: 'row' }}>
              <Pressable onPress={() => onCreate(c.id)} hitSlop={8} style={st.iconBtn} accessibilityRole="button" accessibilityLabel={`New collection inside ${c.name}`}><Ionicons name="add" size={18} color={colors.primary} /></Pressable>
              <Pressable onPress={() => onRename(c)} hitSlop={8} style={st.iconBtn} accessibilityRole="button" accessibilityLabel={`Rename ${c.name}`}><Ionicons name="pencil-outline" size={16} color={colors.textSecondary} /></Pressable>
              <Pressable onPress={() => onDelete(c)} hitSlop={8} style={st.iconBtn} accessibilityRole="button" accessibilityLabel={`Delete ${c.name}`}><Ionicons name="trash-outline" size={16} color={colors.error} /></Pressable>
            </View>
          )}
          accessibilityLabel={`Collection ${c.name}`}
        />
      ))}
    </BottomSheet>
  );
}

// ── Unlocked content ───────────────────────────────────────────────────

function SecureFilesBody({ gateway, gate, secure }) {
  const { colors, type } = useUIKit();
  const sendReq = gateway?.sendReq;
  const api = useMemo(() => (sendReq ? secureApi(sendReq) : null), [sendReq]);
  const [rows, setRows] = useState(null);
  const [cols, setCols] = useState({ collections: [], rootCount: 0, total: 0, tags: [] });
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [scope, setScope] = useState('all');
  const [tag, setTag] = useState('');
  const [query, setQuery] = useState('');
  const [hitIds, setHitIds] = useState(null);
  const [sort, setSort] = useState('modified');
  const [dir, setDir] = useState('desc');
  const [selected, setSelected] = useState(new Set());
  const [viewer, setViewer] = useState(null);
  const [actionsFor, setActionsFor] = useState(null);
  const [organize, setOrganize] = useState(null);
  const [colsOpen, setColsOpen] = useState(false);
  const [moveIds, setMoveIds] = useState(null);
  const [sortOpen, setSortOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [batch, setBatch] = useState(null);
  const [prompt, setPrompt] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [msg, flash] = useFlash();
  const seq = useRef(0);
  const selecting = selected.size > 0;

  const onErr = useCallback((e) => {
    if (isLocked(e)) { void secure.refresh(); setError('Secure Mode turned off on your InfiniBot.'); return; }
    setError(errorText(e));
  }, [secure]);

  const load = useCallback(async () => {
    if (!api) return;
    try {
      const [l, c] = await Promise.all([api.list(), api.collections().catch(() => null)]);
      setRows((l?.entries || []).map(secureRow));
      if (c) setCols({ collections: c.collections || [], rootCount: c.rootCount || 0, total: c.total ?? (l?.entries || []).length, tags: c.tags || [] });
      setError(null);
    } catch (e) {
      onErr(e);
      setRows((r) => r || []);
    }
  }, [api, onErr]);

  useEffect(() => { void load(); }, [load]);
  useSecureLane(gateway?.subscribeEvent, ['files'], () => { void load(); });

  // Drop everything from memory when this unmounts (lock / leave).
  useEffect(() => () => { setRows(null); setViewer(null); setHitIds(null); }, []);

  useEffect(() => {
    const q = query.trim();
    const my = ++seq.current;
    if (q.length < 2 || !api) { setHitIds(null); return undefined; }
    const t = setTimeout(async () => {
      try {
        const r = await api.search(q);
        if (my === seq.current) setHitIds(new Set((r?.results || []).map((h) => h.id)));
      } catch { if (my === seq.current) setHitIds(null); }
    }, 300);
    return () => clearTimeout(t);
  }, [query, api]);

  const visible = useMemo(() => {
    const base = secureVisible(rows || [], { scope, tag, query: hitIds ? '' : query, sort, dir, collections: cols.collections });
    if (!hitIds) return base;
    const q = query.trim().toLowerCase();
    // Content hits from the encrypted index, plus name / tag / notes matches.
    return base.filter((r) => hitIds.has(r.id) || `${r.name} ${r.fileName} ${r.tags.join(' ')} ${r.notes}`.toLowerCase().includes(q));
  }, [rows, scope, tag, query, hitIds, sort, dir, cols.collections]);

  useEffect(() => { setSelected((s) => pruneSelected(s, visible, (r) => r.id)); }, [visible]);

  const refresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };
  const run = async (fn, ok) => {
    try { const r = await fn(); if (ok) flash(ok); return r ?? true; } catch (e) { onErr(e); flash(isLocked(e) ? 'Secure Mode is off.' : errorText(e)); return null; }
  };

  // ── share / download (bytes in memory → temp file wiped right after) ──
  const share = async (row) => {
    gate.touch();
    const r = await run(() => api.download(row.id));
    if (!r?.content) return;
    const bytes = base64ToBytes(r.content);
    const name = r.name || row.fileName;
    const mime = r.mime || mimeOf(name);
    try {
      if (isWeb) {
        webDownload(bytes, name, mime);
        flash(`Downloaded ${name}`);
        return;
      }
      const S = sharingMod();
      if (!S || !(await S.isAvailableAsync())) { flash('Sharing isn’t available on this device.'); return; }
      await withSecureTempFile(fsMod(), name, bytes, (uri) => S.shareAsync(uri, { mimeType: mime, dialogTitle: name }));
      flash('Shared — the temporary copy was wiped.');
    } catch (e) {
      flash(errorText(e));
    } finally {
      bytes.fill(0);
    }
  };

  // ── organise ──
  const saveOrganize = async (row, patch) => {
    if (await run(() => api.update(row.id, patch), 'Saved')) { setOrganize(null); void load(); }
  };
  const rename = (row) => setPrompt({
    title: 'Rename',
    initial: row.name,
    confirmLabel: 'Rename',
    onSubmit: async (v) => { setPrompt(null); if (await run(() => api.update(row.id, { name: v.trim() || null }), 'Renamed')) { if (viewer?.id === row.id) setViewer({ ...row, name: v.trim() }); void load(); } },
  });
  const bulk = async (ids, patch, ok) => {
    const r = ids.length === 1 ? await run(() => api.update(ids[0], patch), ok) : await run(() => api.bulkUpdate(ids, patch), ok);
    if (r) { setSelected(new Set()); void load(); }
  };
  const remove = (list) => setConfirm({
    title: list.length === 1 ? `Delete “${list[0].name}”?` : `Delete ${list.length} secure files?`,
    message: 'They are removed from the encrypted vault on your InfiniBot. This can’t be undone.',
    confirmLabel: 'Delete',
    danger: true,
    onConfirm: async () => {
      let ok = 0;
      for (const r of list) { if (await run(() => api.remove(r.id))) ok += 1; }
      flash(`Deleted ${ok} of ${list.length}`);
      setSelected(new Set());
      if (viewer && list.some((r) => r.id === viewer.id)) setViewer(null);
      void load();
    },
  });
  const addTags = (ids) => setPrompt({
    title: `Tag ${ids.length} file${ids.length === 1 ? '' : 's'}`,
    initial: '',
    placeholder: 'tax, 2025',
    confirmLabel: 'Add tags',
    onSubmit: async (v) => { const t = parseTags(v); if (!t.length) return; setPrompt(null); await bulk(ids, { addTags: t }, 'Tagged'); },
  });

  // ── collections ──
  const createCollection = (parentId) => setPrompt({
    title: parentId ? 'New sub-collection' : 'New collection',
    initial: '',
    placeholder: 'Collection name',
    confirmLabel: 'Create',
    onSubmit: async (v) => {
      setPrompt(null);
      const r = await run(() => api.createCollection(v.trim(), parentId), 'Collection created');
      if (r?.collection?.id) setScope(r.collection.id);
      void load();
    },
  });
  const renameCollection = (c) => setPrompt({
    title: 'Rename collection',
    initial: c.name,
    confirmLabel: 'Rename',
    onSubmit: async (v) => { setPrompt(null); await run(() => api.renameCollection(c.id, v.trim()), 'Renamed'); void load(); },
  });
  const deleteCollection = (c) => setConfirm({
    title: `Delete “${c.name}”?`,
    message: 'Its files stay in the vault and move to the parent collection (or Unfiled).',
    confirmLabel: 'Delete collection',
    danger: true,
    onConfirm: async () => { await run(() => api.deleteCollection(c.id), 'Collection deleted'); if (scope === c.id) setScope('all'); void load(); },
  });

  // ── upload (into the open collection) ──
  const target = scope !== 'all' && scope !== 'root' ? scope : null;
  const targetName = target ? cols.collections.find((c) => c.id === target)?.name : 'Unfiled';
  const upload = async (src) => {
    let assets;
    try { assets = await pickAssets(src); } catch (e) { flash(errorText(e)); return; }
    if (!assets) return;
    gate.touch();
    const final = await runUploads(assets, {
      maxBytes: SECURE_UPLOAD_MAX_BYTES,
      onChange: (b) => { gate.touch(); setBatch(b); },
      send: (name, b64) => api.upload(name, b64, target),
      // The picker's own cache copy is plaintext on this phone — delete it.
      after: (asset) => discardPickedCopy(asset),
    });
    if (final.items.some((i) => i.state === 'done')) void load();
  };

  const scopeLabel = scope === 'all' ? 'All files' : scope === 'root' ? 'Unfiled' : cols.collections.find((c) => c.id === scope)?.path || 'Collection';
  const selectedRows = visible.filter((r) => selected.has(r.id));

  const actionsList = (row) => [
    { key: 'open', icon: 'eye-outline', label: 'Preview', hint: 'Decrypted in memory only', run: () => setViewer(row) },
    { key: 'share', icon: isWeb ? 'download-outline' : 'share-outline', label: isWeb ? 'Download' : 'Share securely', hint: isWeb ? undefined : 'Temporary copy wiped right after', run: () => share(row) },
    { key: 'rename', icon: 'pencil-outline', label: 'Rename', run: () => rename(row) },
    { key: 'organize', icon: 'pricetags-outline', label: 'Organize', hint: 'Collection, tags, notes', run: () => setOrganize(row) },
    { key: 'move', icon: 'folder-open-outline', label: 'Move to collection…', run: () => setMoveIds([row.id]) },
    { key: 'select', icon: 'checkmark-circle-outline', label: 'Select', run: () => setSelected(new Set([row.id])) },
    { key: 'delete', icon: 'trash-outline', label: 'Delete', danger: true, run: () => remove([row]) },
  ];

  const listHeader = (
    <View style={{ paddingHorizontal: SPACE.lg }}>
      <View style={[st.lockBar, { borderColor: withAlpha(colors.success, 0.45), backgroundColor: withAlpha(colors.success, 0.07) }]} testID="secure-unlocked-bar">
        <Ionicons name="lock-open-outline" size={16} color={colors.success} />
        <Text style={[type.smallStrong, { color: colors.text, flex: 1, marginLeft: SPACE.sm }]}>Unlocked</Text>
        <Text style={[type.monoSmall, { color: colors.textMuted }]} testID="secure-lock-countdown">{`locks in ${fmtClock(gate.remaining)}`}</Text>
      </View>
      <View style={[st.search, { borderColor: withAlpha(colors.primary, 0.25), backgroundColor: withAlpha(colors.text, 0.05) }]}>
        <Ionicons name="search-outline" size={16} color={colors.textMuted} />
        <TextInput value={query} onChangeText={setQuery} placeholder="Search names, tags and contents" placeholderTextColor={colors.textMuted} style={[type.body, st.searchInput, { color: colors.text }]} autoCapitalize="none" autoCorrect={false} accessibilityLabel="Search secure files" testID="secure-search" />
        {query ? <Pressable onPress={() => setQuery('')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear search"><Ionicons name="close-circle" size={16} color={colors.textMuted} /></Pressable> : null}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.chips} testID="secure-collections-strip">
        <Chip label="Collections" icon="albums-outline" onPress={() => setColsOpen(true)} size="sm" color={colors.primary} accessibilityLabel="Manage collections" />
        <Chip label={`All ${cols.total || (rows || []).length}`} selected={scope === 'all'} onPress={() => setScope('all')} size="sm" accessibilityLabel="All files" />
        <Chip label={`Unfiled ${cols.rootCount}`} selected={scope === 'root'} onPress={() => setScope('root')} size="sm" accessibilityLabel="Unfiled" />
        {collectionRows(cols.collections).filter((c) => c.depth === 0).map((c) => (
          <Chip key={c.id} label={`${c.name} ${c.count ?? 0}`} icon="folder-outline" selected={scope === c.id} onPress={() => setScope(c.id)} size="sm" accessibilityLabel={`Collection ${c.name}`} />
        ))}
      </ScrollView>
      {cols.tags.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.chips}>
          {cols.tags.slice(0, 30).map((t) => (
            <Chip key={t.tag} label={`#${t.tag}`} selected={tag.toLowerCase() === t.tag.toLowerCase()} onPress={() => setTag((x) => (x.toLowerCase() === t.tag.toLowerCase() ? '' : t.tag))} size="sm" accessibilityLabel={`Tag ${t.tag}`} />
          ))}
        </ScrollView>
      ) : null}
      <FilterStrip filter="" onFilter={() => {}} sort={sort} dir={dir} onSort={() => setSortOpen(true)} filters={[]} />
      <Text style={[type.caption, { color: colors.textMuted, marginBottom: SPACE.xs }]}>{`${scopeLabel} · ${visible.length} file${visible.length === 1 ? '' : 's'}${hitIds ? ' · content search' : ''}`}</Text>
      <UploadProgressCard batch={batch} onDismiss={() => setBatch(null)} />
      {error ? <Text style={[type.small, { color: colors.error, marginBottom: SPACE.xs }]} testID="secure-error">{error}</Text> : null}
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        data={rows === null ? [] : visible}
        keyExtractor={(r) => r.id}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={rows === null ? (
          <View style={{ paddingHorizontal: SPACE.lg }}><SkeletonRow /><SkeletonRow /></View>
        ) : (
          <EmptyState icon="shield-outline" title={query || tag || scope !== 'all' ? 'Nothing here' : 'No secure files yet'} message={query || tag || scope !== 'all' ? 'Try another collection, tag or search.' : 'Add files from your phone — they’re encrypted into your vault on InfiniBot.'} actionLabel="Add files" onAction={() => setUploadOpen(true)} compact />
        )}
        renderItem={({ item }) => (
          <View style={{ paddingHorizontal: SPACE.lg }}>
            <FileRow
              item={item}
              secure
              selected={selected.has(item.id)}
              selecting={selecting}
              onPress={() => (selecting ? setSelected((s) => toggleSelected(s, item.id)) : setViewer(item))}
              onLongPress={() => setSelected((s) => toggleSelected(s, item.id))}
              onMore={() => setActionsFor(item)}
              subtitle={[item.collectionPath || 'Unfiled', item.size ? `${Math.max(1, Math.round(item.size / 1024))} KB` : null, item.status && item.status !== 'done' ? item.status : null].filter(Boolean).join(' · ')}
              meta={item.tags.length ? (
                <View style={st.tagRow}>{item.tags.slice(0, 4).map((t) => <Chip key={t} label={`#${t}`} size="sm" />)}</View>
              ) : null}
            />
          </View>
        )}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />}
        onScrollBeginDrag={gate.touch}
        initialNumToRender={20}
        windowSize={11}
        removeClippedSubviews={Platform.OS === 'android'}
        contentContainerStyle={{ paddingBottom: 132 }}
        keyboardShouldPersistTaps="handled"
        testID="secure-files-list"
      />
      <Pressable onPress={() => setUploadOpen(true)} style={[st.fab, { backgroundColor: colors.glassSheet, borderColor: colors.primary }]} accessibilityRole="button" accessibilityLabel="Add secure files" testID="secure-add">
        <Ionicons name="add" size={26} color={colors.primary} />
      </Pressable>

      {selecting ? (
        <View style={st.selDock}>
          <SelectionBar
            count={selected.size}
            onClear={() => setSelected(new Set())}
            actions={[
              { key: 'all', icon: 'checkmark-done-outline', label: 'Select all', run: () => setSelected(new Set(visible.map((r) => r.id))) },
              { key: 'move', icon: 'folder-open-outline', label: 'Move to collection', run: () => setMoveIds(selectedRows.map((r) => r.id)) },
              { key: 'tag', icon: 'pricetag-outline', label: 'Add tags', run: () => addTags(selectedRows.map((r) => r.id)) },
              { key: 'del', icon: 'trash-outline', label: 'Delete selected', danger: true, run: () => remove(selectedRows) },
            ]}
          />
        </View>
      ) : null}

      <FileViewer
        visible={!!viewer && gate.unlocked}
        item={viewer}
        secure
        sendReq={sendReq}
        onClose={() => setViewer(null)}
        onShare={share}
        onRename={rename}
        onInfo={(r) => { setViewer(null); setOrganize(r); }}
        onDelete={(r) => remove([r])}
        onActivity={gate.touch}
        shield={<PrivacyShield visible={gate.hidden} />}
      />
      <ActionsSheet visible={!!actionsFor} title={actionsFor?.name} subtitle={actionsFor?.collectionPath || 'Unfiled'} actions={actionsFor ? actionsList(actionsFor) : []} onClose={() => setActionsFor(null)} />
      <OrganizeSheet row={organize} collections={cols.collections} onClose={() => setOrganize(null)} onSave={saveOrganize} />
      <CollectionsSheet visible={colsOpen} collections={cols.collections} rootCount={cols.rootCount} total={cols.total} scope={scope} onPick={(id) => { setScope(id); setColsOpen(false); }} onCreate={(pid) => { setColsOpen(false); createCollection(pid); }} onRename={(c) => { setColsOpen(false); renameCollection(c); }} onDelete={(c) => { setColsOpen(false); deleteCollection(c); }} onClose={() => setColsOpen(false)} />
      <CollectionsSheet visible={!!moveIds} pickOnly title={`Move ${moveIds?.length || 0} file${moveIds?.length === 1 ? '' : 's'}`} collections={cols.collections} rootCount={0} total={0} scope={null} onPick={async (id) => { const ids = moveIds; setMoveIds(null); await bulk(ids, { collectionId: id }, 'Moved'); }} onClose={() => setMoveIds(null)} />
      <SortSheet visible={sortOpen} sort={sort} dir={dir} onClose={() => setSortOpen(false)} onPick={(s, d) => { setSort(s); setDir(d); setSortOpen(false); }} />
      <UploadSheet visible={uploadOpen} onClose={() => setUploadOpen(false)} onPick={upload} secure target={targetName} />
      <PromptModal visible={!!prompt} title={prompt?.title} initial={prompt?.initial} placeholder={prompt?.placeholder} confirmLabel={prompt?.confirmLabel} onSubmit={(v) => prompt?.onSubmit(v)} onClose={() => setPrompt(null)} />
      <ConfirmModal confirm={confirm} onClose={() => setConfirm(null)} />
      <FlashBar msg={msg} />
    </View>
  );
}

// ── Gateway Secure Mode card ───────────────────────────────────────────

function SecureModeCard({ secure }) {
  const { colors, type } = useUIKit();
  const unavailable = secure.status && secure.status.available === false;
  return (
    <View style={{ padding: SPACE.lg }}>
      <Card padded={SPACE.lg} testID="secure-mode-off">
        <Ionicons name={unavailable ? 'cloud-offline-outline' : 'shield-half-outline'} size={28} color={colors.primary} />
        <Text style={[type.h3, { color: colors.text, marginTop: SPACE.sm }]}>{unavailable ? 'Secure Mode isn’t available here' : 'Secure Mode is off on your InfiniBot'}</Text>
        <Text style={[type.small, { color: colors.textSecondary, marginTop: SPACE.xs }]}>
          {unavailable
            ? secure.status.unavailableReason || 'Secure Mode keeps work on local models on your own machine.'
            : 'Your secure files are sealed in the vault on your InfiniBot machine. Turning Secure Mode on loads the vault key there; turning it off locks every secure lane again.'}
        </Text>
        {!unavailable ? (
          <Button title="Turn on Secure Mode" icon="shield-checkmark-outline" variant="primary" loading={secure.busy} onPress={() => secure.setEnabled(true)} style={{ marginTop: SPACE.md }} testID="secure-mode-enable" />
        ) : null}
        {secure.error ? <Text style={[type.small, { color: colors.error, marginTop: SPACE.sm }]}>{secure.error}</Text> : null}
      </Card>
    </View>
  );
}

// ── Screen ─────────────────────────────────────────────────────────────

export function SecureFilesScreen({ navigation, gateway }) {
  const { colors } = useUIKit();
  const gate = useSecureGate({ navigation });
  const connected = gateway?.status === 'connected';
  const secure = useSecureMode(gateway?.sendReq, gateway?.subscribeEvent, { connected });
  const gatewayOpen = secure.enabled && secure.unlocked;

  // Secure Mode switched off elsewhere while unlocked → close the local gate too.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !gatewayOpen && gate.unlocked) gate.lockNow(LOCK_REASONS.gateway);
    wasOpen.current = gatewayOpen;
  }, [gatewayOpen, gate.unlocked]); // eslint-disable-line react-hooks/exhaustive-deps

  const header = (
    <AppHeader
      variant="nav"
      title="Secure Files"
      subtitle={gate.unlocked ? (gatewayOpen ? 'Encrypted vault · unlocked' : 'Secure Mode off') : 'Locked'}
      leftIcon="chevron-back"
      leftLabel="Back"
      onLeftPress={() => navigation?.goBack?.()}
      rightComponent={gate.unlocked ? <HeaderActions actions={[{ key: 'lock', icon: 'lock-closed-outline', onPress: () => gate.lockNow(LOCK_REASONS.manual), label: 'Lock now' }]} /> : null}
    />
  );

  let body;
  if (!connected) body = <EmptyState icon="cloud-offline-outline" title="Not connected" message="Connect to your InfiniBot to open Secure Files." style={{ marginTop: SPACE.xxl }} />;
  else if (!gate.unlocked) body = <SecureLockScreen gate={gate} onBack={() => navigation?.goBack?.()} />;
  else if (!secure.supported) body = <EmptyState icon="construct-outline" title="Update InfiniBot" message="This InfiniBot doesn’t have Secure Mode yet." style={{ marginTop: SPACE.xxl }} />;
  else if (!gatewayOpen) body = <SecureModeCard secure={secure} />;
  else body = <SecureFilesBody gateway={gateway} gate={gate} secure={secure} />;

  return (
    <View style={st.root} onTouchStart={gate.touch} testID="secure-files-screen">
      {header}
      <View style={{ flex: 1 }}>{body}</View>
      <PrivacyShield visible={gate.hidden} />
    </View>
  );
}

const st = themedStyles(() => ({
  root: { flex: 1 },
  lockBar: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: RADIUS.md, paddingHorizontal: SPACE.md, minHeight: 40, marginTop: SPACE.sm },
  search: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: RADIUS.md, paddingHorizontal: SPACE.md, minHeight: 44, marginTop: SPACE.sm },
  searchInput: { flex: 1, marginLeft: SPACE.sm, paddingVertical: SPACE.sm, outlineStyle: 'none' },
  chips: { gap: SPACE.sm, paddingVertical: SPACE.xs, paddingRight: SPACE.lg },
  tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.xs, marginTop: SPACE.xs },
  input: { borderWidth: 1, borderRadius: RADIUS.md, paddingHorizontal: SPACE.md, minHeight: 44, outlineStyle: 'none' },
  lbl: { marginTop: SPACE.md, marginBottom: SPACE.xs },
  footerRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: SPACE.sm },
  iconBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  fab: { position: 'absolute', right: SPACE.lg, bottom: SPACE.xl, width: 56, height: 56, borderRadius: 28, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  selDock: { position: 'absolute', left: 0, right: 0, bottom: SPACE.lg },
}));

export default SecureFilesScreen;
