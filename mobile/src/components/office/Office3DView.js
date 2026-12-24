/**
 * Office3DView — the 3D agent office on expo-gl, with its touch controls.
 *
 * The scene, the live feed and the camera all live outside React: this
 * component renders once and then only when the joystick's base appears. The
 * scene runs its own requestAnimationFrame loop on the GL context; fingers
 * reach it as method calls, and the joystick knob follows the thumb on the UI
 * thread.
 *
 * One gesture surface covers the view and gives every finger a role: in walk
 * mode a thumb landing in the lower left becomes the joystick, all others look
 * around. It never activates, so buttons above it keep working while a thumb
 * is on the stick.
 *
 * Nothing in here may take the app down: an error in the frame loop, in a finger
 * callback or in a UI-thread worklet stops the scene and is reported as 'error'
 * (the screen offers a retry).
 *
 * A GL context lost with the Android surface comes back through
 * onContextCreate: the scene is rebuilt and the camera put back.
 */
import React, { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { AppState, PixelRatio, Platform, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { glSurfaceFor } from '../../kg/kg-gl-surface';
import { nativeHaptic } from '../../lib/native-haptic';
import { officeLog } from '../../lib/office3d/office-log';
import { OfficeFeed } from '../../lib/office3d/office-feed';
import { STICK_RADIUS, createLookRouter, inStickZone, stickBase, stickVector } from '../../lib/office3d/touch';

let GLView = null;
let office = null;
let World = null;
let loadError = null;
/** The bundles are large: they load when the office is first opened. */
function load() {
  if (office || loadError) return !loadError;
  try {
    // eslint-disable-next-line global-require
    GLView = require('expo-gl').GLView;
    // eslint-disable-next-line global-require
    office = require('../../lib/office3d/generated/office3d');
    // eslint-disable-next-line global-require
    World = require('../../lib/mesh/generated/mesh3d').MeshWorldModel;
    office.registerOffice();
  } catch (e) {
    loadError = e;
  }
  return !loadError;
}
export const officeLib = () => (load() ? office : null);

const STICK_PAD = { left: 10, right: 0, top: 0, bottom: 10 };

export const Office3DView = memo(forwardRef(function Office3DView(
  { gateway, active, quality, lighting, reducedMotion, pad = STICK_PAD, insets, onEvent, onPick, style },
  ref,
) {
  const ok = load();
  const [size, setSize] = useState(null);
  const sizeRef = useRef({ w: 2, h: 2 });
  const sceneRef = useRef(null);
  const feedRef = useRef(null);
  const opts = useRef({});
  opts.current = { quality, lighting, reducedMotion, insets };
  const cbs = useRef({});
  cbs.current = { onEvent, onPick };
  const gw = useRef(gateway);
  gw.current = gateway;
  const emit = useCallback((type, a, b) => cbs.current.onEvent?.(type, a, b), []);
  /** Stop drawing and tell the screen; the first error is the one that counts. */
  const failed = useRef(false);
  const fail = useCallback((e) => {
    if (failed.current) return;
    failed.current = true;
    officeLog().problem(e);
    try { sceneRef.current?.setActive(false); } catch { /* the scene itself is broken */ }
    emit('error', e);
  }, [emit]);
  const guarded = useCallback((fn) => (...args) => {
    if (failed.current) return undefined;
    try { return fn(...args); } catch (e) { fail(e); return undefined; }
  }, [fail]);
  const failUI = useCallback((message) => fail(new Error(message)), [fail]);

  const feed = useCallback(() => {
    if (!feedRef.current) {
      const f = new OfficeFeed({ office, World, gateway: () => gw.current, onError: (e) => emit('feed-error', e), onLoaded: () => emit('feed-ok') });
      f.live.onAgents = (list) => emit('agents', list);
      f.live.onReviews = (rows) => emit('reviews', rows);
      f.live.onModel = (m) => emit('model', m);
      feedRef.current = f;
    }
    return feedRef.current;
  }, [emit]);

  useImperativeHandle(ref, () => ({
    get scene() { return sceneRef.current; },
    get live() { return feedRef.current?.live || null; },
    /** Run something on the scene; an error becomes the retry screen. */
    run: (fn) => guarded(() => (sceneRef.current ? fn(sceneRef.current) : undefined))(),
  }), [guarded]);

  // ── Running: on screen, app in front ─────────────────────────────────────
  const [front, setFront] = useState(AppState.currentState !== 'background');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setFront(s === 'active' || (Platform.OS === 'ios' && s === 'inactive')));
    return () => sub.remove();
  }, []);
  const running = !!active && front;
  const runningRef = useRef(running);
  runningRef.current = running;
  useEffect(() => { if (!failed.current) sceneRef.current?.setActive(running); }, [running]);
  // Leaving the app or the tab is not a crash, whatever happens next.
  useEffect(() => { officeLog().step(running ? 'overview' : 'background'); }, [running]);
  useEffect(() => () => officeLog().step('left'), []);
  const connected = gateway?.status === 'connected';
  useEffect(() => {
    if (!ok || !running || !connected) return undefined;
    const f = feed();
    f.start();
    return () => f.stop();
  }, [ok, running, connected, feed]);

  useEffect(() => { sceneRef.current?.setQuality(quality); }, [quality]);
  useEffect(() => {
    const s = sceneRef.current;
    if (s) s.setLighting(lighting === 'office' ? s.layout?.lighting || 'night' : lighting);
  }, [lighting]);
  useEffect(() => { if (insets) sceneRef.current?.setInsets(insets.top, insets.bottom); }, [insets]);

  useEffect(() => () => {
    feedRef.current?.stop();
    feedRef.current?.live.detach();
    try { sceneRef.current?.dispose(); } catch { /* context already gone */ }
    sceneRef.current = null;
    feedRef.current = null;
  }, []);

  // ── GL ───────────────────────────────────────────────────────────────────
  const onContextCreate = useCallback((gl) => {
    try {
      const old = sceneRef.current;
      const was = old ? { walk: old.rig.walking, p: old.camera.position.clone(), yaw: old.rig.yaw } : null;
      if (old) { try { old.dispose(); } catch { /* its context died with the surface */ } }
      const surface = glSurfaceFor(gl, { size: () => sizeRef.current });
      const o = opts.current;
      const live = feed().live;
      const scene = new office.NativeOfficeScene(
        { gl, canvas: surface.canvas, size: () => sizeRef.current, dpr: PixelRatio.get(), present: surface.present },
        {
          onProgress: (p) => { if (p === 0) officeLog().step('build'); emit('progress', p); },
          onReady: () => {
            if (was?.walk) {
              was.walk = false;
              scene.startWalk();
              scene.rig.walk(was.p.x, was.p.z, was.yaw);
            }
            officeLog().step(scene.rig.walking ? 'walking' : 'overview');
            emit('ready');
          },
          onError: fail,
          onMode: (m) => { officeLog().step(m === 'walk' ? 'walk' : m === 'follow' ? 'follow' : 'overview'); walking.value = m === 'walk' ? 1 : 0; if (m !== 'walk') dropStick(); emit('mode', m); },
          onRoom: (id, name) => emit('room', id, name),
          onNear: (id) => { if (id) nativeHaptic('selection'); emit('near', id); },
          onArrived: (id) => live.arrived(id),
          onReached: (p) => { nativeHaptic('light'); emit('reached', p); },
          onStep: () => { if (++steps.current % 2 === 0) nativeHaptic('selection'); },
        },
        { quality: o.quality, lighting: o.lighting === 'office' ? live.layout?.lighting || 'night' : o.lighting, reducedMotion: !!o.reducedMotion },
      );
      sceneRef.current = scene;
      if (o.insets) scene.setInsets(o.insets.top, o.insets.bottom);
      live.attach(scene);
      scene.setActive(runningRef.current);
      emit('scene', scene);
    } catch (e) {
      fail(e);
    }
  }, [emit, feed, fail]); // eslint-disable-line react-hooks/exhaustive-deps

  const steps = useRef(0);
  const w = useSharedValue(2);
  const h = useSharedValue(2);
  const onLayout = useCallback((e) => {
    const next = { w: Math.max(2, Math.round(e.nativeEvent.layout.width)), h: Math.max(2, Math.round(e.nativeEvent.layout.height)) };
    if (next.w < 4 || next.h < 4) return; // hidden tab
    const prev = sizeRef.current;
    sizeRef.current = next;
    w.value = next.w;
    h.value = next.h;
    setSize((s) => s || next);
    if (prev.w !== next.w || prev.h !== next.h) guarded(() => sceneRef.current?.resize())();
  }, [w, h, guarded]);

  // ── Fingers ──────────────────────────────────────────────────────────────
  const walking = useSharedValue(0);
  const stickId = useSharedValue(-1);
  const bx = useSharedValue(0);
  const by = useSharedValue(0);
  const t0 = useSharedValue(0);
  const far = useSharedValue(0);
  const kx = useSharedValue(0);
  const ky = useSharedValue(0);
  const shown = useSharedValue(0);
  const hot = useSharedValue(0);
  const padV = useSharedValue(pad);
  useEffect(() => { padV.value = pad; }, [pad, padV]);

  const router = useMemo(() => createLookRouter({
    mode: () => sceneRef.current?.rig.mode || 'orbit',
    size: () => sizeRef.current,
    orbitBy: (dx, dy) => sceneRef.current?.rig.orbitBy(dx, dy),
    lookBy: (dx, dy) => sceneRef.current?.rig.lookBy(dx, dy),
    zoomBy: (f) => sceneRef.current?.rig.zoomBy(f),
    panBy: (dx, dy, vh) => sceneRef.current?.rig.panBy(dx, dy, vh),
    fling: (x, y) => sceneRef.current?.rig.fling(x, y),
    grab: () => sceneRef.current?.rig.grab(),
    tap: (x, y) => cbs.current.onPick?.(sceneRef.current?.pick(x, y) || null, false),
    doubleTap: (x, y) => cbs.current.onPick?.(sceneRef.current?.pick(x, y) || null, true),
  }), []);
  const { tapAt, steer, stickDown, lookDown, lookMove, lookUp, lookCancel } = useMemo(() => ({
    tapAt: guarded((x, y) => cbs.current.onPick?.(sceneRef.current?.pick(x, y) || null, false)),
    steer: guarded((x, y, run) => {
      const rig = sceneRef.current?.rig;
      if (!rig) return;
      if ((x || y) && officeLog().last === 'stick') officeLog().step('walking');
      rig.move = { x, y, run: run || !!rig.runLock };
    }),
    stickDown: () => officeLog().step('stick'),
    lookDown: guarded((id, x, y) => router.down(id, x, y)),
    lookMove: guarded((id, x, y) => router.move(id, x, y)),
    lookUp: guarded((id, x, y) => router.up(id, x, y)),
    lookCancel: guarded(() => router.cancel()),
  }), [router, guarded]);
  const dropStick = useCallback(() => {
    stickId.value = -1;
    shown.value = withTiming(0, { duration: 140 });
    kx.value = 0;
    ky.value = 0;
    hot.value = 0;
    steer(0, 0, false);
  }, [stickId, shown, kx, ky, hot, steer]);

  const gesture = useMemo(() => {
    const letGo = () => {
      'worklet';
      stickId.value = -1;
      kx.value = withTiming(0, { duration: 90 });
      ky.value = withTiming(0, { duration: 90 });
      shown.value = withTiming(0, { duration: 180 });
      hot.value = 0;
      runOnJS(steer)(0, 0, false);
    };
    return Gesture.Manual()
      .onTouchesDown((e) => {
        'worklet';
        try {
          for (const t of e.changedTouches) {
            if (walking.value && stickId.value === -1 && inStickZone(t.x, t.y, w.value, h.value)) {
              stickId.value = t.id;
              const b = stickBase(t.x, t.y, w.value, h.value, padV.value);
              bx.value = b.x;
              by.value = b.y;
              t0.value = Date.now();
              far.value = 0;
              kx.value = 0;
              ky.value = 0;
              shown.value = withTiming(1, { duration: 80 });
              runOnJS(stickDown)();
            } else runOnJS(lookDown)(t.id, t.x, t.y);
          }
        } catch (err) { runOnJS(failUI)(String(err?.message || err)); }
      })
      .onTouchesMove((e) => {
        'worklet';
        try {
          for (const t of e.changedTouches) {
            if (t.id === stickId.value) {
              const v = stickVector(t.x - bx.value, t.y - by.value);
              kx.value = v.kx;
              ky.value = v.ky;
              hot.value = v.run ? 1 : 0;
              far.value = Math.max(far.value, Math.abs(v.x) + Math.abs(v.y));
              runOnJS(steer)(v.x, v.y, v.run);
            } else runOnJS(lookMove)(t.id, t.x, t.y);
          }
        } catch (err) { runOnJS(failUI)(String(err?.message || err)); }
      })
      .onTouchesUp((e) => {
        'worklet';
        try {
          for (const t of e.changedTouches) {
            if (t.id === stickId.value) {
              // A tap in the joystick zone is still a tap on the office.
              const tap = far.value === 0 && Date.now() - t0.value < 260;
              letGo();
              if (tap) runOnJS(tapAt)(t.x, t.y);
            } else runOnJS(lookUp)(t.id, t.x, t.y);
          }
        } catch (err) { runOnJS(failUI)(String(err?.message || err)); }
      })
      .onTouchesCancelled(() => {
        'worklet';
        try {
          if (stickId.value !== -1) letGo();
          runOnJS(lookCancel)();
        } catch (err) { runOnJS(failUI)(String(err?.message || err)); }
      });
  }, [steer, stickDown, lookDown, lookMove, lookUp, lookCancel, tapAt, failUI]); // eslint-disable-line react-hooks/exhaustive-deps

  // Between touches the stick waits, faded, where a thumb rests.
  const baseStyle = useAnimatedStyle(() => {
    const rx = (padV.value.left || 0) + STICK_RADIUS + 24;
    const ry = h.value - (padV.value.bottom || 0) - STICK_RADIUS - 24;
    const k = shown.value;
    return {
      opacity: walking.value ? 0.55 + 0.45 * k : 0,
      transform: [{ translateX: rx + (bx.value - rx) * k - STICK_RADIUS }, { translateY: ry + (by.value - ry) * k - STICK_RADIUS }],
    };
  });
  const ringStyle = useAnimatedStyle(() => ({ borderColor: hot.value ? 'rgba(227,193,101,0.95)' : 'rgba(255,255,255,0.34)' }));
  const knobStyle = useAnimatedStyle(() => ({ transform: [{ translateX: kx.value }, { translateY: ky.value }] }));

  // Web export: mouse wheel zoom, so it can be tried on a computer.
  const hostRef = useRef(null);
  useEffect(() => {
    const el = Platform.OS === 'web' ? hostRef.current : null;
    if (!el?.addEventListener) return undefined;
    const onWheel = (e) => { e.preventDefault(); sceneRef.current?.rig.zoomBy(Math.pow(1.0015, -Math.max(-200, Math.min(200, e.deltaY)))); };
    // A finished tap must not also become a click: it would land on the sheet the tap just opened.
    const noClick = (e) => { if (e.cancelable) e.preventDefault(); };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchend', noClick, { passive: false });
    return () => { el.removeEventListener('wheel', onWheel); el.removeEventListener('touchend', noClick); };
  }, []);

  useEffect(() => { if (!ok) emit('error', loadError); }, [ok, emit]);

  return (
    <View ref={hostRef} style={[styles.host, style]} onLayout={onLayout}>
      {ok && size ? <GLView style={StyleSheet.absoluteFill} msaaSamples={0} onContextCreate={onContextCreate} pointerEvents="none" /> : null}
      <GestureDetector gesture={gesture}>
        <View style={StyleSheet.absoluteFill} collapsable={false} testID="office-canvas" accessibilityLabel="3D office" accessibilityHint="Drag to look around, tap people and screens to open them">
          <Animated.View style={[styles.stick, baseStyle]} pointerEvents="none" testID="office-stick">
            <Animated.View style={[styles.ring, ringStyle]} />
            <Animated.View style={[styles.knob, knobStyle]} />
          </Animated.View>
        </View>
      </GestureDetector>
    </View>
  );
}));

const KNOB = 50;
const styles = StyleSheet.create({
  // Painted by the scene's own sky colour while the office builds.
  host: { flex: 1, overflow: 'hidden', backgroundColor: '#0b1220' },
  stick: { position: 'absolute', left: 0, top: 0, width: STICK_RADIUS * 2, height: STICK_RADIUS * 2, alignItems: 'center', justifyContent: 'center' },
  ring: { ...StyleSheet.absoluteFillObject, borderRadius: STICK_RADIUS, borderWidth: 2, backgroundColor: 'rgba(10,14,22,0.34)' },
  knob: { width: KNOB, height: KNOB, borderRadius: KNOB / 2, backgroundColor: 'rgba(246,241,228,0.92)' },
});
