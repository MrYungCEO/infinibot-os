/**
 * What the in-app browser shows when a page needs the computer's secure (https)
 * address, or can't open at all. Wording: lib/web-problem.js.
 *
 *   <WebPageProblem problem busy onAction />   the full page
 *   <SecureNote … />                           a slim strip above the page
 */
import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { Button, GlassLayer, IconButton, RADIUS, SPACE, useUIKit } from '../../ui-kit';
import { IconTile, Panel } from './parts';
import { Halo, Rise, TitleWords, useStageScene } from './ConnectStage';
import { ModalPage } from '../ScreenBackdrop';
import { BrandTheme } from '../../theme/ThemeProvider';

export function WebPageProblem(props) {
  return <BrandTheme><Problem {...props} /></BrandTheme>;
}

function Problem({ problem, busy = false, error, onAction, onRetry }) {
  const { colors, type } = useUIKit();
  const { icon, title, body, action } = problem;
  const scene = useStageScene();
  return (
    <ModalPage scene={scene}>
    <ScrollView contentContainerStyle={styles.page} testID="web-problem">
      <Rise style={styles.card}>
        <View style={styles.tile}>{scene ? <Halo rings={[62, 96, 144, 206]} /> : null}<View style={styles.tileBase}><IconTile icon={icon} size={68} /></View></View>
        <Panel gap={SPACE.md}>
          <Text style={[type.display, styles.center, { color: colors.text, }]} accessibilityRole="header" accessibilityLabel={title}><TitleWords title={title} /></Text>
          <Text style={[type.body, styles.center, { color: colors.textSecondary }]}>{body}</Text>
          {error ? <Text style={[type.small, styles.center, { color: colors.text }]} accessibilityLiveRegion="polite" testID="web-problem-error">{error}</Text> : null}
          <View style={styles.actions}>
            <Button size="lg" fullWidth title={busy ? 'Working…' : action.label} loading={busy} onPress={() => onAction(action.kind)} testID="web-problem-action" />
            {action.kind === 'retry' ? null : <Button fullWidth variant="secondary" title="Try again" disabled={busy} onPress={onRetry} />}
          </View>
        </Panel>
      </Rise>
    </ScrollView>
    </ModalPage>
  );
}

export function SecureNote({ text, actionLabel, onAction, busy, onDismiss, testID }) {
  const { colors, type } = useUIKit();
  return (
    <View style={styles.note} testID={testID} accessibilityRole="alert">
      <GlassLayer tier="thick" radius={RADIUS.lg} tone={colors.primary} />
      <Ionicons name="lock-closed-outline" size={18} color={colors.primary} />
      <Text style={[type.small, { color: colors.text, flex: 1 }]}>{text}</Text>
      {actionLabel ? <Button title={actionLabel} onPress={onAction} loading={busy} /> : null}
      <IconButton icon="close" size="sm" tone={colors.textSecondary} accessibilityLabel="Dismiss" onPress={onDismiss} />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, justifyContent: 'center', padding: SPACE.lg + 4 },
  card: { width: '100%', maxWidth: 440, alignSelf: 'center' },
  tileBase: { borderRadius: 20, backgroundColor: 'rgba(12,10,6,0.62)' },
  tile: { alignSelf: 'center', marginBottom: SPACE.xl, alignItems: 'center', justifyContent: 'center' },
  center: { textAlign: 'center' },
  actions: { alignSelf: 'stretch', gap: SPACE.sm + 2, marginTop: SPACE.sm },
  note: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm + 2, margin: SPACE.sm, paddingLeft: SPACE.md + 2, paddingVertical: SPACE.sm, borderRadius: RADIUS.lg },
});
