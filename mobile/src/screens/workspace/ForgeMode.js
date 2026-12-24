/**
 * ForgeMode — App Builder's "UI Forge" mode: the gallery of sites UI Forge has
 * built, and one project with Preview / Live / Replay / Report.
 *
 * Runs on gateways without the UI Forge projects update too: only starting a
 * build and the written report wait for it (forge-model.js normalizeForgeRuns).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSceneDimensions } from '../../lib/layout/use-layout';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppHeader, BottomSheet, IconButton, ListRow, SPACE, useUIKit } from '../../ui-kit';
import { ScoreRing, StageTabs } from './ForgeControls';
import { ForgeGallery, ImportSheet, NewSiteSheet } from './ForgeGallery';
import { ForgeLive } from './ForgeLive';
import { ForgePreview, ForgeReplay, ForgeReport } from './ForgeStages';
import { openExternal, useGatewayHttp } from './WorkspacePreview';
import { phaseLabel, projectOfRun, runAppPath, shortDate, sitePath } from './forge-model';
import { errText, useForgeRuns, useForgeSnapshot } from './useForge';
import { COLORS } from '../../constants/theme';
import { themedStyles } from '../../theme/themed-styles';

const DEVICES = {
  mobile: { icon: 'phone-portrait-outline', label: 'Phone', next: 'tablet' },
  tablet: { icon: 'tablet-portrait-outline', label: 'Tablet', next: 'desktop' },
  desktop: { icon: 'desktop-outline', label: 'Desktop', next: 'mobile' },
};

export function ForgeMode({ navigation, gateway, visible, modeToggle, onOpenApp }) {
  const { colors, type, alpha } = useUIKit();
  const insets = useSafeAreaInsets();
  const win = useSceneDimensions();
  const landscape = win.width > win.height && win.width >= 600;
  const http = useGatewayHttp();
  const forge = useForgeRuns(gateway, visible);
  const [runId, setRunId] = useState(null);
  const [stage, setStage] = useState('preview');
  const [sheet, setSheet] = useState(null); // new | import | versions | more
  const [held, setHeld] = useState(null); // project whose long-press actions are open
  const [device, setDevice] = useState('mobile');
  const [nonce, setNonce] = useState(0);
  const [fullWanted, setFull] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState(null);
  const { data, call, load } = forge;

  const run = runId ? data?.runs.find((r) => r.id === runId) || null : null;
  const project = run ? projectOfRun(data.projects, runId) : null;
  const { snap, error: snapError } = useForgeSnapshot(gateway, visible && run ? runId : null);
  const site = run ? sitePath(run, (snap?.builtAt || 0) + nonce || undefined) : null;
  // Full screen hides the chrome but keeps the page where it is, so it doesn't reload.
  const full = fullWanted && stage === 'preview' && Boolean(site);

  const openRun = useCallback((id, live, at) => {
    setRunId(id);
    setStage(at || (live ? 'live' : 'preview'));
    setOpenError(null);
    setSheet(null);
    setHeld(null);
    setFull(false);
  }, []);
  const back = useCallback(() => { setRunId(null); setOpenError(null); }, []);

  // A build that just finished on screen: refresh its badges.
  useEffect(() => { if (run?.live && snap?.phase === 'done') load(); }, [run?.live, snap?.phase, load]);

  useEffect(() => {
    if (!visible || !runId) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { if (full) setFull(false); else back(); return true; });
    return () => sub.remove();
  }, [visible, runId, full, back]);

  const openApp = async (id) => {
    const r = data.runs.find((x) => x.id === id);
    const p = projectOfRun(data.projects, id);
    const v = p?.versions.length > 1 ? ` ${p.versions.find((x) => x.runId === id)?.label}` : '';
    setOpening(true);
    setOpenError(null);
    try {
      // The updated gateway also repairs the app's package link; older ones only need the folder.
      const app = data.updated
        ? await call('workspace.forge.openApp', { runId: id })
        : { path: runAppPath(data.root, id), name: `${p?.title || r.title}${v}` };
      if (!app?.path) throw new Error('The gateway did not say where this site is stored');
      setSheet(null);
      setHeld(null);
      onOpenApp({ path: app.path, name: app.name });
    } catch (err) {
      setOpenError(errText(err));
    } finally {
      setOpening(false);
    }
  };

  const onStarted = useCallback(async (id) => { await load(); openRun(id, true); }, [load, openRun]);
  const onImported = useCallback(async (id) => { await load(); openRun(id, false, 'live'); }, [load, openRun]);

  const stages = [
    ...(run?.source === 'workspace' || run?.source === 'external' ? [] : [{ key: 'preview', label: 'Preview' }]),
    { key: 'live', label: 'Live', live: run?.live },
    { key: 'replay', label: 'Replay' },
    { key: 'report', label: 'Report' },
  ];
  const shown = stages.some((s) => s.key === stage) ? stage : 'live';

  const versions = project?.versions || [];
  const version = versions.find((v) => v.runId === runId);
  const name = project?.title || run?.title || '';
  const score = run?.best?.overall;
  const status = [versions.length > 1 && version?.label, phaseLabel(run), score != null && `${Math.round(score)}/100`].filter(Boolean).join(' · ');
  const title = run ? (
    <Pressable
      onPress={() => setSheet(versions.length > 1 ? 'versions' : 'more')}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${status}. ${versions.length > 1 ? 'Change version' : 'More actions'}`}
      testID="forge-version"
      style={({ pressed }) => [styles.title, pressed && { opacity: 0.65 }]}
    >
      <View style={styles.titleLine}>
        <Text style={[type.h3, { color: colors.text, flexShrink: 1 }]} numberOfLines={1}>{name}</Text>
        {versions.length > 1 ? <Ionicons name="chevron-down" size={13} color={colors.textMuted} /> : null}
      </View>
      <Text style={[type.caption, { color: colors.textMuted }]} numberOfLines={1}>{status}</Text>
    </Pressable>
  ) : undefined;

  const dev = DEVICES[device];
  const actions = (id) => {
    const r = data?.runs.find((x) => x.id === id);
    if (!r) return null;
    const url = sitePath(r);
    const go = (s) => () => openRun(id, r.live, s);
    return (
      <>
        {url ? <ListRow icon="construct-outline" title="Open in App Builder" subtitle={r.live ? 'When the build has finished' : 'Edit the code, chat about it and publish it'} disabled={r.live || opening} onPress={() => openApp(id)} testID="forge-open-app" /> : null}
        {url ? <ListRow icon="open-outline" title="Open in the browser" onPress={() => openExternal(`${http.origin}${url}`)} /> : null}
        {id !== runId ? <ListRow icon="pulse-outline" title="Live" subtitle="Rounds, boxes, scores and the log" onPress={go('live')} /> : null}
        {id !== runId ? <ListRow icon="film-outline" title="Replay" onPress={go('replay')} /> : null}
        {id !== runId ? <ListRow icon="document-text-outline" title="Report" onPress={go('report')} /> : null}
        {openError ? <Text style={[type.small, { color: colors.error, padding: SPACE.md }]} accessibilityRole="alert">{openError}</Text> : null}
      </>
    );
  };
  const pad = full ? null : { paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right };

  return (
    <View style={[styles.flex, pad]} testID="forge-mode">
      {full ? null : (
        <AppHeader
          variant="nav"
          title={run ? name : 'App Builder'}
          titleComponent={title}
          leftIcon="chevron-back"
          leftLabel={run ? 'All sites' : 'Back'}
          onLeftPress={run ? back : () => navigation?.goBack?.()}
          rightComponent={modeToggle}
        />
      )}
      {run ? (
        <View style={styles.flex}>
          {full ? null : (
            <View style={[styles.tabs, { borderBottomColor: alpha(colors.text, 0.1) }]}>
              <StageTabs options={stages} value={shown} onChange={setStage} testID="forge-stages" />
              <View style={styles.flex} />
              {shown === 'preview' && site ? (
                <>
                  <IconButton icon={dev.icon} onPress={() => setDevice(dev.next)} accessibilityLabel={`${dev.label} size. Change`} testID="forge-device" />
                  <IconButton icon="expand-outline" onPress={() => setFull(true)} accessibilityLabel="Full screen" testID="forge-full-screen" />
                </>
              ) : null}
              <IconButton icon="ellipsis-horizontal" tone={colors.textSecondary} onPress={() => setSheet('more')} accessibilityLabel="More actions" testID="forge-more" />
            </View>
          )}
          <View style={styles.flex}>
            {shown === 'preview' ? <ForgePreview key={runId} http={http} run={run} path={site} device={device} onLive={() => setStage('live')} /> : null}
            {shown === 'live' ? <ForgeLive key={runId} http={http} run={run} snap={snap} error={snapError} landscape={landscape} /> : null}
            {shown === 'replay' ? <ForgeReplay key={runId} gateway={gateway} http={http} run={run} landscape={landscape} /> : null}
            {shown === 'report' ? <ForgeReport key={runId} call={call} run={run} snap={snap} updated={data.updated} landscape={landscape} /> : null}
            {full ? (
              <Pressable onPress={() => setFull(false)} hitSlop={6} accessibilityRole="button" accessibilityLabel="Exit full screen" testID="forge-exit-full" style={({ pressed }) => [styles.exit, { bottom: insets.bottom + SPACE.lg, opacity: pressed ? 0.6 : 1 }]}>
                <Ionicons name="contract-outline" size={18} color="#fff" />
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : (
        <ForgeGallery forge={forge} http={http} onOpen={(p) => openRun(p.coverRunId, p.live, p.timeline ? 'live' : undefined)} onNew={() => setSheet('new')} onActions={(p) => { setOpenError(null); setHeld(p); }} />
      )}

      <NewSiteSheet visible={visible && sheet === 'new'} onClose={() => setSheet(null)} forge={forge} onStarted={onStarted} onImport={() => setSheet('import')} />
      <ImportSheet visible={visible && sheet === 'import'} onClose={() => setSheet(null)} forge={forge} onDone={onImported} />
      <BottomSheet visible={visible && sheet === 'more'} onClose={() => setSheet(null)} title={name} subtitle={status}>
        {versions.length > 1 ? <ListRow icon="layers-outline" title="Versions" value={version?.label} onPress={() => setSheet('versions')} /> : null}
        {shown === 'preview' && site ? <ListRow icon="refresh-outline" title="Reload the site" onPress={() => { setSheet(null); setNonce((n) => n + 1); }} /> : null}
        {run ? actions(runId) : null}
      </BottomSheet>
      <BottomSheet visible={visible && Boolean(held)} onClose={() => setHeld(null)} title={held?.title || ''}>
        {held ? actions(held.coverRunId) : null}
      </BottomSheet>
      <BottomSheet visible={visible && sheet === 'versions'} onClose={() => setSheet(null)} title={name} subtitle={`${versions.length} versions`}>
        <ScrollView scrollEnabled={false}>
          {versions.map((v) => {
            const r = data.runs.find((x) => x.id === v.runId);
            return (
              <ListRow
                key={v.runId}
                title={v.label}
                subtitle={[phaseLabel(r), shortDate(r?.created)].filter(Boolean).join(' · ')}
                selected={v.runId === runId}
                trailing={r?.best?.overall != null ? <ScoreRing value={r.best.overall} size={34} stroke={2.5} /> : null}
                onPress={() => openRun(v.runId, r?.live, shown)}
                accessibilityLabel={`Open version ${v.label}`}
              />
            );
          })}
        </ScrollView>
      </BottomSheet>
    </View>
  );
}

const styles = themedStyles(() => ({
  flex: { flex: 1, minHeight: 0, minWidth: 0 },
  title: { minHeight: 44, justifyContent: 'center', minWidth: 0 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  tabs: { flexDirection: 'row', alignItems: 'center', height: 44, paddingLeft: SPACE.xs, borderBottomWidth: StyleSheet.hairlineWidth },
  exit: { position: 'absolute', right: SPACE.lg, width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.6)', borderWidth: 1, borderColor: COLORS.borderStrong },
}));
