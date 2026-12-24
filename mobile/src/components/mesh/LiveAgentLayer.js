/**
 * LiveAgentLayer — the moving half of the 2D Agent Mesh: agents walking,
 * orbiting and bobbing on their spots, and review packets in flight.
 *
 * Nothing here renders React per frame. An agent is a small cached picture
 * inside two moving views:
 *   · its walk      closed form (lib/mesh/walk.js), read on the UI thread from
 *                   the shared clock, only while it is actually walking;
 *   · its idle loop a Reanimated CSS animation (native code on a phone, the
 *                   browser's compositor on the web): the web mesh's 8 px orbit
 *                   for a working agent, the slow bob for an idle one.
 * React renders an agent when what it looks like changes, when it gets a new
 * spot, or when the map comes to rest at another zoom (sharp again).
 *
 * This replaces an 8 fps setInterval that re-rendered every sprite: 8 fps was
 * the most the React + SVG redraw could afford, not a look anyone wanted.
 */
import React, { memo, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { cubicBezier, useAnimatedStyle } from 'react-native-reanimated';
import Svg, { Circle, G } from 'react-native-svg';

import { AGENT_BOX, AgentSprite, agentLook } from './IsoWorld';
import { BOB_MS, ORBIT_MS, flightAt, idleMotion, motionPhase, orbitFrames, segAt } from '../../lib/mesh/walk';

const ORBIT = orbitFrames();
const BOB = {
  from: { transform: [{ translateX: -4 }, { translateY: -2.4 }] },
  to: { transform: [{ translateX: 4 }, { translateY: 2.4 }] },
};
/** −|sin(9t)| · 2: one hop every π / 9 s. */
const HOP = { '0%': { transform: [{ translateY: 0 }] }, '50%': { transform: [{ translateY: -2 }] }, '100%': { transform: [{ translateY: 0 }] } };
const SINE = cubicBezier(0.37, 0, 0.63, 1);

/** The idle loop's style. `strain` 1 = 8 steps a second, 2 = stand still. */
function loopStyle(motion, phase, strain, paused) {
  if (!motion || strain >= 2) return null;
  const play = paused ? 'paused' : 'running';
  if (motion === 'hop') return { animationName: HOP, animationDuration: 349, animationIterationCount: 'infinite', animationTimingFunction: SINE, animationPlayState: play };
  if (motion === 'orbit') {
    return { animationName: ORBIT, animationDuration: ORBIT_MS, animationDelay: -phase * ORBIT_MS, animationIterationCount: 'infinite', animationTimingFunction: strain ? 'step-end' : 'linear', animationPlayState: play };
  }
  return { animationName: BOB, animationDuration: BOB_MS / 2, animationDelay: -phase * BOB_MS, animationDirection: 'alternate', animationIterationCount: 'infinite', animationTimingFunction: SINE, animationPlayState: play };
}

const AgentView = memo(function AgentView({ seg, clock, motion, phase, strain, paused, restK, status, parked, resting, sprite, badge, build, selected, dimmed }) {
  const [arrived, setArrived] = useState(null);
  const walking = seg.ms > 0 && arrived !== seg;
  useEffect(() => {
    if (!(seg.ms > 0)) return undefined;
    const t = setTimeout(() => setArrived(seg), Math.max(0, seg.t0 + seg.ms - Date.now()) + 60);
    return () => clearTimeout(t);
  }, [seg]);
  // Only a walker listens to the clock.
  const beat = walking ? clock : null;
  const at = useAnimatedStyle(() => {
    const p = beat ? segAt(seg, beat.value) : { x: seg.x1, y: seg.y1 };
    return { transform: [{ translateX: p.x }, { translateY: p.y }] };
  }, [seg, beat]);
  const loop = useMemo(() => loopStyle(walking ? 'hop' : motion, phase, strain, paused), [walking, motion, phase, strain, paused]);
  const w = AGENT_BOX.w * restK;
  const h = AGENT_BOX.h * restK;
  return (
    <Animated.View style={[styles.at, at]}>
      <Animated.View style={[styles.at, loop]}>
        <View style={[styles.picture, { width: w, height: h, transform: [{ scale: 1 / restK }] }]}>
          <Svg width={w} height={h}>
            <G transform={`scale(${restK}) translate(${-AGENT_BOX.x} ${-AGENT_BOX.y})`}>
              <AgentSprite status={status} parked={parked} resting={resting} sprite={sprite} badge={badge} build={build} selected={selected} dimmed={dimmed} />
            </G>
          </Svg>
        </View>
      </Animated.View>
    </Animated.View>
  );
});

/** Review packet head (review-mesh-layer.ts: r 11 @0.22, 6.5 @0.5, 3.6 @1). */
const Packet = memo(function Packet({ flight, clock, restK }) {
  const at = useAnimatedStyle(() => {
    const p = flightAt(flight, clock.value);
    return p ? { opacity: 1, transform: [{ translateX: p.x }, { translateY: p.y }] } : { opacity: 0, transform: [{ translateX: flight.bx }, { translateY: flight.by }] };
  }, [flight]);
  const d = 22 * restK;
  return (
    <Animated.View style={[styles.at, at]}>
      <View style={[styles.packet, { width: d, height: d, transform: [{ scale: 1 / restK }] }]}>
        <Svg width={d} height={d}>
          <G transform={`scale(${restK}) translate(11 11)`}>
            <Circle r={11} fill={flight.color} fillOpacity={0.22} />
            <Circle r={6.5} fill={flight.color} fillOpacity={0.5} />
            <Circle r={3.6} fill={flight.color} />
          </G>
        </Svg>
      </View>
    </Animated.View>
  );
});

export const LiveAgentLayer = memo(function LiveAgentLayer({
  sortedAgents, positions, walks, clock, restK, strain, paused, reduceMotion, flights, cardKey, picked, following, director,
}) {
  return (
    <>
      {flights.map((f) => <Packet key={f.id} flight={f} clock={clock} restK={restK} />)}
      {sortedAgents.map((a) => {
        const seg = walks.get(a.sessionKey);
        if (!seg) return null;
        return (
          <AgentView
            key={a.sessionKey}
            seg={seg}
            clock={clock}
            motion={reduceMotion ? null : idleMotion(a, positions.get(a.sessionKey)?.where)}
            phase={motionPhase(a.sessionKey)}
            strain={strain}
            paused={paused}
            restK={restK}
            {...agentLook(a)}
            selected={a.sessionKey === cardKey || picked.has(a.sessionKey) || a.sessionKey === following}
            dimmed={director && picked.size > 0 && !picked.has(a.sessionKey)}
          />
        );
      })}
    </>
  );
});

const styles = StyleSheet.create({
  at: { position: 'absolute', left: 0, top: 0, width: 0, height: 0, overflow: 'visible' },
  picture: { position: 'absolute', left: AGENT_BOX.x, top: AGENT_BOX.y, transformOrigin: 'top left' },
  packet: { position: 'absolute', left: -11, top: -11, transformOrigin: 'top left' },
});
