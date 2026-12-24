// ReportSheet — report an AI reply (App Review 1.2 for generative AI).
// InfiniBot Cloud members' reports go to POST /api/legal/report (reviewed by
// the operator); on a self-hosted gateway there is no InfiniBot service to
// send them to, so the report hides the reply on this device and points to
// Support. Either way the reply is hidden from the transcript at once.
import React, { useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Button, HIT, Modal, SPACE, useUIKit } from '../ui-kit';
import { getCloudConfig } from '../connection/cloud-config';
import { getActiveProfile, getCloudToken } from '../connection/profile-store';
import { REPORT_REASONS, LEGAL_LINKS, reportContent } from './account-api';

export function ReportSheet({ visible, text, messageId, sessionKey, onClose, onReported }) {
  const { colors, type } = useUIKit();
  const [busy, setBusy] = useState(null); // the reason being sent
  const [done, setDone] = useState(null); // 'sent' | 'local'
  const [error, setError] = useState(null);

  const send = async (reason) => {
    setBusy(reason);
    setError(null);
    try {
      const profile = await getActiveProfile();
      if (profile?.kind === 'cloud') {
        const token = await getCloudToken();
        await reportContent({ webUrl: getCloudConfig().webUrl, token, reason, text, messageId, sessionKey });
        setDone('sent');
      } else {
        setDone('local');
      }
      onReported?.(reason);
    } catch (e) {
      setError(e?.message || 'Could not send the report.');
    } finally {
      setBusy(null);
    }
  };

  const close = () => { setDone(null); setError(null); onClose?.(); };

  const body = [type.body, { color: colors.textSecondary }];
  return (
    <Modal visible={Boolean(visible)} onClose={close} width={420} testID="report-sheet" title={done ? 'Thanks, reply reported' : 'Report this AI reply'}>
      {done ? (
        <View style={s.stack}>
          <Text style={body}>
            {done === 'sent'
              ? 'The reply is hidden and our team will review the report.'
              : 'The reply is hidden on this device. Your own computer runs these AI models. To tell us about a problem, contact Support.'}
          </Text>
          <Button size="lg" fullWidth title="Done" onPress={close} />
          {done === 'local' ? <Button fullWidth variant="secondary" title="Contact Support" onPress={() => Linking.openURL(LEGAL_LINKS.support).catch(() => {})} /> : null}
        </View>
      ) : (
        <View>
          <Text style={[body, { marginBottom: SPACE.sm }]}>AI replies can be wrong or offensive. Why are you reporting it?</Text>
          {REPORT_REASONS.map((r) => (
            <Pressable key={r.id} style={({ pressed }) => [s.reason, { borderTopColor: colors.borderStrong }, (pressed || busy) && { opacity: busy === r.id ? 1 : 0.6 }]}
              disabled={Boolean(busy)} onPress={() => send(r.id)} accessibilityRole="button" accessibilityLabel={r.label}>
              <Text style={[type.body, { flex: 1, color: colors.text }]}>{r.label}</Text>
              <Ionicons name={busy === r.id ? 'hourglass-outline' : 'chevron-forward'} size={16} color={colors.textMuted} />
            </Pressable>
          ))}
          {error ? <Text style={[type.small, { color: colors.error, marginTop: SPACE.sm }]} accessibilityLiveRegion="polite">{error}</Text> : null}
        </View>
      )}
    </Modal>
  );
}

const s = StyleSheet.create({
  stack: { paddingHorizontal: 1, gap: SPACE.md, paddingBottom: SPACE.xs },
  reason: { flexDirection: 'row', alignItems: 'center', minHeight: HIT.min + 4, borderTopWidth: StyleSheet.hairlineWidth },
});

export default ReportSheet;
