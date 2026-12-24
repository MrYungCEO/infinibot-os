/**
 * FilesScreen — native Files (web parity: ui/src/ui/views/files.ts +
 * components/file-browser.ts / file-viewer.ts).
 *
 *   Browse  — the Files root and registered external roots: breadcrumbs,
 *             name filter, kind filter chips, sort (name / modified / size /
 *             kind, folders first), list or grid, pull-to-refresh, virtualized
 *   Recent  — files.recent across the root
 *   Search  — files.search (2+ characters, whole tree)
 *   Preview — FileViewer (images, video, audio, PDF, text / markdown / code
 *             with highlighting, office docs via the extracted-text sidecar)
 *   Upload  — camera, photo library, document picker, with batch progress
 *   Ops     — new folder, rename, copy / move (folder picker), delete
 *             (to the gateway's .trash), share / download, multi-select
 *
 * All RPCs are the live files.* methods — no gateway change.
 * Route params: { path? }.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Platform, Pressable, RefreshControl, Text, TextInput, View } from 'react-native';
import { useSceneDimensions } from '../../lib/layout/use-layout';
import { Ionicons } from '@expo/vector-icons';

import { AppHeader, BottomSheet, Button, EmptyState, ListRow, SegmentedControl, SkeletonRow, SPACE, RADIUS, useUIKit } from '../../ui-kit';
import { withAlpha } from '../../theme/color-utils';
import { ConfirmModal, PromptModal } from '../documents/DocumentsSheets';
import {
  UPLOAD_MAX_BYTES,
  basename,
  crumbs,
  dirname,
  errorText,
  joinPath,
  planTransfer,
  pruneSelected,
  renameParams,
  toggleSelected,
  validateName,
  visibleItems,
} from './files-model';
import { clearPreviewFiles, filesApi, shareFile } from './files-api';
import {
  ActionsSheet,
  Breadcrumbs,
  FileRow,
  FileTile,
  FilterStrip,
  FlashBar,
  HeaderActions,
  SelectionBar,
  rootLabels,
  SortSheet,
  UploadProgressCard,
  UploadSheet,
  pickAssets,
  runUploads,
  useFlash,
} from './FilesSheets';
import { FileViewer } from './FileViewer';
import { themedStyles } from '../../theme/themed-styles';

const MODES = [
  { key: 'browse', label: 'Browse', icon: 'folder-open-outline' },
  { key: 'recent', label: 'Recent', icon: 'time-outline' },
];

// ── Folder picker (copy / move destination) ────────────────────────────

function FolderPicker({ visible, mode, count, sendReq, start, onClose, onPick }) {
  const { colors, type } = useUIKit();
  const [path, setPath] = useState(start || '');
  const [items, setItems] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => { if (visible) setPath(start || ''); }, [visible, start]);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    setItems(null);
    setErr(null);
    sendReq('files.list', { path })
      .then((r) => { if (live) setItems((r?.items || []).filter((i) => i.isDirectory)); })
      .catch((e) => { if (live) setErr(errorText(e)); });
    return () => { live = false; };
  }, [visible, path, sendReq]);
  const trail = crumbs(path);
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title={`${mode === 'move' ? 'Move' : 'Copy'} ${count} item${count === 1 ? '' : 's'}`}
      subtitle="Pick a folder"
      footer={
        <View style={st.footerRow}>
          <Button title="Cancel" variant="ghost" onPress={onClose} />
          <Button title={`${mode === 'move' ? 'Move' : 'Copy'} here`} variant="primary" onPress={() => onPick(path)} testID="folder-picker-confirm" />
        </View>
      }
    >
      <Breadcrumbs trail={trail} onPick={setPath} />
      {path ? <ListRow icon="arrow-up-outline" title="Up one level" chevron={false} onPress={() => setPath(dirname(path))} accessibilityLabel="Up one level" /> : null}
      {err ? <Text style={[type.small, { color: colors.error, padding: SPACE.md }]}>{err}</Text> : null}
      {items === null && !err ? <SkeletonRow /> : null}
      {items && !items.length ? <Text style={[type.small, { color: colors.textMuted, padding: SPACE.md }]}>No sub-folders here.</Text> : null}
      {(items || []).map((f) => (
        <ListRow key={f.path} icon="folder" iconTone="primary" title={f.name} onPress={() => setPath(f.path)} accessibilityLabel={`Open ${f.name}`} />
      ))}
    </BottomSheet>
  );
}

// ── Screen ─────────────────────────────────────────────────────────────

export function FilesScreen({ navigation, route, gateway }) {
  const { colors, type } = useUIKit();
  const { width } = useSceneDimensions();
  const sendReq = gateway?.sendReq;
  const connected = gateway?.status === 'connected';
  const api = useMemo(() => (sendReq ? filesApi(sendReq) : null), [sendReq]);

  const [mode, setMode] = useState('browse');
  const [path, setPath] = useState(route?.params?.path || '');
  const [items, setItems] = useState(null);
  const [recent, setRecent] = useState(null);
  const [hits, setHits] = useState(null);
  const [roots, setRoots] = useState([]);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('name');
  const [dir, setDir] = useState('asc');
  const [grid, setGrid] = useState(false);
  const [selected, setSelected] = useState(new Set());
  const [viewer, setViewer] = useState(null);
  const [actionsFor, setActionsFor] = useState(null);
  const [sortOpen, setSortOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [batch, setBatch] = useState(null);
  const [prompt, setPrompt] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [transfer, setTransfer] = useState(null); // { mode, items }
  const [msg, flash] = useFlash();
  const searchSeq = useRef(0);
  const selecting = selected.size > 0;

  // ── Loading ──
  const load = useCallback(async (p = path, { quiet = false } = {}) => {
    if (!api) return;
    if (!quiet) setItems(null);
    try {
      const r = await api.list(p);
      setItems(r?.items || []);
      setError(null);
    } catch (e) {
      setError(errorText(e));
      setItems([]);
    }
  }, [api]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadRecent = useCallback(async () => {
    if (!api) return;
    try {
      const r = await api.recent(60);
      setRecent(r?.files || []);
    } catch (e) {
      setError(errorText(e));
      setRecent([]);
    }
  }, [api]);

  useEffect(() => {
    if (!connected || !api) return;
    void load(path);
    api.roots().then((r) => setRoots(Array.isArray(r?.roots) ? r.roots : [])).catch(() => setRoots([]));
  }, [connected, api, path]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (connected && mode === 'recent') void loadRecent();
  }, [connected, mode, loadRecent]);

  useEffect(() => () => clearPreviewFiles(), []);

  // Whole-tree search for 2+ characters (debounced); shorter filters the folder.
  useEffect(() => {
    const q = query.trim();
    const my = ++searchSeq.current;
    if (q.length < 2 || !api) { setHits(null); return undefined; }
    const t = setTimeout(async () => {
      try {
        const r = await api.search(q, rootOf(path));
        if (my === searchSeq.current) setHits(r?.results || []);
      } catch (e) {
        if (my === searchSeq.current) { setHits([]); setError(errorText(e)); }
      }
    }, 300);
    return () => clearTimeout(t);
  }, [query, api]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = async () => {
    setRefreshing(true);
    await (mode === 'recent' ? loadRecent() : load(path, { quiet: true }));
    setRefreshing(false);
  };

  const activeRoot = roots.find((r) => path === r.path || String(path).startsWith(`${r.path}/`));
  function rootOf(p) {
    const r = roots.find((x) => p === x.path || String(p).startsWith(`${x.path}/`));
    return r ? r.path : '';
  }
  const trail = crumbs(path, activeRoot ? { rootPath: activeRoot.path, label: activeRoot.name || basename(activeRoot.path) } : {});

  const source = hits !== null ? hits : mode === 'recent' ? recent : items;
  const rows = useMemo(
    () => visibleItems(source || [], { query: hits !== null ? '' : query, filter, sort: mode === 'recent' && sort === 'name' ? 'modified' : sort, dir: mode === 'recent' && sort === 'name' ? 'desc' : dir }),
    [source, hits, query, filter, sort, dir, mode],
  );

  useEffect(() => { setSelected((s) => pruneSelected(s, rows)); }, [rows]);

  // ── Navigation inside the tree ──
  const openFolder = (p) => {
    setSelected(new Set());
    setQuery('');
    setHits(null);
    setMode('browse');
    setPath(p);
  };

  const open = (item) => {
    if (selecting) { setSelected((s) => toggleSelected(s, item.path)); return; }
    if (item.isDirectory) openFolder(item.path);
    else setViewer(item);
  };

  // ── Ops ──
  const run = async (fn, ok) => {
    try {
      const r = await fn();
      if (ok) flash(ok);
      return r ?? true;
    } catch (e) {
      flash(errorText(e));
      return null;
    }
  };

  const siblingNames = (exclude) => (items || []).filter((i) => i.path !== exclude).map((i) => i.name);

  const newFolder = () => setPrompt({
    title: 'New folder',
    initial: '',
    placeholder: 'Folder name',
    confirmLabel: 'Create',
    onSubmit: async (name) => {
      const bad = validateName(name, siblingNames());
      if (bad) { flash(bad); return; }
      setPrompt(null);
      if (await run(() => api.mkdir(joinPath(path, name.trim())), `Created “${name.trim()}”`)) void load(path, { quiet: true });
    },
  });

  const rename = (item) => setPrompt({
    title: `Rename ${item.isDirectory ? 'folder' : 'file'}`,
    initial: item.name,
    placeholder: 'New name',
    confirmLabel: 'Rename',
    onSubmit: async (name) => {
      if (name.trim() === item.name) { setPrompt(null); return; }
      const bad = validateName(name, siblingNames(item.path));
      if (bad) { flash(bad); return; }
      setPrompt(null);
      const p = renameParams(item, name);
      if (await run(() => api.rename(p.oldPath, p.newPath), 'Renamed')) {
        if (viewer?.path === item.path) setViewer({ ...item, name: name.trim(), path: p.newPath });
        void (mode === 'recent' ? loadRecent() : load(path, { quiet: true }));
      }
    },
  });

  const remove = (list) => setConfirm({
    title: list.length === 1 ? `Delete “${list[0].name}”?` : `Delete ${list.length} items?`,
    message: 'They move to the InfiniBot trash (.trash in your Files root) and can be restored from there.',
    confirmLabel: 'Delete',
    danger: true,
    onConfirm: async () => {
      let ok = 0;
      for (const it of list) { if (await run(() => api.remove(it.path))) ok += 1; }
      flash(`Deleted ${ok} of ${list.length}`);
      setSelected(new Set());
      if (viewer && list.some((i) => i.path === viewer.path)) setViewer(null);
      void (mode === 'recent' ? loadRecent() : load(path, { quiet: true }));
    },
  });

  const doTransfer = async (destDir) => {
    const t = transfer;
    setTransfer(null);
    if (!t) return;
    let existing = [];
    try { existing = ((await api.list(destDir))?.items || []).map((i) => i.name); } catch { existing = []; }
    const { ops, skipped } = planTransfer(t.items, destDir, t.mode, existing);
    let ok = 0;
    for (const op of ops) {
      const r = await run(() => (op.method === 'files.rename' ? api.rename(op.params.oldPath, op.params.newPath) : api.copy(op.params.src, op.params.dest)));
      if (r) ok += 1;
    }
    const verb = t.mode === 'move' ? 'Moved' : 'Copied';
    flash(skipped.length ? `${verb} ${ok}, skipped ${skipped.length}: ${skipped[0].reason}` : `${verb} ${ok} item${ok === 1 ? '' : 's'}`);
    setSelected(new Set());
    void load(path, { quiet: true });
  };

  const share = async (item) => {
    const r = await run(() => shareFile(sendReq, item));
    if (r === 'downloaded') flash(`Downloaded ${item.name}`);
  };

  // ── Upload ──
  const upload = async (sourceKey) => {
    let assets;
    try {
      assets = await pickAssets(sourceKey);
    } catch (e) {
      flash(errorText(e));
      return;
    }
    if (!assets) return;
    const destDir = mode === 'browse' ? path : '';
    const taken = new Set((items || []).map((i) => i.name.toLowerCase()));
    const final = await runUploads(assets, {
      maxBytes: UPLOAD_MAX_BYTES,
      onChange: setBatch,
      send: async (name, b64) => {
        // Never overwrite silently: "photo.jpg" → "photo (1).jpg".
        let n = name;
        for (let i = 1; taken.has(n.toLowerCase()) && i < 100; i += 1) {
          const dot = name.lastIndexOf('.');
          n = dot > 0 ? `${name.slice(0, dot)} (${i})${name.slice(dot)}` : `${name} (${i})`;
        }
        taken.add(n.toLowerCase());
        return api.upload(joinPath(destDir, n), b64);
      },
    });
    const done = final.items.filter((i) => i.state === 'done').length;
    if (done) { void load(path, { quiet: true }); if (mode === 'recent') void loadRecent(); }
  };

  // ── Render ──
  const cols = width >= 700 ? 4 : width >= 500 ? 3 : 2;
  const tileW = Math.floor((Math.min(width, 900) - SPACE.lg * 2) / cols) - SPACE.xs * 2;
  const selectedItems = rows.filter((r) => selected.has(r.path));

  const actionsList = (item) => [
    !item.isDirectory && { key: 'open', icon: 'eye-outline', label: 'Preview', run: () => setViewer(item) },
    item.isDirectory && { key: 'open', icon: 'folder-open-outline', label: 'Open folder', run: () => openFolder(item.path) },
    !item.isDirectory && { key: 'share', icon: Platform.OS === 'web' ? 'download-outline' : 'share-outline', label: Platform.OS === 'web' ? 'Download' : 'Share…', run: () => share(item) },
    { key: 'rename', icon: 'pencil-outline', label: 'Rename', run: () => rename(item) },
    { key: 'copy', icon: 'copy-outline', label: 'Copy to…', run: () => setTransfer({ mode: 'copy', items: [item] }) },
    { key: 'move', icon: 'move-outline', label: 'Move to…', run: () => setTransfer({ mode: 'move', items: [item] }) },
    { key: 'select', icon: 'checkmark-circle-outline', label: 'Select', run: () => setSelected(new Set([item.path])) },
    { key: 'delete', icon: 'trash-outline', label: 'Delete', danger: true, run: () => remove([item]) },
  ];

  const header = (
    <AppHeader
      variant="nav"
      title="Files"
      subtitle={mode === 'recent' ? 'Recently changed' : trail[trail.length - 1]?.label}
      leftIcon="chevron-back"
      leftLabel="Back"
      onLeftPress={() => navigation?.goBack?.()}
      rightComponent={<HeaderActions actions={[
        { key: 'up', icon: 'cloud-upload-outline', onPress: () => setUploadOpen(true), label: 'Upload' },
        mode === 'browse' && { key: 'mk', icon: 'add-circle-outline', onPress: newFolder, label: 'New folder' },
        { key: 'view', icon: grid ? 'list-outline' : 'grid-outline', onPress: () => setGrid((g) => !g), label: grid ? 'List view' : 'Grid view' },
      ]} />}
    />
  );

  const listHeader = (
    <View style={{ paddingHorizontal: SPACE.lg }}>
      <View style={[st.search, { borderColor: withAlpha(colors.primary, 0.25), backgroundColor: withAlpha(colors.text, 0.05) }]}>
        <Ionicons name="search-outline" size={16} color={colors.textMuted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={mode === 'recent' ? 'Search all files' : 'Filter here · 2+ letters searches everything'}
          placeholderTextColor={colors.textMuted}
          style={[type.body, st.searchInput, { color: colors.text }]}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel="Search files"
          testID="files-search"
        />
        {query ? (
          <Pressable onPress={() => setQuery('')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear search">
            <Ionicons name="close-circle" size={16} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>
      <SegmentedControl options={MODES} value={mode} onChange={(m) => { setMode(m); setSelected(new Set()); }} size="sm" style={{ marginTop: SPACE.sm }} />
      {roots.length && mode === 'browse' && hits === null ? (
        <FilterStrip
          filter={activeRoot ? activeRoot.path : 'main'}
          onFilter={(k) => openFolder(k === 'main' ? '' : k)}
          filters={[{ key: 'main', label: 'InfiniBot' }, ...roots.map((r, i) => ({ key: r.path, label: rootLabels(roots, basename)[i] }))]}
        />
      ) : null}
      {mode === 'browse' && hits === null ? <Breadcrumbs trail={trail} onPick={openFolder} /> : null}
      <FilterStrip filter={filter} onFilter={setFilter} sort={sort} dir={dir} onSort={() => setSortOpen(true)} />
      {hits !== null ? <Text style={[type.caption, { color: colors.textMuted, marginVertical: SPACE.xs }]}>{`${hits.length} match${hits.length === 1 ? '' : 'es'} for “${query.trim()}”`}</Text> : null}
      <UploadProgressCard batch={batch} onDismiss={() => setBatch(null)} />
      {error ? <Text style={[type.small, { color: colors.error, marginVertical: SPACE.xs }]} testID="files-error">{error}</Text> : null}
    </View>
  );

  const loading = source === null;
  const empty = !loading && !rows.length;

  return (
    <View style={st.root} testID="files-screen">
      {header}
      {!connected ? (
        <EmptyState icon="cloud-offline-outline" title="Not connected" message="Connect to your InfiniBot to browse its files." style={{ marginTop: SPACE.xxl }} />
      ) : (
        <FlatList
          key={grid ? `g${cols}` : 'list'}
          data={loading ? [] : rows}
          numColumns={grid ? cols : 1}
          keyExtractor={(it) => it.path}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={loading ? (
            <View style={{ paddingHorizontal: SPACE.lg }}><SkeletonRow /><SkeletonRow /><SkeletonRow /></View>
          ) : empty ? (
            <EmptyState
              icon={hits !== null ? 'search-outline' : 'folder-open-outline'}
              title={hits !== null ? 'No matches' : filter !== 'all' ? 'Nothing of that kind here' : 'This folder is empty'}
              message={hits !== null ? 'Try a different name or part of one.' : 'Upload from your phone or create a folder.'}
              actionLabel={hits === null ? 'Upload' : undefined}
              onAction={hits === null ? () => setUploadOpen(true) : undefined}
              compact
            />
          ) : null}
          renderItem={({ item }) => (grid ? (
            <FileTile item={item} sendReq={sendReq} width={tileW} selected={selected.has(item.path)} selecting={selecting} onPress={() => open(item)} onLongPress={() => setSelected((s) => toggleSelected(s, item.path))} />
          ) : (
            <View style={{ paddingHorizontal: SPACE.lg }}>
              <FileRow
                item={item}
                sendReq={sendReq}
                selected={selected.has(item.path)}
                selecting={selecting}
                onPress={() => open(item)}
                onLongPress={() => setSelected((s) => toggleSelected(s, item.path))}
                onMore={() => setActionsFor(item)}
                subtitle={hits !== null || mode === 'recent' ? [dirname(item.path) || 'Files', item.matchPreview].filter(Boolean).join(' · ') : undefined}
              />
            </View>
          ))}
          columnWrapperStyle={grid ? { paddingHorizontal: SPACE.lg - SPACE.xs } : undefined}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />}
          initialNumToRender={24}
          maxToRenderPerBatch={24}
          windowSize={11}
          removeClippedSubviews={Platform.OS === 'android'}
          contentContainerStyle={{ paddingBottom: selecting ? 120 : 48 }}
          keyboardShouldPersistTaps="handled"
          testID="files-list"
        />
      )}

      {selecting ? (
        <View style={st.selDock}>
          <SelectionBar
            count={selected.size}
            onClear={() => setSelected(new Set())}
            actions={[
              { key: 'all', icon: 'checkmark-done-outline', label: 'Select all', run: () => setSelected(new Set(rows.map((r) => r.path))) },
              selectedItems.length === 1 && !selectedItems[0].isDirectory && { key: 'share', icon: Platform.OS === 'web' ? 'download-outline' : 'share-outline', label: 'Share', run: () => share(selectedItems[0]) },
              { key: 'copy', icon: 'copy-outline', label: 'Copy to', run: () => setTransfer({ mode: 'copy', items: selectedItems }) },
              { key: 'move', icon: 'move-outline', label: 'Move to', run: () => setTransfer({ mode: 'move', items: selectedItems }) },
              { key: 'del', icon: 'trash-outline', label: 'Delete selected', danger: true, run: () => remove(selectedItems) },
            ]}
          />
        </View>
      ) : null}

      <FileViewer
        visible={!!viewer}
        item={viewer}
        sendReq={sendReq}
        onClose={() => { setViewer(null); clearPreviewFiles(); }}
        onShare={share}
        onRename={rename}
        onDelete={(it) => remove([it])}
      />
      <ActionsSheet visible={!!actionsFor} title={actionsFor?.name} subtitle={actionsFor ? (dirname(actionsFor.path) || 'Files') : undefined} actions={actionsFor ? actionsList(actionsFor) : []} onClose={() => setActionsFor(null)} />
      <SortSheet visible={sortOpen} sort={sort} dir={dir} onClose={() => setSortOpen(false)} onPick={(s, d) => { setSort(s); setDir(d); setSortOpen(false); }} />
      <UploadSheet visible={uploadOpen} onClose={() => setUploadOpen(false)} onPick={upload} target={mode === 'browse' ? trail[trail.length - 1]?.label : 'Files'} />
      <FolderPicker visible={!!transfer} mode={transfer?.mode} count={transfer?.items?.length || 0} sendReq={sendReq} start={path} onClose={() => setTransfer(null)} onPick={doTransfer} />
      <PromptModal visible={!!prompt} title={prompt?.title} initial={prompt?.initial} placeholder={prompt?.placeholder} confirmLabel={prompt?.confirmLabel} onSubmit={(v) => prompt?.onSubmit(v)} onClose={() => setPrompt(null)} />
      <ConfirmModal confirm={confirm} onClose={() => setConfirm(null)} />
      <FlashBar msg={msg} />
    </View>
  );
}

const st = themedStyles(() => ({
  root: { flex: 1 },
  search: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: RADIUS.md, paddingHorizontal: SPACE.md, minHeight: 44, marginTop: SPACE.sm },
  searchInput: { flex: 1, marginLeft: SPACE.sm, paddingVertical: SPACE.sm, outlineStyle: 'none' },
  selDock: { position: 'absolute', left: 0, right: 0, bottom: SPACE.lg },
  footerRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: SPACE.sm },
}));

export default FilesScreen;
