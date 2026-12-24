/**
 * ChatQueueTray — the messages waiting for the agent's current turn to end
 * (gateway message queue, ./chat-queue.js). Sits above the composer: a
 * "N queued" badge (+ "· paused" and Resume after a stop word), then one row
 * per message with Move up, Steer, Send now and Remove. Tap the text to edit.
 * Hidden when the queue is empty.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { useChatTokens } from './chat-tokens';
import { tap } from '../utils/haptics';
import { themedStyles } from '../theme/themed-styles';

function IconButton({ icon, label, onPress, color, disabled }) {
  return (
    <Pressable
      onPress={() => { tap(); onPress?.(); }}
      disabled={disabled}
      hitSlop={6}
      style={({ pressed }) => [styles.iconBtn, { opacity: disabled ? 0.35 : pressed ? 0.6 : 1 }]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Ionicons name={icon} size={16} color={color} />
    </Pressable>
  );
}

function QueueRow({ item, index, queue, t }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(item.message);
  const pending = item.pending === true;

  const commit = () => {
    setEditing(false);
    if (value.trim() !== item.message) queue.edit(item.id, value);
  };

  return (
    <View style={[styles.row, { borderTopColor: t.borderNeutral }]}>
      {editing ? (
        <TextInput
          value={value}
          onChangeText={setValue}
          onBlur={commit}
          onSubmitEditing={commit}
          autoFocus
          blurOnSubmit
          maxLength={8000}
          accessibilityLabel="Edit queued message"
          style={[styles.text, styles.edit, { color: t.textStrong, borderColor: t.borderStrong, fontFamily: t.font.regular, outlineStyle: 'none' }]}
        />
      ) : (
        <Pressable
          style={styles.textWrap}
          disabled={pending}
          onPress={() => { setValue(item.message); setEditing(true); }}
          accessibilityRole="button"
          accessibilityLabel={`Queued message: ${item.message}. Tap to edit`}
        >
          <Text numberOfLines={1} style={[styles.text, { color: pending ? t.muted : t.text, fontFamily: t.font.regular }]}>
            {item.message || (item.attachmentCount ? 'Image' : '')}
            {item.attachmentCount ? <Text style={{ color: t.muted }}>{`  +${item.attachmentCount} file${item.attachmentCount > 1 ? 's' : ''}`}</Text> : null}
          </Text>
        </Pressable>
      )}
      {pending ? (
        <Text style={[styles.sending, { color: t.muted, fontFamily: t.font.medium }]}>queuing…</Text>
      ) : (
        <View style={styles.actions}>
          <IconButton icon="arrow-up" label="Move up" color={t.muted} disabled={index === 0} onPress={() => queue.moveUp(item.id)} />
          <IconButton icon="git-merge-outline" label="Steer into the current turn" color={t.muted} onPress={() => queue.sendNow(item.id, 'steer')} />
          <IconButton icon="flash-outline" label="Send now (interrupt)" color={t.accent} onPress={() => queue.sendNow(item.id, 'interrupt')} />
          <IconButton icon="close" label="Remove from queue" color={t.muted} onPress={() => queue.remove(item.id)} />
        </View>
      )}
    </View>
  );
}

export function ChatQueueTray({ queue }) {
  const t = useChatTokens();
  const items = queue?.items || [];
  if (!items.length) return null;

  return (
    <View
      style={[styles.tray, { backgroundColor: t.side, borderColor: t.border, borderRadius: 16 }]}
      accessibilityLabel={`${items.length} queued message${items.length > 1 ? 's' : ''}`}
    >
      <View style={styles.head}>
        <View style={[styles.badge, { backgroundColor: t.accentSoft, borderColor: t.borderStrong }]}>
          <Ionicons name="time-outline" size={12} color={t.accent} />
          <Text style={[styles.badgeText, { color: t.accent, fontFamily: t.font.semiBold }]}>
            {`${items.length} queued`}
            {queue.paused ? <Text style={{ color: t.warn }}> · paused</Text> : null}
          </Text>
        </View>
        <View style={{ flex: 1 }} />
        {queue.paused ? (
          <Pressable
            onPress={() => { tap(); queue.resume(); }}
            hitSlop={6}
            style={({ pressed }) => [styles.resume, { borderColor: t.borderStrong, opacity: pressed ? 0.6 : 1 }]}
            accessibilityRole="button"
            accessibilityLabel="Resume queue"
          >
            <Ionicons name="play" size={11} color={t.accent} />
            <Text style={[styles.resumeText, { color: t.accent, fontFamily: t.font.semiBold }]}>Resume</Text>
          </Pressable>
        ) : null}
      </View>
      {items.map((item, i) => (
        <QueueRow key={item.id} item={item} index={i} queue={queue} t={t} />
      ))}
    </View>
  );
}

const styles = themedStyles(() => ({
  tray: { borderWidth: 1, marginBottom: 8, paddingHorizontal: 10, paddingVertical: 6 },
  head: { flexDirection: 'row', alignItems: 'center', paddingBottom: 4 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  badgeText: { fontSize: 12 },
  resume: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3 },
  resumeText: { fontSize: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 4 },
  textWrap: { flex: 1, minHeight: 30, justifyContent: 'center' },
  text: { flex: 1, fontSize: 13 },
  edit: { minHeight: 30, borderWidth: 1, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 4 },
  sending: { fontSize: 12 },
  actions: { flexDirection: 'row', alignItems: 'center' },
  iconBtn: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
}));
