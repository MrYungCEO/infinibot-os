/**
 * withForgeMode — wraps the App Builder screen with its second mode, UI Forge.
 *
 * The wrapped screen gets two props: `modeToggle` (put it in the header) and
 * `openRequest` ({ path, name }: a UI Forge site to open as an app, see
 * useOpenRequest). The mode is remembered on the device; a link can ask for one
 * (route.params.mode = 'forge').
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { Segments } from './ForgeControls';
import { ForgeMode } from './ForgeMode';
import { parseMode } from './forge-model';
import { samePath } from './workspace-model';
import { themedStyles } from '../../theme/themed-styles';

const MODE_KEY = '@infinibot/workspace.mode';
const MODES = [{ key: 'builder', label: 'Builder', a11y: 'App Builder' }, { key: 'forge', label: 'Forge', a11y: 'UI Forge' }];

export function withForgeMode(Builder) {
  return function WorkspaceWithForge({ navigation, gateway, route }) {
    const asked = parseMode(route?.params?.mode);
    const [mode, setModeState] = useState(asked);
    const [openRequest, setOpenRequest] = useState(null);
    // A mode stays mounted once opened, so unsaved edits and the open site survive a switch.
    const seen = useRef({});
    if (mode) seen.current[mode] = true;

    const setMode = useCallback((next) => {
      setModeState(next);
      AsyncStorage.setItem(MODE_KEY, next).catch(() => {});
    }, []);
    useEffect(() => {
      if (asked) { setMode(asked); return; }
      AsyncStorage.getItem(MODE_KEY).catch(() => null).then((saved) => setModeState((cur) => cur || parseMode(saved) || 'builder'));
    }, [asked, setMode]);

    const modeToggle = <Segments options={MODES} value={mode || 'builder'} onChange={setMode} testID="workspace-mode-toggle" />;
    const pane = (key) => [styles.fill, mode !== key && styles.hidden];
    return (
      <View style={styles.fill}>
        {seen.current.builder ? (
          <View style={pane('builder')}><Builder navigation={navigation} gateway={gateway} modeToggle={modeToggle} openRequest={openRequest} /></View>
        ) : null}
        {seen.current.forge ? (
          <View style={pane('forge')}>
            <ForgeMode navigation={navigation} gateway={gateway} visible={mode === 'forge'} modeToggle={modeToggle} onOpenApp={(app) => { setOpenRequest(app); setMode('builder'); }} />
          </View>
        ) : null}
      </View>
    );
  };
}

/** Register the requested folder the way "+ Add app" does, or switch to it when it is already an app. */
export function useOpenRequest(ws, request, onOpened) {
  const handled = useRef(null);
  useEffect(() => {
    if (!request || handled.current === request || ws.loading || !ws.connected) return;
    handled.current = request;
    // Read the list again: another device may have added this folder, and it can only be added once.
    ws.loadWorkspaces({ keepSelection: true }).then((list) => {
      const known = (list || ws.workspaces).find((w) => samePath(w.path, request.path));
      if (known) return ws.selectWorkspace(known.id, { explicit: true, list: list || undefined });
      return ws.createWorkspace({ path: request.path, name: request.name, mode: 'web' })
        .then((res) => { if (!res.ok) ws.flash(res.error, 'danger'); });
    });
    onOpened();
  }, [request, ws.loading, ws.connected]); // eslint-disable-line react-hooks/exhaustive-deps
}

const styles = themedStyles(() => ({ fill: { flex: 1 }, hidden: { display: 'none' } }));
