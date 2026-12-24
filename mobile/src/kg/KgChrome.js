/**
 * Native Knowledge Graph chrome — toolbar, Filters sheet (status, layers and
 * the key), Signals HUD (signals / activity / groups), mode hint,
 * toast with Undo, banners. Back / search /
 * lock / filters row + a swipeable tools strip (portrait), one row in
 * landscape: the graph keeps the rest of the screen.
 */
import React from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Path } from 'react-native-svg';

import * as core from './generated/kg-core';
import { KG, kgSheet, kgStyles } from './kg-theme';
import { rgba, mixHex } from './kg-colors';

const { CONNECTIONS_MODES, GROUP_MODES, HEALTH_COLOR, HEALTH_LABEL, KIND_LABEL, KIND_PALETTE, REL_LEGEND, REL_STYLES, relativeAge } = core;

export function KgButton({ icon, label, onPress, on, primary, danger, disabled, badge, hot, compact, testID, style, iconSize = 17 }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label || icon}
      accessibilityState={{ selected: !!on, disabled: !!disabled }}
      hitSlop={4}
      style={({ pressed }) => [
        kgStyles.btn,
        compact && { paddingHorizontal: 9 },
        on && kgStyles.btnOn,
        primary && kgStyles.btnPrimary,
        danger && kgStyles.btnDanger,
        disabled && { opacity: 0.45 },
        pressed && { opacity: 0.7 },
        style,
      ]}
    >
      {icon ? <Ionicons name={icon} size={iconSize} color={danger ? '#fca5a5' : primary || on ? '#fff3cf' : KG.fg} /> : null}
      {label ? <Text style={[kgStyles.btnText, (primary || on) && kgStyles.btnTextPrimary, danger && { color: '#fca5a5' }]} numberOfLines={1}>{label}</Text> : null}
      {badge ? (
        <View style={[styles.badge, hot && styles.badgeHot]}>
          <Text style={styles.badgeText}>{badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

export function Pill({ text, color = KG.dim, live }) {
  return (
    <View style={[kgStyles.pill, { backgroundColor: rgba(color, 0.16), borderColor: rgba(color, 0.4) }]}>
      <Text style={[kgStyles.pillText, { color: mixHex(color, '#ffffff', 0.8) }]}>{live ? '● ' : ''}{text}</Text>
    </View>
  );
}

// ── Toolbar ─────────────────────────────────────────────────

export function KgToolbar({ c, landscape, onBack, onGroupPress, can3d = true, secure = null, secureBadge = null }) {
  const shown = c.nodes.length;
  const total = c.snapshot?.nodes.length ?? 0;
  const high = c.hudInsights.filter((i) => i.severity === 'high').length;
  const tools = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tools} style={landscape ? { flexShrink: 1 } : styles.toolStrip} testID="kg-tools">
      <KgModeButton c={c} can3d={can3d} />
      <KgButton icon="layers-outline" iconSize={15} style={styles.tool} label={GROUP_MODES.find((g) => g.id === c.groupMode)?.label ?? 'Group'} onPress={onGroupPress} testID="kg-group" />
      <View style={styles.conn}>
        <Ionicons name="git-network-outline" size={13} color={KG.dim} style={{ marginHorizontal: 5 }} />
        {CONNECTIONS_MODES.map((m) => (
          <Pressable
            key={m.id}
            onPress={() => c.setConnectionsMode(m.id)}
            hitSlop={{ top: 6, bottom: 6 }}
            style={[styles.connB, c.prefs.connections === m.id && styles.connOn]}
            testID={`kg-connections-${m.id}`}
            accessibilityRole="button"
            accessibilityLabel={`Connections: ${m.label}`}
            accessibilityState={{ selected: c.prefs.connections === m.id }}
          >
            <Text style={[styles.connText, c.prefs.connections === m.id && { color: '#fff3cf' }]}>{m.label}</Text>
          </Pressable>
        ))}
      </View>
      <KgTool icon="scan-outline" name="Select nodes" on={c.selectMode} onPress={() => c.setModes(false, !c.selectMode)} testID="kg-select-mode" />
      <KgTool icon="link-outline" name="Link nodes" on={c.linkMode} onPress={() => c.setModes(!c.linkMode, false)} testID="kg-link-mode" />
      <KgTool icon="ellipse-outline" name="Group outlines" on={c.prefs.hulls} onPress={() => c.setHulls(!c.prefs.hulls)} testID="kg-hulls" />
      <KgTool icon="expand-outline" name="Fit to screen" onPress={() => c.resetView()} testID="kg-fit" />
      <KgTool icon="refresh" name="Refresh" disabled={c.loading} onPress={() => void c.refresh(true)} testID="kg-refresh" />
      <KgButton icon="radio-outline" iconSize={15} style={styles.tool} label="Signals" on={c.hudOpen} onPress={() => c.toggleHud()} badge={c.hudInsights.length || null} hot={high > 0} testID="kg-signals" />
      <KgTool icon="options-outline" name="Display settings" on={c.settingsOpen} onPress={() => c.toggleSettings()} testID="kg-settings" />
    </ScrollView>
  );
  const changes = c.filterChanges();
  return (
    <View style={styles.toolbar}>
      <View style={styles.row}>
        <Pressable onPress={onBack} hitSlop={6} style={({ pressed }) => [styles.back, pressed && { opacity: 0.6 }]} accessibilityRole="button" accessibilityLabel="Back" testID="kg-back">
          <Ionicons name="chevron-back" size={24} color={KG.goldText} />
        </Pressable>
        {secureBadge}
        <View style={styles.searchBox}>
          <Ionicons name="search" size={15} color={KG.dim} />
          <TextInput
            value={c.search}
            onChangeText={(t) => c.setSearch(t)}
            placeholder={total > 0 ? `Search ${shown.toLocaleString()} nodes` : 'Search the graph'}
            placeholderTextColor={KG.dim}
            style={styles.search}
            returnKeyType="search"
            autoCorrect={false}
            autoCapitalize="none"
            clearButtonMode="while-editing"
            accessibilityLabel="Search projects, clients and notes"
            testID="kg-search"
          />
          {c.search && total > 0 ? <Text style={styles.count} numberOfLines={1} testID="kg-count">{shown}</Text> : null}
        </View>
        {landscape ? tools : null}
        {secure ? (
          <KgTool
            icon={secure.on ? 'lock-closed' : 'lock-open-outline'}
            name={`${secure.on ? 'Turn off' : 'Turn on'} Secure Mode`}
            on={secure.on}
            disabled={secure.disabled}
            onPress={() => secure.onChange(!secure.on)}
            style={styles.headBtn}
            testID="secure-toggle"
          />
        ) : null}
        <KgTool icon="funnel-outline" name={changes ? `Filters, ${changes} changed` : 'Filters'} on={c.filtersOpen || changes > 0} badge={changes || null} onPress={() => c.toggleFilters()} style={styles.headBtn} testID="kg-filters-toggle" />
      </View>
      {landscape ? null : tools}
    </View>
  );
}

/** An icon-only tool; `name` is what screen readers say. */
function KgTool({ icon, name, on, badge, disabled, onPress, style, testID }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
      style={({ pressed }) => [styles.iconTool, on && styles.iconToolOn, style, disabled && { opacity: 0.45 }, pressed && { opacity: 0.6 }]}
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityState={{ selected: !!on, disabled: !!disabled }}
      testID={testID}
    >
      <Ionicons name={icon} size={17} color={on ? '#fff3cf' : KG.fg} />
      {badge ? <View style={styles.dotBadge}><Text style={styles.dotBadgeText}>{badge}</Text></View> : null}
    </Pressable>
  );
}

/**
 * The web's renderer toggle (`.kg-btn--mode`): "3D" lit gold while the 3D
 * galaxy shows, "2D" for the flat map; a tap flips it (remembered).
 */
export function KgModeButton({ c, can3d = true }) {
  const is3d = c.renderer === '3d';
  const disabled = !is3d && !can3d;
  return (
    <Pressable
      onPress={() => c.setRenderer(is3d ? '2d' : '3d')}
      disabled={disabled}
      style={[kgStyles.btn, styles.modeBtn, is3d && kgStyles.btnOn, disabled && { opacity: 0.4 }]}
      testID="kg-renderer"
      accessibilityRole="button"
      accessibilityLabel={is3d ? '3D galaxy — tap for the flat map' : 'Flat map — tap for the 3D galaxy'}
    >
      <Text style={[styles.modeText, is3d && { color: KG.goldText }]}>{is3d ? '3D' : '2D'}</Text>
    </Pressable>
  );
}

// ── Node shapes (mirrors KIND_SHAPE) ────────────────────────

const SHAPES = [
  ['Project', 'M10 2 17 8 10 18 3 8Z M3 8H17 M7 8 10 2 13 8 10 18', '#f5c542'],
  ['Sub-project', 'M10 6 14 9.5 10 15 6 9.5Z M6 9.5H14', '#c9a64a'],
  ['Task', 'M4 4H16V16H4Z M7 7H13V13H7Z'],
  ['Note', 'M6 3H15V15H6Z M4 5H13V17H4Z'],
  ['Report', 'M4 3H16V17H4Z M7 14V11 M10 14V8 M13 14V6'],
  ['Media', 'M3 5H17V15H3Z M9 8 12 10 9 12Z'],
  ['Agent', 'M10 6.5A3.5 3.5 0 1 1 9.99 6.5Z M2 11C6 6 14 6 18 9'],
  ['Person', 'M10 3.5A2.5 2.5 0 1 1 9.99 3.5Z M6 17V12A4 4 0 0 1 14 12V17Z'],
  ['System', 'M10 3 16 6.5V13.5L10 17 4 13.5V6.5Z'],
  ['Knowledge', 'M10 7.5A2.5 2.5 0 1 1 9.99 7.5Z M10 2V5 M10 15V18 M2 10H5 M15 10H18 M4.5 4.5 6.5 6.5 M15.5 15.5 13.5 13.5 M15.5 4.5 13.5 6.5 M4.5 15.5 6.5 13.5'],
];

// ── Filters ─────────────────────────────────────────────────

function FilterChip({ label, count, color, hex, on, onPress, testID }) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={{ top: 4, bottom: 4 }}
      style={({ pressed }) => [styles.lchip, on && { backgroundColor: rgba(color, 0.14), borderColor: rgba(color, 0.5) }, pressed && { opacity: 0.6 }]}
      accessibilityRole="switch"
      accessibilityLabel={`${label}, ${count}`}
      accessibilityState={{ checked: on }}
      testID={testID}
    >
      <View style={[styles.dot, hex && styles.hex, on ? { backgroundColor: color } : { borderWidth: 1.5, borderColor: rgba(color, 0.7) }]} />
      <Text style={[styles.lchipText, !on && { color: KG.dim }]}>{label}</Text>
      <Text style={styles.lchipCount}>{count}</Text>
    </Pressable>
  );
}

/** Status + layer filters and the key, in one sheet. No backdrop: the graph updates behind it. */
export function KgFilterSheet({ c, style }) {
  const lg = c.legend();
  const changes = c.filterChanges();
  return (
    <View style={[kgStyles.panel, styles.filters, style]} testID="kg-filters">
      <View style={styles.filterHead}>
        <Text style={kgStyles.panelTitle}>Filters</Text>
        <Text style={styles.filterCount}>{c.nodes.length.toLocaleString()} shown</Text>
        <View style={{ flex: 1 }} />
        {changes ? (
          <Pressable onPress={() => c.resetFilters()} hitSlop={8} accessibilityRole="button" testID="kg-filters-reset">
            <Text style={styles.link}>Reset</Text>
          </Pressable>
        ) : null}
        <Pressable onPress={() => c.toggleFilters()} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close filters" testID="kg-filters-close">
          <Ionicons name="close" size={20} color={KG.dim} />
        </Pressable>
      </View>
      <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} nestedScrollEnabled showsVerticalScrollIndicator={false}>
        {/* A project view always shows every status, so there is nothing to pick. */}
        {c.projectScope ? null : (
          <>
            <Text style={[kgStyles.label, { marginTop: 2 }]}>Project status</Text>
            <View style={styles.chips}>
              {lg.health.map((h) => (
                <FilterChip key={h.health} label={HEALTH_LABEL[h.health]} count={h.count} color={HEALTH_COLOR[h.health]} on={h.on} onPress={() => c.toggleHealth(h.health)} testID={`kg-health-${h.health}`} />
              ))}
            </View>
          </>
        )}
        <Text style={kgStyles.label}>Layers</Text>
        <View style={styles.chips}>
          {lg.kinds.map((k) => (
            <FilterChip key={k.kind} label={KIND_LABEL[k.kind]} count={k.count} color={KIND_PALETTE[k.kind]} hex={k.kind === 'client'} on={k.on} onPress={() => c.toggleKind(k.kind)} testID={`kg-kind-${k.kind}`} />
          ))}
          {lg.consolidated ? <FilterChip label="Consolidated" count={lg.consolidated} color={KG.gold} on={!!c.showConsolidated} onPress={() => c.toggleConsolidated()} testID="kg-consolidated" /> : null}
        </View>
        <Text style={kgStyles.label}>Key</Text>
        <View style={styles.key} testID="kg-legend-key">
          {c.renderer === '3d' ? SHAPES.map(([label, d, color]) => (
            <View key={label} style={styles.shapeItem}>
              <Svg width={14} height={14} viewBox="0 0 20 20">
                <Path d={d} stroke={color || 'rgba(228,228,231,0.75)'} strokeWidth={1.6} fill="none" strokeLinejoin="round" />
              </Svg>
              <Text style={styles.shapeText}>{label}</Text>
            </View>
          )) : null}
        </View>
        <View style={[styles.key, { marginTop: 8 }]}>
          <View style={styles.shapeItem}>
            <View style={styles.sizeDots}>
              {[5, 8, 12].map((n) => <View key={n} style={[styles.sd, { width: n, height: n }]} />)}
            </View>
            <Text style={styles.shapeText}>bigger = more connections</Text>
          </View>
          {REL_LEGEND.slice(0, 5).map((cls) => (
            <View key={cls} style={styles.shapeItem}>
              <View style={{ width: 16, height: Math.max(2, Math.round(REL_STYLES[cls].width)), borderRadius: 2, backgroundColor: REL_STYLES[cls].color }} />
              <Text style={styles.shapeText}>{REL_STYLES[cls].label}</Text>
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

// ── Signals HUD ─────────────────────────────────────────────

const ACTION_LABEL = {
  focus: ['Focus', 'locate-outline'],
  select: ['Select', 'checkmark'],
  consolidate: ['Consolidate', 'layers-outline'],
  subs: ['Consolidate', 'layers-outline'],
  link: ['Link', 'link-outline'],
  suggest: ['Suggest links', 'git-network-outline'],
  chat: ['Ask AI', 'sparkles-outline'],
  spawn: ['Send agent', 'hardware-chip-outline'],
  dismiss: ['Dismiss', 'close'],
};

export function KgHudPill({ c, style }) {
  const high = c.hudInsights.filter((i) => i.severity === 'high').length;
  return (
    <Pressable onPress={() => c.toggleHud()} style={[styles.hudPill, high && styles.hudPillHot, style]} testID="kg-hud-pill" accessibilityRole="button" accessibilityLabel="Open signals">
      <Ionicons name="radio-outline" size={15} color={high ? '#fca5a5' : KG.goldSoft} />
      <Text style={styles.hudPillN}>{c.hudInsights.length}</Text>
      <Text style={styles.hudPillT}>signals</Text>
    </Pressable>
  );
}

function InsightCard({ c, ins }) {
  const active = c.activeInsight?.id === ins.id;
  const sev = KG.sev[ins.severity] || KG.gold;
  return (
    <View style={[styles.insight, active && { backgroundColor: rgba(sev, 0.14), borderColor: rgba(sev, 0.55) }]} testID={`kg-insight-${ins.kind}`}>
      <Pressable onPress={() => void c.insightAction(ins, 'focus')} style={{ borderLeftWidth: 2, borderLeftColor: sev, paddingLeft: 8 }}>
        <Text style={styles.insightTitle}>{ins.title}</Text>
        {ins.detail ? <Text style={styles.insightDetail} numberOfLines={2}>{ins.detail}</Text> : null}
      </Pressable>
      <View style={styles.insightActions}>
        {ins.actions
          .filter((a) => a !== 'focus')
          .slice(0, 3)
          .map((a) => (
            <Pressable key={a} onPress={() => void c.insightAction(ins, a)} style={styles.ia} testID={`kg-ia-${a}`}>
              <Ionicons name={ACTION_LABEL[a][1]} size={13} color={KG.goldSoft} />
              <Text style={styles.iaText}>{ACTION_LABEL[a][0]}</Text>
            </Pressable>
          ))}
        <Pressable onPress={() => c.dismissInsight(ins)} style={[styles.ia, { marginLeft: 'auto' }]} accessibilityLabel="Dismiss">
          <Ionicons name="close" size={14} color={KG.dim} />
        </Pressable>
      </View>
    </View>
  );
}

export function KgHud({ c, fps, style }) {
  const st = c.hudStats();
  const groups = c.grouping?.groups ?? [];
  const Tab = ({ id, label, n }) => (
    <Pressable onPress={() => c.setHudTab(id)} style={[styles.hudTab, c.hudTab === id && styles.hudTabOn]} testID={`kg-hud-tab-${id}`}>
      <Text style={[styles.hudTabText, c.hudTab === id && { color: '#fff3cf' }]}>{label} <Text style={{ color: KG.dim }}>{n}</Text></Text>
    </Pressable>
  );
  return (
    <View style={[kgStyles.panel, styles.hud, style]} testID="kg-hud">
      <View style={styles.hudHead}>
        <View style={[styles.beacon, st.high && { backgroundColor: KG.danger }]} />
        <Text style={kgStyles.panelTitle}>Signals</Text>
        <Text style={styles.fps}>{fps ? `${fps} fps` : ''}</Text>
        <Pressable onPress={() => c.toggleHud()} hitSlop={8} accessibilityLabel="Collapse" testID="kg-hud-close">
          <Ionicons name="chevron-down" size={18} color={KG.dim} />
        </Pressable>
      </View>
      <View style={styles.hudStats}>
        {[
          [st.active, 'active', HEALTH_COLOR.active],
          [st.blocked, 'blocked', HEALTH_COLOR.blocked],
          [st.atRisk, 'at risk', HEALTH_COLOR.at_risk],
          [st.stale, 'stale', KG.fg],
          [st.live, 'live', st.live ? KG.ok : KG.fg],
        ].map(([n, l, col]) => (
          <View key={l} style={styles.hudStat}>
            <Text style={[styles.hudStatN, { color: col }]}>{n}</Text>
            <Text style={styles.hudStatL}>{l}</Text>
          </View>
        ))}
      </View>
      <View style={styles.hudTabs}>
        <Tab id="signals" label="Signals" n={c.hudInsights.length} />
        <Tab id="activity" label="Activity" n={c.activity.length} />
        {c.groupMode !== 'orbit' ? <Tab id="groups" label="Groups" n={groups.length} /> : null}
      </View>
      <ScrollView style={styles.hudBody} contentContainerStyle={{ gap: 6, paddingBottom: 4 }} nestedScrollEnabled>
        {c.hudTab === 'signals' ? (
          c.hudInsights.length ? (
            c.hudInsights.slice(0, 30).map((ins) => <InsightCard key={ins.id} c={c} ins={ins} />)
          ) : (
            <Text style={kgStyles.muted}>{c.snapshot ? 'All clear — nothing needs attention.' : 'Scanning…'}</Text>
          )
        ) : c.hudTab === 'activity' ? (
          c.activity.length ? (
            c.activity.map((a) => (
              <Pressable key={a.id} onPress={() => c.nodeById.has(a.nodeId) && (c.selectNode(a.nodeId), c.emit())} style={styles.act}>
                <View style={[styles.actDot, { backgroundColor: a.tone === 'new' ? KG.ok : a.tone === 'live' ? KG.cyan : a.tone === 'warn' ? KG.warn : KG.gold }]} />
                <Text style={styles.actText} numberOfLines={2}>{a.text}</Text>
                <Text style={styles.actTime}>{relativeAge(a.at)}</Text>
              </Pressable>
            ))
          ) : (
            <Text style={kgStyles.muted}>Changes since you opened the graph show up here — new items, status flips, agents starting, and your own edits.</Text>
          )
        ) : groups.length ? (
          groups.slice(0, 40).map((g) => (
            <View key={g.key} style={styles.grp}>
              <View style={[styles.dot, { backgroundColor: g.color }]} />
              <Pressable style={{ flex: 1 }} onPress={() => { c.setSelection(g.memberIds); c.emit(); }}>
                <Text style={styles.grpName} numberOfLines={1}>{g.label}</Text>
              </Pressable>
              <Text style={kgStyles.chipCount}>{g.memberIds.length}</Text>
              <Pressable onPress={() => c.openAi('summarize', g.memberIds.slice(0, 40))} hitSlop={6} style={styles.mini}>
                <Ionicons name="chatbubble-outline" size={14} color={KG.goldSoft} />
              </Pressable>
              <Pressable onPress={() => c.fitTo(g.memberIds, 1.4)} hitSlop={6} style={styles.mini}>
                <Ionicons name="locate-outline" size={14} color={KG.goldSoft} />
              </Pressable>
            </View>
          ))
        ) : (
          <Text style={kgStyles.muted}>No groups under this mode.</Text>
        )}
      </ScrollView>
    </View>
  );
}

// ── Mode hint, toast, banners ───────────────────────────────

export function KgModeHint({ c, style }) {
  if (!c.linkMode && !c.selectMode) return null;
  const from = c.linkTapFrom ? c.nodeById.get(c.linkTapFrom) : null;
  const text = c.linkMode
    ? from
      ? `Linking ${core.truncate(from.label, 22)} · tap the target`
      : 'Link mode · tap a node, then its target (or drag one onto another)'
    : 'Select mode · drag a lasso around nodes';
  return (
    <View style={[styles.modeHint, style]} testID="kg-mode-hint">
      <Ionicons name={c.linkMode ? 'link-outline' : 'scan-outline'} size={15} color={KG.goldSoft} />
      <Text style={styles.modeHintText} numberOfLines={2}>{text}</Text>
      <Pressable onPress={() => c.setModes(false, false)} hitSlop={8}>
        <Text style={styles.link}>Done</Text>
      </Pressable>
    </View>
  );
}

export function KgToast({ c, style }) {
  const t = c.toast;
  if (!t) return null;
  const col = t.tone === 'err' ? KG.danger : t.tone === 'warn' ? KG.warn : KG.ok;
  return (
    <View style={[styles.toast, { borderColor: rgba(col, 0.5) }, style]} testID="kg-toast" accessibilityLiveRegion="polite">
      <Ionicons name={t.tone === 'err' ? 'alert-circle-outline' : t.tone === 'warn' ? 'warning-outline' : 'checkmark-circle-outline'} size={17} color={col} />
      <Text style={styles.toastText} numberOfLines={3}>{t.text}</Text>
      {t.undo && c.canUndo ? (
        <Pressable onPress={() => void c.undoLast()} style={styles.undo} testID="kg-undo">
          <Text style={styles.undoText}>Undo</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function KgBanner({ text, err, loading, style }) {
  return (
    <View style={[styles.banner, err && styles.bannerErr, style]}>
      {loading ? <ActivityIndicator size="small" color={KG.gold} /> : null}
      <Text style={[styles.bannerText, err && { color: '#fca5a5' }]}>{text}</Text>
    </View>
  );
}

const styles = kgSheet({
  toolbar: { paddingHorizontal: 10, paddingTop: 4, paddingBottom: 6, gap: 4, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: KG.borderSoft },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  back: { width: 32, height: 40, marginLeft: -6, alignItems: 'center', justifyContent: 'center' },
  count: { fontSize: 12, fontWeight: '700', color: mixHex(KG.gold, '#ffffff', 0.8), minWidth: 16, flexShrink: 0 },
  searchBox: { flex: 1, minWidth: 110, height: 36, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 11, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.07)' },
  search: { flex: 1, minWidth: 0, height: 36, padding: 0, fontSize: 13, color: KG.fg },
  // Edge to edge, so tools slide under the screen edge instead of being cut 10 px before it.
  toolStrip: { flexGrow: 0, marginHorizontal: -10 },
  tools: { gap: 4, alignItems: 'center', paddingHorizontal: 10 },
  tool: { minHeight: 32, paddingHorizontal: 10, borderRadius: 999, borderColor: 'transparent', backgroundColor: 'rgba(255,255,255,0.06)' },
  iconTool: { width: 36, height: 32, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  iconToolOn: { backgroundColor: KG.onBg },
  headBtn: { width: 36, height: 36 },
  dotBadge: { position: 'absolute', top: -1, right: -2, minWidth: 16, height: 16, paddingHorizontal: 4, borderRadius: 8, backgroundColor: KG.gold, alignItems: 'center', justifyContent: 'center' },
  dotBadgeText: { color: '#14100a', fontSize: 10, fontWeight: '700' },
  conn: { flexDirection: 'row', alignItems: 'center', borderRadius: 999, height: 32, paddingHorizontal: 3, backgroundColor: 'rgba(255,255,255,0.06)' },
  connB: { paddingHorizontal: 9, height: 26, borderRadius: 999, justifyContent: 'center' },
  connOn: { backgroundColor: rgba(KG.gold, 0.24) },
  connText: { color: KG.dim, fontSize: 12, fontWeight: '600' },
  modeBtn: { minHeight: 32, borderRadius: 999, paddingHorizontal: 12, minWidth: 44, justifyContent: 'center' },
  modeText: { color: KG.fg, fontSize: 13, fontWeight: '700', letterSpacing: 0.5 },
  badge: { backgroundColor: rgba(KG.gold, 0.3), borderRadius: 999, paddingHorizontal: 6, minWidth: 18, alignItems: 'center' },
  badgeHot: { backgroundColor: 'rgba(240,82,95,0.5)' },
  badgeText: { color: '#fff3cf', fontSize: 10.5, fontWeight: '700' },
  filters: { paddingTop: 10 },
  filterHead: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 28, marginBottom: 4, flexShrink: 0 },
  filterCount: { fontSize: 12, color: KG.dim, fontVariant: ['tabular-nums'] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  lchip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  lchipText: { color: KG.fg, fontSize: 12 },
  lchipCount: { color: KG.dim, fontSize: 11, fontVariant: ['tabular-nums'] },
  dot: { width: 8, height: 8, borderRadius: 4 },
  hex: { borderRadius: 1, transform: [{ rotate: '45deg' }], width: 7, height: 7 },
  key: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 7, columnGap: 14 },
  sizeDots: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  sd: { borderRadius: 6, backgroundColor: rgba(KG.gold, 0.8) },
  shapeItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  shapeText: { color: KG.dim, fontSize: 11 },
  hudPill: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 12, borderRadius: 999, backgroundColor: 'rgba(8,6,15,0.86)', borderWidth: 1, borderColor: rgba(KG.gold, 0.35) },
  hudPillHot: { borderColor: 'rgba(240,82,95,0.6)' },
  hudPillN: { color: '#fff3cf', fontWeight: '800', fontSize: 13 },
  hudPillT: { color: KG.dim, fontSize: 12 },
  hud: { padding: 10, maxHeight: '100%', flexShrink: 1 },
  hudHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8, flexShrink: 0 },
  beacon: { width: 7, height: 7, borderRadius: 4, backgroundColor: KG.ok },
  fps: { marginLeft: 'auto', color: KG.dimmer, fontSize: 10.5, fontVariant: ['tabular-nums'] },
  hudStats: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8, flexShrink: 0 },
  hudStat: { alignItems: 'center', flex: 1 },
  hudStatN: { fontSize: 16, fontWeight: '800', fontVariant: ['tabular-nums'] },
  hudStatL: { fontSize: 9.5, color: KG.dim, letterSpacing: 0.5 },
  hudTabs: { flexDirection: 'row', gap: 4, marginBottom: 6, flexShrink: 0 },
  hudTab: { flex: 1, height: 30, borderRadius: 7, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: KG.borderSoft },
  hudTabOn: { backgroundColor: rgba(KG.gold, 0.16), borderColor: rgba(KG.gold, 0.45) },
  hudTabText: { fontSize: 12, color: KG.fg, fontWeight: '600' },
  hudBody: { flexGrow: 0, flexShrink: 1 },
  insight: { borderRadius: 9, borderWidth: 1, borderColor: rgba(KG.gold, 0.12), backgroundColor: 'rgba(255,255,255,0.02)', padding: 8, gap: 6 },
  insightTitle: { fontWeight: '700', fontSize: 12.5, color: '#ececef' },
  insightDetail: { color: '#9a9aa3', fontSize: 11.5, lineHeight: 15, marginTop: 2 },
  insightActions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  ia: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7, height: 28, borderRadius: 7, backgroundColor: 'rgba(212,175,55,0.07)' },
  iaText: { color: KG.goldSoft, fontSize: 11.5, fontWeight: '600' },
  act: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  actDot: { width: 6, height: 6, borderRadius: 3 },
  actText: { flex: 1, color: KG.fg, fontSize: 12 },
  actTime: { color: KG.dimmer, fontSize: 10.5 },
  grp: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 5 },
  grpName: { color: KG.fg, fontSize: 12.5 },
  mini: { width: 30, height: 28, alignItems: 'center', justifyContent: 'center', borderRadius: 7, backgroundColor: 'rgba(212,175,55,0.07)' },
  modeHint: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, backgroundColor: 'rgba(8,6,15,0.9)', borderWidth: 1, borderColor: rgba(KG.gold, 0.4) },
  modeHintText: { color: KG.fg, fontSize: 12, flexShrink: 1 },
  link: { color: KG.goldSoft, fontWeight: '700', fontSize: 12.5 },
  toast: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderWidth: 1, backgroundColor: 'rgba(8,6,15,0.96)' },
  toastText: { flex: 1, color: KG.fg, fontSize: 12.5 },
  undo: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 7, backgroundColor: rgba(KG.gold, 0.2) },
  undoText: { color: '#fff3cf', fontWeight: '700', fontSize: 12.5 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'center', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 999, backgroundColor: 'rgba(8,6,15,0.9)', borderWidth: 1, borderColor: rgba(KG.gold, 0.25) },
  bannerErr: { borderColor: 'rgba(239,68,68,0.4)' },
  bannerText: { color: KG.fg, fontSize: 12.5 },
});
