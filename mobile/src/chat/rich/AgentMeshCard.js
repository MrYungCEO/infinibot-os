/**
 * AgentMeshCard — the inline agent mesh under a reply that spawned sub-agents
 * (native twin of ui/src/ui/chat/chat-agent-mesh.ts). The spawns come from the
 * reply's own tool calls (extractSpawns — the web's code, which also unwraps
 * MCP envelopes), so a reloaded thread rebuilds the same card; live status
 * comes from the shared mesh-run-store.
 *
 * Header: "Agent mesh · 3 agents" + live summary; Map opens the full Agent
 * Mesh. Each node: backend, label, status pill, progress / elapsed; tap for
 * details and to open the sub-agent's chat.
 */
import React, { memo, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { useChatTokens } from '../chat-tokens';
import { tap } from '../../utils/haptics';
import { TONE_LABELS, elapsedOf, meshSummary, progressLabel } from '../../lib/chat/web-chat.generated';
import { turnSpawns } from './rich-model';
import { isLiveTone, meshTone, useMeshRuns } from './mesh-run-store';
import { themedStyles } from '../../theme/themed-styles';

const MIN_TAP = 44;
const MAX_SHOWN = 4;

const BACKEND_LABEL = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  gemini: 'Gemini',
  grok: 'Grok',
  agent: 'Agent',
};

export { turnSpawns };

function toneColor(t, tone) {
  switch (tone) {
    case 'verified': return t.ok;
    case 'failed': return t.danger;
    case 'unverified':
    case 'waiting': return t.warn;
    default: return t.accent;
  }
}

const Node = memo(function Node({ s, run, now, last, onOpenSession }) {
  const t = useChatTokens();
  const [open, setOpen] = useState(false);
  const tone = meshTone(run);
  const color = toneColor(t, tone);
  // No run state yet (gateway hasn't listed it): show the pill only, not "Starting" next to "Running".
  const detail = run ? progressLabel(run) : '';
  const elapsed = elapsedOf(run, now);
  const childKey = s.childSessionKey || run?.sessionKey;
  return (
    <View style={styles.nodeWrap}>
      <View style={[styles.trunk, { backgroundColor: t.borderStrong, bottom: last ? '50%' : 0 }]} />
      <View style={[styles.branch, { backgroundColor: t.borderStrong }]} />
      <View style={styles.flex}>
        <Pressable
          onPress={() => { tap(); setOpen((v) => !v); }}
          style={({ pressed }) => [styles.node, { borderColor: isLiveTone(tone) ? t.borderStrong : t.borderNeutral, backgroundColor: pressed ? t.rowHover : t.surface }]}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`${s.label}, ${BACKEND_LABEL[s.backend] || s.backend}, ${TONE_LABELS[tone]}`}
          testID="mesh-node"
        >
          <View style={[styles.dot, { backgroundColor: color, shadowColor: color }]} />
          <View style={styles.flex}>
            <Text style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 13 }} numberOfLines={1}>{s.label}</Text>
            <Text style={{ color: t.muted, fontSize: 12 }} numberOfLines={1}>
              {BACKEND_LABEL[s.backend] || s.backend}{detail ? ` · ${detail}` : ''}{elapsed ? ` · ${elapsed}` : ''}
            </Text>
          </View>
          <View style={[styles.pill, { borderColor: color }]}>
            <Text style={{ color, fontSize: 12, fontFamily: t.font.semiBold }}>{TONE_LABELS[tone]}</Text>
          </View>
        </Pressable>
        {open ? (
          <View style={[styles.detail, { borderColor: t.borderNeutral }]}>
            <Text selectable style={[styles.mono, { color: t.muted, fontFamily: t.font.mono }]} numberOfLines={1}>run {s.runId}</Text>
            {run?.checkpoint ? <Text style={{ color: t.text, fontSize: 12 }}>{run.checkpoint}</Text> : null}
            {childKey && onOpenSession ? (
              <Pressable onPress={() => { tap(); onOpenSession(childKey); }} style={styles.openRow} accessibilityRole="button" accessibilityLabel={`Open ${s.label} chat`}>
                <Ionicons name="chatbubble-ellipses-outline" size={14} color={t.accent} />
                <Text style={{ color: t.accent, fontFamily: t.font.semiBold, fontSize: 12.5 }}>Open its chat</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
});

export const AgentMeshCard = memo(function AgentMeshCard({ spawns, agentName, sendReq, onOpenMap, onOpenSession }) {
  const t = useChatTokens();
  const ids = useMemo(() => spawns.map((s) => s.runId), [spawns]);
  const { runs, now } = useMeshRuns(ids, sendReq);
  const [collapsed, setCollapsed] = useState(false);
  const [all, setAll] = useState(false);
  if (!spawns.length) return null;
  const summary = meshSummary(spawns, runs);
  const live = spawns.some((s) => isLiveTone(meshTone(runs.get(s.runId))));
  const shown = all ? spawns : spawns.slice(0, MAX_SHOWN);
  const hidden = spawns.length - shown.length;
  return (
    <View style={[styles.card, { borderColor: t.borderStrong, backgroundColor: t.surface, borderRadius: t.radius.panel }]} testID="agent-mesh-card">
      <View style={styles.head}>
        <Pressable onPress={() => { tap(); setCollapsed((v) => !v); }} style={styles.headMain} accessibilityRole="button" accessibilityState={{ expanded: !collapsed }} accessibilityLabel="Agent mesh">
          <View style={[styles.hub, { backgroundColor: t.accentSoft, borderColor: t.borderStrong }]}>
            <Ionicons name="git-network-outline" size={15} color={t.accent} />
            {live ? <View style={[styles.liveDot, { backgroundColor: t.accent, borderColor: t.bg }]} /> : null}
          </View>
          <View style={styles.flex}>
            <Text style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 13.5 }} numberOfLines={1}>
              Agent mesh · {spawns.length} {spawns.length === 1 ? 'agent' : 'agents'}
            </Text>
            <Text style={{ color: t.muted, fontSize: 12 }} numberOfLines={1}>{summary || `${agentName || 'Agent'} started sub-agents`}</Text>
          </View>
          <Ionicons name={collapsed ? 'chevron-forward' : 'chevron-down'} size={15} color={t.muted} />
        </Pressable>
        {onOpenMap ? (
          <Pressable onPress={() => { tap(); onOpenMap(); }} style={[styles.mapBtn, { borderColor: t.borderStrong }]} accessibilityRole="button" accessibilityLabel="Open the full agent mesh map" testID="agent-mesh-map">
            <Ionicons name="map-outline" size={14} color={t.accent} />
            <Text style={{ color: t.accent, fontSize: 12, fontFamily: t.font.semiBold }}>Map</Text>
          </Pressable>
        ) : null}
      </View>
      {!collapsed ? (
        <View style={styles.tree}>
          {shown.map((s, i) => (
            <Node key={s.runId} s={s} run={runs.get(s.runId)} now={now} last={i === shown.length - 1 && !hidden} onOpenSession={onOpenSession} />
          ))}
          {spawns.length > MAX_SHOWN ? (
            <Pressable onPress={() => setAll((v) => !v)} style={styles.more} accessibilityRole="button">
              <Text style={{ color: t.accent, fontSize: 12, fontFamily: t.font.semiBold }}>{all ? 'Show fewer' : `+${hidden} more`}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

const styles = themedStyles(() => ({
  flex: { flex: 1, minWidth: 0 },
  card: { borderWidth: 1, padding: 10, marginBottom: 10 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: MIN_TAP },
  hub: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  liveDot: { position: 'absolute', top: -1, right: -1, width: 9, height: 9, borderRadius: 5, borderWidth: 2 },
  mapBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, minHeight: 36 },
  tree: { marginTop: 4, paddingLeft: 15 },
  nodeWrap: { flexDirection: 'row', alignItems: 'flex-start', paddingTop: 6 },
  trunk: { position: 'absolute', left: 0, top: 0, width: 1.5 },
  branch: { width: 12, height: 1.5, marginTop: 6 + 22 },
  node: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, minHeight: MIN_TAP + 4 },
  dot: { width: 9, height: 9, borderRadius: 5, shadowOpacity: 0.8, shadowRadius: 4, shadowOffset: { width: 0, height: 0 } },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  detail: { marginTop: 4, marginLeft: 4, paddingLeft: 10, borderLeftWidth: 1, gap: 4, paddingVertical: 4 },
  mono: { fontSize: 12 },
  openRow: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36 },
  more: { minHeight: 36, justifyContent: 'center', paddingLeft: 12 },
}));
