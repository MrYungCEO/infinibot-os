/**
 * MemoryScreen — what InfiniBot remembers: the knowledge graph, a search over
 * everything in it, and the agent's own memory files.
 *
 * Files come from `agent.identity.files.list` / `.read` (the RPCs the web Agent
 * Identity view uses). Search is `kg.search`; a result opens on the graph,
 * focused on that node. File names are matched on the phone.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Modal } from '../lib/layout/use-layout';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { AppHeader, EmptyState, HIT, RADIUS, SkeletonRow, SPACE, useUIKit } from '../ui-kit';
import { useGatewayResource } from '../hooks/useGatewayResource';
import { withAlpha } from '../theme/color-utils';
import { ModalPage } from '../components/ScreenBackdrop';

const FILES = [
  [/soul/i, 'heart-outline', 'Personality and tone'],
  [/memory/i, 'albums-outline', 'Long-term memory'],
  [/user/i, 'person-outline', 'What it knows about you'],
  [/tools/i, 'construct-outline', 'Tools and how to use them'],
  [/agents/i, 'people-outline', 'Working rules'],
  [/identity/i, 'finger-print-outline', 'Name and role'],
  [/heartbeat/i, 'pulse-outline', 'Background routine'],
  [/\d{4}-\d{2}-\d{2}/, 'calendar-outline', 'Daily notes'],
];
export function describeMemoryFile(name) {
  const hit = FILES.find(([re]) => re.test(name));
  return { icon: hit?.[1] || 'document-text-outline', about: hit?.[2] || 'Memory file' };
}

const KIND_ICON = {
  project: 'folder-outline', task: 'checkbox-outline', note: 'document-text-outline', idea: 'bulb-outline', report: 'reader-outline',
  agent: 'person-circle-outline', person: 'person-outline', client: 'business-outline', file: 'document-outline', session: 'chatbubble-outline',
  issue: 'bug-outline', decision: 'git-branch-outline', skill: 'sparkles-outline',
};

const selectFiles = (res) => ({
  agentId: res?.agentId || null,
  files: (Array.isArray(res?.files) ? res.files : []).filter((f) => f?.exists && f.filename).map((f) => ({ name: f.filename, size: f.size || 0, modified: f.modified || 0 })),
});
const selectGraph = (res) => ({ nodes: res?.totals?.nodes ?? res?.nodes?.length ?? 0, edges: res?.totals?.edges ?? res?.edges?.length ?? 0 });

export function MemoryScreen({ navigation, gateway }) {
  const { colors } = useUIKit();
  const insets = useSafeAreaInsets();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const live = gateway?.status === 'connected';
  const files = useGatewayResource(gateway?.sendReq, { method: 'agent.identity.files.list', select: selectFiles, enabled: live, initial: null });
  const graph = useGatewayResource(gateway?.sendReq, { method: 'graph.summary', select: selectGraph, enabled: live, initial: null });

  // ── search ──
  const [query, setQuery] = useState('');
  const q = query.trim();
  const [found, setFound] = useState({ q: '', hits: null, error: null });
  useEffect(() => {
    if (q.length < 2 || !live) { setFound({ q: '', hits: null, error: null }); return undefined; }
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const res = await gateway.sendReq('kg.search', { query: q, limit: 25 });
        if (alive) setFound({ q, hits: Array.isArray(res?.hits) ? res.hits : [], error: null });
      } catch (e) {
        if (alive) setFound({ q, hits: [], error: e?.message || 'Search failed' });
      }
    }, 280);
    return () => { alive = false; clearTimeout(t); };
  }, [q, live, gateway]);
  const fileHits = useMemo(() => (files.items?.files || []).filter((f) => !q || f.name.toLowerCase().includes(q.toLowerCase())), [files.items, q]);

  const openGraph = useCallback((focus) => navigation.navigate('KnowledgeGraphModal', { ...(focus ? { focus } : {}), _ts: Date.now() }), [navigation]);

  // ── file viewer ──
  const [viewer, setViewer] = useState(null); // { file, loading, content, error }
  const seq = useRef(0);
  const openFile = useCallback(async (file) => {
    const n = ++seq.current;
    setViewer({ file, loading: true });
    try {
      const agentId = files.items?.agentId;
      const res = await gateway.sendReq('agent.identity.files.read', { filename: file.name, ...(agentId ? { agentId } : {}) });
      if (n === seq.current) setViewer({ file, content: typeof res?.content === 'string' ? res.content : '' });
    } catch (e) {
      if (n === seq.current) setViewer({ file, error: e?.message || 'Request failed' });
    }
  }, [gateway, files.items]);
  const closeFile = () => { seq.current += 1; setViewer(null); };

  const row = ({ key, icon, title, sub, onPress }) => (
    <Pressable key={key} onPress={onPress} accessibilityRole="button" accessibilityLabel={title} style={({ pressed }) => [s.row, pressed && s.pressed]}>
      <Ionicons name={icon} size={21} color={colors.textSecondary} />
      <View style={s.rowText}>
        <Text style={s.title} numberOfLines={1}>{title}</Text>
        {sub ? <Text style={s.sub} numberOfLines={1}>{sub}</Text> : null}
      </View>
      <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
    </Pressable>
  );

  return (
    <View style={s.root}>
      <AppHeader variant="nav" title="Memory" leftIcon="chevron-back" leftLabel="Back" onLeftPress={() => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('MainTabs'))} />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ padding: SPACE.lg, paddingLeft: SPACE.lg + insets.left, paddingRight: SPACE.lg + insets.right, paddingBottom: insets.bottom + SPACE.xl }}
        refreshControl={<RefreshControl refreshing={Boolean(files.loading && files.items)} onRefresh={() => { files.refresh(); graph.refresh(); }} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />}
      >
        <View style={s.search}>
          <Ionicons name="search" size={18} color={colors.textMuted} />
          <TextInput
            value={query} onChangeText={setQuery} placeholder="Search everything it remembers" placeholderTextColor={colors.textMuted}
            autoCapitalize="none" autoCorrect={false} returnKeyType="search" accessibilityLabel="Search memory" style={s.input}
          />
          {query ? (
            <Pressable onPress={() => setQuery('')} style={s.clear} accessibilityRole="button" accessibilityLabel="Clear search">
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>

        {!live ? (
          <EmptyState icon="cloud-offline-outline" title="Not connected" message="Memory loads as soon as this phone reaches your InfiniBot." />
        ) : q.length >= 2 ? (
          <>
            <Text style={s.section} accessibilityRole="header">In the knowledge graph</Text>
            {found.q !== q && !found.hits ? <SkeletonRow /> : found.error ? (
              <Text style={s.note}>{found.error}</Text>
            ) : found.hits?.length ? (
              <View style={s.panel}>
                {found.hits.map((h) => row({ key: h.id, icon: KIND_ICON[h.kind] || 'ellipse-outline', title: h.label || h.id, sub: h.degree ? `${h.kind}, ${h.degree} ${h.degree === 1 ? 'link' : 'links'}` : h.kind, onPress: () => openGraph(h.id) }))}
              </View>
            ) : <Text style={s.note}>Nothing in the graph matches “{q}”.</Text>}
          </>
        ) : (
          <Pressable onPress={() => openGraph()} accessibilityRole="button" accessibilityLabel="Open the knowledge graph" style={({ pressed }) => [s.graph, pressed && s.pressed]}>
            <Ionicons name="git-network-outline" size={28} color={colors.primary} />
            <View style={s.rowText}>
              <Text style={s.graphTitle}>Knowledge graph</Text>
              <Text style={s.sub}>{graph.items ? `${graph.items.nodes.toLocaleString()} items, ${graph.items.edges.toLocaleString()} links` : 'Projects, notes, people and how they connect'}</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.primary} />
          </Pressable>
        )}

        {live ? (
          <>
            <Text style={s.section} accessibilityRole="header">{files.items?.agentId ? `Memory files of ${files.items.agentId}` : 'Memory files'}</Text>
            {!files.items && files.error ? (
              <EmptyState compact tone="danger" icon="alert-circle-outline" title="Couldn't load the files" message={files.error} actionLabel="Try again" onAction={() => files.refresh()} />
            ) : !files.items ? (
              [0, 1, 2, 3].map((i) => <SkeletonRow key={i} />)
            ) : fileHits.length ? (
              <View style={s.panel}>
                {fileHits.map((f) => {
                  const d = describeMemoryFile(f.name);
                  const size = f.size >= 1024 ? `${(f.size / 1024).toFixed(1)} KB` : `${f.size} bytes`;
                  return row({ key: f.name, icon: d.icon, title: f.name, sub: `${d.about}, ${f.size ? size : 'empty'}`, onPress: () => openFile(f) });
                })}
              </View>
            ) : <Text style={s.note}>{q ? `No file name contains “${q}”.` : 'This agent has no memory files yet.'}</Text>}
          </>
        ) : null}
      </ScrollView>

      <Modal visible={Boolean(viewer)} animationType="slide" onRequestClose={closeFile}>
<ModalPage>
        <View style={[s.root, { paddingTop: insets.top }]}>
          <View style={s.viewerHead}>
            <Pressable onPress={closeFile} style={s.clear} accessibilityRole="button" accessibilityLabel="Close file"><Ionicons name="close" size={24} color={colors.text} /></Pressable>
            <Text style={[s.title, s.viewerTitle]} numberOfLines={1}>{viewer?.file.name}</Text>
            <View style={{ width: HIT.min }} />
          </View>
          {viewer?.loading ? <ActivityIndicator color={colors.primary} style={{ marginTop: 48 }} /> : viewer?.error ? (
            <EmptyState tone="danger" icon="alert-circle-outline" title="Couldn't open this file" message={viewer.error} actionLabel="Try again" onAction={() => openFile(viewer.file)} />
          ) : viewer?.content ? (
            <ScrollView contentContainerStyle={{ padding: SPACE.lg, paddingBottom: insets.bottom + SPACE.xl }}>
              <Text selectable style={s.body}>{viewer.content}</Text>
            </ScrollView>
          ) : <EmptyState icon="document-outline" title="Empty file" message="Nothing has been written here yet." />}
        </View>
      </ModalPage>
</Modal>
    </View>
  );
}

function makeStyles(colors) {
  const line = withAlpha(colors.text, 0.08);
  return StyleSheet.create({
    root: { flex: 1 },
    search: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, paddingLeft: SPACE.md, minHeight: 48, borderRadius: RADIUS.md, borderWidth: 1, borderColor: withAlpha(colors.text, 0.14), backgroundColor: withAlpha(colors.text, 0.05) },
    input: { flex: 1, minWidth: 0, minHeight: 46, fontSize: 16, color: colors.text, outlineStyle: 'none' },
    clear: { width: HIT.min, height: HIT.min, alignItems: 'center', justifyContent: 'center' },
    graph: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md, minHeight: 80, marginTop: SPACE.lg, paddingHorizontal: SPACE.lg, borderRadius: RADIUS.lg, borderWidth: 1, borderColor: withAlpha(colors.primary, 0.4), backgroundColor: withAlpha(colors.primary, 0.1) },
    graphTitle: { fontSize: 17, lineHeight: 23, fontWeight: '600', color: colors.text },
    section: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: colors.text, marginTop: SPACE.xl, marginBottom: SPACE.sm },
    panel: { borderRadius: RADIUS.lg, borderWidth: 1, borderColor: line, overflow: 'hidden', backgroundColor: colors.glassPanel },
    row: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md, minHeight: 60, paddingHorizontal: SPACE.lg, paddingVertical: SPACE.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: line },
    pressed: { backgroundColor: withAlpha(colors.text, 0.08) },
    rowText: { flex: 1, minWidth: 0 },
    title: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: colors.text },
    sub: { fontSize: 13, lineHeight: 18, color: colors.textSecondary },
    note: { fontSize: 14, lineHeight: 20, color: colors.textSecondary },
    viewerHead: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: SPACE.xs, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: line },
    viewerTitle: { flex: 1, textAlign: 'center' },
    body: { fontSize: 14, lineHeight: 22, color: colors.text },
  });
}

export default MemoryScreen;
