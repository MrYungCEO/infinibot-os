/**
 * ForgeStages — what one UI Forge build shows besides Live: Preview (the built
 * site), Replay (the rendered videos) and Report (scores, rounds, repairs and
 * the written report).
 */
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSceneDimensions } from '../../lib/layout/use-layout';
import { Ionicons } from '@expo/vector-icons';
import Markdown from 'react-native-markdown-display';

import VideoPlayerView from '../../components/VideoPlayerView';
import { openGatewayFile } from '../../chat/rich/rich-http';
import { Button, EmptyState, IconButton, ProgressBar, RADIUS, SPACE, Skeleton, useUIKit } from '../../ui-kit';
import { ScoreRing, Segments } from './ForgeControls';
import { ForgeScores, fileSource } from './ForgeLive';
import { FramedPage, useMarkdownStyles } from './WorkspacePreview';
import { REPLAY_LEVELS, assetFixJs, firstReplay, replayUrl, scoreRows } from './forge-model';
import { AREA_COLORS, scoreFacts } from './forge-overlay';
import { errText, useForgeReplay } from './useForge';
import { previewWidth } from './workspace-model';
import { themedStyles } from '../../theme/themed-styles';

const titleCase = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// ── Preview ─────────────────────────────────────────────────────────

/** `path` is null while there is no site; the toolbar lives in ForgeMode's tab row. */
export function ForgePreview({ http, run, path, device, onLive }) {
  const { colors, type, alpha } = useUIKit();
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [loaded, setLoaded] = useState(null);
  if (!path) {
    return (
      <EmptyState
        icon="construct-outline"
        title={run.live ? "The site isn't ready to show yet" : 'This build stopped before it made a site'}
        message={run.live ? 'Watch it being built in Live.' : 'Live shows how far it got.'}
        actionLabel="Open Live"
        onAction={onLive}
      />
    );
  }
  return (
    <View style={styles.flex} testID="forge-preview" onLayout={(e) => setBox({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}>
      {box.width > 0 && http.ready ? (
        <FramedPage key={path} source={fileSource(http, path)} width={box.width} height={box.height} deviceWidth={previewWidth(device, box.width)} title="UI Forge site preview" pageJs={assetFixJs(run)} onLoad={() => setLoaded(path)} />
      ) : null}
      {loaded !== path ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center, { backgroundColor: colors.glassPanel }]}>
          <View style={{ width: 160, gap: SPACE.sm, alignItems: 'center' }}>
            <Text style={[type.small, { color: alpha(colors.text, 0.7) }]}>Opening the site</Text>
            <Skeleton width={160} height={3} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

// ── Replay ──────────────────────────────────────────────────────────

const SHAPES = [{ key: '16x9', label: 'Wide' }, { key: '9x16', label: 'Vertical' }];

export function ForgeReplay({ gateway, http, run, landscape }) {
  const { colors, type, alpha } = useUIKit();
  const { width: winW, height: winH } = useSceneDimensions();
  const replay = useForgeReplay(gateway, run.id, true);
  const [picked, setPicked] = useState(null);
  const [videoError, setVideoError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const { shape, level } = picked || firstReplay(run, replay.files);
  const url = replayUrl(run, replay.files, shape, level);
  useEffect(() => { setVideoError(null); setSaveError(null); }, [url]);
  const pick = (next) => setPicked({ shape, level, ...next });
  const has = (s, l) => Boolean(replayUrl(run, replay.files, s, l));
  const mark = (on) => ({ dot: on ? colors.success : undefined });

  const vertical = shape === '9x16';
  const progress = replay.status?.progress || 0;
  const failed = replay.status?.state === 'error' ? replay.status.message || 'The video could not be made' : null;
  const error = replay.error || failed || saveError;
  const blocked = run.live || replay.rendering;
  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await openGatewayFile(url, `${run.title || run.id} ${vertical ? 'vertical' : 'wide'}.mp4`);
    } catch (err) {
      setSaveError(`Couldn't save the video: ${errText(err)}`);
    } finally {
      setSaving(false);
    }
  };

  // Fit the picture into what is left of the screen, whichever side runs out first.
  const availW = landscape ? winW - 320 : winW - SPACE.md * 2;
  const availH = landscape ? winH - 110 : winH * 0.56;
  const ar = vertical && url && !videoError ? 9 / 16 : 16 / 9;
  const vw = Math.min(availW, availH * ar);
  const frame = { width: vw, height: vw / ar, alignSelf: 'center' };

  const stage = url && http.ready && !videoError ? (
    <View style={[styles.video, frame, { borderColor: alpha(colors.text, 0.12) }]}>
      <VideoPlayerView key={url} uri={`${http.origin}${url}`} headers={http.headers} style={styles.fill} onError={(e) => setVideoError(errText(e))} />
    </View>
  ) : (
    <View style={[styles.video, styles.center, frame, { borderColor: alpha(colors.text, 0.12), backgroundColor: alpha(colors.text, 0.035) }]}>
      {replay.rendering ? (
        <View style={styles.noVideo}>
          <ScoreRing value={progress * 100} size={72} stroke={4} label={`${Math.round(progress * 100)} percent done`} />
          <Text style={[type.small, { color: colors.textSecondary, textAlign: 'center' }]}>Making the video on your computer</Text>
        </View>
      ) : (
        <View style={styles.noVideo}>
          <Ionicons name={videoError ? 'alert-circle-outline' : 'film-outline'} size={26} color={colors.textMuted} />
          <Text style={[type.smallStrong, { color: colors.text, textAlign: 'center' }]}>{videoError ? "The video didn't load" : 'Not made yet'}</Text>
          <Text style={[type.small, { color: colors.textSecondary, textAlign: 'center' }]}>{videoError || 'The site growing round by round, with its scores. Takes a few minutes.'}</Text>
          {videoError ? null : <Button title="Make this video" size="sm" disabled={blocked} onPress={() => replay.render(shape, level)} testID="forge-render" />}
        </View>
      )}
    </View>
  );
  const controls = (
    <View style={[styles.replayControls, landscape && { width: 296 }]}>
      <View style={styles.row}>
        <Segments options={SHAPES.map((s) => ({ ...s, ...mark(REPLAY_LEVELS.some((l) => has(s.key, l))) }))} value={shape} onChange={(s) => pick({ shape: s })} testID="forge-replay-shape" />
        <View style={styles.flex} />
        {url ? (
          <>
            <IconButton icon="reload-outline" disabled={blocked} onPress={() => replay.render(shape, level, true)} accessibilityLabel="Make this video again" testID="forge-rerender" />
            <IconButton icon="download-outline" loading={saving} onPress={save} accessibilityLabel="Save or share the video" testID="forge-save" />
          </>
        ) : null}
      </View>
      <Segments options={REPLAY_LEVELS.map((l) => ({ key: l, label: titleCase(l), ...mark(has(shape, l)) }))} value={level} onChange={(l) => pick({ level: l })} testID="forge-replay-level" />
      <Text style={[type.caption, { color: colors.textMuted }]}>Boxes drawn in the video. A green dot means that version is ready to play.</Text>
      {replay.rendering && url ? (
        <View style={{ gap: 5 }}>
          <ProgressBar value={progress} height={4} />
          <Text style={[type.caption, { color: colors.textSecondary }]}>Making a new video, {Math.round(progress * 100)}%</Text>
        </View>
      ) : null}
      {error ? <Text style={[type.small, { color: colors.error }]} accessibilityRole="alert">{error}</Text> : null}
    </View>
  );
  return (
    <ScrollView contentContainerStyle={[styles.replay, landscape && styles.replayWide]} testID="forge-replay">
      {stage}
      {controls}
    </ScrollView>
  );
}

// ── Report ──────────────────────────────────────────────────────────

const OPS = { revise: 'Revised', swap: 'Swapped' };

function Fact({ label, value, tone }) {
  const { colors, type } = useUIKit();
  return (
    <View style={styles.fact}>
      <Text style={[type.caption, { color: colors.textMuted }]}>{label}</Text>
      <Text style={[type.smallStrong, { color: tone || colors.text, fontVariant: ['tabular-nums'] }]} numberOfLines={1}>{value}</Text>
    </View>
  );
}

function Round({ row, open, onToggle, pages }) {
  const { colors, type, alpha } = useUIKit();
  const n = row.independent ?? row.local;
  const state = row.best ? 'Best' : row.decision === 'rollback' ? 'Rolled back' : '';
  const pageName = (id) => pages.find((p) => p.id === id)?.label || titleCase(id || '');
  return (
    <View style={{ borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: alpha(colors.text, 0.12) }}>
      <Pressable onPress={onToggle} accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`Round ${row.round}${state ? `, ${state}` : ''}`} style={styles.roundHead} testID="forge-round">
        <ScoreRing value={n ?? 0} size={34} stroke={2.5} />
        <View style={styles.flex}>
          <Text style={[type.smallStrong, { color: colors.text }]}>Round {row.round}</Text>
          <Text style={[type.caption, { color: colors.textMuted }]} numberOfLines={1}>
            {[row.local != null && `Local ${row.local.toFixed(1)}`, row.independent != null && `Independent ${row.independent.toFixed(1)}`].filter(Boolean).join(' · ') || 'Not scored'}
          </Text>
        </View>
        {state ? <Text style={[type.caption, { color: row.best ? colors.primary : colors.error }]}>{state}</Text> : null}
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textMuted} />
      </Pressable>
      {open ? (
        <View style={styles.roundBody}>
          {row.areas.length ? (
            <View style={styles.areas}>
              {row.areas.map(([name, v]) => (
                <View key={name} style={styles.area}>
                  <View style={styles.row}>
                    <Text style={[type.caption, { color: colors.textSecondary, flex: 1 }]}>{titleCase(name)}</Text>
                    <Text style={[type.caption, { color: colors.text }]}>{Math.round(v)}</Text>
                  </View>
                  <View style={[styles.bar, { backgroundColor: alpha(colors.text, 0.08) }]}><View style={{ height: 4, borderRadius: 2, width: `${Math.min(100, v)}%`, backgroundColor: AREA_COLORS[name] || colors.primary }} /></View>
                </View>
              ))}
            </View>
          ) : null}
          {row.pages.filter((p) => p.summary || row.pages.length > 1).map((p) => (
            <View key={p.page} style={{ gap: 2 }}>
              <Text style={[type.caption, { color: colors.textSecondary }]}>{pageName(p.page)}{p.overall != null ? ` · ${Math.round(p.overall)}` : ''}</Text>
              {p.summary ? <Text style={[type.small, { color: colors.text }]}>{p.summary}</Text> : null}
            </View>
          ))}
          {row.tasks.length ? (
            <View style={{ gap: 4 }}>
              <Text style={[type.caption, { color: colors.textSecondary }]}>Repairs after this round</Text>
              {row.tasks.map((t, i) => (
                <View key={i} style={styles.row}>
                  <Ionicons name="construct-outline" size={13} color={colors.textMuted} />
                  <Text style={[type.small, { color: colors.text, flex: 1 }]}>{OPS[t.op] || titleCase(String(t.op || 'changed').replace(/[-_]/g, ' '))} {t.name}{t.component ? ` (${t.component})` : ''}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function ForgeReport({ call, run, snap, updated, landscape }) {
  const { colors, type } = useUIKit();
  const md = useMarkdownStyles();
  const [report, setReport] = useState(undefined);
  const [open, setOpen] = useState(undefined);
  useEffect(() => {
    setReport(undefined);
    if (!updated) return undefined;
    let alive = true;
    call('workspace.forge.report', { runId: run.id }).then((r) => alive && setReport(r?.markdown || null), (e) => alive && setReport({ error: errText(e) }));
    return () => { alive = false; };
  }, [call, run.id, updated]);

  if (!snap) return <View style={styles.pad}><Skeleton height={90} /><Skeleton height={44} /><Skeleton height={44} /></View>;
  const rows = scoreRows(snap);
  const facts = scoreFacts(snap);
  const best = snap.best?.overall;
  const openRound = open === undefined ? rows.find((r) => r.best)?.round ?? rows[0]?.round : open;
  const left = (
    <>
      <View style={styles.hero}>
        <ScoreRing value={best ?? facts?.latest ?? 0} size={84} stroke={6} />
        <View style={styles.facts}>
          <Fact label="Best round" value={snap.best ? `Round ${snap.best.round}` : '–'} />
          <Fact label="Last change" value={facts?.delta ? `${facts.delta > 0 ? '+' : ''}${facts.delta}` : '–'} tone={facts?.delta > 0 ? colors.success : facts?.delta < 0 ? colors.error : undefined} />
          <Fact label="Independent" value={facts?.independent != null ? facts.independent.toFixed(1) : '–'} />
          <Fact label="Weakest" value={facts?.weakest ? `${titleCase(facts.weakest.area)} ${Math.round(facts.weakest.score)}` : '–'} />
        </View>
      </View>
      <ForgeScores snap={snap} startOpen />
    </>
  );
  const right = (
    <>
      <Text style={[type.smallStrong, styles.section, { color: colors.text }]}>Rounds</Text>
      {rows.length ? rows.map((r) => <Round key={r.round} row={r} pages={snap.pages} open={openRound === r.round} onToggle={() => setOpen(openRound === r.round ? null : r.round)} />)
        : <Text style={[type.small, styles.gutter, { color: colors.textMuted }]}>This build has not been scored.</Text>}
      <Text style={[type.smallStrong, styles.section, { color: colors.text }]}>Written report</Text>
      <View style={styles.gutter}>
        {!updated ? (
          <Text style={[type.small, { color: colors.textMuted }]} testID="forge-report-update">The written report needs a gateway update. Scores and rounds work without it.</Text>
        ) : report === undefined ? (
          <Skeleton height={80} />
        ) : report?.error ? (
          <Text style={[type.small, { color: colors.error }]}>{report.error}</Text>
        ) : report ? (
          <Markdown style={md}>{report}</Markdown>
        ) : (
          <Text style={[type.small, { color: colors.textMuted }]}>The report is written when a build finishes.</Text>
        )}
      </View>
    </>
  );
  return landscape ? (
    <View style={[styles.flex, { flexDirection: 'row' }]} testID="forge-report">
      <ScrollView style={styles.flex} contentContainerStyle={styles.end}>{left}</ScrollView>
      <ScrollView style={styles.flex} contentContainerStyle={styles.end}>{right}</ScrollView>
    </View>
  ) : (
    <ScrollView contentContainerStyle={styles.end} testID="forge-report">{left}{right}</ScrollView>
  );
}

const styles = themedStyles(() => ({
  flex: { flex: 1, minHeight: 0, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: SPACE.xs },
  center: { alignItems: 'center', justifyContent: 'center' },
  fill: { width: '100%', height: '100%' },
  pad: { padding: SPACE.md, gap: SPACE.md },
  end: { paddingBottom: SPACE.xxl },
  gutter: { paddingHorizontal: SPACE.md },
  video: { borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.md, overflow: 'hidden' },
  noVideo: { alignItems: 'center', gap: SPACE.sm, paddingHorizontal: SPACE.lg, maxWidth: 300 },
  replay: { padding: SPACE.md, gap: SPACE.sm },
  replayWide: { flexDirection: 'row', justifyContent: 'center', gap: SPACE.md, paddingVertical: SPACE.sm },
  replayControls: { gap: SPACE.xs },
  hero: { flexDirection: 'row', alignItems: 'center', gap: SPACE.lg, padding: SPACE.md },
  facts: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', rowGap: SPACE.sm },
  fact: { width: '50%', paddingRight: SPACE.sm },
  section: { paddingHorizontal: SPACE.md, paddingTop: SPACE.lg, paddingBottom: SPACE.sm },
  roundHead: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md, minHeight: 54, paddingHorizontal: SPACE.md },
  roundBody: { paddingHorizontal: SPACE.md, paddingBottom: SPACE.lg, gap: SPACE.md },
  areas: { flexDirection: 'row', flexWrap: 'wrap', columnGap: SPACE.lg, rowGap: SPACE.sm },
  area: { flexGrow: 1, flexBasis: 130, gap: 4 },
  bar: { height: 4, borderRadius: 2, overflow: 'hidden' },
}));
