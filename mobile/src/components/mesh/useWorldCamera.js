/**
 * useWorldCamera — the 2D mesh map's camera on the UI thread.
 *
 * lib/mesh/camera-control.js is the camera (pure maths, unit-tested); this hook
 * feeds it fingers and frames on the UI thread and publishes the result as one
 * shared value, `view` = { k, x, y } (screen = world·k + (x, y)). Layers move
 * by reading `view` in their animated styles, so neither a pan, a pinch, a
 * throw nor a flight renders React.
 *
 * React hears about the camera only when there is something to draw: `subscribe`
 * listeners get (cam, rest) when it comes to rest, when the view runs out of
 * the cached station picture mid-move, or when the fingers hold still at a new
 * zoom.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PixelRatio } from 'react-native';
import { Gesture } from 'react-native-gesture-handler';
import { runOnJS, runOnUI, useFrameCallback, useSharedValue } from 'react-native-reanimated';

import {
  MODE, PICKUP_MS, createCamera, flyCamera, placeCamera, screenToWorld, stepCamera, touchDown, touchMove, touchUp, zoomCamera,
} from '../../lib/mesh/camera-control';
import { covers, snapToGrid } from '../../lib/mesh/raster-plan';
import { segAt } from '../../lib/mesh/walk';
import { createPace, notePace } from '../../lib/mesh/pace';

const HOLD_REDRAW_MS = 160;
const REDRAW_GAP_MS = 180;
const LONG_PRESS_MS = 620;

export function useWorldCamera({
  minK = 0.05, maxK = 4, bounds = null, drawn = null, running = true, reduceMotion = false,
  onTap, onLongPress, onDoubleTap, onGesture, onLasso, lasso = false, onAgentDrag, onPickUp, dragRadius = 24, zones = null,
} = {}) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [ready, setReady] = useState(false);

  const state = useSharedValue(createCamera());
  const view = useSharedValue({ k: 1, x: 0, y: 0 });
  /** Wall-clock ms on the display's own beat; walkers, packets and pulses read it. */
  const clock = useSharedValue(Date.now());
  const pace = useSharedValue(createPace());
  /** 0 normal · 1 the phone is struggling (hot / Low Power Mode) · 2 badly. */
  const strain = useSharedValue(0);
  const meter = useSharedValue({ on: false, n: 0, t0: 0, worst: 0 });
  const raster = useSharedValue(null);
  const followSeg = useSharedValue(null);
  const aux = useSharedValue({ offset: null, askedAt: 0, heldK: 0, take: 0, armed: false, idx: -1, zone: -1 });
  const pointer = useSharedValue({ x0: 0, y0: 0, x: 0, y: 0, on: 0 }); // 1 drag · 2 lasso
  const targets = useSharedValue({ segs: [] });
  const cfg = useSharedValue({ lasso: false, dragRadius, zones: [], drawn: null, pr: PixelRatio.get() });

  const targetKeys = useRef([]);
  const zoneList = useRef([]);
  const camRef = useRef(null); // last camera JS was told about
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const listeners = useRef(new Set());
  const meterCb = useRef(null);
  const cbs = useRef({});
  cbs.current = { onTap, onLongPress, onDoubleTap, onGesture, onLasso, onAgentDrag, onPickUp };

  // ── Settings → UI thread ─────────────────────────────────────────────────
  useEffect(() => {
    runOnUI((o) => {
      'worklet';
      Object.assign(state.value, o);
    })({ w: size.w, h: size.h, minK, maxK, bounds, reduce: !!reduceMotion });
  }, [size, minK, maxK, bounds, reduceMotion, state]);
  useEffect(() => {
    zoneList.current = zones || [];
    cfg.value = { lasso: !!lasso, dragRadius, zones: (zones || []).map((z) => [z.x, z.y, z.w, z.h]), drawn, pr: PixelRatio.get() };
  }, [lasso, dragRadius, zones, drawn, cfg]);

  // ── UI thread → React ────────────────────────────────────────────────────
  const told = useCallback((cam, rest) => {
    camRef.current = cam;
    for (const fn of [...listeners.current]) fn(cam, rest);
  }, []);
  const subscribe = useCallback((fn) => {
    listeners.current.add(fn);
    if (camRef.current) fn(camRef.current, true);
    return () => listeners.current.delete(fn);
  }, []);
  const gestured = useCallback((kind) => cbs.current.onGesture?.(kind), []);
  const tapped = useCallback((kind, x, y, cam) => {
    camRef.current = cam;
    cbs.current[kind]?.(x, y);
  }, []);
  const lassoed = useCallback((x0, y0, x1, y1, cam) => {
    camRef.current = cam;
    cbs.current.onLasso?.(x0, y0, x1, y1);
  }, []);
  const dragged = useCallback((phase, idx, zone, x, y, cam) => {
    camRef.current = cam;
    const key = targetKeys.current[idx];
    if (key) cbs.current.onAgentDrag?.(phase, key, zoneList.current[zone] || null, x, y);
  }, []);
  const pickedUp = useCallback(() => cbs.current.onPickUp?.(), []);
  const measured = useCallback((fps, worst) => meterCb.current?.(fps, worst), []);

  // ── Frame loop ───────────────────────────────────────────────────────────
  const onFrame = useCallback((info) => {
    'worklet';
    const A = aux.value;
    const wall = Date.now();
    // The display's timestamps are even; Date.now() is not. Keep the wall clock
    // but take its beat from the display.
    if (A.offset === null || Math.abs(info.timestamp + A.offset - wall) > 40) A.offset = wall - info.timestamp;
    const now = info.timestamp + A.offset;
    const dt = info.timeSincePreviousFrame || 16;
    clock.value = now;
    const lvl = notePace(pace.value, dt);
    if (lvl !== strain.value) strain.value = lvl;
    const M = meter.value;
    if (M.on) {
      if (!M.t0) { M.t0 = info.timestamp; M.n = 0; M.worst = 0; } else {
        M.n += 1;
        M.worst = Math.max(M.worst, dt);
        if (info.timestamp - M.t0 >= 500) {
          runOnJS(measured)((M.n * 1000) / (info.timestamp - M.t0), M.worst);
          M.t0 = info.timestamp; M.n = 0; M.worst = 0;
        }
      }
    }

    const S = state.value;
    if (!S.ready) return;
    const did = stepCamera(S, now, dt, followSeg.value ? segAt(followSeg.value, now) : null);
    const R = raster.value;
    const C = cfg.value;
    if (did === 2) {
      const p = snapToGrid(S, R, C.pr);
      S.x = p.x;
      S.y = p.y;
      runOnJS(told)({ k: S.k, x: S.x, y: S.y }, true);
      A.askedAt = now;
    }
    if (did) view.value = { k: S.k, x: S.x, y: S.y };
    if (S.mode !== MODE.IDLE && now - A.askedAt > REDRAW_GAP_MS && C.drawn && R) {
      const cam = { k: S.k, x: S.x, y: S.y };
      const held = S.mode === MODE.TOUCH && now - S.touchedAt > HOLD_REDRAW_MS && Math.abs(S.k / R.k - 1) > 0.01 && A.heldK !== S.k;
      if (held || !covers(R, cam, S, C.drawn)) {
        A.askedAt = now;
        if (held) A.heldK = S.k;
        runOnJS(told)(cam, held);
      }
    }
    // Held an agent long enough: the next move carries it.
    if (S.mode === MODE.TOUCH && !S.moved && !A.armed && A.idx >= 0 && wall - S.downAt >= PICKUP_MS) {
      A.armed = true;
      runOnJS(pickedUp)();
    }
  }, [aux, cfg, clock, followSeg, measured, meter, pace, pickedUp, raster, state, strain, told, view]);
  const frame = useFrameCallback(onFrame, false);
  useEffect(() => { frame.setActive(!!running); }, [running, frame, onFrame]);

  // ── Fingers ──────────────────────────────────────────────────────────────
  const gesture = useMemo(() => {
    const snap = (S) => {
      'worklet';
      return { k: S.k, x: S.x, y: S.y };
    };
    const zoneUnder = (S, x, y) => {
      'worklet';
      const w = screenToWorld(S, x, y);
      const zs = cfg.value.zones;
      for (let i = 0; i < zs.length; i++) {
        const z = zs[i];
        if (w.x >= z[0] - z[2] && w.x <= z[0] + z[2] && w.y >= z[1] - z[3] && w.y <= z[1] + z[3]) return i;
      }
      return -1;
    };
    const fingers = Gesture.Manual()
      .onTouchesDown((e, gm) => {
        const S = state.value;
        const A = aux.value;
        const first = S.fingers === 0;
        if (A.take) return; // a drag / lasso owns this touch
        touchDown(S, e.allTouches, Date.now());
        view.value = snap(S);
        A.armed = false;
        A.idx = -1;
        if (!first || cfg.value.lasso) {
          if (e.allTouches.length > 1) { gm.activate(); runOnJS(gestured)('pinch'); }
          return;
        }
        runOnJS(gestured)('touch');
        // Which agent is under the finger (body centre, 18 world px up)?
        const t = e.allTouches[0];
        const segs = targets.value.segs;
        let best = cfg.value.dragRadius * cfg.value.dragRadius;
        for (let i = 0; i < segs.length; i++) {
          const p = segAt(segs[i], clock.value);
          const ddx = p.x * S.k + S.x - t.x;
          const ddy = (p.y - 18) * S.k + S.y - t.y;
          const d = ddx * ddx + ddy * ddy;
          if (d <= best) { best = d; A.idx = i; }
        }
      })
      .onTouchesMove((e, gm) => {
        const S = state.value;
        const A = aux.value;
        const t = e.allTouches[0];
        if (!t) return;
        if (A.take) {
          pointer.value = { ...pointer.value, x: t.x, y: t.y };
          if (A.take === 1) {
            const z = zoneUnder(S, t.x, t.y);
            if (z !== A.zone) { A.zone = z; runOnJS(dragged)('hover', A.idx, z, t.x, t.y, snap(S)); }
          }
          return;
        }
        if (touchMove(S, e.allTouches, Date.now())) {
          gm.activate();
          const take = cfg.value.lasso ? 2 : A.armed && A.idx >= 0 ? 1 : 0;
          if (take) {
            S.panning = false; // the map stays put under a drag / lasso
            A.take = take;
            A.zone = -1;
            pointer.value = { x0: S.down.x, y0: S.down.y, x: t.x, y: t.y, on: take };
            if (take === 1) {
              A.zone = zoneUnder(S, t.x, t.y);
              runOnJS(dragged)('start', A.idx, A.zone, t.x, t.y, snap(S));
            }
            return;
          }
          runOnJS(gestured)('pan');
        }
        view.value = snap(S);
      })
      .onTouchesUp((e, gm) => {
        const S = state.value;
        const A = aux.value;
        const left = [];
        for (const t of e.allTouches) {
          let lifted = false;
          for (const c of e.changedTouches) if (c.id === t.id) lifted = true;
          if (!lifted) left.push(t);
        }
        if (A.take) {
          if (left.length) return;
          const t = e.changedTouches[0] || pointer.value;
          if (A.take === 1) runOnJS(dragged)('end', A.idx, zoneUnder(S, t.x, t.y), t.x, t.y, snap(S));
          else runOnJS(lassoed)(pointer.value.x0, pointer.value.y0, t.x, t.y, snap(S));
          A.take = 0;
          pointer.value = { ...pointer.value, on: 0 };
        }
        const active = S.moved;
        touchUp(S, left, Date.now());
        if (left.length) return;
        runOnJS(gestured)('end');
        if (active) gm.end();
        else gm.fail();
      })
      .onTouchesCancelled((e, gm) => {
        const S = state.value;
        const A = aux.value;
        if (A.take === 1) runOnJS(dragged)('cancel', A.idx, -1, 0, 0, snap(S));
        A.take = 0;
        pointer.value = { ...pointer.value, on: 0 };
        S.samples = [];
        touchUp(S, [], Date.now());
        gm.fail();
      });

    const point = (kind) => (e, ok) => {
      'worklet';
      const S = state.value;
      if (ok && !S.caught) runOnJS(tapped)(kind, e.x, e.y, snap(S));
    };
    const tap = Gesture.Tap().maxDistance(10).onEnd(point('onTap'));
    const doubleTap = Gesture.Tap().numberOfTaps(2).maxDelay(240).maxDistance(16).onEnd(point('onDoubleTap'));
    const longPress = Gesture.LongPress().minDuration(LONG_PRESS_MS).maxDistance(10).onStart((e) => {
      const S = state.value;
      if (!S.moved && !aux.value.take) runOnJS(tapped)('onLongPress', e.x, e.y, snap(S));
    });
    return Gesture.Simultaneous(fingers, Gesture.Exclusive(doubleTap, longPress, tap));
  }, [aux, cfg, clock, dragged, gestured, lassoed, pointer, state, tapped, targets, view]);

  // ── Commands ─────────────────────────────────────────────────────────────
  /** Put the camera somewhere at once (first fit, rotation). */
  const place = useCallback((k, x, y) => {
    runOnUI(() => {
      'worklet';
      placeCamera(state.value, k, x, y);
      view.value = { k, x, y };
    })();
    setReady(true);
    told({ k, x, y }, true);
  }, [state, view, told]);

  /** Fly the view centre to a world point. `user`: asked for by a tap, not by a director. */
  const flyTo = useCallback((wx, wy, k, ms = 520, { user = false } = {}) => {
    runOnUI(() => {
      'worklet';
      const S = state.value;
      const was = S.mode;
      flyCamera(S, wx, wy, k ?? S.k, ms, clock.value, { hop: !user && ms < 400, force: user });
      if (S.reduce && was !== MODE.TOUCH) {
        view.value = { k: S.k, x: S.x, y: S.y };
        runOnJS(told)({ k: S.k, x: S.x, y: S.y }, true);
      }
    })();
  }, [state, view, clock, told]);

  /** Zoom by `factor` about a screen point (default: the view centre). */
  const zoomBy = useCallback((factor, sx, sy, ms = 240) => {
    const { w, h } = sizeRef.current;
    const px = sx ?? w / 2;
    const py = sy ?? h / 2;
    runOnUI(() => {
      'worklet';
      zoomCamera(state.value, factor, px, py, ms, clock.value);
    })();
  }, [state, clock]);

  /** Frame a world box with margins for the HUD chrome. Returns the zoom. */
  const fitBox = useCallback((box, { padX = 16, padLeft, padRight, padTop = 16, padBottom = 16, ms = 0 } = {}) => {
    const { w, h } = sizeRef.current;
    if (!box || !w || !h) return null;
    const pl = padLeft ?? padX;
    const pr = padRight ?? padX;
    const availW = Math.max(40, w - pl - pr);
    const availH = Math.max(40, h - padTop - padBottom);
    const k = Math.max(minK, Math.min(maxK, Math.min(availW / Math.max(1, box.maxX - box.minX), availH / Math.max(1, box.maxY - box.minY))));
    const x = pl + availW / 2 - ((box.minX + box.maxX) / 2) * k;
    const y = padTop + availH / 2 - ((box.minY + box.maxY) / 2) * k;
    if (ms > 0 && camRef.current) flyTo((w / 2 - x) / k, (h / 2 - y) / k, k, ms, { user: true });
    else place(k, x, y);
    return k;
  }, [flyTo, maxK, minK, place]);

  /** Follow an agent: `seg` is its walk (lib/mesh/walk.js); null stops. */
  const follow = useCallback((seg, k) => {
    followSeg.value = seg;
    runOnUI(() => {
      'worklet';
      const S = state.value;
      if (!seg) { S.follow = null; return; }
      if (!S.follow) { S.follow = { lk: Math.log(k) }; S.touchedAt = -1e9; }
    })();
  }, [followSeg, state]);

  /** The agents a held finger can pick up: keys + their walks. */
  const setDragTargets = useCallback((keys, segs) => {
    targetKeys.current = keys;
    targets.value = { segs };
  }, [targets]);

  /** The station picture now on screen (set by the layer that draws it). */
  const setRaster = useCallback((r) => { raster.value = r; }, [raster]);

  /** fps readout: `cb(fps, worstFrameMs)` twice a second, null to stop. */
  const watchFps = useCallback((cb) => {
    meterCb.current = cb;
    meter.value = { on: !!cb, n: 0, t0: 0, worst: 0 };
  }, [meter]);

  const get = useCallback(() => camRef.current, []);
  const toWorld = useCallback((sx, sy) => (camRef.current ? screenToWorld(camRef.current, sx, sy) : null), []);
  const onLayout = useCallback((e) => {
    const { width, height } = e.nativeEvent.layout;
    setSize((s) => (s.w === width && s.h === height ? s : { w: width, h: height }));
  }, []);

  return useMemo(() => ({
    size, ready, onLayout, gesture, view, clock, strain, pointer, get, toWorld, subscribe,
    place, flyTo, zoomBy, fitBox, follow, setDragTargets, setRaster, watchFps,
  }), [size, ready, onLayout, gesture, view, clock, strain, pointer, get, toWorld, subscribe, place, flyTo, zoomBy, fitBox, follow, setDragTargets, setRaster, watchFps]);
}
