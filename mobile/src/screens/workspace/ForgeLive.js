/**
 * ForgeLive — follow a UI Forge build the way the web's Live page does:
 *   Screens   newest (or any) round's screenshot with section / component / element
 *             boxes, desktop / phone, first screen / whole page; tap to zoom
 *   Compare   before / after slider between two rounds, or their difference
 *   Building  the page itself, growing while sections are being written
 * plus the score chart by round and the agents' log.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Image, PanResponder, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Modal, useSceneDimensions } from '../../lib/layout/use-layout';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Defs, G, Line, LinearGradient, Path, Rect, Stop, Text as SvgText } from 'react-native-svg';

import { EmptyState, IconButton, ProgressBar, RADIUS, SPACE, Skeleton, useUIKit } from '../../ui-kit';
import { FadeIn, LiveDot, Segments } from './ForgeControls';
import { FramedPage } from './WorkspacePreview';
import { assetFixJs, buildProgress, clock, lineTone, readableLines, shotOf, shotRounds, sitePath, splitLine } from './forge-model';
import { AREA_COLORS, boxesFor, chartModel, overlayGaps, overlayItems, scoreFacts } from './forge-overlay';
import { DEVICE_WIDTHS } from './workspace-model';
import { themedStyles } from '../../theme/themed-styles';

export const fileSource = (http, path) => (path ? { uri: `${http.origin}${path}`, headers: http.headers } : null);

const ROLE_COLORS = { Planner: '#b98cff', Coder: '#7aa2ff', Fixer: '#ffa94d', Judge: '#f2c94c', Repair: '#5ee0c1', System: '#a5adb8' };
const OVERLAYS = ['off', 'sections', 'components', 'elements'];
const titleCase = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// ── Screenshot with boxes ───────────────────────────────────────────

/** Remembers each picture's real height/width ratio once it has loaded. */
function useRatios() {
  const [ratios, setRatios] = useState({});
  const onLoad = useCallback((url) => (e) => {
    const s = e?.nativeEvent?.source || {};
    const t = e?.nativeEvent?.target || {};
    const w = s.width || t.naturalWidth;
    const h = s.height || t.naturalHeight;
    if (w && h) setRatios((r) => (r[url] ? r : { ...r, [url]: h / w }));
  }, []);
  return [ratios, onLoad];
}

const BoxLayer = React.memo(function BoxLayer({ items, gaps, docW, docH }) {
  const font = useUIKit().type.small.fontFamily;
  return (
    <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" viewBox={`0 0 ${docW} ${docH}`} preserveAspectRatio="none" pointerEvents="none">
      {items.map((it, i) => {
        const tick = Math.max(3, Math.min(14, it.w / 4, it.h / 4));
        const line = docW / 390;
        return (
          <G key={i}>
            <Rect x={it.x + 1} y={it.y + 1} width={Math.max(0, it.w - 2)} height={Math.max(0, it.h - 2)} rx={it.level ? 2 : 4} fill={it.color} fillOpacity={it.changed ? 0.2 : it.level ? 0 : 0.05} stroke={it.color} strokeWidth={line * (it.level === 2 ? 0.8 : 1.3)} strokeDasharray={it.level === 2 ? `${3 * line} ${3 * line}` : undefined} />
            {it.level === 1 ? (
              <Path stroke={it.color} strokeWidth={line * 2} fill="none" d={`M${it.x} ${it.y + tick}V${it.y}H${it.x + tick}M${it.x + it.w - tick} ${it.y}H${it.x + it.w}V${it.y + tick}M${it.x + it.w} ${it.y + it.h - tick}V${it.y + it.h}H${it.x + it.w - tick}M${it.x + tick} ${it.y + it.h}H${it.x}V${it.y + it.h - tick}`} />
            ) : null}
            {it.showLabel ? (
              <>
                <Rect x={it.x + 2} y={it.y + 2} width={it.label.length * it.fs * 0.58 + 10} height={it.fs + 8} rx={3} fill="#000" fillOpacity={0.72} />
                <SvgText fontFamily={font} x={it.x + 7} y={it.y + it.fs + 4} fontSize={it.fs} fontWeight="600" fill={it.color}>{it.label}</SvgText>
              </>
            ) : null}
          </G>
        );
      })}
      {gaps.map((g, i) => (
        <G key={`g${i}`}>
          <Path stroke="#fff" strokeOpacity={0.85} strokeWidth={docW / 500} d={`M${g.x} ${g.y1 + 1}V${g.y2 - 1}M${g.x - 5} ${g.y1 + 1}H${g.x + 5}M${g.x - 5} ${g.y2 - 1}H${g.x + 5}`} />
          <SvgText fontFamily={font} x={g.x + 8} y={(g.y1 + g.y2) / 2 + 5} fontSize={Math.max(9, docW / 75)} fill="#fff">{`${g.px}px`}</SvgText>
        </G>
      ))}
    </Svg>
  );
});

function Shot({ http, path, ratio, onLoad, children }) {
  const { colors, type, alpha } = useUIKit();
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [path]);
  return (
    <View style={{ width: '100%', aspectRatio: 1 / ratio, backgroundColor: alpha(colors.text, 0.04), alignItems: 'center', justifyContent: 'center' }}>
      {path && http.ready && !failed ? (
        <Image source={fileSource(http, path)} style={styles.fill} resizeMode="stretch" onLoad={onLoad} onError={() => setFailed(true)} accessibilityLabel="Screenshot of this round" />
      ) : (
        <Text style={[type.small, { color: colors.textMuted }]}>{failed ? "The screenshot didn't load" : 'No screenshot yet'}</Text>
      )}
      {failed ? null : children}
    </View>
  );
}

/** Full-screen picture: tap switches between fit-to-width and 2.5×, drag to look around. */
function Zoom({ http, path, ratio, caption, onClose, children }) {
  const { type } = useUIKit();
  const insets = useSafeAreaInsets();
  const { width, height } = useSceneDimensions();
  const [big, setBig] = useState(false);
  // a first-screen picture fits whole; a long page fits the width and scrolls
  const fit = ratio > 3 ? width : Math.min(width, (height - insets.top - insets.bottom - 44) / ratio);
  const w = big ? width * 2.5 : fit;
  return (
    <Modal visible transparent={false} animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}>
      <View style={[styles.zoom, { paddingTop: insets.top }]} testID="forge-zoom">
        <View style={styles.row}>
          <Text style={[type.smallStrong, { color: '#fff', flex: 1, paddingLeft: SPACE.lg }]} numberOfLines={1}>{caption}</Text>
          <IconButton icon={big ? 'contract-outline' : 'expand-outline'} tone="#fff" onPress={() => setBig((b) => !b)} accessibilityLabel={big ? 'Fit to the screen' : 'Zoom in'} />
          <IconButton icon="close" tone="#fff" onPress={onClose} accessibilityLabel="Close the picture" />
        </View>
        <ScrollView contentContainerStyle={styles.zoomPage} maximumZoomScale={4} minimumZoomScale={1}>
          <ScrollView horizontal scrollEnabled={big}>
            <Pressable onPress={() => setBig((b) => !b)} accessibilityLabel={big ? 'Fit to the screen' : 'Zoom in'}>
              <View style={{ width: w, height: w * ratio }}>
                <Image source={fileSource(http, path)} style={styles.fill} resizeMode="stretch" />
                {children}
              </View>
            </Pressable>
          </ScrollView>
        </ScrollView>
      </View>
    </Modal>
  );
}

// ── Compare ─────────────────────────────────────────────────────────

function Compare({ http, a, b, ratio, ratioB, onLoadA, onLoadB, diff }) {
  const { colors, type } = useUIKit();
  const [w, setW] = useState(0);
  const [at, setAt] = useState(0.5);
  const wRef = useRef(0);
  const dragging = useRef(false);
  const pan = useMemo(() => {
    const move = (e) => { if (wRef.current) setAt(Math.max(0, Math.min(1, e.nativeEvent.locationX / wRef.current))); };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      // sideways is ours, up/down still scrolls the page
      onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) > Math.abs(g.dy) && Math.abs(g.dx) > 3,
      onPanResponderTerminationRequest: () => !dragging.current,
      onPanResponderGrant: move,
      onPanResponderMove: (e, g) => { if (dragging.current || Math.abs(g.dx) > Math.abs(g.dy)) { dragging.current = true; move(e); } },
      onPanResponderRelease: () => { dragging.current = false; },
      onPanResponderTerminate: () => { dragging.current = false; },
    });
  }, []);
  const x = w * at;
  const tag = (r) => `Round ${r.round}${r.overall != null ? ` · ${Math.round(r.overall)}` : ''}`;
  return (
    <View
      style={{ width: '100%', aspectRatio: 1 / ratio, overflow: 'hidden', backgroundColor: '#000' }}
      onLayout={(e) => { wRef.current = e.nativeEvent.layout.width; setW(e.nativeEvent.layout.width); }}
      accessibilityRole="adjustable"
      accessibilityLabel={`${tag(a)} on the left, ${tag(b)} on the right`}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => setAt((v) => Math.max(0, Math.min(1, v + (e.nativeEvent.actionName === 'increment' ? 0.1 : -0.1))))}
      testID="forge-compare"
      {...pan.panHandlers}
    >
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Image source={fileSource(http, a.url)} style={styles.fill} resizeMode="stretch" onLoad={onLoadA} />
        <View style={[styles.compareTop, { left: diff ? 0 : x }, diff && { mixBlendMode: 'difference' }]}>
          <Image source={fileSource(http, b.url)} style={{ position: 'absolute', left: diff ? 0 : -x, top: 0, width: w, height: w * ratioB }} resizeMode="stretch" onLoad={onLoadB} />
        </View>
        {diff ? null : (
          <>
            <View style={[styles.compareBar, { left: x - 1, backgroundColor: colors.primary }]} />
            <View style={[styles.knob, { left: x - 17, borderColor: colors.primary }]}><Ionicons name="code-outline" size={16} color="#fff" /></View>
            {at > 0.2 ? <Text style={[type.caption, styles.tag, { left: 8 }]}>{tag(a)}</Text> : null}
            {at < 0.8 ? <Text style={[type.caption, styles.tag, { right: 8 }]}>{tag(b)}</Text> : null}
          </>
        )}
      </View>
    </View>
  );
}

// ── The page while it is being built ────────────────────────────────

/** The next build loads behind the current one and takes over when it has painted, so nothing flashes. */
function GrowingPage({ http, run, snap, device, width, height }) {
  const path = sitePath(run, snap.builtAt || undefined);
  const [shown, setShown] = useState(path);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const p = buildProgress(snap);
  const follow = p?.lastStem
    ? `;setTimeout(function(){try{var s=document.querySelector('[data-slot=${JSON.stringify(p.lastStem)}]');s=s&&(s.firstElementChild||s);if(s)s.scrollIntoView({behavior:'smooth',block:'center'})}catch(e){}},900);true;`
    : '';
  const frames = path === shown ? [path] : [shown, path];
  return (
    <View style={{ width, height }}>
      {frames.filter(Boolean).map((u) => (
        <View key={u} style={[StyleSheet.absoluteFill, u !== shown && { opacity: 0 }]} pointerEvents={u === shown ? 'auto' : 'none'}>
          <FramedPage
            source={fileSource(http, u)}
            width={width}
            height={height}
            deviceWidth={DEVICE_WIDTHS[device]}
            title="The site being built"
            pageJs={`${assetFixJs(run) || ''}${follow}`}
            onLoad={() => { if (u !== shown) { clearTimeout(timer.current); timer.current = setTimeout(() => setShown(u), 700); } }}
          />
        </View>
      ))}
    </View>
  );
}

// ── Viewer card ─────────────────────────────────────────────────────

function Stepper({ rounds, value, onChange, label }) {
  const { colors, type } = useUIKit();
  const i = rounds.findIndex((r) => r.round === value);
  const go = (d) => () => onChange(rounds[i + d].round);
  return (
    <View style={styles.row} accessibilityLabel={`${label || 'Round'} ${value}`}>
      <IconButton icon="chevron-back" disabled={i <= 0} onPress={go(-1)} accessibilityLabel="Earlier round" />
      <Text style={[type.smallStrong, { color: colors.text, minWidth: 56, textAlign: 'center' }]}>{label || 'Round'} {value}</Text>
      <IconButton icon="chevron-forward" disabled={i >= rounds.length - 1} onPress={go(1)} accessibilityLabel="Later round" />
    </View>
  );
}

export function ForgeViewer({ http, run, snap, round, onRound }) {
  const { colors, type, alpha } = useUIKit();
  const growing = run.live && snap.phase === 'slots' && Boolean(sitePath(run));
  const [picked, setPicked] = useState(null);
  const view = picked || (growing ? 'build' : 'screens');
  const [page, setPage] = useState(null);
  const [width, setWidth] = useState('1440');
  const [full, setFull] = useState(false);
  const [overlay, setOverlay] = useState('off');
  const [roundA, setRoundA] = useState(null);
  const [diff, setDiff] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [boxW, setBoxW] = useState(0);
  const [ratios, onRatio] = useRatios();

  const pageId = snap.pages.some((p) => p.id === page) ? page : snap.pages[0]?.id;
  const rounds = shotRounds(snap, pageId, width);
  const current = rounds.find((r) => r.round === round) || rounds.at(-1);
  const url = (r) => (r ? shotOf(snap, { page: pageId, width, round: r.round, full })?.url : null);
  const path = url(current);
  const fold = width === '390' ? 844 / 390 : 900 / 1440;
  const docW = Number(width);

  const boxes = current ? boxesFor(snap, current.round, pageId, width) : null;
  const ratio = ratios[path] || (full && boxes?.docH ? boxes.docH / docW : fold);
  const docH = docW * ratio;
  const items = useMemo(
    () => (boxes && overlay !== 'off' ? overlayItems(boxes, overlay, { w: docW, h: docH, full }, boxesFor(snap, boxes.round - 1, pageId, width)) : []),
    [snap.boxes, overlay, docW, docH, full, current?.round, pageId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const layer = items.length ? <BoxLayer items={items} gaps={overlay === 'elements' ? overlayGaps(items) : []} docW={docW} docH={docH} /> : null;

  const beforeB = rounds.filter((r) => r.round < (current?.round ?? 0));
  const a = beforeB.find((r) => r.round === roundA) || beforeB.at(-1);
  const canCompare = rounds.length > 1;
  const views = [
    ...(sitePath(run) ? [{ key: 'build', label: growing ? 'Building' : 'Site', dot: growing ? colors.success : undefined }] : []),
    { key: 'screens', label: 'Screens' },
    ...(canCompare ? [{ key: 'compare', label: 'Compare' }] : []),
  ];
  const progress = run.live ? buildProgress(snap) : null;
  const phone = width === '390';
  const frame = [styles.frame, { borderColor: alpha(colors.text, 0.12) }, phone && view !== 'build' && styles.framePhone];

  let content;
  if (view === 'build') {
    content = (
      <View style={frame} onLayout={(e) => setBoxW(e.nativeEvent.layout.width)}>
        {boxW && http.ready ? <GrowingPage http={http} run={run} snap={snap} device={phone ? 'mobile' : 'desktop'} width={boxW} height={Math.round(boxW * (phone ? 1.35 : 0.8))} /> : null}
      </View>
    );
  } else if (!current) {
    content = <EmptyState compact icon="camera-outline" title="No screenshots yet" message="They are taken after each round." />;
  } else if (view === 'compare' && a) {
    const ua = url(a);
    content = (
      <View style={frame}>
        <Compare http={http} a={{ ...a, url: ua }} b={{ ...current, url: path }} ratio={ratios[ua] || ratio} ratioB={ratio} onLoadA={onRatio(ua)} onLoadB={onRatio(path)} diff={diff} />
      </View>
    );
  } else {
    content = (
      <Pressable onPress={() => setZoomed(true)} accessibilityRole="button" accessibilityLabel="Open the picture full screen" testID="forge-shot">
        <View style={frame}><Shot http={http} path={path} ratio={ratio} onLoad={onRatio(path)}>{layer}</Shot></View>
      </Pressable>
    );
  }

  return (
    <View style={styles.viewer} testID="forge-viewer">
      <View style={styles.row}>
        <Segments options={views} value={view} onChange={setPicked} testID="forge-view" />
        <View style={styles.flex} />
        <IconButton icon={phone ? 'phone-portrait-outline' : 'desktop-outline'} onPress={() => setWidth(phone ? '1440' : '390')} accessibilityLabel={phone ? 'Phone size. Show desktop' : 'Desktop size. Show phone'} testID="forge-width" />
        {view !== 'build' ? <IconButton icon={full ? 'document-text-outline' : 'browsers-outline'} tone={full ? colors.primary : undefined} onPress={() => setFull((f) => !f)} accessibilityLabel={full ? 'Whole page. Show the first screen' : 'First screen. Show the whole page'} testID="forge-full" /> : null}
      </View>
      {snap.pages.length > 1 && view !== 'build' ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.grow0}>
          <Segments options={snap.pages.map((p) => ({ key: p.id, label: p.label || p.id }))} value={pageId} onChange={setPage} testID="forge-pages" />
        </ScrollView>
      ) : null}
      {progress ? (
        <View style={styles.progress} accessibilityRole="progressbar">
          <ProgressBar value={progress.done / progress.total} height={4} />
          <Text style={[type.caption, { color: colors.textSecondary }]}>
            {progress.done} of {progress.total} sections written{progress.next ? `, now ${progress.next.replace(/([a-z])([A-Z])/g, '$1 $2')}` : ''}
          </Text>
        </View>
      ) : null}
      {content}
      {view !== 'build' && current ? (
        <View style={[styles.row, styles.under]}>
          {view === 'compare' && a ? (
            <>
              <Stepper rounds={beforeB} value={a.round} onChange={setRoundA} label="From" />
              <Stepper rounds={rounds.slice(1)} value={current.round} onChange={onRound} label="To" />
              <View style={styles.flex} />
              <IconButton icon="contrast-outline" tone={diff ? colors.primary : undefined} onPress={() => setDiff((d) => !d)} accessibilityLabel={diff ? 'Show the slider' : 'Show only what changed'} testID="forge-diff" />
            </>
          ) : (
            <>
              <Stepper rounds={rounds} value={current.round} onChange={onRound} />
              <View style={styles.flex} />
              {boxes ? (
                <Pressable
                  onPress={() => setOverlay(OVERLAYS[(OVERLAYS.indexOf(overlay) + 1) % (boxes.elements ? 4 : 2)])}
                  accessibilityRole="button"
                  accessibilityLabel={`Boxes: ${overlay}. Change`}
                  testID="forge-overlay"
                  style={styles.overlayBtn}
                >
                  <Ionicons name="scan-outline" size={17} color={overlay === 'off' ? colors.textMuted : colors.primary} />
                  <Text style={[type.caption, { color: overlay === 'off' ? colors.textMuted : colors.primary }]}>{overlay === 'off' ? 'Boxes' : titleCase(overlay)}</Text>
                </Pressable>
              ) : null}
            </>
          )}
        </View>
      ) : null}
      {zoomed && path ? <Zoom http={http} path={path} ratio={ratio} caption={`${run.title}, round ${current.round}`} onClose={() => setZoomed(false)}>{layer}</Zoom> : null}
    </View>
  );
}

// ── Score chart ─────────────────────────────────────────────────────

const CHART_H = 168;

export function ForgeScores({ snap, round, onRound, startOpen = false }) {
  const { colors, type, alpha } = useUIKit();
  const [open, setOpen] = useState(startOpen);
  const [hidden, setHidden] = useState(() => new Set());
  const [w, setW] = useState(0);
  const font = type.small.fontFamily;
  const facts = scoreFacts(snap);
  const chart = useMemo(() => (w ? chartModel(snap, { width: w, height: CHART_H, hidden }) : null), [snap, w, hidden]);
  if (!facts) return null;
  const up = facts.delta > 0;
  const grid = alpha(colors.text, 0.08);
  const toggle = (a) => setHidden((h) => { const n = new Set(h); if (!n.delete(a)) n.add(a); return n; });
  return (
    <View style={[styles.card, { backgroundColor: alpha(colors.text, 0.035), borderColor: colors.borderSubtle }]} testID="forge-scores">
      <Pressable onPress={() => setOpen((o) => !o)} accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`Scores by round. Latest ${facts.latest}`} style={styles.cardHead}>
        <Text style={[type.smallStrong, { color: colors.text }]}>Scores</Text>
        <Text style={[type.smallStrong, { color: colors.primary }]}>{facts.latest}</Text>
        {facts.delta ? <Text style={[type.caption, { color: up ? colors.success : colors.error }]}>{up ? '+' : ''}{facts.delta}</Text> : null}
        <Text style={[type.caption, { color: colors.textMuted, flex: 1 }]} numberOfLines={1}>{facts.weakest ? `Weakest: ${facts.weakest.area} ${Math.round(facts.weakest.score)}` : ''}</Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} />
      </Pressable>
      {open ? (
        <View onLayout={(e) => setW(e.nativeEvent.layout.width)}>
          {chart ? (
            <View style={{ height: CHART_H }}>
              <Svg width={w} height={CHART_H} testID="forge-chart">
                <Defs><LinearGradient id="forgeOverall" x1="0" y1="0" x2="0" y2="1"><Stop offset="0" stopColor={colors.primary} stopOpacity="0.28" /><Stop offset="1" stopColor={colors.primary} stopOpacity="0" /></LinearGradient></Defs>
                {chart.ticks.map((t) => (
                  <G key={t.v}>
                    <Line x1={chart.pad.l} x2={w - chart.pad.r} y1={t.y} y2={t.y} stroke={grid} />
                    <SvgText fontFamily={font} x={chart.pad.l - 6} y={t.y + 4} textAnchor="end" fontSize="11" fill={colors.textMuted}>{t.v}</SvgText>
                  </G>
                ))}
                {chart.rounds.map((r) => (
                  <G key={r.round}>
                    {r.round === round ? <Line x1={r.x} x2={r.x} y1={chart.pad.t} y2={CHART_H - chart.pad.b} stroke={alpha(colors.primary, 0.5)} strokeDasharray="3 3" /> : null}
                    <SvgText fontFamily={font} x={r.x} y={CHART_H - 5} textAnchor="middle" fontSize="11" fontWeight={r.best ? '700' : '400'} fill={r.best ? colors.primary : r.rollback ? colors.error : colors.textMuted}>{`R${r.round}`}</SvgText>
                  </G>
                ))}
                {chart.lines.map((l) => (
                  <G key={l.area}>
                    <Path d={l.d} fill="none" stroke={l.color} strokeWidth={1.3} strokeOpacity={0.65} />
                    {l.independent ? <Path d={l.independent} fill="none" stroke={l.color} strokeWidth={1.1} strokeOpacity={0.5} strokeDasharray="4 4" /> : null}
                  </G>
                ))}
                {chart.rounds.length > 1 && chart.overall.includes('L') ? (
                  <Path d={`${chart.overall}L${chart.overall.split(/[ML]/).at(-1).split(',')[0]},${CHART_H - chart.pad.b}L${chart.overall.slice(1).split(',')[0]},${CHART_H - chart.pad.b}Z`} fill="url(#forgeOverall)" />
                ) : null}
                <Path d={chart.overall} fill="none" stroke={colors.primary} strokeWidth={2.6} strokeLinejoin="round" />
                <Path d={chart.independent} fill="none" stroke={colors.text} strokeWidth={1.8} strokeDasharray="6 5" />
                {chart.dots.map((d, i) => (
                  <Circle key={i} cx={d.x} cy={d.y} r={d.r} fill={d.kind === 'independent' ? colors.background : d.kind === 'rollback' ? colors.error : d.color || colors.primary} stroke={d.kind === 'independent' ? colors.text : colors.background} strokeWidth={1.5} />
                ))}
              </Svg>
              {chart.rounds.map((r) => (
                <Pressable key={r.round} onPress={() => onRound?.(r.round)} accessibilityRole="button" accessibilityLabel={`Show round ${r.round}`} style={[styles.roundHit, { left: r.x - 22 }]} />
              ))}
            </View>
          ) : <View style={{ height: CHART_H }} />}
          <View style={styles.legend}>
            <Legend color={colors.primary} label="Overall" />
            <Legend color={colors.text} label="Independent judge" dashed />
            {(chart?.areas || []).map((a) => <Legend key={a} color={AREA_COLORS[a] || '#aaaaaa'} label={titleCase(a)} off={hidden.has(a)} onPress={() => toggle(a)} />)}
          </View>
        </View>
      ) : null}
    </View>
  );
}

function Legend({ color, label, dashed, off, onPress }) {
  const { colors, type } = useUIKit();
  const body = (
    <>
      <View style={[styles.legendLine, { borderColor: color, borderStyle: dashed ? 'dashed' : 'solid' }]} />
      <Text style={[type.caption, { color: colors.textSecondary }]}>{label}</Text>
    </>
  );
  if (!onPress) return <View style={styles.legendItem}>{body}</View>;
  return <Pressable onPress={onPress} hitSlop={{ top: 8, bottom: 8 }} accessibilityRole="switch" accessibilityState={{ checked: !off }} accessibilityLabel={label} style={[styles.legendItem, off && { opacity: 0.35 }]}>{body}</Pressable>;
}

// ── Agents' log ─────────────────────────────────────────────────────

const LogLine = React.memo(function LogLine({ line, last, fresh }) {
  const { colors, type, alpha } = useUIKit();
  const { role, text } = splitLine(line);
  const tone = lineTone(line);
  const c = tone === 'danger' ? colors.error : tone === 'warning' ? colors.warning : ROLE_COLORS[role];
  const body = (
    <View style={styles.line}>
      <View style={styles.rail}>
        <View style={[styles.railDot, { backgroundColor: c }]} />
        {last ? null : <View style={[styles.railLine, { backgroundColor: alpha(colors.text, 0.1) }]} />}
      </View>
      <View style={styles.lineBody}>
        <View style={styles.row}>
          <Text style={[type.caption, { color: c, flex: 1 }]}>{role}</Text>
          <Text style={[type.caption, { color: colors.textMuted, fontVariant: ['tabular-nums'] }]}>{clock(line.at)}</Text>
        </View>
        <Text style={[tone === 'neutral' ? type.small : type.smallStrong, { color: tone === 'danger' ? colors.error : colors.text }]}>{text}</Text>
        {line.detail ? <Text style={[type.caption, { color: colors.textMuted }]} numberOfLines={3}>{line.detail}</Text> : null}
      </View>
    </View>
  );
  return fresh ? <FadeIn>{body}</FadeIn> : body;
});

export function ForgeLive({ http, run, snap, error, landscape }) {
  const { colors, type } = useUIKit();
  const [round, setRound] = useState(null); // null = follow the newest
  const [role, setRole] = useState('all');
  const [away, setAway] = useState(false);
  const list = useRef(null);
  const all = useMemo(() => readableLines(snap?.lines), [snap?.lines]);
  const roles = useMemo(() => [...new Set(all.map((l) => splitLine(l).role))], [all]);
  const lines = useMemo(() => all.filter((l) => role === 'all' || splitLine(l).role === role).reverse(), [all, role]);
  const seen = useRef(0);
  const firstCount = useRef(null);
  if (snap && firstCount.current === null) firstCount.current = all.length;
  if (!away) seen.current = all.length;
  const unseen = all.length - seen.current;

  if (!snap) {
    return error
      ? <EmptyState tone="danger" icon="alert-circle-outline" title="Couldn't load this build" message={error} />
      : <View style={styles.loading}><Skeleton height={30} width={180} /><Skeleton height={220} /><Skeleton height={44} /><Skeleton height={44} /></View>;
  }
  const top = (
    <>
      <ForgeViewer http={http} run={run} snap={snap} round={round} onRound={setRound} />
      <ForgeScores snap={snap} round={round} onRound={setRound} />
    </>
  );
  const logHead = (
    <View>
      <View style={[styles.row, styles.logHead]}>
        {run.live ? <LiveDot /> : null}
        <Text style={[type.smallStrong, { color: colors.text, flex: 1 }]}>{run.live ? 'Happening now' : 'What the agents did'}</Text>
        <Text style={[type.caption, { color: colors.textMuted }]}>{all.length} steps</Text>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: SPACE.md }}>
        <Segments options={[{ key: 'all', label: 'All' }, ...roles.map((r) => ({ key: r, label: r, dot: ROLE_COLORS[r] }))]} value={role} onChange={setRole} testID="forge-roles" />
      </ScrollView>
    </View>
  );
  const log = (
    <View style={styles.flex}>
      <FlatList
        ref={list}
        data={lines}
        keyExtractor={(l, i) => `${lines.length - i}`}
        renderItem={({ item, index }) => <LogLine line={item} last={index === lines.length - 1} fresh={run.live && lines.length - index > firstCount.current} />}
        ListHeaderComponent={landscape ? logHead : <>{top}{logHead}</>}
        contentContainerStyle={{ paddingBottom: SPACE.xxl }}
        initialNumToRender={14}
        onScroll={(e) => { const far = e.nativeEvent.contentOffset.y > 240; if (far !== away) setAway(far); }}
        scrollEventThrottle={64}
        testID="forge-log"
      />
      {away && unseen > 0 ? (
        <Pressable onPress={() => list.current?.scrollToOffset({ offset: 0, animated: true })} accessibilityRole="button" style={[styles.jump, { backgroundColor: colors.primary }]}>
          <Ionicons name="arrow-up" size={14} color={colors.background} />
          <Text style={[type.smallStrong, { color: colors.background }]}>{unseen} new</Text>
        </Pressable>
      ) : null}
    </View>
  );
  return (
    <View style={[styles.flex, landscape && styles.split]} testID="forge-live">
      {landscape ? <ScrollView style={[styles.splitLeft, { borderRightColor: colors.borderSubtle }]} contentContainerStyle={{ paddingBottom: SPACE.lg }}>{top}</ScrollView> : null}
      {log}
    </View>
  );
}

const styles = themedStyles(() => ({
  flex: { flex: 1, minHeight: 0, minWidth: 0 },
  grow0: { flexGrow: 0 },
  fill: { width: '100%', height: '100%' },
  row: { flexDirection: 'row', alignItems: 'center' },
  loading: { padding: SPACE.md, gap: SPACE.md },
  split: { flexDirection: 'row' },
  splitLeft: { flexGrow: 0, flexShrink: 0, width: '50%', borderRightWidth: StyleSheet.hairlineWidth },
  viewer: { paddingHorizontal: SPACE.md, paddingTop: SPACE.xs },
  frame: { borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.md, overflow: 'hidden' },
  framePhone: { width: '72%', alignSelf: 'center', borderRadius: RADIUS.xl },
  under: { marginHorizontal: -SPACE.sm },
  overlayBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: SPACE.sm },
  progress: { gap: 5, paddingBottom: SPACE.sm },
  compareTop: { position: 'absolute', top: 0, bottom: 0, right: 0, overflow: 'hidden' },
  compareBar: { position: 'absolute', top: 0, bottom: 0, width: 2 },
  knob: { position: 'absolute', top: '50%', marginTop: -17, width: 34, height: 34, borderRadius: 17, borderWidth: 1.5, backgroundColor: 'rgba(0,0,0,0.72)', alignItems: 'center', justifyContent: 'center' },
  tag: { position: 'absolute', top: 8, color: '#fff', backgroundColor: 'rgba(0,0,0,0.66)', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, overflow: 'hidden' },
  zoom: { flex: 1, backgroundColor: '#000' },
  zoomPage: { flexGrow: 1, justifyContent: 'center', alignItems: 'center' },
  card: { marginHorizontal: SPACE.md, marginTop: SPACE.xs, borderRadius: RADIUS.md, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, minHeight: 44, paddingHorizontal: SPACE.md },
  roundHit: { position: 'absolute', top: 0, bottom: 0, width: 44 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: SPACE.md, paddingHorizontal: SPACE.md, paddingBottom: SPACE.sm },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 28 },
  legendLine: { width: 14, borderTopWidth: 2 },
  logHead: { gap: SPACE.sm, paddingHorizontal: SPACE.md, paddingTop: SPACE.lg },
  line: { flexDirection: 'row', paddingHorizontal: SPACE.md },
  rail: { width: 18, alignItems: 'center', paddingTop: 5 },
  railDot: { width: 7, height: 7, borderRadius: 4 },
  railLine: { flex: 1, width: 1, marginTop: 4 },
  lineBody: { flex: 1, gap: 1, paddingLeft: SPACE.sm, paddingBottom: SPACE.md },
  jump: { position: 'absolute', top: SPACE.sm, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: SPACE.lg, borderRadius: 17 },
}));
