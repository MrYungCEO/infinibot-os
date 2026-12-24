/**
 * The Subagents and All views of the Terminals page. Tiles on screen stream;
 * the rest keep their last state. Viewing never touches a run's pane.
 */
import React, { useCallback, useMemo, useState } from 'react';
import { ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FederationPicker } from '../../components/FederationPicker';
import { navigateToScreen } from '../../navigation/screen-registry';
import { meshEntry } from '../../navigation/deep-links';
import { IconButton } from '../../ui-kit/Button';
import { EmptyState } from '../../ui-kit/EmptyState';
import { Skeleton } from '../../ui-kit/Skeleton';
import { useUIKit, RADIUS, SPACE } from '../../ui-kit/tokens';
import { withAlpha } from '../../theme/color-utils';
import { LiveTile, SessionRow } from './LiveTile';
import { SessionSheet } from './SessionSheet';
import { ViewToggle } from './ViewToggle';
import { themedStyles } from '../../theme/themed-styles';

const canonical = (id) => String(id || '').replace(/[^a-zA-Z0-9_]/g, '_');

export function LiveSessionsView({ live, gateway, navigation, federation, panels, onSelectPanel }) {
  const { store, view } = live;
  const { colors, type } = useUIKit();
  const insets = useSafeAreaInsets();
  const { width: windowW, height: windowH } = useWindowDimensions();
  const [size, setSize] = useState({ width: windowW, height: windowH });
  const [scrollY, setScrollY] = useState(0);
  const [openId, setOpenId] = useState(null);

  const { nodeId } = live;
  const running = store.list('subagent', { finished: false, nodeId });
  const finished = store.list('subagent', { finished: true, nodeId });
  const terminals = view === 'all' ? store.list('terminal', { nodeId }) : [];
  const others = view === 'all' ? store.list('other', { nodeId }) : [];
  const open = openId ? store.entries.get(openId) : null;

  const landscape = windowW > windowH;
  const wide = size.width >= 640;
  const gap = SPACE.sm;
  const tileW = wide ? (size.width - SPACE.md * 2 - gap) / 2 : size.width - SPACE.md * 2;
  const tileH = landscape ? Math.max(210, windowH - 130) : running.length === 1 ? Math.min(460, windowH * 0.52) : 290;
  const perRow = wide ? 2 : 1;

  const select = useCallback((s) => {
    if (s.group === 'terminal') {
      const panel = (panels || []).find((p) => `term:${canonical(p.ptyId)}` === s.id);
      if (panel) {
        live.setView('terminals');
        onSelectPanel(panel.panelId);
        return;
      }
      if (!s.nodeId && s.source === 'pane') {
        // Started outside the app: attaching is the tap's purpose. The page lists it from the event.
        gateway.sendReq('terminal.create', { id: s.id.slice('term:'.length), cwd: s.cwd || '.', title: s.label, cols: 80, rows: 24 })
          .then(() => live.setView('terminals'), () => setOpenId(s.id));
        return;
      }
    }
    setOpenId(s.id);
  }, [panels, onSelectPanel, live, gateway]);

  const go = useCallback((entry) => {
    setOpenId(null);
    navigateToScreen(navigation, entry, { gateway });
  }, [navigation, gateway]);

  // A tile streams while it is within one screen of the view.
  const near = (index, offset) => {
    const top = offset + Math.floor(index / perRow) * (tileH + gap);
    return top < scrollY + size.height * 1.5 && top + tileH > scrollY - size.height * 0.5;
  };
  const grid = (list, offset) => (
    <View style={[styles.grid, { gap }]}>
      {list.map((s, i) => (
        <View key={s.id} style={{ width: list.length === 1 && wide ? '100%' : tileW }}>
          <LiveTile session={s} store={store} height={tileH} visible={!openId && near(i, offset)} onOpen={select} />
        </View>
      ))}
    </View>
  );
  const heading = (text, note) => (
    <Text style={[type.smallStrong, styles.heading, { color: colors.text }]} accessibilityRole="header">
      {text}{note ? <Text style={[type.caption, { color: colors.textSecondary }]}>{`   ${note}`}</Text> : null}
    </Text>
  );
  const liveHeight = Math.ceil(running.length / perRow) * (tileH + gap) + 40;

  const skeleton = useMemo(() => (
    <View style={[styles.grid, { gap }]} accessibilityLabel="Loading">
      {[0, 1, 2].slice(0, wide ? 2 : 3).map((i) => <Skeleton key={i} width={tileW} height={tileH * 0.7} radius={RADIUS.lg} />)}
    </View>
  ), [tileW, tileH, wide, gap]);

  let main = null;
  if (store.status === 'unsupported') main = <EmptyState icon="cloud-upload-outline" title="Update InfiniBot to see live subagents" message="The InfiniBot you are connected to is older than this app. Update and restart it." />;
  else if (store.status === 'loading') main = skeleton;
  else if (running.length) main = grid(running, 0);
  else if (store.status === 'ready' || store.entries.size) main = <EmptyState compact={view === 'all'} icon="people-outline" title="No subagents running" message="When an agent starts Claude Code, Codex, OpenCode, Gemini or Grok, its work shows up here live." />;

  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <View style={styles.bar}>
        <IconButton icon="chevron-back" variant="ghost" onPress={() => navigation?.goBack?.()} accessibilityLabel="Back" />
        {landscape ? <ViewToggle live={live} terminals={panels?.length || 0} style={styles.flex} /> : <Text style={[type.h2, styles.flex, { color: colors.text }]} accessibilityRole="header">Terminals</Text>}
        <FederationPicker federation={federation} compact />
      </View>
      {landscape ? null : <ViewToggle live={live} terminals={panels?.length || 0} style={styles.toggle} />}
      {store.status === 'offline' ? (
        <View style={[styles.off, { backgroundColor: withAlpha(colors.warning, 0.14), borderColor: withAlpha(colors.warning, 0.3) }]} accessibilityLiveRegion="polite">
          <Text style={[type.small, { color: colors.text }]}>{store.entries.size ? 'Not connected. This is the last known state; it updates by itself when the connection is back.' : 'Not connected to your InfiniBot. Trying again…'}</Text>
        </View>
      ) : null}
      <ScrollView
        style={styles.flex}
        onLayout={(e) => { const { width, height } = e.nativeEvent.layout; setSize((p) => (p.width === width && p.height === height ? p : { width, height })); }}
        scrollEventThrottle={120}
        onScroll={(e) => { const y = Math.round(e.nativeEvent.contentOffset.y / 80) * 80; if (y !== scrollY) setScrollY(y); }}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + SPACE.xl }]}
      >
        {main}
        {terminals.length ? <View>{heading('Terminals', 'tap to use')}{grid(terminals, liveHeight)}</View> : null}
        {finished.length ? (
          <View>{heading('Finished', `${finished.length}, shown for a few minutes`)}<View style={{ gap: 6 }}>{finished.map((s) => <SessionRow key={s.id} session={s} store={store} onOpen={select} />)}</View></View>
        ) : null}
        {others.length ? (
          <View>{heading('Other tmux sessions', 'not started by InfiniBot')}<View style={{ gap: 6 }}>{others.map((s) => <SessionRow key={s.id} session={s} store={store} onOpen={select} />)}</View></View>
        ) : null}
      </ScrollView>
      {open ? (
        <SessionSheet
          session={open}
          store={store}
          onClose={() => setOpenId(null)}
          onMesh={(s) => go(meshEntry(s.sessionKey || s.runId))}
          onTask={(s) => go({ tab: 'Board', params: { taskId: s.taskId }, title: 'Tasks' })}
        />
      ) : null}
    </View>
  );
}

const styles = themedStyles(() => ({
  root: { flex: 1 },
  flex: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: SPACE.xs, minHeight: 48, paddingLeft: SPACE.xs, paddingRight: SPACE.md },
  toggle: { marginHorizontal: SPACE.md, marginBottom: SPACE.sm },
  off: { marginHorizontal: SPACE.md, marginBottom: SPACE.sm, padding: 10, borderRadius: RADIUS.md, borderWidth: 1 },
  content: { paddingHorizontal: SPACE.md, gap: SPACE.lg, flexGrow: 1 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  heading: { marginLeft: 4, marginBottom: SPACE.sm },
}));
