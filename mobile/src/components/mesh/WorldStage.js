/**
 * WorldStage — the moving floor of the 2D mesh map.
 *
 *   WorldLayer      a zero-size view that carries the live camera as its
 *                   transform (UI thread). Children live in world px.
 *   StationPicture  the station (~2 000 vector shapes) drawn once into a picture
 *                   a bit larger than the screen. Pan and pinch only move the
 *                   picture; lib/mesh/raster-plan.js says when to redraw it. Its
 *                   own placement is a plain React style, so a new picture and
 *                   its position reach the screen in the same frame: no jump.
 */
import React, { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import Svg, { G } from 'react-native-svg';

import { planRaster } from '../../lib/mesh/raster-plan';
import { Auditor, HeatLayer, StationLayer } from './IsoWorld';

export function WorldLayer({ view, children }) {
  const live = useAnimatedStyle(() => {
    const c = view.value;
    return { transform: [{ translateX: c.x }, { translateY: c.y }, { scale: c.k }] };
  });
  return <Animated.View style={[styles.world, live]} collapsable={false} pointerEvents="none">{children}</Animated.View>;
}

export const StationPicture = memo(function StationPicture({ cam, size, drawn, station, district, islands, activeZones, heatBlobs, reviewActive }) {
  const { subscribe, get, setRaster } = cam;
  const [raster, setPicture] = useState(null);
  const env = useRef({});
  env.current = { size, drawn };
  useEffect(() => subscribe((c, rest) => setPicture((cur) => planRaster(cur, c, env.current.size, env.current.drawn, rest))), [subscribe]);
  // Rotated, or the world grew: the old picture no longer fits.
  const fitted = useRef({ size, drawn });
  useEffect(() => {
    if (fitted.current.size === size && fitted.current.drawn === drawn) return;
    fitted.current = { size, drawn };
    if (get()) setPicture(planRaster(null, get(), size, drawn, true));
  }, [size, drawn, get]);
  useLayoutEffect(() => { setRaster(raster); }, [raster, setRaster]);
  if (!raster) return null;
  const { k, x0, y0, w, h } = raster;
  return (
    <View style={[styles.picture, { width: w, height: h, transform: [{ translateX: x0 }, { translateY: y0 }, { scale: 1 / k }] }]}>
      <Svg width={w} height={h}>
        <G transform={`translate(${-x0 * k} ${-y0 * k}) scale(${k})`}>
          <StationLayer station={station} district={district} islands={islands} activeZones={activeZones} activeRooms={activeZones} showSigns={k >= 0.8} />
          <HeatLayer blobs={heatBlobs} />
          <Auditor p={station.exec.auditor} active={reviewActive} />
        </G>
      </Svg>
    </View>
  );
});

const styles = StyleSheet.create({
  world: { position: 'absolute', left: 0, top: 0, width: 0, height: 0, overflow: 'visible' },
  picture: { position: 'absolute', left: 0, top: 0, transformOrigin: 'top left' },
});
