/**
 * PendingPromptChip — the inline "the agent is waiting for you" chip above a
 * chat composer. Lists the open requests / approvals asked from THIS chat
 * (alias-aware: a CLI-routed turn's canonical agent:<id>:<key> matches the
 * thread's key) so a request stays reachable after "Later" or a reload.
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { usePrompts } from './usePrompts';
import { promptsForGroup, promptsForSession } from './user-input-model';
import { focusRequest } from './user-input-store';
import { COLORS } from '../constants/theme';
import { withAlpha } from '../theme/color-utils';
import { themedStyles } from '../theme/themed-styles';

const ICON = { secret: 'key-outline', question: 'help-circle-outline', approval: 'hand-left-outline' };
const VERB = { secret: 'Secret requested', question: 'Question', approval: 'Approval needed' };

export function PendingPromptChip({ sessionKey, groupId = null, excludeKinds = null }) {
  const st = usePrompts();
  // excludeKinds: kinds the chat already shows inline (questions → InlinePromptCards).
  const rows = (groupId ? promptsForGroup(st, groupId) : promptsForSession(st, sessionKey))
    .filter((p) => !excludeKinds || !excludeKinds.includes(p.kind));
  if (!rows.length) return null;
  return (
    <View style={s.wrap} testID="pending-prompt-chip">
      {rows.slice(0, 3).map((p) => (
        <Pressable key={p.id} onPress={() => focusRequest(p.id)} style={s.chip} accessibilityRole="button" accessibilityLabel={`${VERB[p.kind]}: ${p.item.title}`}>
          <Ionicons name={ICON[p.kind]} size={14} color={COLORS.primary} />
          <Text style={s.text} numberOfLines={1}>{VERB[p.kind]} · {p.item.title}</Text>
          <Text style={s.open}>Open</Text>
        </Pressable>
      ))}
      {rows.length > 3 ? <Text style={s.more}>+{rows.length - 3} more</Text> : null}
    </View>
  );
}

const s = themedStyles(() => ({
  wrap: { paddingHorizontal: 12, paddingTop: 6, gap: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, minHeight: 40, borderRadius: 12, borderWidth: 1, borderColor: withAlpha(COLORS.primary, 0.45), backgroundColor: withAlpha(COLORS.primary, 0.08) },
  text: { flex: 1, color: COLORS.text, fontSize: 13, fontWeight: '600' },
  open: { color: COLORS.primary, fontSize: 12, fontWeight: '800' },
  more: { color: COLORS.textMuted, fontSize: 11.5, paddingLeft: 4 },
}));

export default PendingPromptChip;
