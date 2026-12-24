/**
 * The live layout: size, orientation, safe areas and dock, for any component.
 *
 * Navigators wrap every scene in <SceneFrame> (see ScreenErrorBoundary.js). It
 * pads the scene past the notch and the landscape side rail and tells the
 * screen what is left, so inside a screen:
 *
 *   useLayout()           { width, height, landscape, compactHeight, twoPane, insets }
 *                         width / height are the size the screen really has
 *   useSceneDimensions()  drop-in for useWindowDimensions with that same size
 *   useDockSpace()        { bottom, left, right } the screen must still leave
 *                         free for the dock (+ insets.bottom, as before)
 *
 * All are plain re-renders on rotation; nothing here changes the tree shape, so
 * rotating never remounts a screen.
 */
import React, { createContext, useContext, useMemo } from 'react';
import { Modal as RNModal, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import { dockSpaceFor, layoutFor, sceneFrameFor, RAIL_BOTTOM_SPACE, usesRail } from './layout';

// Height the bottom dock takes (FloatingDock re-exports it as DOCK_BOTTOM_SPACE).
export const DOCK_PILL_SPACE = 98;

const NO_DOCK = { bottom: 0, left: 0, right: 0 };
// { width, height, dock, raw } of the scene, or null outside any scene.
const FrameContext = createContext(null);
// True under the tab navigator: its headers and scenes share the window with the dock.
const DockLaneContext = createContext(false);

/** Wraps the tab navigator: marks everything in it as sharing space with the dock. */
export function DockLane({ children }) {
  return <DockLaneContext.Provider value>{children}</DockLaneContext.Provider>;
}

export function SceneFrame({ dock = false, hidden = false, bleed = false, children }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const parent = useContext(FrameContext);
  const raw = parent?.raw || insets;
  const value = useMemo(() => {
    const window = parent ? { width: parent.width, height: parent.height } : { width, height };
    const f = sceneFrameFor({ window, insets, dock, hidden, bleed });
    const bottom = usesRail(width, height) ? RAIL_BOTTOM_SPACE : DOCK_PILL_SPACE;
    const own = dock && hidden ? NO_DOCK : { bottom, left: 0, right: 0 };
    return { ...f, frame: { width: f.width, height: f.height, dock: parent && !dock ? parent.dock : own, raw } };
  }, [parent, width, height, insets, dock, hidden, bleed, raw]);
  // Paints nothing: the page behind every screen (ScreenFrame) reaches under the
  // strips beside the notch and rail too.
  return (
    <View style={[styles.fill, { paddingLeft: value.paddingLeft, paddingRight: value.paddingRight }]}>
      <FrameContext.Provider value={value.frame}>
        <SafeAreaInsetsContext.Provider value={value.insets}>{children}</SafeAreaInsetsContext.Provider>
      </FrameContext.Provider>
    </View>
  );
}

export function useSceneDimensions() {
  const win = useWindowDimensions();
  const frame = useContext(FrameContext);
  return frame ? { ...win, width: frame.width, height: frame.height } : win;
}

export function useLayout() {
  const { width, height } = useSceneDimensions();
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  return useMemo(() => {
    const w = layoutFor({ width: win.width, height: win.height });
    // Orientation is a fact about the window; widths are about the scene.
    return { ...layoutFor({ width, height, insets }), landscape: w.landscape, compactHeight: w.compactHeight };
  }, [width, height, win.width, win.height, insets]);
}

/**
 * Space the dock takes that is still left to the caller. Inside a screen the
 * navigator has already cleared the rail, so left / right are 0 there; they are
 * RAIL_WIDTH only for things drawn next to the tab navigator itself (headers).
 */
export function useDockSpace() {
  const { width, height } = useWindowDimensions();
  const frame = useContext(FrameContext);
  const lane = useContext(DockLaneContext);
  return useMemo(() => {
    if (frame) return frame.dock;
    const d = dockSpaceFor({ width, height, bottomSpace: DOCK_PILL_SPACE });
    return lane ? d : { bottom: d.bottom, left: 0, right: 0 };
  }, [frame, lane, width, height]);
}

/** The window's own safe-area insets (notch included), even inside an inset scene. */
export function useWindowInsets() {
  const insets = useSafeAreaInsets();
  return useContext(FrameContext)?.raw || insets;
}

// React Native's Modal is portrait-only on iOS unless told otherwise.
export const ALL_ORIENTATIONS = ['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right'];

/**
 * React Native's Modal for an app that rotates: allows every orientation, and
 * because a modal covers the whole window, gives its content the window's own
 * size and notch insets instead of the opening screen's reduced ones.
 */
export function Modal({ children, ...props }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const parent = useContext(FrameContext);
  const raw = parent?.raw || insets;
  const frame = useMemo(() => ({ width, height, dock: NO_DOCK, raw }), [width, height, raw]);
  return (
    <RNModal supportedOrientations={ALL_ORIENTATIONS} {...props}>
      <FrameContext.Provider value={frame}>
        <SafeAreaInsetsContext.Provider value={raw}>{children}</SafeAreaInsetsContext.Provider>
      </FrameContext.Provider>
    </RNModal>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
