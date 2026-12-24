/**
 * ChatComposer — the message box, styled like the web composer (`.wc-composer`):
 * a 24px-radius glass pill with a strong accent border on focus, a multi-line
 * input, an attach button (several images / videos / documents, like the web),
 * a dictation mic, the "/" command hints, and a round accent send button. While
 * a reply is streaming a stop button sits next to Send, and Send queues the
 * message (the gateway runs it after the current turn; see ./chat-queue.js).
 * The queue tray (`queue` prop) renders above the pill, inside the measured height.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { useChatTokens } from './chat-tokens';
import { useSecureAccent } from '../secure/SecureControls';
import { useFileAttach } from './useFileAttach';
import { useDictation } from './useDictation';
import { MAX_ATTACHMENTS, slashHints } from './chat-parity';
import { success, tap } from '../utils/haptics';
import { ChatQueueTray } from './ChatQueueTray';
import { themedStyles } from '../theme/themed-styles';
import { GlassLayer } from '../ui-kit/Glass';

function fileIcon(mime) {
  if (String(mime).startsWith('video/')) return 'videocam-outline';
  if (mime === 'application/pdf') return 'document-text-outline';
  if (/sheet|csv/.test(String(mime))) return 'grid-outline';
  return 'document-outline';
}

export function ChatComposer({ onSend, onAbort, isStreaming, disabled, placeholder = 'Message InfiniBot', onHeightChange, draft, draftKey, secure = false, accessory = null, cliCommands = true, dictation = true, queue = null }) {
  const t = useChatTokens();
  const secureColor = useSecureAccent();
  const [text, setText] = useState('');

  // A prefilled message handed over by another screen (e.g. the knowledge
  // graph's "Ask AI about this"): it lands in the box for review, never auto-sent.
  useEffect(() => {
    if (typeof draft === 'string' && draft) setText(draft);
  }, [draftKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [files, setFiles] = useState([]);
  const [focused, setFocused] = useState(false);

  const canSend = (text.trim().length > 0 || files.length > 0) && !disabled;

  const submit = useCallback(() => {
    if (!canSend) return;
    success();
    onSend(text, files.length ? files : null);
    setText('');
    setFiles([]);
  }, [canSend, onSend, text, files]);

  const addFiles = useCallback((picked) => {
    setFiles((prev) => [...prev, ...picked].slice(0, MAX_ATTACHMENTS));
  }, []);
  const { attach, picking } = useFileAttach(addFiles);
  const mic = useDictation(useCallback((said) => {
    setText((cur) => (cur.trim() ? `${cur.trimEnd()} ${said}` : said));
  }, []));
  const hints = useMemo(() => (files.length ? [] : slashHints(text, { cli: cliCommands })), [text, files.length, cliCommands]);

  return (
    <View onLayout={(e) => onHeightChange?.(e.nativeEvent.layout.height)}>
    {queue ? <ChatQueueTray queue={queue} /> : null}
    <View
      style={[
        styles.box,
        {
          borderRadius: t.radius.composer,
          borderColor: secure ? secureColor : focused ? t.accent : t.borderStrong,
          ...(secure ? { borderWidth: 2 } : null),
        },
      ]}
    >
      <GlassLayer tier="thick" flush radius={t.radius.composer - 1} />
      {hints.length ? (
        <View style={[styles.hints, { borderBottomColor: t.borderNeutral }]} testID="chat-slash-hints" accessibilityRole="menu">
          {hints.map((h) => (
            <Pressable
              key={h.command}
              onPress={() => { tap(); setText(`${h.command} `); }}
              style={({ pressed }) => [styles.hint, { backgroundColor: pressed ? t.rowHover : 'transparent' }]}
              accessibilityRole="menuitem"
              accessibilityLabel={`${h.command}: ${h.description}`}
            >
              <Text style={{ color: t.accent, fontFamily: t.font.mono, fontSize: 12.5 }}>{h.command}</Text>
              <Text numberOfLines={1} style={{ color: t.muted, fontSize: 12, flex: 1 }}>{h.description}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {files.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.atts} testID="chat-attachments">
          {files.map((f, i) => (
            <View key={`${f.fileName || 'f'}-${i}`}>
              {f.uri && String(f.mimeType).startsWith('image/') ? (
                <Image source={{ uri: f.uri }} style={[styles.att, { borderColor: t.border }]} />
              ) : (
                <View style={[styles.att, styles.fileAtt, { borderColor: t.border, backgroundColor: t.surface }]}>
                  <Ionicons name={fileIcon(f.mimeType)} size={20} color={t.accent} />
                  <Text numberOfLines={2} style={{ color: t.text, fontSize: 9.5, textAlign: 'center' }}>{f.fileName || 'file'}</Text>
                </View>
              )}
              <Pressable
                onPress={() => setFiles((prev) => prev.filter((_, j) => j !== i))}
                hitSlop={10}
                style={[styles.attX, { backgroundColor: t.side, borderColor: t.borderStrong }]}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${f.fileName || 'attachment'}`}
              >
                <Ionicons name="close" size={12} color={t.text} />
              </Pressable>
            </View>
          ))}
        </ScrollView>
      ) : null}
      <View style={styles.row}>
        <Pressable
          onPress={attach}
          disabled={disabled}
          hitSlop={6}
          style={styles.attach}
          accessibilityRole="button"
          accessibilityLabel="Attach files"
          testID="chat-attach"
        >
          {picking
            ? <ActivityIndicator size="small" color={t.accent} />
            : <Ionicons name="attach-outline" size={21} color={disabled ? t.mutedStrong : t.muted} />}
        </Pressable>
        <TextInput
          disableFullscreenUI
          value={text}
          onChangeText={setText}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={disabled ? 'Connecting…' : mic.phase === 'recording' ? 'Listening… tap the mic to stop' : mic.phase === 'transcribing' ? 'Transcribing…' : files.length ? 'Add a message' : placeholder}
          placeholderTextColor={t.muted}
          multiline
          rows={1}
          maxLength={8000}
          editable={!disabled}
          blurOnSubmit={false}
          onKeyPress={(e) => {
            // Hardware keyboards / web: Enter sends, Shift+Enter breaks the line.
            if (Platform.OS === 'web' && e.nativeEvent.key === 'Enter' && !e.nativeEvent.shiftKey) {
              e.preventDefault?.();
              submit();
            }
          }}
          accessibilityLabel="Message"
          style={[styles.input, { color: t.textStrong, fontFamily: t.font.regular, fontSize: t.type.body, lineHeight: Math.round(t.type.body * 1.5) }]}
        />
        {accessory}
        {dictation && !text.trim() && !files.length && !isStreaming ? (
          <Pressable
            onPress={mic.toggle}
            disabled={disabled || mic.phase === 'transcribing'}
            hitSlop={6}
            style={[styles.attach, mic.phase === 'recording' ? { backgroundColor: t.accentSoft, borderRadius: 19 } : null]}
            accessibilityRole="button"
            accessibilityLabel={mic.phase === 'recording' ? 'Stop dictation' : 'Dictate a message'}
            accessibilityState={{ busy: mic.phase === 'transcribing' }}
            testID="chat-mic"
          >
            {mic.phase === 'transcribing'
              ? <ActivityIndicator size="small" color={t.accent} />
              : <Ionicons name={mic.phase === 'recording' ? 'stop-circle' : 'mic-outline'} size={21} color={mic.phase === 'recording' ? t.accent : disabled ? t.mutedStrong : t.muted} />}
          </Pressable>
        ) : null}
        {isStreaming ? (
          <Pressable
            onPress={() => { tap(); onAbort?.(); }}
            style={[styles.send, { width: 44, height: 44, backgroundColor: t.textStrong }]}
            accessibilityRole="button"
            accessibilityLabel="Stop generating"
          >
            <Ionicons name="stop" size={14} color={t.bg} />
          </Pressable>
        ) : null}
        {isStreaming && !canSend ? null : (
          <Pressable
            onPress={submit}
            disabled={!canSend}
            style={({ pressed }) => [
              styles.send,
              {
                width: 44,
                height: 44,
                backgroundColor: t.accent,
                opacity: canSend ? 1 : 0.3,
                transform: [{ scale: pressed ? 0.94 : 1 }],
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel={isStreaming ? 'Queue message' : 'Send message'}
            accessibilityState={{ disabled: !canSend }}
          >
            <Ionicons name={isStreaming ? 'time-outline' : 'arrow-up'} size={18} color={t.accentForeground} />
          </Pressable>
        )}
      </View>
    </View>
    </View>
  );
}

const styles = themedStyles(() => ({
  box: {
    borderWidth: 1,
    paddingLeft: 4,
    paddingRight: 6,
    paddingVertical: 5,
    boxShadow: '0px 8px 24px -8px rgba(0,0,0,0.45)',
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  attach: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  input: { flex: 1, minHeight: 44, maxHeight: 140, paddingTop: 11, paddingBottom: 8, paddingHorizontal: 2, outlineStyle: 'none' },
  send: { borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  atts: { flexDirection: 'row', gap: 10, paddingLeft: 8, paddingRight: 8, paddingTop: 8, paddingBottom: 4 },
  att: { width: 56, height: 56, borderRadius: 10, borderWidth: 1 },
  fileAtt: { alignItems: 'center', justifyContent: 'center', padding: 4, gap: 2 },
  hints: { paddingVertical: 4, marginBottom: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  hint: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 10, borderRadius: 10 },
  attX: { position: 'absolute', top: -6, right: -6, width: 20, height: 20, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
}));
