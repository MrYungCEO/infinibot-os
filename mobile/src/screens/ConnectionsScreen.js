/**
 * ConnectionsScreen — saved connection profiles (InfiniBot Cloud and any
 * number of self-hosted gateways). Switch the active one, remove one, or add a
 * new one through the chooser. Switching reconnects the app in place.
 * Every card has labelled Edit and Delete buttons (self-hosted profiles open
 * the chooser prefilled, so a stale password is fixed in place). Delete asks
 * for a second tap inline — Alert.alert has no buttons on the web export.
 * Props: gateway (useGateway()), onAddConnection(), onEditConnection(profile).
 */
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  listProfiles, getActiveProfile, activateProfile, removeProfile, subscribeProfiles,
} from '../connection/profile-store';
import { describeProfile, PROFILE_KINDS } from '../connection/connection-logic';
import { useCloudSignOut } from '../connection/CloudAuth';
import { reachGateway } from '../connection/probe';
import { BrandTheme } from '../theme/ThemeProvider';
import { ConnectStage, Rise } from '../components/connection/ConnectStage';
import { IconTile } from '../components/connection/parts';
import { Button, Card, Chip, IconButton, RADIUS, SPACE, useUIKit } from '../ui-kit';

function ago(ts, now = Date.now()) {
  const min = Math.max(0, Math.round((now - ts) / 60000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 1440) return `${Math.round(min / 60)} h ago`;
  const d = Math.round(min / 1440);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

/** What the active connection is doing, as a chip. */
function liveState(gateway) {
  if (gateway?.authFailure) return { label: 'Needs a new password', tone: 'danger' };
  if (gateway?.status === 'connected') return { label: 'Connected', tone: 'success' };
  if (gateway?.status === 'connecting') return { label: 'Connecting…', tone: 'warning' };
  return { label: 'Not connected', tone: 'danger' };
}

export function ConnectionsScreen(props) {
  return <BrandTheme><Connections {...props} /></BrandTheme>;
}

function Connections({ navigation, gateway, onAddConnection, onEditConnection }) {
  const { colors, type } = useUIKit();
  const [profiles, setProfiles] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [confirmId, setConfirmId] = useState(null);
  const cloudSignOut = useCloudSignOut();

  const refresh = async () => {
    setProfiles(await listProfiles());
    setActiveId((await getActiveProfile())?.id || null);
  };
  useEffect(() => {
    refresh();
    return subscribeProfiles(refresh);
  }, []);

  // Which saved computers answer right now? Only a greeting is exchanged, never a password.
  const [reach, setReach] = useState({});
  useEffect(() => {
    let alive = true;
    for (const p of profiles) {
      if (p.kind === PROFILE_KINDS.CLOUD || p.id === activeId || !p.gatewayUrl) continue;
      reachGateway(p.gatewayUrl, { timeoutMs: 5000 }).then((r) => { if (alive) setReach((m) => ({ ...m, [p.id]: { ok: r.ok } })); });
    }
    return () => { alive = false; };
  }, [profiles, activeId]);

  const switchTo = async (p) => {
    if (p.id === activeId) return;
    await activateProfile(p.id);
    gateway?.connect?.();
    navigation.goBack();
  };

  const remove = async (p) => {
    if (confirmId !== p.id) { setConfirmId(p.id); return; }
    setConfirmId(null);
    if (p.kind === PROFILE_KINDS.CLOUD) await cloudSignOut().catch(() => {});
    await removeProfile(p.id);
  };

  return (
    <ConnectStage compact centered={false} eyebrow="InfiniBot" title="Your connections" onBack={() => navigation.goBack()} testID="connections">
      <View style={s.list}>
        {profiles.length ? null : (
          <Rise>
            <Card depth={2} radius={RADIUS.xl} padded={SPACE.xl}>
              <View style={s.empty}>
              <Text style={[type.h2, { color: colors.text }]}>No connections yet</Text>
              <Text style={[type.body, s.center, { color: colors.textSecondary }]}>Sign in to InfiniBot Cloud or connect your own computer.</Text>
              </View>
            </Card>
          </Rise>
        )}
        {[...profiles].sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId)).map((p, i) => {
          const on = p.id === activeId;
          const cloud = p.kind === PROFILE_KINDS.CLOUD;
          const [via, where = via] = describeProfile(p).split(' · ');
          const live = on ? liveState(gateway) : null;
          const secure = cloud || /^wss:/.test(p.gatewayUrl || '');
          return (
            <Rise key={p.id} index={Math.min(i, 5)}>
              {i === 0 || (i === 1 && profiles.some((x) => x.id === activeId)) ? (
                <Text style={[type.label, s.section, { color: on ? colors.primary : colors.textSecondary }]}>{on ? 'In use' : 'Saved'}</Text>
              ) : null}
              <Card depth={on ? 2 : 1} radius={RADIUS.xl} tint={on ? 'primary' : 'neutral'} glow={on} testID={`conn-card-${p.id}`}>
                <View style={s.head}>
                  <Pressable onPress={() => switchTo(p)} style={({ pressed }) => [s.main, pressed && !on && s.pressed]}
                    accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={on ? `${p.label} (active)` : `Switch to ${p.label}`}>
                    <IconTile icon={cloud ? 'cloud-outline' : 'laptop-outline'} tone={on ? undefined : colors.textSecondary} />
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={[type.h3, { color: colors.text }]} numberOfLines={1}>{p.label}</Text>
                      <Text style={[type.small, { color: colors.textSecondary }]} numberOfLines={1} ellipsizeMode="middle">{where}</Text>
                      {!on && p.lastUsedAt ? <Text style={[type.small, { color: colors.textSecondary }]}>Used {ago(p.lastUsedAt)}</Text> : null}
                    </View>
                  </Pressable>
                  {!cloud && onEditConnection ? (
                    <IconButton icon="create-outline" tone={colors.textSecondary} onPress={() => onEditConnection(p)} testID={`conn-edit-${p.id}`} accessibilityLabel={`Edit ${p.label}`} />
                  ) : null}
                  {confirmId === p.id ? null : (
                    <IconButton icon="trash-outline" tone={colors.textSecondary} onPress={() => remove(p)} testID={`conn-delete-${p.id}`} accessibilityLabel={`Delete ${p.label}`} />
                  )}
                </View>
                <View style={s.foot}>
                  {confirmId === p.id ? <Text style={[type.small, { flex: 1, color: colors.text }]}>Remove it from this device?</Text> : (
                  <View style={s.chips}>
                    {!on && reach[p.id] ? <Chip label={reach[p.id].ok ? 'Online' : 'Not reachable'} tone={reach[p.id].ok ? 'success' : 'warning'} dot /> : null}
                    {live ? <Chip label={live.label} tone={live.tone} dot /> : null}
                    {cloud || (!on && secure) ? null : <Chip label={via} tone="neutral" icon={via === 'Tailscale' ? 'globe-outline' : 'wifi-outline'} />}
                    {secure ? <Chip label="Secure" tone="neutral" icon="lock-closed-outline" /> : null}
                    {p.altUrls?.length ? <Chip label="Backup" tone="neutral" icon="git-branch-outline" /> : null}
                  </View>
                  )}
                  {confirmId === p.id ? (
                    <Button variant="danger" icon="trash-outline" title="Delete" onPress={() => remove(p)} testID={`conn-delete-${p.id}`} accessibilityLabel={`Confirm delete ${p.label}`} />
                  ) : on ? null : (
                    <Button variant="outline" icon="swap-horizontal-outline" title="Switch" onPress={() => switchTo(p)} testID={`conn-switch-${p.id}`} accessibilityLabel={`Use ${p.label}`} />
                  )}
                </View>
              </Card>
            </Rise>
          );
        })}
        <Button size="lg" fullWidth icon="add" title="Add a connection" onPress={onAddConnection} style={{ marginTop: SPACE.sm }} />
        <Text style={[type.small, s.center, { color: colors.text }]}>Each connection keeps its own password on this device.</Text>
      </View>
    </ConnectStage>
  );
}

const s = StyleSheet.create({
  list: { gap: SPACE.md },
  section: { marginBottom: SPACE.sm, marginTop: SPACE.xs, marginLeft: SPACE.xs },
  empty: { alignItems: 'center' },
  center: { textAlign: 'center', marginTop: SPACE.xs },
  head: { flexDirection: 'row', alignItems: 'center', paddingRight: SPACE.sm },
  main: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: SPACE.md, padding: SPACE.lg, paddingBottom: SPACE.md, paddingRight: SPACE.xs },
  pressed: { opacity: 0.8 },
  chips: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  foot: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, paddingHorizontal: SPACE.lg, paddingBottom: SPACE.lg },
});

export default ConnectionsScreen;
