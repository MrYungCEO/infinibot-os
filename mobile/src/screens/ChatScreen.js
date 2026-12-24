/**
 * ChatScreen — the Chat tab. The same conversations as the web chat
 * (/webchat), read from and written to the gateway session store, in the same
 * visual language.
 *
 *   ┌ header: [chats]  title · agent ▾ · status          [sub-agents] [new] ┐
 *   │ transcript (web-styled turns, tool cards, live panels)                 │
 *   │ composer — floats above the dock, lifts with the keyboard              │
 *   └────────────────────────────────────────────────────────────────────────┘
 *
 * Phones: the chats list is a slide-in drawer. Tablets (>= 900pt): it docks on
 * the left and the transcript keeps the web's 768pt reading column.
 *
 * All state lives in `gateway.chat` (src/chat/useChatSync.js) so it survives
 * tab switches and keeps receiving live events while another tab is open.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Keyboard,

  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AgentChip, AgentPicker } from '../chat/AgentSwitcher';
import { ChatComposer } from '../chat/ChatComposer';
import { JumpToBottomButton } from '../chat/JumpToBottomButton';
import { useStickToBottom } from '../chat/useStickToBottom';
import { noteLocalSend, stableTurnKey } from '../chat/scroll-follow';
import { CliModeSwitcher } from '../chat/CliModeSwitcher';
import { CLI_LABELS, folderName } from '../chat/cli-route';
import { ChatSessionsDrawer, ChatSessionsPanel } from '../chat/ChatSessionsPanel';
import { BrandAvatar, ChatRichProvider, ChatTurn, TranscriptSkeleton } from '../chat/ChatTranscript';
import { InlinePromptCards } from '../user-input/InlinePromptCards';
import { contactTitle, isAgentContactKey, useAgentContacts, useAgentContactsGateway } from '../chat/contacts/agent-contacts-store';
import { useChatTokens } from '../chat/chat-tokens';
import { agentLabel, sessionTitle } from '../chat/session-sync';
import { SubAgentActivity } from '../components/SubAgentActivity';
import { DOCK_HEIGHT, DOCK_H_MARGIN, DOCK_V_MARGIN_BASE } from '../components/FloatingDock';
import { tap } from '../utils/haptics';

import { bindingPatch, isGroupChatKey, isGroupBusy, memberInfos, MODE_LABELS, MODES, rosterName } from '../chat/group/group-logic';
import { useGroupChat } from '../chat/group/useGroupChat';
import { GroupSheet } from '../chat/group/GroupSheet';
import { BindingChip } from '../chat/group/GroupContext';
import { GroupTranscript } from '../chat/group/GroupTranscript';
import { GroupComposer } from '../chat/group/GroupComposer';
import { WorkflowsPanel } from '../chat/group/WorkflowsPanel';
import { GroupRunSettingsSheet } from '../chat/group/GroupRunSettingsSheet';
import { settingsSummary, supportsComposerParity } from '../chat/group/composer-logic';
import { SlidersIcon } from '../infini/icons';
import { AvatarStack } from '../chat/group/GroupAvatar';
import { GroupPhotoSheet } from '../chat/group/GroupPhotoSheet';
import { attachGroupPhotoGateway, ensureGroupPhotos, groupPhotoUrl, useGroupPhotosVersion } from '../chat/group/group-photo';
import { useNavStatusGateway } from '../chat/nav-status';
import { CHAT_TABLET_MIN as TABLET_MIN, CHAT_SIDE_WIDTH as SIDE_WIDTH, CHAT_READING_WIDTH as READING_WIDTH, CHAT_PHONE_SIDE_WIDTH as PHONE_SIDE_WIDTH } from '../chat/layout';
import { Modal, useLayout } from '../lib/layout/use-layout';
import { openWebPath } from '../navigation/web-link';
import { useSecureMode } from '../secure/useSecureMode';
import { useSecureChatLane } from '../secure/useSecureChatLane';
import { isSecureSessionKey } from '../secure/secure-logic';
import { PendingPromptChip } from '../user-input/PendingPromptChip';
import { inputIdFromParams, missingKeyAction } from '../user-input/user-input-model';
import { focusRequest, refreshPrompts } from '../user-input/user-input-store';
import { groupIdFromKey } from '../chat/group/group-logic';
import { SecureBadge, SecureError, SecureToggle } from '../secure/SecureControls';
import { ModelSheet } from '../chat/ModelSheet';
import { ScheduleCards, useScheduleGateway } from '../chat/ScheduleCards';
import { CONTINUE_PROMPT, canContinue, canRegenerate, responseActionMessage } from '../chat/chat-parity';
import { THINKING_LABELS } from '../chat/group/composer-logic';
import { themedStyles } from '../theme/themed-styles';
import { ModalGlass } from '../ui-kit/Glass';
import { BackdropPatch } from '../components/ScreenBackdrop';


// Questions render as inline cards in a non-empty transcript; the chip keeps the rest.
const INLINE_KINDS = ['question'];
// Sending from this device (an optimistic, still-pending user turn at the
// end) always jumps to the latest; messages from other devices don't yank.
const isOwnTurn = (turn) => turn?.role === 'user' && Boolean(turn.pending);
// Web: rows carry data-turn-key so an older-page prepend can re-anchor on the
// exact row the reader was looking at (useStickToBottom).
const TURN_ANCHOR = Platform.OS === 'web';

// Same starters as the web chat's empty state.
const SUGGESTIONS = [
  { title: 'Summarize my day', prompt: "Summarize what's on my plate today across tasks, projects and inbox." },
  { title: 'Plan a feature', prompt: 'Help me plan a new feature: ask me the key questions first.' },
  { title: 'Review my agents', prompt: 'Which agents are running right now and what are they working on?' },
  { title: 'Draft a message', prompt: 'Draft a short, friendly follow-up message to a client.' },
];

function HeaderButton({ icon, svg: Svg, onPress, label, active, badge, testID }) {
  const t = useChatTokens();
  return (
    <Pressable
      onPress={() => { tap(); onPress(); }}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: Boolean(active) }}
      testID={testID}
      style={({ pressed }) => [
        styles.headBtn,
        { borderColor: active ? t.borderStrong : t.borderNeutral, backgroundColor: active ? t.accentSoft : pressed ? t.rowHover : t.surface },
      ]}
    >
      {Svg ? <Svg size={19} color={active ? t.accent : t.text} /> : <Ionicons name={icon} size={19} color={active ? t.accent : t.text} />}
      {badge ? <View style={[styles.headBadge, { backgroundColor: t.accent, borderColor: t.bg }]} /> : null}
    </Pressable>
  );
}

export function ChatScreen({ navigation, route, gateway }) {
  const chat = gateway.chat;
  const { status, connect } = gateway;
  const connected = status === 'connected';
  const t = useChatTokens();
  const insets = useSafeAreaInsets();
  // On a phone on its side the dock is a rail, the chats list docks beside the
  // conversation, and bars shrink (they come out of 390 px of height).
  const { width, compactHeight, twoPane } = useLayout();
  const tablet = width >= TABLET_MIN;
  const [listHidden, setListHidden] = useState(false);
  const canDock = tablet || (compactHeight && twoPane);
  const docked = tablet || (canDock && !listHidden);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  const [showSubAgents, setShowSubAgents] = useState(false);
  const [composerHeight, setComposerHeight] = useState(56);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  // "Edit and resend": the text goes back in the composer for review.
  const [editDraft, setEditDraft] = useState(null);

  // Schedule proposals / cards from agents (schedule_propose / schedule_show).
  useScheduleGateway(gateway);
  // Pinned agent contacts (server-side agentContacts.*) for the chats drawer.
  useAgentContactsGateway(gateway, chat.activeKey);
  const contacts = useAgentContacts();
  // Nav-row live status (typing / working / waiting / error) + group photos.
  useNavStatusGateway(gateway, chat.activeKey);
  useEffect(() => {
    if (!connected) return undefined;
    attachGroupPhotoGateway(gateway);
    return () => attachGroupPhotoGateway(null);
  }, [connected]); // eslint-disable-line react-hooks/exhaustive-deps
  useGroupPhotosVersion();
  const [photoSheetOpen, setPhotoSheetOpen] = useState(false);

  // Group transcripts own their list; they report their jump-button state here.
  const [groupJump, setGroupJump] = useState(null);

  // ── agent group chats (agent:<id>:groupchat-<id>) ──────────────────────
  const isGroup = isGroupChatKey(chat.activeKey);
  const group = useGroupChat({ sessionKey: isGroup ? chat.activeKey : null, connected, sendReq: gateway.sendReq, subscribeEvent: gateway.subscribeEvent });
  const groupMembers = useMemo(() => memberInfos(group.group, chat.agents), [group.group, chat.agents]);
  const groupBusy = isGroup && isGroupBusy(group);
  // The open group's photo (version from groupchat.get → refetch when it moves).
  const groupPhotoV = group.group?.photo;
  useEffect(() => {
    if (connected && isGroup && groupPhotoV !== undefined) void ensureGroupPhotos([chat.activeKey], true);
  }, [connected, isGroup, chat.activeKey, groupPhotoV]);
  const [groupSheet, setGroupSheet] = useState(null); // null | 'create' | 'edit'
  const [groupSheetBusy, setGroupSheetBusy] = useState(false);
  const [groupSheetError, setGroupSheetError] = useState(null);
  const [groupTab, setGroupTab] = useState('chat');
  const [modeMenu, setModeMenu] = useState(false);
  const [groupRefreshing, setGroupRefreshing] = useState(false);
  const [runSettingsOpen, setRunSettingsOpen] = useState(false);
  const [runSettingsError, setRunSettingsError] = useState(null);
  const changeRunSettings = useCallback(async (change) => {
    setRunSettingsError(null);
    try {
      await group.setSettings(change);
    } catch (err) {
      setRunSettingsError(String(err?.message ?? err).replace(/^Error:\s*/, ''));
    }
  }, [group]);
  useEffect(() => { setGroupTab('chat'); }, [chat.activeKey]);

  // ── Secure Mode: a compact lane toggle by the composer; the key decides the lane.
  const secure = useSecureMode(gateway.sendReq, gateway.subscribeEvent, { connected });
  const lane = useSecureChatLane({ chat, secure, sendReq: gateway.sendReq });
  const keySecure = isSecureSessionKey(chat.activeKey);
  const [secureRowH, setSecureRowH] = useState(0);
  const showSecureRow = (!isGroup || (keySecure && groupTab === 'chat')) && !(compactHeight && keyboardHeight > 0);

  const openGroupSheet = useCallback((kind) => {
    setGroupSheetError(null);
    setGroupSheet(kind);
  }, []);

  const submitGroupSheet = useCallback(async (v) => {
    setGroupSheetBusy(true);
    setGroupSheetError(null);
    try {
      if (groupSheet === 'create') {
        const { binding, ...rest } = v;
        const res = await gateway.sendReq('groupchat.create', { ...rest, ...(binding ? { binding } : {}) });
        await chat.loadSessions({ silent: true });
        chat.openSession(res.key);
      } else {
        const binding = bindingPatch(v.binding, group.group?.binding);
        await group.update({
          members: v.members,
          mode: v.mode,
          moderatorId: v.moderatorId,
          settings: { model: v.settings?.model ?? null, thinkingLevel: v.settings?.thinkingLevel ?? null },
          ...(binding !== undefined ? { binding } : {}),
        });
        if (v.title && v.title !== sessionTitle(chat.activeRow)) await chat.renameSession(chat.activeKey, v.title);
      }
      setGroupSheet(null);
    } catch (err) {
      setGroupSheetError(String(err?.message ?? err).replace(/^Error:\s*/, ''));
    } finally {
      setGroupSheetBusy(false);
    }
  }, [groupSheet, gateway, chat, group]);

  const showRun = useCallback((runId) => {
    group.setRunFilter(runId);
    setGroupTab('chat');
  }, [group]);

  // Deep link / notification tap: chat/<sessionKey>.
  const linkedKey = route?.params?.sessionKey;
  useEffect(() => {
    if (!linkedKey) return;
    chat.openSession(linkedKey);
    navigation.setParams({ sessionKey: undefined });
  }, [linkedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Deep link /chat?input=<id> (the link an agent sends on Telegram & co for
  // request_secret): open that request's modal.
  const linkedInput = inputIdFromParams(route?.params);
  useEffect(() => {
    if (!linkedInput) return;
    focusRequest(linkedInput);
    refreshPrompts();
    navigation.setParams({ input: undefined });
  }, [linkedInput]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Ask AI about this" from the knowledge graph (and any other screen): a
  // draft message to prefill the composer with. Kept until the next handoff.
  const routeDraft = route?.params?.draft;
  const draft = editDraft?.text ?? routeDraft;
  const draftKey = editDraft ? `edit-${editDraft.n}` : (route?.params?.draftKey || routeDraft);
  useEffect(() => { setEditDraft(null); }, [chat.activeKey]);

  useEffect(() => {
    const showEvt = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvt = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const a = Keyboard.addListener(showEvt, (e) => setKeyboardHeight(e.endCoordinates?.height || 0));
    const b = Keyboard.addListener(hideEvt, () => setKeyboardHeight(0));
    return () => { a.remove(); b.remove(); };
  }, []);

  // Stick to the newest message unless the user scrolled up to read.
  const turnCount = chat.turns.length;
  const lastTurn = chat.turns[turnCount - 1];
  // A missing / rejected API key (run error or the agent's reply) → a button
  // to the place to set it (Setup › AI brain), same text the web points to.
  const keyAction = useMemo(() => {
    const fromError = missingKeyAction(chat.live.error);
    if (fromError) return fromError;
    if (lastTurn?.role !== 'assistant') return null;
    return missingKeyAction((lastTurn.blocks || []).map((b) => b?.text || '').join('\n'));
  }, [chat.live.error, lastTurn]);
  const tailSignature = `${turnCount}:${lastTurn?.blocks?.length || 0}:${lastTurn?.blocks?.[lastTurn.blocks.length - 1]?.text?.length || 0}`;
  // Always open at the latest message; stay pinned while at the bottom; while
  // reading older messages nothing yanks — the jump button counts arrivals.
  const follow = useStickToBottom({
    items: chat.turns,
    resetKey: chat.activeKey || '',
    isOwn: isOwnTurn,
    getId: stableTurnKey,
    onNearTop: chat.hasOlder && !chat.loadingOlder ? chat.loadOlder : undefined,
  });
  const followIfPinned = follow.followIfPinned;
  useEffect(() => { followIfPinned(); }, [tailSignature, composerHeight, keyboardHeight, width, followIfPinned]);

  // Renames / pins / deletes made on another device have no broadcast on
  // older gateways — re-read the list whenever it is brought into view.
  useEffect(() => {
    if (drawerOpen && connected) chat.loadSessions({ silent: true });
  }, [drawerOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try { await chat.refresh(); } finally { setRefreshing(false); }
  }, [chat]);

  const openLink = useCallback((link, title) => {
    const path = link.path || (link.tab ? `/${link.tab}` : null);
    if (!path) return;
    openWebPath(navigation.getParent(), path, title || link.label);
  }, [navigation]);

  // Rich replies: quick replies send as the user; mesh card → map / sub-agent chat.
  // (`chat` is a fresh object every render: read it through a ref so the
  // context value — and every memoized turn under it — stays stable.)
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const richActions = useMemo(() => ({
    onReply: (text) => chatRef.current.send(text),
    onOpenMap: () => openWebPath(navigation.getParent(), '/mesh', 'Agent Mesh'),
    onOpenSession: (key) => chatRef.current.openSession(key),
  }), [navigation]);

  const agentName = agentLabel(chat.agents, chat.currentAgentId);
  const contactRow = contacts.contacts.find((c) => c.sessionKey === chat.activeKey);
  const title = chat.activeKey
    ? (contactRow ? contactTitle(contactRow)
      : isAgentContactKey(chat.activeKey) ? agentName
      : isGroup && !chat.activeRow?.label && group.group?.title ? group.group.title : sessionTitle(chat.activeRow))
    : 'New chat';
  const replying = Object.values(group.live || {}).map((x) => rosterName(chat.agents, x.agentId));

  // Composer sits above the floating dock; with the keyboard up it rides the keyboard.
  const dockClear = compactHeight ? Math.max(insets.bottom, 8) : DOCK_HEIGHT + DOCK_V_MARGIN_BASE + Math.max(insets.bottom, 8) + 8;
  const typing = keyboardHeight > 0;
  const focusMode = compactHeight && typing; // only the conversation and composer
  const composerBottom = keyboardHeight > 0 ? keyboardHeight + 8 : dockClear;
  // The group Workflows tab has no composer: don't reserve (or fade) room for one.
  const composerHeightEff = isGroup && groupTab === 'workflows' ? -36 : composerHeight + (showSecureRow ? secureRowH : 0);
  const listBottomPad = composerBottom + composerHeightEff + 48; // clears the fade above the composer

  const statusLabel = connected ? null : status === 'connecting' ? 'Connecting…' : 'Offline';

  // Web-parity turn actions: edit / retry on user turns; regenerate,
  // continue (after a turn timeout) and AI actions on replies.
  const onEdit = useCallback((text) => setEditDraft((cur) => ({ text, n: (cur?.n || 0) + 1 })), []);
  const onRetry = useCallback((id) => { chat.retryFailed(id); }, [chat]);
  const onRegenerate = useCallback(() => { chat.regenerate(); }, [chat]);
  const onContinue = useCallback(() => { chat.send(CONTINUE_PROMPT); }, [chat]);
  const onAction = useCallback((action, markdown) => { chat.send(responseActionMessage(action.prompt, markdown)); }, [chat]);
  const idle = !chat.isStreaming && connected;
  const lastTurnId = lastTurn?.id;
  const regenOk = canRegenerate(chat.turns, lastTurnId, chat.isStreaming);
  const continueOk = canContinue(chat.turns, lastTurnId, chat.isStreaming);
  const renderItem = useCallback(({ item }) => (
    <View dataSet={TURN_ANCHOR ? { turnKey: stableTurnKey(item) } : undefined}>
    <ChatTurn
      turn={item}
      agentName={agentName}
      sendReq={gateway.sendReq}
      onOpenLink={openLink}
      idle={idle}
      latest={item.id === lastTurnId && connected}
      canRegenerate={item.id === lastTurnId && regenOk && connected}
      canContinue={item.id === lastTurnId && continueOk && connected}
      onEdit={onEdit}
      onRetry={onRetry}
      onRegenerate={onRegenerate}
      onContinue={onContinue}
      onAction={onAction}
    />
    </View>
  ), [agentName, gateway.sendReq, openLink, idle, lastTurnId, regenOk, continueOk, connected, onEdit, onRetry, onRegenerate, onContinue, onAction]);

  // Model + thinking for this chat (web: <webchat-model-picker>). CLI brains
  // pick their own model in the CLI switcher; group chats have their own sheet.
  const showModelChip = !isGroup && chat.route?.mode !== 'cli';
  const chatModel = chat.activeKey ? (chat.activeRow?.modelOverridden === false ? null : chat.activeRow?.model || null) : chat.draftModel;
  const chatThinking = chat.activeKey ? (chat.activeRow?.thinkingLevel || null) : chat.draftThinking;
  const modelChipLabel = `${chatModel ? String(chatModel).split('/').pop() : 'Default model'}${chatThinking ? ` · ${THINKING_LABELS[chatThinking] || chatThinking}` : ''}`;
  const openScheduleEditor = useCallback((rec) => {
    openWebPath(navigation.getParent(), `/schedule?schedule=${encodeURIComponent(rec.id)}`, 'Schedule');
  }, [navigation]);

  const column = useMemo(
    () => ({ width: '100%', maxWidth: READING_WIDTH, alignSelf: 'center', paddingHorizontal: tablet ? 20 : 14 }),
    [tablet],
  );

  let body;
  if (isGroup) {
    if (group.unsupported) {
      body = (
        <View style={styles.center}>
          <Ionicons name="people-outline" size={28} color={t.muted} />
          <Text style={[styles.centerTitle, { color: t.text }]}>Group chats need a gateway update</Text>
          <Text style={[styles.centerText, { color: t.muted }]}>This gateway was started before group chats were installed. Restart the gateway to open this group.</Text>
        </View>
      );
    } else if (group.error && !group.group) {
      body = (
        <View style={styles.center}>
          <Ionicons name="cloud-offline-outline" size={28} color={t.muted} />
          <Text style={[styles.centerTitle, { color: t.text }]}>Couldn't load this group</Text>
          <Text style={[styles.centerText, { color: t.muted }]}>{group.error}</Text>
          <Pressable onPress={() => group.reload()} style={[styles.retry, { borderColor: t.borderStrong }]} accessibilityRole="button">
            <Text style={{ color: t.accent, fontFamily: t.font.semiBold, fontSize: 13 }}>Try again</Text>
          </Pressable>
        </View>
      );
    } else if (groupTab === 'workflows') {
      body = (
        <WorkflowsPanel group={group} members={groupMembers} agents={chat.agents} contentStyle={column} bottomPad={listBottomPad} onRunStarted={showRun} />
      );
    } else {
      body = (
        <GroupTranscript
          group={group}
          agents={chat.agents}
          members={groupMembers}
          onShowRun={showRun}
          contentStyle={column}
          bottomPad={listBottomPad}
          refreshing={groupRefreshing}
          sendReq={gateway.sendReq}
          onOpenLink={openLink}
          onRefresh={async () => { setGroupRefreshing(true); try { await group.reload({ quiet: true }); } finally { setGroupRefreshing(false); } }}
          onJumpState={setGroupJump}
        />
      );
    }
  } else if (chat.activeKey && chat.historyLoading && turnCount === 0) {
    body = <View style={[column, styles.pad]}><TranscriptSkeleton /></View>;
  } else if (chat.activeKey && chat.historyError && turnCount === 0) {
    body = (
      <View style={styles.center}>
        <Ionicons name="cloud-offline-outline" size={28} color={t.muted} />
        <Text style={[styles.centerTitle, { color: t.text }]}>Couldn't load this chat</Text>
        <Text style={[styles.centerText, { color: t.muted }]}>{chat.historyError}</Text>
        <Pressable onPress={() => chat.refresh()} style={[styles.retry, { borderColor: t.borderStrong }]} accessibilityRole="button">
          <Text style={{ color: t.accent, fontFamily: t.font.semiBold, fontSize: 13 }}>Try again</Text>
        </Pressable>
      </View>
    );
  } else if (turnCount === 0) {
    // Scrolls instead of overflowing: when the composer grows (slash hints,
    // attachments, keyboard) the hero used to slide up over the header.
    body = (
      <ScrollView
        style={styles.flex}
        contentContainerStyle={[styles.center, { flex: undefined, flexGrow: 1, flexShrink: 0, flexBasis: 'auto', paddingTop: compactHeight ? 12 : 0, paddingBottom: listBottomPad }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {compactHeight ? null : <BrandAvatar size={56} live />}
        <Text style={[styles.heroTitle, { color: t.textStrong, fontFamily: t.font.bold }]}>How can I help?</Text>
        <Text style={[styles.centerText, { color: t.muted }]}>
          {chat.activeKey ? 'No messages in this chat yet.' : `You're talking to ${agentName}. Chats sync with the web.`}
        </Text>
        <View style={styles.suggest}>
          {SUGGESTIONS.map((s) => (
            <Pressable
              key={s.title}
              disabled={!connected}
              onPress={() => { tap(); chat.send(s.prompt); }}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.suggestItem,
                { borderColor: t.border, backgroundColor: pressed ? t.surfaceStrong : t.surface, borderRadius: t.radius.panel, opacity: connected ? 1 : 0.5 },
              ]}
            >
              <Text style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 13 }}>{s.title}</Text>
              <Text numberOfLines={2} style={{ color: t.muted, fontSize: 12, lineHeight: 16 }}>{s.prompt}</Text>
            </Pressable>
          ))}
        </View>
      </ScrollView>
    );
  } else {
    body = (
      <FlatList
        ref={follow.listRef}
        {...follow.listProps}
        testID="chat-transcript-list"
        data={chat.turns}
        keyExtractor={stableTurnKey}
        renderItem={renderItem}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={[column, { paddingTop: 16, paddingBottom: listBottomPad }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.accent} colors={[t.accent]} progressBackgroundColor={t.side} />}
        ListHeaderComponent={
          chat.hasOlder ? (
            <Pressable onPress={chat.loadOlder} disabled={chat.loadingOlder} style={styles.older} accessibilityRole="button">
              {chat.loadingOlder
                ? <ActivityIndicator size="small" color={t.accent} />
                : <Text style={{ color: t.accent, fontFamily: t.font.semiBold, fontSize: 12 }}>Load earlier messages</Text>}
            </Pressable>
          ) : null
        }
        ListFooterComponent={
          <>
            <InlinePromptCards sessionKey={chat.activeKey} />
            <ScheduleCards sessionKey={chat.activeKey} onEdit={openScheduleEditor} />
            {chat.live.error ? (
              <Text style={[styles.error, { color: t.danger, backgroundColor: t.dangerSubtle, borderColor: t.danger, borderRadius: t.radius.row }]}>
                {chat.live.error}
              </Text>
            ) : null}
            {keyAction ? (
              <Pressable
                testID="chat-set-api-key"
                onPress={() => { tap(); openWebPath(navigation.getParent(), keyAction.link, 'AI brain'); }}
                accessibilityRole="button"
                style={[styles.older, { flexDirection: 'row', gap: 6, borderColor: t.accent, borderWidth: 1, borderRadius: t.radius.row, marginTop: 8 }]}
              >
                <Ionicons name="key-outline" size={14} color={t.accent} />
                <Text style={{ color: t.accent, fontFamily: t.font.semiBold, fontSize: 13 }}>{keyAction.label}</Text>
              </Pressable>
            ) : null}
          </>
        }
      />
    );
  }

  return (
    <ChatRichProvider value={richActions}>
    <View style={[styles.root, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <View style={styles.split}>
        {docked ? (
          <View style={{ width: tablet ? SIDE_WIDTH : PHONE_SIDE_WIDTH }}>
            <ChatSessionsPanel chat={chat} connected={connected} docked compact={compactHeight} onNewGroup={() => openGroupSheet('create')} />
          </View>
        ) : null}

        <View style={styles.main}>
          {focusMode ? null : <View style={[styles.header, compactHeight && styles.headerCompact, { borderBottomColor: t.borderNeutral }]}>
            {!tablet ? (
              <HeaderButton icon="menu" label={!canDock ? 'Open chats' : docked ? 'Hide chats list' : 'Show chats list'} onPress={() => (canDock ? setListHidden((v) => !v) : setDrawerOpen(true))} badge={chat.unreadCount > 0} />
            ) : null}
            {isGroup && group.group && group.group.photo !== undefined ? (
              <Pressable
                onPress={() => setPhotoSheetOpen(true)}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="Change group photo"
                testID="group-photo-button"
                style={[styles.groupPhotoBtn, { borderColor: t.borderStrong, backgroundColor: t.surface }]}
              >
                {groupPhotoUrl(chat.activeKey) ? (
                  <Image source={{ uri: groupPhotoUrl(chat.activeKey) }} style={styles.groupPhotoImg} />
                ) : groupMembers.length ? (
                  <AvatarStack members={groupMembers} size={20} max={2} />
                ) : (
                  <Ionicons name="camera-outline" size={16} color={t.accent} />
                )}
              </Pressable>
            ) : isGroup && groupMembers.length ? <AvatarStack members={groupMembers} size={24} max={2} /> : null}
            <View style={styles.headTitles}>
              <Text numberOfLines={1} style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 16 }} accessibilityRole="header">
                {title}
              </Text>
              <View style={styles.headSub}>
                {isGroup ? (
                  <Text numberOfLines={1} style={{ color: groupBusy ? t.accent : t.muted, fontSize: 12, fontFamily: t.font.medium, flexShrink: 1 }}>
                    {groupBusy
                      ? (replying.length ? `${replying.join(', ')} replying…` : 'Working…')
                      : `${groupMembers.length} agent${groupMembers.length === 1 ? '' : 's'}`}
                    {!connected && statusLabel ? ` · ${statusLabel}` : ''}
                  </Text>
                ) : <AgentChip agents={chat.agents} agentId={chat.currentAgentId} onPress={() => setAgentPickerOpen(true)} />}
                {showModelChip ? (
                  <Pressable
                    onPress={() => { tap(); setModelSheetOpen(true); }}
                    disabled={!connected}
                    hitSlop={6}
                    testID="chat-model-chip"
                    accessibilityRole="button"
                    accessibilityLabel={`Model and thinking: ${modelChipLabel}. Change`}
                    style={styles.modelTap}
                  >
                    <View style={[styles.modelChip, { borderColor: t.borderNeutral, backgroundColor: t.surface }]}>
                    <Ionicons name="hardware-chip-outline" size={11} color={chatModel ? t.accent : t.muted} />
                    <Text numberOfLines={1} style={{ color: chatModel ? t.text : t.muted, fontSize: 12, fontFamily: t.font.medium, flexShrink: 1 }}>{modelChipLabel}</Text>
                    </View>
                  </Pressable>
                ) : null}
                {isGroup ? null : chat.isStreaming ? (
                  <Text style={{ color: t.accent, fontSize: 12, fontFamily: t.font.medium }}>replying…</Text>
                ) : statusLabel ? (
                  <Text style={{ color: status === 'connecting' ? t.warn : t.danger, fontSize: 12, fontFamily: t.font.medium }}>{statusLabel}</Text>
                ) : null}
              </View>
            </View>
            {isGroup && supportsComposerParity(group.group) ? (
              <HeaderButton
                svg={SlidersIcon}
                label={`Models and thinking: ${settingsSummary(group.group)}`}
                testID="group-run-settings-button"
                badge={Object.keys(group.group.memberSettings || {}).length > 0}
                onPress={() => { setRunSettingsError(null); setRunSettingsOpen(true); }}
              />
            ) : null}
            {secure.enabled || keySecure ? <SecureBadge compact label={secure.enabled ? 'Secure' : 'Locked'} /> : null}
            {isGroup ? (
              <HeaderButton icon="people-outline" label="Members and settings" onPress={() => openGroupSheet('edit')} />
            ) : null}
            {isGroup ? null : <HeaderButton
              icon="git-branch-outline"
              label={showSubAgents ? 'Hide sub-agent activity' : 'Show sub-agent activity'}
              active={showSubAgents}
              onPress={() => setShowSubAgents((v) => !v)}
            />}
            <HeaderButton icon="create-outline" label={keySecure && !isGroup ? 'New secure chat' : 'New chat'} onPress={() => (keySecure && !isGroup ? void lane.newSecureChat() : chat.newChat())} />
          </View>}

          {!connected && status !== 'connecting' ? (
            <Pressable
              onPress={connect}
              style={[styles.offline, { backgroundColor: t.dangerSubtle, borderBottomColor: t.borderNeutral }]}
              accessibilityRole="button"
            >
              <Ionicons name="cloud-offline-outline" size={14} color={t.danger} />
              <Text style={{ color: t.text, fontSize: 13, flex: 1 }}>You’re offline. New messages won’t send.</Text>
              <Text style={{ color: t.accent, fontSize: 13, fontFamily: t.font.semiBold }}>Reconnect</Text>
            </Pressable>
          ) : null}

          {showSubAgents && !isGroup && !focusMode ? <SubAgentActivity gateway={gateway} style={[styles.subAgents, compactHeight && { maxHeight: 120 }]} /> : null}

          {isGroup && group.group && !focusMode ? (
            <>
            {group.group.binding !== undefined ? (
              <View style={styles.gBind}>
                <BindingChip binding={group.group.binding} repo={group.group.repo} onPress={() => openGroupSheet('edit')} />
              </View>
            ) : null}
            <View style={[styles.gTabs, { borderBottomColor: t.borderNeutral }]} accessibilityRole="tablist">
              {[['chat', 'chatbubbles-outline', 'Chat'], ['workflows', 'git-network-outline', 'Workflows']].map(([k, icon, label]) => {
                const on = groupTab === k;
                const count = k === 'workflows' ? (group.group.workflows || []).length : 0;
                return (
                  <Pressable key={k} testID={`group-tab-${k}`} onPress={() => { tap(); setGroupTab(k); }} accessibilityRole="tab" accessibilityState={{ selected: on }}
                    style={[styles.gTab, { borderBottomColor: on ? t.accent : 'transparent' }]}>
                    <Ionicons name={icon} size={15} color={on ? t.accent : t.muted} />
                    <Text style={{ color: on ? t.textStrong : t.muted, fontFamily: t.font.semiBold, fontSize: 13 }}>{label}</Text>
                    {count ? <Text style={[styles.gCount, { color: t.accentForeground, backgroundColor: t.accent }]}>{count}</Text> : null}
                  </Pressable>
                );
              })}
              <View style={styles.flex} />
              <Pressable onPress={() => { tap(); setModeMenu(true); }} accessibilityRole="button" accessibilityLabel={`Who replies: ${MODE_LABELS[group.group.mode]?.label}. Change`}
                style={[styles.gMode, { borderColor: t.borderNeutral, backgroundColor: t.surface }]}>
                <Text numberOfLines={1} style={{ color: t.text, fontSize: 12, fontFamily: t.font.medium }}>{MODE_LABELS[group.group.mode]?.label}</Text>
                <Ionicons name="chevron-down" size={12} color={t.muted} />
              </Pressable>
            </View>
            </>
          ) : null}
          {isGroup && group.error && group.group ? (
            <Pressable onPress={() => group.setError(null)} style={[styles.gErr, { backgroundColor: t.dangerSubtle, borderBottomColor: t.borderNeutral }]} accessibilityRole="alert">
              <Text style={{ color: t.danger, fontSize: 12, flex: 1 }}>{group.error}</Text>
              <Ionicons name="close" size={14} color={t.danger} />
            </Pressable>
          ) : null}

          <View style={styles.flex}>{body}</View>

          {/* The transcript passes under the glass composer and ends there: below
              it the page itself is drawn again, so no text shows around the dock. */}
          <BackdropPatch height={composerBottom + Math.max(0, composerHeightEff / 2)} />
          {(() => {
            // One jump-to-latest control for regular / contact / group chats.
            const j = isGroup
              ? (groupTab !== 'workflows' && groupJump ? groupJump : null)
              : (turnCount > 0 ? { show: follow.showJump, unread: follow.unread, jump: follow.jump } : null);
            return (
              <JumpToBottomButton
                visible={Boolean(j?.show)}
                unread={j?.unread || 0}
                onPress={() => { tap(); j?.jump(); }}
                bottom={composerBottom + Math.max(composerHeightEff, 0) + 12}
                right={tablet ? 24 : 16}
              />
            );
          })()}
          <View
            pointerEvents="box-none"
            style={[styles.composerWrap, { bottom: composerBottom, paddingHorizontal: tablet ? 20 : DOCK_H_MARGIN - 8 }]}
          >
            <View style={{ width: '100%', maxWidth: READING_WIDTH, alignSelf: 'center' }}>
              {/* The agent (API or CLI brain) is waiting on a secret / answer / approval from this chat. */}
              <PendingPromptChip sessionKey={chat.activeKey} groupId={isGroup ? groupIdFromKey(chat.activeKey) : null} excludeKinds={!isGroup && turnCount > 0 ? INLINE_KINDS : null} />
              {showSecureRow ? (
                <View style={styles.secureRow} onLayout={(e) => setSecureRowH(e.nativeEvent.layout.height)}>
                  {lane.laneError ? <SecureError text={lane.laneError} onDismiss={lane.clearError} style={styles.flex} /> : <View style={styles.flex} />}
                  {isGroup ? (
                    <SecureBadge label="Secure group" />
                  ) : (
                    <SecureToggle
                      compact
                      floating
                      value={keySecure}
                      busy={lane.switching || secure.busy}
                      disabled={!connected || !secure.supported}
                      onChange={(on) => { tap(); void lane.setLane(on); }}
                    />
                  )}
                </View>
              ) : null}
              {isGroup ? (
                groupTab === 'chat' && group.group ? (
                  <GroupComposer
                    key={chat.activeKey}
                    members={groupMembers}
                    group={group.group}
                    busy={groupBusy}
                    sending={group.sending}
                    disabled={!connected}
                    onSend={(...args) => { noteLocalSend(chat.activeKey); return group.send(...args); }}
                    onStop={group.stop}
                    onOpenSettings={() => { setRunSettingsError(null); setRunSettingsOpen(true); }}
                    settingsLabel={settingsSummary(group.group)}
                    onHeightChange={setComposerHeight}
                    secure={keySecure}
                  />
                ) : null
              ) : (
              <ChatComposer
                key={keySecure ? 'lane-secure' : 'lane-normal'}
                onSend={chat.send}
                onAbort={chat.abort}
                isStreaming={chat.isStreaming}
                queue={keySecure ? null : chat.queue}
                disabled={!connected}
                placeholder={keySecure
                  ? `Secure message to ${agentName}`
                  : chat.route?.mode === 'cli'
                    ? `Message ${CLI_LABELS[chat.route.backend]} in ${folderName(chat.route.cwd)}`
                    : `Message ${agentName}`}
                accessory={keySecure ? null : (
                  <CliModeSwitcher
                    route={chat.route}
                    backends={chat.cliBackends}
                    cliModels={chat.cliModels}
                    cliSupported={chat.cliSupported === true}
                    folders={chat.cliFolders}
                    agentName={agentName}
                    onChange={chat.setRoute}
                    disabled={!connected || chat.isStreaming}
                    sessions={chat.cliSessions}
                    sessionsLoading={chat.cliSessionsLoading}
                    onLoadSessions={chat.loadCliSessions}
                    onPickSession={chat.pickCliSession}
                    boundSession={chat.cliLink}
                  />
                )}
                onHeightChange={setComposerHeight}
                draft={keySecure && !editDraft ? undefined : draft}
                draftKey={keySecure && !editDraft ? undefined : draftKey}
                cliCommands={!keySecure && chat.cliSupported === true}
                secure={keySecure}
              />
              )}
            </View>
          </View>

          {chat.toast ? (
            <View style={[styles.toast, { bottom: composerBottom + composerHeight + 10, backgroundColor: t.side, borderColor: t.borderStrong }]} accessibilityLiveRegion="polite">
              <Text style={{ color: t.text, fontSize: 13 }}>{chat.toast}</Text>
            </View>
          ) : null}
        </View>
      </View>

      {!canDock ? (
        <ChatSessionsDrawer
          visible={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          chat={chat}
          connected={connected}
          width={Math.min(width * 0.86, 340)}
          onNewGroup={() => openGroupSheet('create')}
        />
      ) : null}
      {isGroup ? (
        <GroupPhotoSheet
          visible={photoSheetOpen}
          onClose={() => setPhotoSheetOpen(false)}
          groupKey={chat.activeKey}
          members={groupMembers}
          agents={chat.agents}
        />
      ) : null}
      <GroupSheet
        visible={Boolean(groupSheet)}
        onClose={() => setGroupSheet(null)}
        agents={chat.agents}
        heading={groupSheet === 'edit' ? 'Edit group' : 'New group chat'}
        submitLabel={groupSheet === 'edit' ? 'Save' : 'Create group'}
        initial={groupSheet === 'edit' && group.group
          ? { title: title, members: group.group.members.map((m) => m.id), mode: group.group.mode, moderatorId: group.group.moderatorId, binding: group.group.binding ?? null, settings: group.group.settings }
          : null}
        sendReq={gateway.sendReq}
        repo={groupSheet === 'edit' ? group.group?.repo ?? null : null}
        busy={groupSheetBusy}
        error={groupSheetError}
        onSubmit={submitGroupSheet}
        allowSecure={groupSheet === 'create'}
        defaultSecure={keySecure}
      />
      {isGroup && group.group ? (
        <GroupRunSettingsSheet
          visible={runSettingsOpen}
          onClose={() => setRunSettingsOpen(false)}
          group={group.group}
          members={groupMembers}
          agents={chat.agents}
          sendReq={gateway.sendReq}
          onChange={changeRunSettings}
          error={runSettingsError}
        />
      ) : null}
      {modeMenu && group.group ? (
        <Modal visible transparent animationType="fade" onRequestClose={() => setModeMenu(false)}>
          <Pressable style={styles.modeBackdrop} onPress={() => setModeMenu(false)} accessibilityLabel="Close" />
          <View style={[styles.modeSheet, { borderColor: 'transparent', paddingBottom: Math.max(insets.bottom, 12) }]}>
            <ModalGlass sheet radius={20} />
            <Text style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 15, paddingHorizontal: 8, paddingBottom: 8 }}>Who replies</Text>
            <ScrollView style={{ flexGrow: 0, flexShrink: 1 }}>
            {MODES.map((m) => {
              const on = group.group.mode === m;
              return (
                <Pressable key={m} onPress={() => { tap(); setModeMenu(false); group.setMode(m); }} accessibilityRole="radio" accessibilityState={{ checked: on }}
                  style={({ pressed }) => [styles.modeOpt, { backgroundColor: on ? t.accentSoft : pressed ? t.rowHover : 'transparent' }]}>
                  <View style={styles.flex}>
                    <Text style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 14 }}>{MODE_LABELS[m].label}</Text>
                    <Text style={{ color: t.muted, fontSize: 12 }}>{MODE_LABELS[m].hint}</Text>
                  </View>
                  {on ? <Ionicons name="checkmark" size={16} color={t.accent} /> : null}
                </Pressable>
              );
            })}
            </ScrollView>
          </View>
        </Modal>
      ) : null}
      {showModelChip ? (
        <ModelSheet
          visible={modelSheetOpen}
          onClose={() => setModelSheetOpen(false)}
          sendReq={gateway.sendReq}
          value={chatModel}
          thinkingLevel={chatThinking}
          defaultLabel={chat.globalModel ? `${agentName}'s model (${chat.globalModel})` : `${agentName}'s model`}
          title="Model for this chat"
          onSelectModel={(m) => { chat.setModel(m); }}
          onSelectThinking={(lvl) => { chat.setThinking(lvl); }}
          testID="chat-model-sheet"
        />
      ) : null}
      <AgentPicker
        visible={agentPickerOpen}
        onClose={() => setAgentPickerOpen(false)}
        agents={chat.agents}
        agentId={chat.currentAgentId}
        onPick={chat.pickAgent}
      />
    </View>
    </ChatRichProvider>
  );
}

const styles = themedStyles(() => ({
  groupPhotoBtn: { width: 34, height: 34, borderRadius: 17, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', marginRight: 2 },
  groupPhotoImg: { width: 34, height: 34 },
  root: { flex: 1, backgroundColor: 'transparent' },
  split: { flex: 1, flexDirection: 'row' },
  main: { flex: 1, minWidth: 0 },
  flex: { flex: 1 },
  pad: { paddingTop: 20 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, minHeight: 60, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  headerCompact: { minHeight: 48, paddingVertical: 2 },
  headBtn: { width: 44, height: 44, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  headBadge: { position: 'absolute', top: 8, right: 8, width: 9, height: 9, borderRadius: 5, borderWidth: 1.5 },
  headTitles: { flex: 1, minWidth: 0, paddingHorizontal: 4 },
  headSub: { flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: -4 },
  modelChip: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, height: 30, maxWidth: 150, flexShrink: 1 },
  modelTap: { height: 44, justifyContent: 'center', flexShrink: 1 },
  offline: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth },
  subAgents: { marginHorizontal: 12, marginTop: 8, maxHeight: 240 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 24 },
  centerTitle: { fontSize: 16, fontWeight: '600', marginTop: 6 },
  centerText: { fontSize: 13, lineHeight: 19, textAlign: 'center', maxWidth: 320 },
  heroTitle: { fontSize: 22, marginTop: 10 },
  retry: { marginTop: 10, borderWidth: 1, borderRadius: 10, paddingHorizontal: 16, minHeight: 40, justifyContent: 'center' },
  suggest: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 18, justifyContent: 'center', maxWidth: 560 },
  suggestItem: { flexBasis: '47%', flexGrow: 1, minWidth: 150, borderWidth: 1, padding: 12, gap: 4 },
  older: { alignSelf: 'center', minHeight: 40, justifyContent: 'center', paddingHorizontal: 16, marginBottom: 8 },
  error: { borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10, fontSize: 13, overflow: 'hidden' },
  composerWrap: { position: 'absolute', left: 0, right: 0 },
  secureRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingBottom: 6 },
  gBind: { flexDirection: 'row', paddingHorizontal: 12, paddingTop: 6 },
  gTabs: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  gTab: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 42, paddingHorizontal: 10, borderBottomWidth: 2 },
  gCount: { fontSize: 12, fontWeight: '700', borderRadius: 8, minWidth: 16, paddingHorizontal: 4, textAlign: 'center', overflow: 'hidden' },
  gMode: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, height: 30, maxWidth: 160 },
  gErr: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, minHeight: 36, borderBottomWidth: StyleSheet.hairlineWidth },
  modeBackdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.55)' },
  modeSheet: { position: 'absolute', bottom: 0, alignSelf: 'center', width: '100%', maxWidth: 640, maxHeight: '92%', borderTopLeftRadius: 20, borderTopRightRadius: 20, borderWidth: 1, borderBottomWidth: 0, padding: 12 },
  modeOpt: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingHorizontal: 10, borderRadius: 12 },
  toast: { position: 'absolute', alignSelf: 'center', maxWidth: '88%', borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10 },
}));

export default ChatScreen;
