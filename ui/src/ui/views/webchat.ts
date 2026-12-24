/**
 * <webchat-view> — full-page, Open WebUI-style chat surface (/webchat).
 *
 * Deliberately has NO backend of its own. Everything rides the same gateway
 * plumbing the grid chat uses:
 *   - transcript:   controllers/chat.ts (loadChatHistory / sendChatMessage /
 *                   abortChatRun / handleChatEvent) against a local ChatState
 *   - tool stream:  app-tool-stream.ts handleAgentEvent ("agent" events)
 *   - sessions:     sessions.list / sessions.patch (label, pinned) /
 *                   sessions.delete — the gateway session store, so chats
 *                   survive reloads and gateway restarts
 *   - roster:       agents.list
 *
 * The selected session lives in the URL (/webchat/<sessionKey>); only the
 * sidebar-collapsed flag touches localStorage.
 *
 * Sidebar layout tiers (viewport width):
 *   wide   >= 1280  full list; width follows the main nav (narrower while the
 *                   main nav is expanded, roomier when it's collapsed)
 *   mid    800–1279 slim icon rail by default
 *   mobile < 800    off-canvas drawer with backdrop
 * A manual toggle overrides the default per tier and is persisted.
 */
import "../components/channel-access";
import { trackPageTopBar, untrackPageTopBar } from "../lib/page-top-bar";
import { loadCliModels } from "../chat/cli-models";
import {
  CLI_MCP_POLL_IDLE_MS,
  CLI_MCP_POLL_RUNNING_MS,
  cliMcpToast,
  parseCliMcp,
  type CliMcpStatus,
} from "../chat/cli-mcp";
import { loadSessionContextBinding } from "../features/group_chat/group-context-ui";
import type { GroupChatBinding } from "../../../../src/shared/group-chat/types.js";
import { sanitizeIdentityEmoji } from "../../../../src/shared/identity-emoji.js";
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { parseCompactionStatus } from "../chat/compaction-status";
import { UI_MODE_EVENT, discoverFeature, getUiMode, type AdvancedFeature } from "../controllers/ui-mode";
import { pinnedModuleIds } from "../controllers/nav-modules";
import {
  SIMPLE_NAV_OPEN_EVENT,
  WEBCHAT_NEW_GROUP_EVENT,
  WEBCHAT_NEW_GROUP_FLAG,
  renderDiscoveryChip,
} from "./simple-mode";
import { customElement, property, query, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import type { GatewayBrowserClient, GatewayEventFrame } from "../gateway";
import type { AgentsListResult, GatewayAgentRow, GatewaySessionRow, SessionsListResult } from "../types";
import type { ChatAttachment } from "../ui-types";
import {
  abortChatRun,
  handleChatEvent,
  handleChatNotice,
  chatHistoryHasMore,
  chatHistoryLoadingOlder,
  expandTruncatedMessage,
  loadChatHistory,
  restoreLiveTurn,
  gatewayHasTurnSnapshot,
  loadOlderChatHistory,
  noteChatEventForCache,
  prefetchChatHistory,
  rememberChatView,
  sendChatMessage,
  type ChatEventPayload,
  type ChatState,
} from "../controllers/chat";
import { truncatedInfo } from "../chat/history-cache";
import { FOLLOW_NEWEST, resolveTurnWindow, slideNewer, slideOlder, type TurnWindow } from "../chat/turn-window";
import { formatToolOutput, handleAgentEvent, resetToolStream, type AgentEventPayload, type ToolStreamEntry } from "../app-tool-stream";
import {
  type BrainIssue,
  classifyBrainIssue,
  clearBrainFix,
  loadBrainFix,
  saveBrainFix,
} from "../chat/brain-issue";
import { openBrainSetupInApp } from "../components/brain-connect-sheet";
import { attachNavClient, ingestNavEvent, navStatusFor, setNavActiveSession, subscribeNavStatus } from "../chat/nav-status-store";
import { navStatusAria, renderNavAvatar, renderNavStatusLine } from "../chat/nav-status-ui";
import { ensureGroupPhotos, groupMembersOf, groupPhotoUrl, handleGroupPhotoEvent, subscribeGroupPhotos } from "../chat/group-photo-store";
import { renderMemberAvatar } from "../features/group_chat/member-identity";
import {
  getLiveTurn,
  ingestAgentEvent,
  ingestChatEvent,
  erroredTailMessage,
  seedWorkingSessions,
  streamAlreadyPersisted,
  type TurnSnapshot,
  unpersistedToolMessages,
} from "../chat/live-turns";
import { extractText } from "../chat/message-extract";
import "../chat/agent-contacts";
import { agentContacts, contactTitle, withoutContactSessions } from "../chat/agent-contacts-store";
import {
  GATEWAY_SESSIONS_CHANGED_EVENT,
  CHAT_SESSIONS_CHANGED_EVENT,
  agentIdFromKey,
  cleanUserText,
  deleteChatSession,
  fetchChatSessionsPage,
  isChatSessionKey,
  isSessionListEvent,
  newChatSessionKey,
  notifyChatSessionsChanged,
  relTimeAgo,
  sessionTitle,
  webchatPathForKey,
} from "../chat/chat-sessions";
import { toSanitizedMarkdownHtml } from "../markdown";
import {
  inWorkspace,
  isWorkspaceChatKey,
  newWorkspaceChatKey,
  readWorkspaceLast,
  workspaceKeyPrefix,
  workspaceRoleFromKey,
  workspaceThreadTitle,
  wrapWorkspaceContext,
  writeWorkspaceLast,
  type WorkspaceChatConfig,
} from "../chat/workspace-chat";
import { handleRichLinkClick } from "../chat/rich-overlay";
import "../chat/rich-content";
import { icons } from "../icons";
import { generateUUID } from "../uuid";
import "../components/webchat-model-picker";
import { announceSessionModel, onSessionModel } from "../session-model-sync";
import { renderBrandAvatar } from "../chat/brand-avatar";
import "../chat/chat-agent-mesh";
import { backendLogo, extractSpawns } from "../chat/agent-mesh-logic";
import { extractPanelRef, renderChatPanelRef } from "../chat-panels";
import { formatAssistantTurnError } from "../chat-error-format";
import "../components/chat-call-button";
import "../components/chat-call-blob";
import "../components/chat-completion-queue";
// <chat-mic-button> (talk + Transcribe toggle) is defined with the classic chat view.
import "./chat";
import { isSubagentAnnounceMessage, parseSubagentAnnounces } from "../chat/subagent-announce-marker";
import { noteChatMessageForQueue } from "../chat/completion-queue";
import "../chat/chat-view-controls";
import {
  applyZoomShortcut,
  chatViewStyleVars,
  loadChatViewPrefs,
  onChatViewPrefs,
  zoomShortcut,
  type ChatViewPrefs,
} from "../chat/chat-view-prefs";
import { isGroupChatKey } from "../../../../src/shared/group-chat/keys.js";
import "../features/group_chat/group-chat-view";
import "../features/group_chat/group-chat-dialog";
import {
  ensureSecureMode,
  getSecureState,
  isSecureSessionKey,
  LAST_NORMAL_SESSION_STORAGE_KEY,
  LAST_SECURE_SESSION_STORAGE_KEY,
  planSecureLaneSwitch,
  readStoredKey,
  SecureModeController,
  secureActive,
  setSecureChatSession,
  writeStoredKey,
} from "../secure-mode";
import type { GroupDialogValue } from "../features/group_chat/group-chat-dialog";
import {
  parseLocalSpeedNotice,
  parseRuntimeStatusNotice,
  type RuntimeStatusNotice,
} from "../local-runtimes/store";
import "../local-runtimes/local-speed";
import {
  CHAT_ATTACHMENT_ACCEPT,
  isSupportedChatFile,
  normalizedFileMime,
  prepareChatAttachment,
  type AttachmentPreparationProgress,
} from "../chat/attachments";
import {
  handleSnippetCopy,
  markdownToPlainText,
} from "../chat/snippet-copy";
import "../components/chat-attachment-chip";
import "../components/response-actions";
import "../components/chat-subscription-card";
import { isSubscriptionCode, type CliRoutingStatus } from "../controllers/cli-routing";
import {
  AGENT_ROUTE,
  CLI_BACKENDS,
  CLI_LABELS,
  adoptDraftRoute,
  backendInfoFromRouting,
  claudeBridgeNotice,
  folderName,
  messageRoute,
  normalizeBackend,
  parseRoute,
  parseRouteCommand,
  pickDefaultCli,
  readLastCli,
  readRecentFolders,
  readRoute,
  rememberFolder,
  routeId,
  writeRoute,
  type ChatRoute,
  type CliBackendId,
  type CliBackendInfo,
  type RouteId,
} from "../chat/chat-route";
import {
  EMPTY_SESSIONS_QUERY,
  boundThreadFor,
  changeTouchesLink,
  mergeChangedSessions,
  parseLink,
  parseSessionRows,
  parseSessionsList,
  routeForSession,
  type CliLink,
  type CliSessionRow,
  type CliSessionsList,
  type CliSessionsQuery,
} from "../chat/cli-sessions";
import { cliLogo } from "../chat/cli-logos";
import "../components/chat-mode-switcher";
import "../components/chat-queue-tray";
import {
  applyChatQueueEvent,
  clearQueued,
  editQueued,
  emptyQueueState,
  enqueueChatMessage,
  gatewayHasQueue,
  isChatStopCommand,
  removeQueued,
  reorderQueued,
  resumeQueue,
  sendQueuedNow,
  type ChatDeliveryMode,
  type ChatQueueEventPayload,
  type ChatQueueState,
} from "../controllers/chat-queue";
import type { ChatModeSwitcher, SwitcherFolder } from "../components/chat-mode-switcher";
import {
  ASSISTANT_INTRO_CSS,
  DEFAULT_ASSISTANT_NAME,
  ensureIntroGmailCard,
  readAssistantIntro,
  renderAssistantIntro,
  writeAssistantIntro,
  type AssistantIntroState,
} from "../onboarding/assistant-intro";
import { SETUP_OFFER_EVENT } from "../setup-offers/store";
import { SETUP_OFFER_CSS, renderOfferCard } from "../setup-offers/setup-offer-cards";
import { getSetupOfferState } from "../setup-offers/store";
import {
  completeFirstChat,
  firstChatDemo,
  markFirstChatSent,
  readFirstChat,
  type FirstChatHandoff,
} from "../onboarding/first-chat";
import {
  CHAT_SETUP_CHANGED_EVENT,
  CHAT_SETUP_FOCUS_BRAIN_EVENT,
  chatSetupLaterNow,
  currentLocalChatSetupMode,
  getSaasChatSetup,
  heldFirstMessage,
  holdFirstMessage,
  requestChatSetup,
  sendGate,
  setChatSetupLater,
  takeHeldFirstMessage,
  type ChatSetupMode,
} from "../onboarding/chat-setup";
import { loadProgress } from "../onboarding/profile";
import { isSaasMode } from "../saas-clerk";
import { evaluateFirstRun, getFirstRunStatus, isFirstRunItemDone, refreshFirstRunChecks } from "../controllers/first-run";
import { onboardingChatStyles, renderChatSetupChip } from "./onboarding-chat";
import "../chat/message-translate";
import { StickToBottom } from "../chat/stick-to-bottom";
import { toolTarget } from "../chat/live-activity";
import { renderToolStack, stackBlocks } from "../chat/tool-stack";
import { webchatStyles } from "./webchat-styles";
import {
  renderWcAgentHead,
  renderWcMarkdownBlock,
  renderWcStatusRow,
  renderWcUserBubble,
  renderWcVoiceTools,
  wcCaret,
  wcVoiceBadge as voiceBadge,
} from "../chat/wc-turns";
import { contentArray, formatArgs, isToolCallItem, isToolResultMsg, toolResultText } from "../chat/wc-history";

const COLLAPSE_KEY = "infinibot.webchat.sidebarCollapsed";
/** Threads whose gateway `/claude` bridge we switched on, with its folder (CLI fallback path). */
const LEGACY_BRIDGE_PREFIX = "infinibot.chat.claudeBridge.";

function readLegacyBridge(key: string): string | null {
  try {
    return localStorage.getItem(LEGACY_BRIDGE_PREFIX + key);
  } catch {
    return null;
  }
}

function writeLegacyBridge(key: string, cwd: string | null) {
  try {
    if (cwd) localStorage.setItem(LEGACY_BRIDGE_PREFIX + key, cwd);
    else localStorage.removeItem(LEGACY_BRIDGE_PREFIX + key);
  } catch {
    /* ignore */
  }
}

/** Subscription CLI provider → the account name beginners know it by. */
const CLI_ACCOUNT_NAMES: Record<string, string> = {
  "claude-cli": "Claude",
  "codex-cli": "ChatGPT",
  "gemini-cli": "Google account",
  "grok-cli": "Grok",
  "opencode-cli": "OpenCode",
};

function accountForModel(ref: string | null | undefined): string | null {
  const provider = ref?.split("/")[0]?.trim().toLowerCase();
  return (provider && CLI_ACCOUNT_NAMES[provider]) || null;
}
const COLLAPSE_KEY_MID = "infinibot.webchat.sidebarCollapsed.mid";
const MOBILE_BP = 800;
const WIDE_BP = 1280;

type Tier = "wide" | "mid" | "mobile";

function readPref(key: string): boolean | null {
  try {
    const v = localStorage.getItem(key);
    return v === "1" ? true : v === "0" ? false : null;
  } catch {
    return null;
  }
}

/** body `zoom` from styles/viewport-scale.css (0.7 on laptops); widths are compensated so they read true on screen. */
function bodyZoom(): number {
  const z = parseFloat(getComputedStyle(document.body).zoom);
  return Number.isFinite(z) && z > 0 ? z : 1;
}

function currentTier(): Tier {
  const w = window.innerWidth;
  return w < MOBILE_BP ? "mobile" : w < WIDE_BP ? "mid" : "wide";
}

/**
 * Embedded chats size by their own box: the standalone breakpoints are window
 * widths that already include the app nav (~200px), so the host's width maps to
 * the same layouts (phone drawer < 640, slim rail < 1080, full list above).
 */
function hostTier(width: number): Tier {
  return width < 640 ? "mobile" : width < 1080 ? "mid" : "wide";
}

const SUGGESTIONS = [
  { title: "Summarize my day", prompt: "Summarize what's on my plate today across tasks, projects and inbox." },
  { title: "Plan a feature", prompt: "Help me plan a new feature: ask me the key questions first." },
  { title: "Review my agents", prompt: "Which agents are running right now and what are they working on?" },
  { title: "Draft a message", prompt: "Draft a short, friendly follow-up message to a client." },
];

type ToolBlock = {
  id: string;
  name: string;
  args?: unknown;
  result?: string;
  pending?: boolean;
  /** Live run only: start / end times for the elapsed label. */
  startedAt?: number;
  endedAt?: number;
  isError?: boolean;
  /** History compacted this result; its absolute index loads the full text. */
  truncatedIndex?: number;
};
type Block =
  | { kind: "text"; text: string; notice?: boolean }
  | { kind: "tool"; tool: ToolBlock }
  /** A CLI turn's tool calls, folded into one collapsed row. */
  | { kind: "cli-tools"; tools: ToolBlock[] };
type Turn =
  | { role: "user"; id: string; text: string; images: string[]; route?: RouteId; voice?: boolean }
  | {
      role: "assistant";
      id: string;
      blocks: Block[];
      streaming?: boolean;
      model?: string;
      /** Gateway "took too long" note (model "turn-timeout") → Continue button. */
      timeoutNotice?: boolean;
      /** "agent" or the coding CLI that wrote this reply. */
      route?: RouteId;
      /** CLI-mode working folder. */
      cwd?: string;
      /** Spoken on a voice call bound to this chat (🎙 badge). */
      voice?: boolean;
      /** Tools the voice step used for this reply (no tool messages in the transcript). */
      voiceTools?: string[];
    }
  /** "Switched to Codex" divider between turns that went to different targets. */
  | { role: "divider"; id: string; to: RouteId };

/** One CLI tool call as the gateway reports it (src/gateway/cli-chat/runner.ts). */
type CliToolWire = { id?: string; name?: string; input?: string; status?: string; output?: string };

function cliToolsToBlocks(raw: unknown): ToolBlock[] {
  if (!Array.isArray(raw)) return [];
  return (raw as CliToolWire[])
    .filter((t) => t && typeof t.name === "string" && t.name)
    .map((t, i) => ({
      id: String(t.id || `cli-tool-${i}`),
      name: String(t.name),
      args: t.input || undefined,
      result: typeof t.output === "string" ? t.output : undefined,
      pending: t.status === "running",
      isError: t.status === "error",
    }));
}

/** Gateway-synthesized turn-timeout note (src/agents/pi-embedded-runner/turn-timeout.ts). */
const TURN_TIMEOUT_MODEL = "turn-timeout";
const CONTINUE_PROMPT =
  "Continue from where you stopped. Use the tool results already gathered above and don't repeat those calls.";

function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m`;
}

/** Approvals and live panels are the point of the call: they never go in the stack. */
function standsAlone(tool: ToolBlock): boolean {
  return tool.name === "secure_research" || (!tool.pending && Boolean(extractPanelRef(tool.result)));
}

type ToolHost = {
  sessionKey: string;
  chatRunId: string | null;
  toolStreamById: Map<string, ToolStreamEntry>;
  toolStreamOrder: string[];
  chatToolMessages: Record<string, unknown>[];
  toolStreamSyncTimer: number | null;
};

// ── helpers ───────────────────────────────────────────────────────────────

function readKeyFromUrl(): string | null {
  const m = /\/webchat(?:\/([^/?#]+))?\/?$/.exec(window.location.pathname);
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

function urlForKey(key: string | null): string {
  const path = window.location.pathname;
  const idx = path.indexOf("/webchat");
  const base = idx >= 0 ? path.slice(0, idx) : "";
  const url = new URL(window.location.href);
  url.pathname = webchatPathForKey(key, base);
  url.searchParams.delete("session");
  return url.toString();
}

/** A message of a voice call bound to this chat (chat.history tags them `voice: true`). */
function isVoiceMessage(m: Record<string, unknown>): boolean {
  return m.voice === true || m.source === "voice" || m.stopReason === "voice";
}

function dayBucket(ts: number | null | undefined, now = new Date()): string {
  if (!ts) return "Older";
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86_400_000;
  if (ts >= startToday) return "Today";
  if (ts >= startToday - day) return "Yesterday";
  if (ts >= startToday - 7 * day) return "Previous 7 days";
  if (ts >= startToday - 30 * day) return "Previous 30 days";
  return "Older";
}

const BUCKET_ORDER = ["Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Older"];


const pinIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76V6h6v4.76a2 2 0 0 0 1.11 1.79l1.78.9A2 2 0 0 1 19 15.24V17H5v-1.76a2 2 0 0 1 1.11-1.79l1.78-.9A2 2 0 0 0 9 10.76z"/><path d="M8 6h8"/></svg>`;
const sidebarIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg>`;

// ── element ───────────────────────────────────────────────────────────────

const embedStyles = css`
    .wc-agent-ico { display: inline-grid; place-items: center; height: 20px; color: var(--text-strong, var(--text)); }
    .wc-agent-ico svg { width: 15px; height: 15px; }
    .wc-role-txt { flex: 1; min-width: 0; display: grid; gap: 1px; text-align: left; }
    .wc-role-txt small { font-size: 11.5px; line-height: 1.35; color: var(--muted); white-space: normal; }
    .wc-av--role { background: var(--wc-accent-soft); color: var(--text-strong, var(--text)); border: 1px solid var(--wc-border-strong); }
    .wc-av--role svg { width: 14px; height: 14px; }
    .wc-av--role { background: var(--wc-role-bg, var(--wc-accent-soft)); border-color: var(--wc-role-ring, var(--wc-border-strong)); }
    /* Embedded: the chat column can be narrow (list open inside a page). Drop the view controls before they collide. */
    .wc--embed .wc-main { container: wcmain / inline-size; }
    @container wcmain (max-width: 760px) { .wc-top ib-chat-view-controls { display: none; } }
    @container wcmain (max-width: 980px) { .wc-top .wc-top-title { visibility: hidden; } }
    /* Embedded on a phone: the closed drawer is inert, so take it out of the hit-testing and a11y tree too. */
    .wc--embed .wc-side[aria-hidden="true"] { visibility: hidden; transition: transform 0.28s var(--wc-ease), box-shadow 0.28s var(--wc-ease), visibility 0s linear 0.28s; }
    .wc--embed.wc--mobile .wc-icon-btn,
    .wc--embed.wc--mobile .wc-mini,
    .wc--embed.wc--mobile .wc-agent-btn,
    .wc--embed.wc--mobile .wc-send { min-width: 40px; min-height: 40px; }
    .wc--embed .wc-send:disabled { box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.42); }
    /* Embedded: comfortable hit areas everywhere, visible keyboard focus, softer seams. */
    .wc--embed .wc-icon-btn, .wc--embed .wc-rail-btn, .wc--embed .wc-mini { min-width: 36px; min-height: 36px; }
    .wc--embed .wc-chip:focus-visible, .wc--embed .wc-icon-btn:focus-visible, .wc--embed .wc-rail-btn:focus-visible, .wc--embed .wc-mini:focus-visible, .wc--embed .wc-agent-btn:focus-visible { outline: 2px solid var(--text-strong, #fff); outline-offset: 2px; }
    .wc--embed .wc-top { border-bottom-color: rgba(255, 255, 255, 0.05); background: linear-gradient(180deg, rgba(255, 255, 255, 0.045), rgba(255, 255, 255, 0)); }
    .wc--embed .wc-side--rail { border-right-color: rgba(255, 255, 255, 0.05); }
    .wc--embed .wc-hint { font-size: 12px; color: var(--muted); }
    /* Phones: room for the model name (New chat stays in the drawer). */
    .wc--embed.wc--mobile .wc-top .wc-icon-btn[title="New chat"],
    .wc--embed.wc--mobile .wc-agent-btn .wc-agent-ico { display: none; }
    /* Grounding facts under the greeting (embedded workspace chats). */
    .wc-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(128px, 1fr)); gap: 8px; width: 100%; margin: 4px 0 6px; text-align: left; }
    .wc-fact { position: relative; display: grid; gap: 2px; padding: 11px 13px; border-radius: 16px; border: 1px solid var(--wc-border);
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.075), rgba(255, 255, 255, 0.02)), var(--wc-surface);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 10px 24px -18px rgba(0, 0, 0, 0.8); min-width: 0;
      transition: transform 0.24s var(--wc-ease), border-color 0.24s var(--wc-ease); }
    .wc-fact:hover { transform: translateY(-1px); border-color: var(--wc-border-strong); }
    .wc-fact--btn { font: inherit; color: inherit; text-align: left; cursor: pointer; }
    .wc-fact--btn:focus-visible { outline: 2px solid var(--text-strong, #fff); outline-offset: 2px; }
    .wc-fact-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
    .wc-fact-thumbs { display: inline-flex; flex: none; }
    .wc-fact-thumbs img { width: 32px; height: 32px; border-radius: 10px; object-fit: cover; border: 1px solid rgba(255, 255, 255, 0.28); background: #1a1a1e; box-shadow: 0 6px 14px -6px rgba(0, 0, 0, 0.9); }
    .wc-fact-thumbs img + img { margin-left: -10px; }
    /* Workspace role avatar: monochrome glass disc, soft ring, online dot. */
    /* Hosts can theme it: --wc-role-bg / --wc-role-ring / --wc-role-glow / --wc-role-dot. */
    .wc-role-av { position: relative; display: inline-grid; place-items: center; background: var(--wc-role-bg, radial-gradient(120% 120% at 30% 20%, rgba(255, 255, 255, 0.22), rgba(255, 255, 255, 0.04) 60%), var(--wc-surface));
      border: 1px solid var(--wc-role-ring, rgba(255, 255, 255, 0.3)); color: var(--text-strong, #fff); box-shadow: 0 0 0 4px rgba(255, 255, 255, 0.04), 0 0 30px -8px var(--wc-role-glow, rgba(200, 214, 255, 0.4)); }
    .wc-role-av svg { width: 58%; height: 58%; }
    .wc--embed .wc-empty-avatar.wc-role-av { width: var(--wc-empty-av-size, 56px); height: var(--wc-empty-av-size, 56px); }
    .wc-empty-avatar.wc-role-av::after { content: ""; position: absolute; right: 3px; bottom: 3px; width: 11px; height: 11px; border-radius: 50%; background: var(--wc-role-dot, #f5f5f7); border: 2px solid #121215; box-shadow: 0 0 10px var(--wc-role-dot, rgba(255, 255, 255, 0.7)); }
    .wc--embed .wc-empty { background: radial-gradient(46% 34% at 50% 24%, rgba(255, 255, 255, 0.06), transparent 72%); }
    /* Embedded empty state: tiles and starters rise in, one after another. */
    @keyframes wc-rise { from { opacity: 0; transform: translateY(6px); } }
    .wc--embed .wc-fact, .wc--embed .wc-chip { animation: wc-rise 0.42s var(--wc-ease) both; }
    .wc--embed .wc-fact:nth-child(2), .wc--embed .wc-chip:nth-child(2) { animation-delay: 0.05s; }
    .wc--embed .wc-fact:nth-child(3), .wc--embed .wc-chip:nth-child(3) { animation-delay: 0.1s; }
    .wc--embed .wc-fact:nth-child(4), .wc--embed .wc-chip:nth-child(4) { animation-delay: 0.15s; }
    .wc--embed .wc-chip { background: linear-gradient(180deg, rgba(255, 255, 255, 0.07), rgba(255, 255, 255, 0.02)), var(--wc-surface); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12); }
    .wc--embed .wc-chip:active, .wc--embed .wc-fact:active { transform: scale(0.98); }
    @media (prefers-reduced-motion: reduce) { .wc--embed .wc-fact, .wc--embed .wc-chip { animation: none; } .wc-fact:hover { transform: none; } }
    .wc-fact-lbl { display: inline-flex; align-items: center; gap: 6px; font-size: 10.5px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .wc-fact-lbl svg { width: 12px; height: 12px; }
    .wc-fact-val { font-size: 18px; font-weight: 600; color: var(--text-strong, var(--text)); font-variant-numeric: tabular-nums; letter-spacing: -0.01em; }
    .wc-fact-hint { font-size: 11.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .wc-fact--hot { border-color: var(--wc-border-strong); }
    .wc-fact--hot .wc-fact-val::after { content: ""; display: inline-block; width: 6px; height: 6px; margin-left: 7px; vertical-align: middle; border-radius: 50%; background: var(--text-strong, #fff); box-shadow: 0 0 10px var(--text-strong, #fff); }
`;

@customElement("webchat-view")
export class WebchatView extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @property({ type: Boolean }) connected = false;
  /** App shell (setTab / requestUpdate) for the in-chat setup conversation. */
  @property({ attribute: false }) appHost: { setTab?: (tab: never) => void; requestUpdate?: () => void } | null = null;
  /** Main app nav collapsed state (settings.navCollapsed) — drives the chats sidebar width. */
  @property({ type: Boolean }) navCollapsed = false;
  /**
   * Embedded in another surface (a client workspace, chat/workspace-chat.ts): the
   * same chat, scoped to the workspace's threads and roles, off the URL, without
   * the owner-only extras (CLI mode, group chats, onboarding, channel access).
   */
  @property({ attribute: false }) embed: WorkspaceChatConfig | null = null;
  /** Embedded: role picked for a not-yet-created thread. */
  @state() private draftRole: string | null = null;
  /**
   * Embedded: titles of threads started here (from the typed text). The run's own
   * session save can land after the label patch and drop it, so the list re-applies
   * it until the store keeps it.
   */
  private pendingLabels = new Map<string, string>();

  @state() private agents: GatewayAgentRow[] = [];
  /** First chat after onboarding: welcome + starters while the chat is empty. */
  @state() private firstChat: FirstChatHandoff | null = null;
  /** First-chat personal-assistant intro: "What would you like to call me?" (onboarding/assistant-intro.ts). */
  @state() private intro: AssistantIntroState = readAssistantIntro();
  @state() private introDraft = "";
  /** Chat-first onboarding (onboarding/chat-setup.ts): conversation, folded chip or nothing. */
  @state() private setupMode: ChatSetupMode = "none";
  @state() private setupTick = 0;
  private setupFlowLoaded = false;
  private firstChatIsDemo = false;
  /** A turn routed through the user's own AI account failed: friendly card with one fix. */
  @state() private subError: {
    code: string;
    message: string;
    text: string;
    kind?: string;
    heading?: string;
    reason?: string;
    provider?: string;
  } | null = null;
  /** Back from "Fix in AI Brain setup": the message that failed, offered by Resend. */
  @state() private brainResume: { text: string; reason: string } | null = null;
  private lastSentText = "";
  /** Local GPU runtime swap for the current run ("Starting vLLM…"), shown instead of the dots. */
  @state() private runtimeStatus: RuntimeStatusNotice | null = null;
  /** The live run is compacting its context (overflow retry) — a quiet status, never an error. */
  @state() private compactingRunId: string | null = null;
  private runtimeTick: ReturnType<typeof setInterval> | null = null;
  private runtimeClear: ReturnType<typeof setTimeout> | null = null;
  @state() private defaultAgentId = "main";
  /** Composer Agent | CLI target for the open thread (chat/chat-route.ts). */
  @state() private route: ChatRoute = AGENT_ROUTE;
  @state() private cliBackends: CliBackendInfo[] = [];
  @state() private cliFolders: SwitcherFolder[] = [];
  /** Tool calls the running CLI turn has reported so far. */
  @state() private cliLiveTools: ToolBlock[] = [];
  /** Backend of the running CLI turn (null = agent run / none). */
  private cliRunBackend: CliBackendId | null = null;
  private cliBackendsLoadedAt = 0;
  /**
   * The gateway's default coder (coder.backends.list `active`): follows the
   * onboarding brain choice, so "CLI" opens on that CLI instead of whichever
   * happens to be first in the list (Claude Code).
   */
  private defaultCli: CliBackendId | null = null;
  /** Every CLI's resumable sessions (cli.resume.list) for the switcher; null = not loaded / unsupported. */
  @state() private cliSessions: CliSessionsList | null = null;
  @state() private cliSessionsLoading = false;
  private cliSessionsQuery: CliSessionsQuery = EMPTY_SESSIONS_QUERY;
  private cliSessionsSeq = 0;
  /** CLI session the open thread is bound to (cli.resume.bind). */
  @state() private cliLink: CliLink | null = null;
  /** InfiniBot tools (MCP) health of the open CLI chat; null = not known / not a CLI chat. */
  @state() private cliMcp: CliMcpStatus | null = null;
  @state() private cliMcpBusy = false;
  private cliMcpKey: string | null = null;
  private cliMcpAt = 0;
  private cliMcpTimer: number | null = null;
  /** Threads already tested once because nothing was known about them. */
  private cliMcpProbed = new Set<string>();
  private cliLinkReloadTimer: ReturnType<typeof setTimeout> | null = null;
  private cliWatchTimer: ReturnType<typeof setInterval> | null = null;
  /** Gateway `/claude` bridge control replies we're waiting for (fallback CLI path). */
  private controlWaiters = new Map<string, () => void>();
  @state() private draftAgentId: string | null = null;
  @state() private sessions: GatewaySessionRow[] = [];
  /** Simple mode: the app's simple sidebar owns history; this page is just the chat. */
  @state() private simple = getUiMode() === "simple";
  /** Simple mode: the "Options" toggle reveals the full Advanced chat options (collapsed by default). */
  @state() private simpleOptionsOpen = false;
  /** Advanced chat options visible: always in Advanced, on demand in Simple. */
  private get fullOptions(): boolean {
    return !this.simple || this.simpleOptionsOpen;
  }
  /** Simple mode: a hidden feature the last message asked for (one-click chip). */
  @state() private discovery: AdvancedFeature | null = null;
  private onUiMode = () => {
    this.simple = !this.embed && getUiMode() === "simple";
    if (!this.simple) this.discovery = null;
  };
  @state() private sessionsLoading = false;
  @state() private sessionsLoaded = false;
  @state() private activeKey: string | null = null;
  @state() private search = "";
  /** Manual collapse override per tier (null = follow the tier default). */
  @state() private prefWide: boolean | null = null;
  @state() private prefMid: boolean | null = null;
  @state() private tier: Tier = "wide";
  /** Phones: the composer's "…" overflow menu (Secure Mode, speech settings). */
  @state() private composerMoreOpen = false;
  @state() private drawerOpen = false;
  @state() private listScrolled = false;
  @state() private agentMenuOpen = false;
  @state() private agentFilter = "";
  @state() private renamingKey: string | null = null;
  @state() private renameValue = "";
  @state() private editingId: string | null = null;
  @state() private editValue = "";
  @state() private draft = "";
  @state() private attachments: ChatAttachment[] = [];
  @state() private toast: string | null = null;
  @state() private copiedId: string | null = null;
  /** 1 s clock while a run is live (tool elapsed + "Thinking… 1m20s"). */
  @state() private nowTick = Date.now();
  private tickTimer: number | null = null;
  /** Model / thinking picked for a not-yet-created chat (null = agent default). */
  @state() private draftModel: string | null = null;
  @state() private draftThinking: string | null = null;
  /** Gateway-wide default model ref (sessions.list defaults) — fallback when agents.list lacks `model`. */
  @state() private globalModel: string | null = null;
  /** runId of a run this page didn't start (a voice call on this chat) while it streams. */
  @state() private voiceRunId: string | null = null;
  /** "New group chat" dialog. */
  @state() private groupDialogOpen = false;
  @state() private groupDialogDefaults: GroupChatBinding | null = null;
  @state() private groupDialogBusy = false;
  /** Gateway message queue for this thread (see controllers/chat-queue.ts). */
  @state() private queue: ChatQueueState = emptyQueueState();
  /** Gateway says the thread's agent is mid-turn (survives a page reload). */
  @state() private queueBusy = false;
  @state() private groupDialogError: string | null = null;
  /** "New group chat" dialog opened as a Secure Mode group. */
  @state() private groupDialogSecure = false;
  /** Secure lane switch in flight / its inline error (composer toggle). */
  @state() private secureBusy = false;
  @state() private secureError: string | null = null;
  private secureWasActive = secureActive(getSecureState());
  private secureMode = new SecureModeController(this, {
    onChange: (s) => {
      const active = secureActive(s);
      // Secure chats join / leave the list as Secure Mode turns on / off.
      if (active !== this.secureWasActive) {
        this.secureWasActive = active;
        this.scheduleSessionsRefresh(150);
        if (!active) this.sessions = this.sessions.filter((r) => !isSecureSessionKey(r.key) || r.key === this.activeKey);
      }
    },
  });

  @query(".wc-scroll") private scroller?: HTMLElement;
  @query("textarea.wc-input") private input?: HTMLTextAreaElement;
  @query("input.wc-file") private fileInput?: HTMLInputElement;

  /** Local ChatState the shared chat controller mutates. */
  private chat: ChatState & Record<string, unknown> = {
    client: null,
    connected: false,
    sessionKey: "",
    chatLoading: false,
    chatMessages: [],
    chatThinkingLevel: null,
    chatSending: false,
    chatMessage: "",
    chatAttachments: [],
    chatRunId: null,
    chatStream: null,
    chatStreamStartedAt: null,
    lastError: null,
    requestUpdate: () => this.requestUpdate(),
  };

  /** Host for the shared tool-stream reducer; mirrors the chat state. */
  private toolHost: ToolHost = (() => {
    // Object-literal getters below can't be arrows, so they read the view via `self`.
    // oxlint-disable-next-line typescript/no-this-alias
    const self = this;
    let msgs: Record<string, unknown>[] = [];
    return {
      get sessionKey() {
        return self.chat.sessionKey;
      },
      get chatRunId() {
        return self.chat.chatRunId;
      },
      toolStreamById: new Map(),
      toolStreamOrder: [],
      get chatToolMessages() {
        return msgs;
      },
      set chatToolMessages(v: Record<string, unknown>[]) {
        msgs = v;
        self.requestUpdate();
      },
      toolStreamSyncTimer: null,
    } as ToolHost;
  })();

  private unsub: (() => void) | null = null;
  private subscribedClient: GatewayBrowserClient | null = null;
  private bootstrapped = false;
  /**
   * Follow-the-newest controller (ui/src/ui/chat/stick-to-bottom.ts): only
   * follows while the reader is at the bottom, never moves the view under a
   * finger / fling, pins late-growing content via ResizeObserver, keeps the
   * reading position elsewhere and drives the "Jump to latest" pill.
   */
  private stick = new StickToBottom({
    anchorSelector: ":scope > .wc-user, :scope > .wc-asst, :scope > .wc-divider",
    canStick: () => this.turnWin.lastId === null,
    onChange: (s) => {
      if (s.showJump !== this.showJump) this.showJump = s.showJump;
    },
  });
  @state() private showJump = false;
  private get stickToBottom(): boolean {
    return this.stick.stuck;
  }
  private set stickToBottom(v: boolean) {
    if (v) this.stick.stick();
    else this.stick.unstick();
  }
  private sessionsRefreshTimer: number | null = null;
  private toastTimer: number | null = null;
  private mqs: MediaQueryList[] = [];
  private multiAgent = false;
  private touchX: number | null = null;
  private touchDx = 0;

  private onPopState = () => {
    if (this.embed) return; // the host page owns the URL
    const key = readKeyFromUrl();
    if (key !== this.activeKey) this.openSession(key, { pushUrl: false });
  };
  private hostRo: ResizeObserver | null = null;
  private onMq = () => {
    this.tier = this.embed && this.clientWidth ? hostTier(this.clientWidth) : currentTier();
    this.style.setProperty("--wc-zoom", String(bodyZoom()));
    if (this.tier !== "mobile") this.drawerOpen = false;
  };
  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.drawerOpen) this.drawerOpen = false;
  };
  private onSessionsChanged = (e: Event) => {
    if ((e as CustomEvent<{ source?: string }>).detail?.source === "webchat") return;
    this.scheduleSessionsRefresh(200);
  };
  private onDocClick = (e: MouseEvent) => {
    if (!this.agentMenuOpen) return;
    const path = e.composedPath();
    const menu = this.renderRoot.querySelector(".wc-agent");
    if (menu && !path.includes(menu)) this.agentMenuOpen = false;
  };

  private unsubModelSync: (() => void) | null = null;
  /** Transcript width + text zoom (shared with group chats, per viewer). */
  @state() private viewPrefs: ChatViewPrefs = loadChatViewPrefs();
  private unsubViewPrefs: (() => void) | null = null;
  /** Ctrl/Cmd +/−/0 while focus is inside the chat → text zoom (not browser zoom). */
  private onZoomKey = (e: KeyboardEvent) => {
    const action = zoomShortcut(e);
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    this.viewPrefs = applyZoomShortcut(action);
  };

  /** Sessions with a running turn (sessions list "working…"); throttled re-render. */
  private unsubLiveTurns: (() => void) | null = null;
  private liveTurnsTimer: number | null = null;
  private onLiveTurns = () => {
    if (this.liveTurnsTimer != null) return;
    this.liveTurnsTimer = window.setTimeout(() => {
      this.liveTurnsTimer = null;
      this.requestUpdate();
    }, 400);
  };

  /** After a (re)connect: which chats are mid-turn right now (chat.turn.snapshot {}). */
  private async seedWorkingSessions() {
    const client = this.client;
    if (!client || !gatewayHasTurnSnapshot(client)) return;
    try {
      const res = await client.request<{ turns?: TurnSnapshot[]; running?: string[] }>(
        "chat.turn.snapshot",
        {},
        { timeoutMs: 5_000 },
      );
      seedWorkingSessions(res?.turns, res?.running);
    } catch {
      /* best-effort (member connections can't list all sessions) */
    }
  }

  connectedCallback(): void {
    // Nav-row status (typing / working / waiting / error / unread) — fires on live-turn changes too.
    const unsubNav = subscribeNavStatus(this.onLiveTurns);
    const unsubPhotos = subscribeGroupPhotos(() => this.requestUpdate());
    this.unsubLiveTurns = () => {
      unsubNav();
      unsubPhotos();
    };
    super.connectedCallback();
    this.cliMcpTimer ??= window.setInterval(() => void this.tickCliMcp(), 1_000);
    const demo = this.embed ? null : firstChatDemo();
    this.firstChatIsDemo = Boolean(demo);
    this.firstChat = this.embed ? null : (demo ?? readFirstChat());
    // Demo: always start the intro from the naming question, nothing stored.
    if (demo) this.intro = { step: "name", name: null, at: Date.now() };
    else if (!this.embed && this.intro.step === "named" && this.intro.name) ensureIntroGmailCard(this.intro.name);
    window.addEventListener(SETUP_OFFER_EVENT, this.onSetupOffers);
    this.viewPrefs = loadChatViewPrefs();
    this.unsubViewPrefs = onChatViewPrefs((p) => (this.viewPrefs = p));
    this.addEventListener("keydown", this.onZoomKey);
    this.addEventListener("keydown", this.onSwitchKey);
    this.prefWide = readPref(COLLAPSE_KEY);
    this.prefMid = readPref(COLLAPSE_KEY_MID);
    this.activeKey = this.embed
      ? (this.embed.openKey && inWorkspace(this.embed.openKey, this.embed.scope) ? this.embed.openKey : readWorkspaceLast(this.embed.scope))
      : readKeyFromUrl();
    this.chat.sessionKey = isGroupChatKey(this.activeKey) ? "" : (this.activeKey ?? "");
    // Back from "Fix in AI Brain setup" on a full page load (cloud redirect).
    this.resumeBrainFix();
    this.route = readRoute(this.routeKey());
    this.mqs = [`(max-width: ${MOBILE_BP - 1}px)`, `(max-width: ${WIDE_BP - 1}px)`].map((q) => window.matchMedia(q));
    for (const mq of this.mqs) mq.addEventListener("change", this.onMq);
    this.tier = currentTier();
    this.style.setProperty("--wc-zoom", String(bodyZoom()));
    window.addEventListener("resize", this.onMq);
    if (this.embed && typeof ResizeObserver !== "undefined") {
      this.hostRo = new ResizeObserver(() => this.onMq());
      this.hostRo.observe(this);
    }
    window.addEventListener("popstate", this.onPopState);
    window.addEventListener(UI_MODE_EVENT, this.onUiMode);
    this.simple = !this.embed && getUiMode() === "simple";
    window.addEventListener("keydown", this.onKey);
    document.addEventListener("click", this.onDocClick, true);
    // Another surface (e.g. the chat side panel) changed a session's model.
    this.unsubModelSync = onSessionModel(
      (c) => {
        if (!this.sessions.some((s) => s.key === c.sessionKey)) return;
        const fallback = this.agentModel(agentIdFromKey(c.sessionKey) ?? "");
        this.sessions = this.sessions.map((s) =>
          s.key === c.sessionKey
            ? { ...s, model: c.model ?? fallback ?? s.model, modelOverridden: Boolean(c.model) }
            : s,
        );
      },
      { ignoreSource: this },
    );
    window.addEventListener(CHAT_SESSIONS_CHANGED_EVENT, this.onSessionsChanged);
    window.addEventListener("ib:webchat-prefill", this.onPrefill);
    window.addEventListener(WEBCHAT_NEW_GROUP_EVENT, this.onNewGroupRequest);
    this.onNewGroupRequest();
    this.onPrefill();
    window.addEventListener(CHAT_SETUP_CHANGED_EVENT, this.onSetupChanged);
    window.addEventListener("ib:onboarding-brain-ready", this.onBrainReady);
    this.syncSetupMode();
  }

  // ── chat-first onboarding ─────────────────────────────────────────────

  private onSetupChanged = () => {
    this.syncSetupMode();
    // A first-chat hand-off written by the setup conversation shows right away.
    if (!this.firstChatIsDemo) this.firstChat = readFirstChat();
    this.setupTick++;
  };

  /** The brain step finished: send what the user typed while it wasn't there. */
  private onBrainReady = () => {
    const held = takeHeldFirstMessage();
    if (held) {
      setChatSetupLater(true);
      void this.updateComplete.then(() => void this.send(held));
    }
  };

  private syncSetupMode() {
    const before = this.setupMode;
    if (this.embed) {
      this.setupMode = "none"; // a workspace chat never runs the owner's onboarding
      return;
    }
    this.setupMode = currentLocalChatSetupMode({
      // Hosted members are set up by the workspace quickstart; the local
      // conversation only shows there when asked for explicitly.
      firstRun: isSaasMode() ? null : getFirstRunStatus(),
      finished: Boolean(loadProgress()?.finishedAt),
    });
    if (this.setupMode === "open" && !this.setupFlowLoaded) {
      this.setupFlowLoaded = true;
      void import("./onboarding-flow").then(() => this.requestUpdate());
    }
    if (before !== this.setupMode) void this.updateComplete.then(() => this.focusComposer());
  }

  private focusComposer() {
    // Never steal focus from a field the user is typing in (e.g. an API key in setup).
    const active = this.renderRoot instanceof ShadowRoot ? this.renderRoot.activeElement : null;
    if (active && active !== this.input && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return;
    if (this.tier === "mobile" && this.setupMode === "open") return; // don't pop the keyboard over setup
    this.input?.focus({ preventScroll: true });
  }

  /** The setup conversation for this chat, or null (hosted quickstart wins over local). */
  private renderSetupConversation(): TemplateResult | null {
    const saas = getSaasChatSetup();
    if (saas) {
      if (saas.phase === "loading") return null;
      if (saas.phase === "error") {
        return html`${onboardingChatStyles()}<div class="sob-screen ocs" data-testid="saas-onboarding-error">
          <div class="ocs-row ocs-row--bot"><div class="ocs-msg ocs-msg--bot ocs-msg--step">
            <p class="ocs-text"><strong>Couldn't load your setup.</strong> ${saas.error}</p>
            <div class="ocs-actions">
              <button type="button" class="wc-chip-btn" data-testid="saas-onboarding-retry" @click=${() => saas.retry?.()}>Try again</button>
            </div>
          </div></div></div>`;
      }
      if (chatSetupLaterNow() && !heldFirstMessage()) return null;
      return (saas.render?.({
        onLater: () => {
          this.restoreHeldToDraft();
          setChatSetupLater(true);
        },
        held: heldFirstMessage(),
        onFinished: () => this.onSaasFinished(),
      }) ?? null) as TemplateResult | null;
    }
    if (this.setupMode !== "open") return null;
    return html`${onboardingChatStyles()}<ib-onboarding-flow
      layout="chat"
      .client=${this.client}
      .host=${this.appHost}
      @onboarding-later=${() => {
        this.restoreHeldToDraft();
        this.syncSetupMode();
      }}
    ></ib-onboarding-flow>`;
  }

  /** Setup folded with a message still waiting for a brain: give it back to the composer. */
  private restoreHeldToDraft() {
    const held = takeHeldFirstMessage();
    if (held && !this.draft.trim()) this.draft = held;
  }

  /** Hosted setup finished (from the conversation or a mid-setup send). */
  private onSaasFinished() {
    setChatSetupLater(false);
    const held = takeHeldFirstMessage();
    if (held) void this.updateComplete.then(() => void this.send(held));
    else void this.updateComplete.then(() => this.focusComposer());
  }

  /** "Finish setup" chip when the conversation is folded away. */
  private renderSetupChip(): TemplateResult | typeof nothing {
    const saas = getSaasChatSetup();
    const folded = saas ? saas.phase === "required" && chatSetupLaterNow() : this.setupMode === "chip";
    if (!folded) return nothing;
    return html`${onboardingChatStyles()}<div class="wc-setup-chip">${renderChatSetupChip({
      label: "Finish setting up InfiniBot",
      onOpen: () => {
        if (saas) setChatSetupLater(false);
        else requestChatSetup();
        if (this.activeKey) this.newChat();
      },
    })}</div>`;
  }

  /**
   * Setup pending: may this message go out now? Holds it (and opens the brain
   * step) when there's no brain yet; on hosted, finishes setup then sends.
   */
  private async gateFirstSend(message: string): Promise<boolean> {
    if (this.embed) return true;
    const saas = getSaasChatSetup();
    const saasRequired = saas?.phase === "required";
    const gate = sendGate({
      saasRequired,
      saasHasChatProvider: Boolean(saasRequired && saas?.hasChatProvider?.()),
      localProvider: getFirstRunStatus() === "active" ? (isFirstRunItemDone("provider") ? true : this.localProviderKnown) : null,
      localSetupShowing: this.setupMode !== "none",
    });
    if (gate === "send") return true;
    if (gate === "finish-then-send") {
      const ok = await saas!.finishNow!();
      return ok; // onDone → onSaasFinished doesn't re-send: nothing was held
    }
    holdFirstMessage(message);
    this.draft = "";
    if (this.input) this.input.style.height = "";
    if (saas) saas.focusBrain?.();
    else {
      requestChatSetup();
      window.dispatchEvent(new CustomEvent(CHAT_SETUP_FOCUS_BRAIN_EVENT));
    }
    if (this.activeKey) this.newChat();
    this.showToast("Connect an AI brain and I'll answer right away.");
    return false;
  }

  /** Local: known result of the first-run "provider" check (null = unknown yet). */
  private localProviderKnown: boolean | null = null;

  /** "Ask an agent about this file" (Files viewer) drops a draft into the composer. */
  /** Simple sidebar's Group chats "+ New" (event, or a flag set before Chat mounted). */
  private onNewGroupRequest = (e?: Event) => {
    let flagged = false;
    try {
      flagged = sessionStorage.getItem(WEBCHAT_NEW_GROUP_FLAG) === "1";
      if (flagged) sessionStorage.removeItem(WEBCHAT_NEW_GROUP_FLAG);
    } catch {
      /* ignore */
    }
    if ((e || flagged) && !this.groupDialogOpen && this.groupsSupported()) this.openGroupDialog();
  };

  private onPrefill = () => {
    let text = "";
    try {
      const raw = sessionStorage.getItem("ib:webchat-prefill");
      if (!raw) return;
      sessionStorage.removeItem("ib:webchat-prefill");
      const p = JSON.parse(raw) as { text?: string; at?: number };
      if (!p.text || Date.now() - (p.at ?? 0) > 60_000) return;
      text = p.text;
    } catch {
      return;
    }
    this.draft = text;
    void this.updateComplete.then(() => {
      const el = this.input;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
    });
  };

  disconnectedCallback(): void {
    document.removeEventListener("pointerdown", this.onComposerMoreOutside, true);
    untrackPageTopBar(this);
    setNavActiveSession(null);
    this.unsubLiveTurns?.();
    this.unsubLiveTurns = null;
    if (this.liveTurnsTimer != null) clearTimeout(this.liveTurnsTimer);
    this.liveTurnsTimer = null;
    window.removeEventListener(SETUP_OFFER_EVENT, this.onSetupOffers);
    this.stick.detach();
    super.disconnectedCallback();
    if (this.cliMcpTimer) window.clearInterval(this.cliMcpTimer);
    this.cliMcpTimer = null;
    this.setRuntimeStatus(null);
    if (this.cliWatchTimer) clearInterval(this.cliWatchTimer);
    this.cliWatchTimer = null;
    if (this.cliLinkReloadTimer) clearTimeout(this.cliLinkReloadTimer);
    this.unsub?.();
    this.unsub = null;
    this.subscribedClient = null;
    for (const mq of this.mqs) mq.removeEventListener("change", this.onMq);
    this.hostRo?.disconnect();
    this.hostRo = null;
    this.mqs = [];
    window.removeEventListener("resize", this.onMq);
    window.removeEventListener("popstate", this.onPopState);
    window.removeEventListener(UI_MODE_EVENT, this.onUiMode);
    window.removeEventListener("ib:webchat-prefill", this.onPrefill);
    window.removeEventListener(WEBCHAT_NEW_GROUP_EVENT, this.onNewGroupRequest);
    window.removeEventListener(CHAT_SETUP_CHANGED_EVENT, this.onSetupChanged);
    window.removeEventListener("ib:onboarding-brain-ready", this.onBrainReady);
    window.removeEventListener("keydown", this.onKey);
    document.removeEventListener("click", this.onDocClick, true);
    this.unsubModelSync?.();
    this.unsubModelSync = null;
    this.unsubViewPrefs?.();
    this.unsubViewPrefs = null;
    this.removeEventListener("keydown", this.onZoomKey);
    this.removeEventListener("keydown", this.onSwitchKey);
    window.removeEventListener(CHAT_SESSIONS_CHANGED_EVENT, this.onSessionsChanged);
    setSecureChatSession(null);
    if (this.sessionsRefreshTimer) window.clearTimeout(this.sessionsRefreshTimer);
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    if (this.tickTimer != null) window.clearInterval(this.tickTimer);
    this.tickTimer = null;
  }

  protected willUpdate(changed: PropertyValues): void {
    // Tell the app shell which chat is on screen (top-bar "secure session" badge).
    if (changed.has("activeKey")) {
      setSecureChatSession(this.activeKey);
      setNavActiveSession(this.activeKey);
    }
    if (changed.has("client") || changed.has("connected")) {
      if (this.client) attachNavClient(this.client);
      this.chat.client = this.client;
      this.chat.connected = this.connected;
      if (this.client !== this.subscribedClient) {
        this.unsub?.();
        this.unsub = null;
        this.subscribedClient = this.client;
        if (this.client && typeof this.client.subscribe === "function") {
          this.unsub = this.client.subscribe((evt) => this.onGatewayEvent(evt));
        }
      }
      if (this.client && this.connected) {
        if (!this.bootstrapped) {
          this.bootstrapped = true;
          void this.loadAgents();
          void this.loadSessions();
          if (this.activeKey && this.chat.sessionKey) void this.loadHistory(true);
          void this.loadCliBackends();
          void this.loadCliFolders();
          if (this.activeKey && this.chat.sessionKey) void this.syncCliState(this.activeKey);
          // Chat-first onboarding: is this a new install, and does it have a brain?
          const client = this.client;
          void evaluateFirstRun(client, () => this.syncSetupMode()).then(() => {
            if (getFirstRunStatus() !== "active") return;
            void refreshFirstRunChecks(client, () => {
              this.localProviderKnown = isFirstRunItemDone("provider");
              this.syncSetupMode();
            });
          });
          void this.updateComplete.then(() => this.focusComposer());
        } else if (changed.has("connected")) {
          // Reconnected (e.g. after a gateway restart) — re-read the store.
          void this.loadSessions();
          if (this.activeKey && this.chat.sessionKey) void this.loadHistory(true);
        }
      }
    }
  }

  /** Embedded hosts: the last thread key reported through embed.onThread. */
  private reportedKey: string | null | undefined = undefined;

  /** Embedded hosts: add attachments to the composer (e.g. a chart screenshot). */
  addAttachments(atts: ChatAttachment[]): void {
    if (!atts.length) return;
    this.attachments = [...this.attachments, ...atts];
    void this.updateComplete.then(() => this.input?.focus());
  }

  /** Embedded hosts: put text in the composer (does not send). */
  setDraft(text: string): void {
    this.draft = text;
    void this.updateComplete.then(() => {
      if (this.input) {
        this.input.value = text;
        this.input.focus();
      }
    });
  }

  /** Embedded hosts: send a message as if typed (same path as the Send button). */
  sendText(text: string): Promise<void> {
    return this.send(text);
  }

  /** Embedded hosts: open one of this workspace's threads (null = a new chat). */
  openThread(key: string | null): void {
    if (this.embed && key && !inWorkspace(key, this.embed.scope)) return;
    this.openSession(key);
  }

  protected updated(): void {
    if (this.embed?.onThread && this.reportedKey !== this.activeKey) {
      this.reportedKey = this.activeKey;
      this.embed.onThread(this.activeKey);
    }
    // Phones (Chat tab, no shell top bar): this header is the top control bar.
    if (!this.embed) trackPageTopBar(this, this.renderRoot.querySelector(".wc-top"));
    // Sending / following the live reply always shows the newest turns.
    if (this.stickToBottom && this.turnWin.lastId !== null) {
      this.turnWin = FOLLOW_NEWEST;
      this.requestUpdate();
    }
    // The setup conversation scrolls its own current question into view.
    const setup = this.scroller?.classList.contains("wc-scroll--setup") ?? false;
    this.stick.attach(setup ? null : this.scroller, this.scroller?.querySelector<HTMLElement>(":scope > .wc-col"));
    if (!setup) this.stick.follow();
    this.syncTicker();
  }

  private syncTicker() {
    const live = Boolean(this.chat.chatRunId) && this.isConnected;
    if (live && this.tickTimer == null) {
      this.nowTick = Date.now();
      this.tickTimer = window.setInterval(() => (this.nowTick = Date.now()), 1000);
    } else if (!live && this.tickTimer != null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  // ── gateway ──────────────────────────────────────────────────────────

  private onGatewayEvent(evt: GatewayEventFrame) {
    // Nav-row status + group photos (idempotent with app-gateway's feed).
    try {
      ingestNavEvent(evt.event, evt.payload);
      handleGroupPhotoEvent(evt.event, evt.payload, this.client);
    } catch {
      /* non-critical */
    }
    // Chats started/renamed/deleted in the chat sidebar (or another device).
    if (isSessionListEvent(evt, (k) => this.sessions.some((s) => s.key === k))) this.scheduleSessionsRefresh();
    if (evt.event === GATEWAY_SESSIONS_CHANGED_EVENT) return;
    if (evt.event === "cli.resume.changed") {
      this.onCliSessionsChanged(evt.payload);
      return;
    }
    if (evt.event === "chat.queue") {
      const payload = evt.payload as ChatQueueEventPayload | undefined;
      const next = applyChatQueueEvent(this.chat, this.queue, payload);
      if (next) {
        this.queue = next;
        this.queueBusy = Boolean(payload?.busy) || Boolean(payload?.dispatched);
        if (payload?.dispatched) {
          // A queued message just started: show it like a fresh send.
          resetToolStream(this.toolHost);
          this.cliLiveTools = [];
          this.cliRunBackend = (payload.dispatched.backend as CliBackendId | undefined) ?? null;
          // Follows only if the reader is at the bottom; otherwise the pill offers it.
        }
        this.requestUpdate();
      }
      return;
    }
    if (evt.event === "chat.voice") {
      // The caller just spoke on a voice call bound to this chat: show the line now
      // (the reload after the reply's final replaces it with the stored one).
      const v = evt.payload as { sessionKey?: string; role?: string; text?: string; ts?: number } | undefined;
      if (!v?.text || !this.chat.sessionKey || v.sessionKey !== this.chat.sessionKey) return;
      const msgs = Array.isArray(this.chat.chatMessages) ? this.chat.chatMessages : [];
      this.chat.chatMessages = [
        ...msgs,
        { role: "user", content: [{ type: "text", text: v.text }], timestamp: v.ts ?? Date.now(), voice: true, clientMsgId: `voice-live-${v.ts ?? Date.now()}` },
      ];
      this.requestUpdate();
      return;
    }
    if (evt.event === "chat" || evt.event === "agent") {
      // Per-session live store (idempotent with app-gateway's feed): every
      // chat's running turn keeps accumulating while it isn't on screen.
      try {
        if (evt.event === "chat") ingestChatEvent(evt.payload);
        else ingestAgentEvent(evt.payload, formatToolOutput);
      } catch {
        /* non-critical */
      }
    }
    if (evt.event === "chat") {
      const payload = evt.payload as ChatEventPayload | undefined;
      // Replies to our own /claude bridge controls (fallback CLI path): resolve, don't render.
      if (payload?.runId && this.controlWaiters.has(payload.runId)) {
        if (payload.state !== "delta") this.controlWaiters.get(payload.runId)?.();
        return;
      }
      if (payload && payload.state !== "delta") noteChatEventForCache(this.chat, payload.sessionKey);
      if (!payload || !this.chat.sessionKey || payload.sessionKey !== this.chat.sessionKey) return;
      // CLI-mode turns stream their tool calls on the delta message (chat.cli.send).
      if (payload.state === "delta" && payload.runId === this.chat.chatRunId) {
        const msg = payload.message as { cliTools?: unknown; cli?: { backend?: string } } | undefined;
        if (msg?.cliTools) this.cliLiveTools = cliToolsToBlocks(msg.cliTools);
        if (msg?.cli?.backend && !this.cliRunBackend) this.cliRunBackend = msg.cli.backend as CliBackendId;
      }
      // Someone else's run on this chat (a voice call bound to it) streams in place.
      if (payload.state === "delta" && !this.chat.chatRunId && payload.runId) this.voiceRunId = payload.runId;
      else if (payload.state !== "delta" && payload.runId === this.voiceRunId) this.voiceRunId = null;
      const result = handleChatEvent(this.chat, payload);
      if ((result === "final" || result === "aborted" || result === "error") && !this.chat.chatRunId) {
        this.cliLiveTools = [];
        this.cliRunBackend = null;
      }
      const brain = result === "error" ? this.brainIssueFor(payload) : null;
      if (result === "error" && isSubscriptionCode(payload.errorCode)) {
        this.subError = {
          code: payload.errorCode,
          message: (payload.errorMessage ?? "").trim(),
          text: this.lastSentText,
          ...(brain?.provider ? { provider: brain.provider } : {}),
        };
        this.chat.lastError = null;
      } else if (brain) {
        this.subError = this.subErrorFromIssue(brain, this.lastSentText);
        this.chat.lastError = null;
      } else if (result === "final") {
        this.subError = null;
        // First reply after onboarding: the learning path starts now.
        if (this.firstChat?.sentAt && !this.firstChatIsDemo) {
          this.firstChat = null;
          void completeFirstChat();
        }
      }
      if (result === "final" || result === "aborted" || result === "error") {
        this.setRuntimeStatus(null);
        this.compactingRunId = null;
      }
      this.requestUpdate();
      if (result === "final" || result === "aborted" || result === "error") {
        const sessionAtFinal = this.chat.sessionKey;
        void this.loadHistory(true).then(() => {
          if (!this.chat.chatRunId) resetToolStream(this.toolHost);
          // Provider failures usually end as a final + an errored assistant row.
          if (result === "final" && !this.subError && this.chat.sessionKey === sessionAtFinal) this.checkErroredTurn();
        });
        this.scheduleSessionsRefresh();
      }
    } else if (evt.event === "agent") {
      if (parseLocalSpeedNotice(evt.payload)) return; // shown by <ib-local-speed>
      const rs = parseRuntimeStatusNotice(evt.payload);
      if (rs) {
        if (rs.sessionKey && rs.sessionKey === this.chat.sessionKey) this.setRuntimeStatus(rs);
        return;
      }
      const compacting = parseCompactionStatus(evt.payload, this.chat.chatRunId);
      if (compacting !== undefined) this.compactingRunId = compacting;
      if (handleChatNotice(this.chat, evt.payload)) {
        this.requestUpdate();
        return;
      }
      handleAgentEvent(this.toolHost, evt.payload as AgentEventPayload | undefined);
    }
  }

  private setRuntimeStatus(next: RuntimeStatusNotice | null) {
    if (this.runtimeClear) clearTimeout(this.runtimeClear);
    this.runtimeClear = null;
    this.runtimeStatus = next;
    if (next && !this.runtimeTick) {
      this.runtimeTick = setInterval(() => this.requestUpdate(), 1000);
    } else if (!next && this.runtimeTick) {
      clearInterval(this.runtimeTick);
      this.runtimeTick = null;
    }
    // "Ready" lingers briefly, then the normal typing indicator takes over.
    if (next?.phase === "ready") this.runtimeClear = setTimeout(() => this.setRuntimeStatus(null), 1800);
  }

  private renderRuntimeStatus(rs: RuntimeStatusNotice) {
    const elapsed = Math.max(rs.elapsedSec, Math.round((Date.now() - rs.startedAtLocal) / 1000));
    const pct = rs.etaSec > 0 ? Math.min(96, Math.round((elapsed / rs.etaSec) * 100)) : 0;
    const failed = rs.phase === "failed";
    const ready = rs.phase === "ready";
    return html`<div
      class="wc-rt ${failed ? "wc-rt--fail" : ready ? "wc-rt--ready" : ""}"
      role="status"
      aria-live="polite"
      data-testid="wc-runtime-status"
    >
      <span class="wc-rt-ico" aria-hidden="true">
        ${failed
          ? html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5h.01"/></svg>`
          : ready
            ? html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`
            : html`<svg class="wc-rt-spin" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity=".2" stroke-width="2.2"/><path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`}
      </span>
      <span class="wc-rt-body">
        <span class="wc-rt-msg">${rs.message}</span>
        ${!failed && !ready && rs.etaSec > 0
          ? html`<span class="wc-rt-bar"><span style="width:${pct}%"></span></span>`
          : nothing}
      </span>
      ${!failed && !ready ? html`<span class="wc-rt-time">${elapsed}s</span>` : nothing}
    </div>`;
  }

  /** Local intro cards live in the setup-offer store: repaint when it changes. */
  private onSetupOffers = () => this.requestUpdate();

  /** "What would you like to call me?" → save the name as the main agent's display name. */
  private async nameAssistant(name: string): Promise<void> {
    this.intro = { step: "named", name, at: Date.now() };
    this.introDraft = "";
    ensureIntroGmailCard(name);
    if (this.firstChatIsDemo) return;
    writeAssistantIntro(this.intro);
    if (!this.client || name === DEFAULT_ASSISTANT_NAME) return;
    try {
      await this.client.request("agents.management.update", { id: this.currentAgentId(), identityName: name });
      await this.loadAgents();
    } catch (err) {
      console.warn("[webchat] saving the assistant name failed", err);
    }
  }

  private async loadAgents() {
    if (!this.client) return;
    try {
      const res = await this.client.request<AgentsListResult>("agents.list", {});
      this.agents = Array.isArray(res?.agents) ? res.agents : [];
      // Prefer `main` (what grid chat talks to); agents.list's defaultId falls
      // back to the first roster entry when no agent is flagged default.
      const ids = new Set(this.agents.map((a) => a.id));
      this.defaultAgentId = ids.has("main") ? "main" : res?.defaultId || this.defaultAgentId;
    } catch (err) {
      console.warn("[webchat] agents.list failed", err);
    }
  }

  private async loadSessions() {
    if (!this.client || !this.connected) return;
    this.sessionsLoading = true;
    try {
      // Same store + filter as the chat sidebar, so chats started there show here.
      void this.seedWorkingSessions();
      const embed = this.embed;
      const res = await fetchChatSessionsPage(this.client, {
        limit: 300,
        includeLastMessage: false,
        ...(embed ? { sessionPrefixes: [workspaceKeyPrefix(embed.scope)] } : {}),
      });
      const d = res.defaults as { model?: string | null; modelProvider?: string | null } | undefined;
      if (d?.model) this.globalModel = d.modelProvider ? `${d.modelProvider}/${d.model}` : d.model;
      // Embedded: only this workspace's threads. Standalone: workspace threads stay in their workspace.
      const fetched = res.sessions.filter((r) => (embed ? inWorkspace(r.key, embed.scope) : !isWorkspaceChatKey(r.key)));
      for (const r of fetched) {
        const want = this.pendingLabels.get(r.key);
        if (!want) continue;
        if (r.label === want && !this.chat.chatRunId) this.pendingLabels.delete(r.key);
        else if (r.label !== want) {
          r.label = want;
          void this.client.request("sessions.patch", { key: r.key, label: want }).catch(() => {});
        }
      }
      // A chat opened by URL that isn't in the list (a non-chat session, or one
      // past the loaded page) — fetch its row so the model picker reflects
      // that session instead of a blank draft.
      const openKey = this.activeKey;
      if (openKey && !fetched.some((r) => r.key === openKey) && (!isChatSessionKey(openKey) || res.hasMore)) {
        try {
          const one = await this.client.request<SessionsListResult>("sessions.list", {
            search: openKey,
            includeDerivedTitles: true,
            limit: 20,
          });
          const hit = (Array.isArray(one?.sessions) ? one.sessions : []).find((r) => r.key === openKey);
          if (hit) fetched.unshift(hit);
        } catch {
          /* best-effort — the chat still opens as a draft */
        }
      }
      // Keep an optimistic row for the active chat until the store catches up.
      const active = this.sessions.find((s) => s.key === this.activeKey);
      if (active && !fetched.some((r) => r.key === active.key)) fetched.unshift(active);
      this.sessions = fetched;
      void ensureGroupPhotos(this.client, fetched.filter((r) => isGroupChatKey(r.key)).map((r) => r.key));
    } catch (err) {
      console.warn("[webchat] sessions.list failed", err);
    } finally {
      this.sessionsLoading = false;
      this.sessionsLoaded = true;
    }
  }

  private scheduleSessionsRefresh(delay = 600) {
    if (this.sessionsRefreshTimer) window.clearTimeout(this.sessionsRefreshTimer);
    this.sessionsRefreshTimer = window.setTimeout(() => {
      this.sessionsRefreshTimer = null;
      void this.loadSessions();
    }, delay);
  }

  private async loadHistory(force = false) {
    if (!this.chat.sessionKey) return;
    await loadChatHistory(this.chat, { force, toolHost: this.toolHost });
    this.requestUpdate();
    void this.refreshQueue();
  }

  /** A failed turn that is about the AI brain (chat/brain-issue.ts), with the chat's model as context. */
  private brainIssueFor(err: { errorCode?: string; errorMessage?: string; errorHint?: string }): BrainIssue | null {
    const row = this.sessions.find((r) => r.key === this.activeKey) as { model?: string; modelProvider?: string } | undefined;
    const ref = row?.modelProvider && row?.model ? `${row.modelProvider}/${row.model}` : (row?.model ?? this.agentModel(this.currentAgentId()));
    return classifyBrainIssue(err, { modelRef: ref });
  }

  private subErrorFromIssue(issue: BrainIssue, text: string) {
    return {
      code: issue.code,
      message: issue.message,
      text,
      kind: issue.kind,
      heading: issue.title,
      reason: issue.reason,
      ...(issue.provider ? { provider: issue.provider } : {}),
    };
  }

  /** The finished turn ended on a provider error row: show the brain card for it. */
  private checkErroredTurn() {
    const m = erroredTailMessage(this.chat.chatMessages);
    if (!m) return;
    const errorMessage = typeof m.errorMessage === "string" ? m.errorMessage : "";
    const provider = typeof m.provider === "string" ? m.provider : undefined;
    const issue = classifyBrainIssue(
      { errorMessage, ...(typeof m.errorCode === "string" ? { errorCode: m.errorCode } : {}) },
      { provider, modelRef: typeof m.model === "string" && provider ? `${provider}/${m.model}` : undefined },
    );
    if (!issue) return;
    this.subError = this.subErrorFromIssue(issue, this.lastSentText);
    this.chat.lastError = null;
    this.requestUpdate();
  }

  /** "Fix in AI Brain setup": keep the draft + failed message, then open the step. */
  private onBrainSetup(e: CustomEvent<{ route: string; provider?: string; kind: string; text?: string }>) {
    e.preventDefault();
    const sessionKey = this.chat.sessionKey;
    if (sessionKey) {
      saveBrainFix({
        sessionKey,
        text: e.detail.text || this.subError?.text || this.lastSentText,
        draft: this.draft,
        kind: e.detail.kind as never,
        reason: this.subError?.reason || this.subError?.heading || "",
        ...(e.detail.provider ? { provider: e.detail.provider } : {}),
        returnTo: `${window.location.pathname}${window.location.search}`,
      });
    }
    openBrainSetupInApp(e.detail.route);
  }

  /** Back in the chat the fix started from: draft back in the composer + Resend. */
  private resumeBrainFix() {
    const stash = loadBrainFix();
    if (!stash || !this.chat.sessionKey || stash.sessionKey !== this.chat.sessionKey) return;
    if (stash.draft && !this.draft.trim()) this.draft = stash.draft;
    if (stash.text) this.brainResume = { text: stash.text, reason: stash.reason };
    clearBrainFix();
    this.subError = null;
  }

  /** Put the open chat's running turn (if any) back on screen from the live store. */
  private restoreLiveTurn() {
    const turn = getLiveTurn(this.chat.sessionKey);
    if (!turn) return;
    if (restoreLiveTurn(this.chat, this.toolHost)) {
      if (turn.cliTools) this.cliLiveTools = cliToolsToBlocks(turn.cliTools);
      if (turn.cliBackend && (CLI_BACKENDS as readonly string[]).includes(turn.cliBackend))
        this.cliRunBackend = turn.cliBackend as CliBackendId;
    }
  }

  // ── message queue ────────────────────────────────────────────────────

  private async refreshQueue() {
    const key = this.chat.sessionKey;
    if (!key || !this.client) return;
    const res = (await this.client
      .request("chat.queue.list", { sessionKey: key })
      .catch(() => null)) as (ChatQueueEventPayload & { busy?: boolean }) | null;
    if (!res || key !== this.chat.sessionKey) return;
    const pending = this.queue.items.filter((i) => i.pending && !res.items?.some((x) => x.id === i.id));
    this.queue = { items: [...(res.items ?? []), ...pending], paused: Boolean(res.paused) };
    this.queueBusy = Boolean(res.busy);
  }

  /** Composer send while the agent is mid-turn: the gateway queues it. */
  private async queueMessage(
    message: string,
    atts: ChatAttachment[],
    mode: ChatDeliveryMode,
    rpc?: { method: string; params?: Record<string, unknown> },
  ) {
    const res = await enqueueChatMessage(this.chat, this.queue, message, {
      attachments: atts,
      mode,
      rpc,
      onEcho: (q) => (this.queue = q),
    });
    // Merge: chat.queue events may have landed while the request was in flight.
    const live = this.queue;
    const byId = new Map(res.queue.items.map((i) => [i.id, i]));
    this.queue = {
      paused: live.paused,
      items: live.items
        .map((i) => (byId.has(i.id) ? { ...i, pending: byId.get(i.id)!.pending && i.pending } : i))
        .filter((i) => !(i.pending && !byId.has(i.id))),
    };
    if (res.status === "error") this.showToast(`Couldn't queue that: ${res.error}`);
    else if (res.status === "steered") this.showToast("Added to the running turn");
    else if (res.status === "started") this.stickToBottom = true;
    this.requestUpdate();
  }

  private async queueAction(fn: () => Promise<ChatQueueState>) {
    try {
      this.queue = await fn();
    } catch (err) {
      this.showToast(String(err).replace(/^Error:\s*/, ""));
      void this.refreshQueue();
    }
  }

  private showToast(msg: string) {
    this.toast = msg;
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (this.toast = null), 3500);
  }

  // ── session actions ─────────────────────────────────────────────────

  private openSession(key: string | null, opts: { pushUrl?: boolean } = {}) {
    if (this.embed) writeWorkspaceLast(this.embed.scope, key);
    else if (opts.pushUrl !== false) {
      const next = urlForKey(key);
      if (next !== window.location.href) window.history.pushState({}, "", next);
    }
    this.activeKey = key;
    this.editingId = null;
    this.discovery = null;
    this.stickToBottom = true;
    const isGroup = isGroupChatKey(key);
    // Group chats render in <ib-group-chat> (own history + live events).
    // Keep the chat we are leaving for an instant re-open.
    rememberChatView(this.chat);
    this.openTools.clear();
    this.turnWin = FOLLOW_NEWEST;
    this.chat.sessionKey = isGroup ? "" : (key ?? "");
    this.chat.chatMessages = [];
    this.chat.chatStream = null;
    this.chat.chatRunId = null;
    this.chat.chatStreamStartedAt = null;
    this.chat.lastError = null;
    this.queue = emptyQueueState();
    this.queueBusy = false;
    this.chat.chatLoadedSessionKey = null;
    resetToolStream(this.toolHost);
    this.cliLiveTools = [];
    this.cliRunBackend = null;
    this.cliLink = null;
    this.route = readRoute(isGroup ? null : key);
    if (this.tier === "mobile") this.drawerOpen = false;
    // Coming back to a chat mid-turn: its partial text + tool rows are on
    // screen at once and keep streaming (chat/live-turns.ts).
    if (key && !isGroup) this.restoreLiveTurn();
    this.brainResume = null;
    if (key && !isGroup) this.resumeBrainFix();
    if (key && !isGroup) void this.loadHistory(true);
    if (key && !isGroup) void this.syncCliState(key);
    this.requestUpdate();
    void this.updateComplete.then(() => this.input?.focus());
  }

  private newChat() {
    // A new chat keeps the current target (still in Codex → the new chat is Codex too).
    writeRoute(null, this.effectiveRoute());
    this.draftAgentId = this.currentAgentId();
    this.draftModel = null;
    this.draftThinking = null;
    this.openSession(null);
  }

  private async patchSession(key: string, patch: Record<string, unknown>): Promise<boolean> {
    if (!this.client) return false;
    try {
      await this.client.request("sessions.patch", { key, ...patch });
      notifyChatSessionsChanged({ key, reason: "patch", source: "webchat" });
      return true;
    } catch (err) {
      const msg = String((err as Error)?.message ?? err);
      if ("pinned" in patch && /pinned|additional/i.test(msg)) {
        this.showToast("Pinning needs a gateway restart to take effect.");
      } else {
        this.showToast(msg.replace(/^Error:\s*/, ""));
      }
      return false;
    }
  }

  private async togglePin(row: GatewaySessionRow) {
    const pinned = !row.pinned;
    const prev = this.sessions;
    this.sessions = this.sessions.map((s) => (s.key === row.key ? { ...s, pinned } : s));
    const ok = await this.patchSession(row.key, { pinned });
    if (!ok) this.sessions = prev;
  }

  private startRename(row: GatewaySessionRow) {
    this.renamingKey = row.key;
    this.renameValue = sessionTitle(row);
    void this.updateComplete.then(() => {
      const el = this.renderRoot.querySelector<HTMLInputElement>(".wc-rename");
      el?.focus();
      el?.select();
    });
  }

  private async commitRename() {
    const key = this.renamingKey;
    if (!key) return;
    this.renamingKey = null;
    const label = this.renameValue.trim();
    const row = this.sessions.find((s) => s.key === key);
    if (!row || label === sessionTitle(row)) return;
    const prev = this.sessions;
    this.sessions = this.sessions.map((s) => (s.key === key ? { ...s, label: label || undefined } : s));
    const ok = await this.patchSession(key, { label: label || null });
    if (!ok) this.sessions = prev;
  }

  private async deleteSession(row: GatewaySessionRow) {
    if (!this.client) return;
    if (!window.confirm(`Delete "${sessionTitle(row)}"?\n\nThe transcript is archived by the gateway.`)) return;
    try {
      await deleteChatSession(this.client, row.key);
      this.sessions = this.sessions.filter((s) => s.key !== row.key);
      if (this.activeKey === row.key) this.newChat();
    } catch (err) {
      this.showToast(String((err as Error)?.message ?? err));
    }
  }

  // ── group chats ─────────────────────────────────────────────────────

  /** The gateway serves group chats (older gateways need a restart onto this build). */
  private groupsSupported(): boolean {
    if (this.embed) return false;
    return this.client?.supports?.("groupchat.create") ?? true;
  }

  private openGroupDialog(secure = false) {
    this.groupDialogSecure = secure;
    this.groupDialogError = null;
    this.groupDialogDefaults = this.defaultGroupBinding();
    this.groupDialogOpen = true;
  }

  /**
   * New groups start bound to the owner's current project + directory — the
   * session context (directory / project bar) of the chat they're in, else
   * the main chat's.
   */
  private defaultGroupBinding(): GroupChatBinding | null {
    const keys = [this.activeKey, "agent:main:main", "main"].filter(
      (k): k is string => Boolean(k) && !String(k).includes(":groupchat-"),
    );
    for (const key of keys) {
      const b = loadSessionContextBinding(key);
      if (b) return b;
    }
    return null;
  }

  private async createGroup(v: GroupDialogValue) {
    if (!this.client) return;
    this.groupDialogBusy = true;
    this.groupDialogError = null;
    try {
      const { binding, ...rest } = v;
      const res = await this.client.request<{ key: string; group?: { title?: string } }>("groupchat.create", {
        ...rest,
        ...(binding ? { binding } : {}),
      });
      this.groupDialogOpen = false;
      this.sessions = [
        { key: res.key, kind: "direct", label: res.group?.title ?? (v.title || "Group chat"), updatedAt: Date.now() },
        ...this.sessions.filter((s) => s.key !== res.key),
      ];
      notifyChatSessionsChanged({ key: res.key, reason: "create", source: "webchat" });
      this.openSession(res.key);
      this.scheduleSessionsRefresh(400);
    } catch (err) {
      this.groupDialogError = String((err as Error)?.message ?? err).replace(/^Error:\s*/, "");
    } finally {
      this.groupDialogBusy = false;
    }
  }

  private onGroupRenamed(e: CustomEvent<{ key: string; title: string }>) {
    const { key, title } = e.detail;
    this.sessions = this.sessions.map((s) => (s.key === key ? { ...s, label: title } : s));
    notifyChatSessionsChanged({ key, reason: "patch", source: "webchat" });
  }

  // ── composer ────────────────────────────────────────────────────────

  private currentAgentId(): string {
    return agentIdFromKey(this.activeKey) ?? this.draftAgentId ?? this.embed?.agentId ?? this.defaultAgentId;
  }

  /** Embedded: the open thread's role (from its key), else the picked / initial one. */
  private currentRole(): string | null {
    const e = this.embed;
    if (!e) return null;
    return (
      workspaceRoleFromKey(this.activeKey, e.scope, e.roles) ??
      (this.draftRole && e.roles.some((r) => r.id === this.draftRole) ? this.draftRole : null) ??
      (e.initialRole && e.roles.some((r) => r.id === e.initialRole) ? e.initialRole : null) ??
      e.roles[0]?.id ??
      null
    );
  }

  /** Key for a new thread: a normal webchat key, or the workspace's own when embedded. */
  private mintKey(): string {
    const agentId = this.currentAgentId();
    return this.embed
      ? newWorkspaceChatKey(agentId, this.embed.scope, this.currentRole() ?? "chat")
      : newChatSessionKey(agentId);
  }

  /** A new thread opened: put it in the URL (standalone) or remember it (embedded). */
  private announceKey(key: string) {
    if (this.embed) writeWorkspaceLast(this.embed.scope, key);
    else window.history.pushState({}, "", urlForKey(key));
  }

  /**
   * Embedded: title a new thread from what was typed. Labels are unique per
   * gateway store, so a repeated question gets "(2)", "(3)"…
   */
  private async labelThread(key: string, base: string) {
    if (!this.client) return;
    for (let n = 1; n <= 6; n++) {
      const label = n === 1 ? base : `${base} (${n})`;
      try {
        await this.client.request("sessions.patch", { key, label });
        this.pendingLabels.set(key, label);
        this.sessions = this.sessions.map((r) => (r.key === key ? { ...r, label } : r));
        notifyChatSessionsChanged({ key, reason: "patch", source: "webchat" });
        return;
      } catch (err) {
        if (!/already in use/i.test(String((err as Error)?.message ?? err))) return;
      }
    }
  }

  /** Embedded empty state: what the agent can see in the workspace right now (its grounding). */
  private renderEmbedFacts() {
    const facts = this.embed?.facts?.() ?? [];
    if (!facts.length) return nothing;
    return html`<div class="wc-facts" role="list" aria-label="What ${this.agentLabel(this.currentAgentId())} can see">
      ${facts.map((f) => {
        const body = html`<span class="wc-fact-lbl">${f.icon ?? nothing}${f.label}</span>
          <span class="wc-fact-row">
            <span class="wc-fact-val">${f.value}</span>
            ${f.thumbs?.length
              ? html`<span class="wc-fact-thumbs" aria-hidden="true">${f.thumbs.slice(0, 3).map((src) => html`<img src=${src} alt="" loading="lazy" decoding="async" />`)}</span>`
              : nothing}
          </span>
          ${f.hint ? html`<span class="wc-fact-hint">${f.hint}</span>` : nothing}`;
        return f.prompt
          ? html`<button type="button" class="wc-fact wc-fact--btn ${f.tone ? `wc-fact--${f.tone}` : ""}" role="listitem" title=${f.prompt}
              @click=${() => {
                this.draft = f.prompt!;
                void this.updateComplete.then(() => this.input?.focus());
              }}>${body}</button>`
          : html`<div class="wc-fact ${f.tone ? `wc-fact--${f.tone}` : ""}" role="listitem">${body}</div>`;
      })}
    </div>`;
  }

  /** Assistant avatar: InfiniBot's brand mark, or the workspace role's icon when embedded. */
  private renderAgentAvatar(cls: string, agentId: string) {
    if (!this.embed) return renderBrandAvatar(cls, this.agentLabel(agentId), { live: true });
    const role = this.currentRole() ?? "";
    return html`<span class="${cls} wc-role-av" role="img" aria-label=${this.agentLabel(agentId)}>${this.embed.roleIcon?.(role) ?? icons.bot}</span>`;
  }

  /** Embedded: switch role. The role is in the key, so it opens a fresh thread (like switching agents). */
  private pickRole(id: string) {
    this.agentMenuOpen = false;
    this.agentFilter = "";
    if (id === this.currentRole()) return;
    this.draftRole = id;
    if (this.activeKey) this.openSession(null);
  }

  /**
   * Composer Secure Mode toggle. On: turn Secure Mode on if needed, then move
   * to the last secure chat (or a new one), remembering the normal chat. Off:
   * back to the remembered normal chat. Nothing crosses lanes: the draft and
   * attachments are cleared on every switch.
   */
  private async onSecureToggle(on: boolean) {
    if (this.secureBusy) return;
    this.secureError = null;
    if (on) {
      this.secureBusy = true;
      const ok = await ensureSecureMode();
      this.secureBusy = false;
      if (!ok) {
        this.secureError = getSecureState().error ?? "Secure Mode could not be turned on.";
        return;
      }
    }
    const plan = planSecureLaneSwitch({
      toSecure: on,
      currentKey: this.activeKey,
      lastSecureKey: readStoredKey(LAST_SECURE_SESSION_STORAGE_KEY),
      lastNormalKey: readStoredKey(LAST_NORMAL_SESSION_STORAGE_KEY),
      agentId: this.currentAgentId(),
    });
    writeStoredKey(LAST_SECURE_SESSION_STORAGE_KEY, plan.rememberSecure);
    writeStoredKey(LAST_NORMAL_SESSION_STORAGE_KEY, plan.rememberNormal);
    this.draft = "";
    this.attachments = [];
    if (this.input) this.input.style.height = "auto";
    if (plan.next && on && !this.sessions.some((r) => r.key === plan.next)) {
      this.sessions = [{ key: plan.next, kind: "direct", label: "Secure chat", updatedAt: Date.now() }, ...this.sessions];
    }
    this.openSession(plan.next);
  }

  // ── CLI mode (composer Agent | CLI switch) ─────────────────────────

  /** The gateway serves chat.cli.* (older gateways: Claude Code only, via the /claude bridge). */
  private cliServer(): boolean {
    return this.client?.serverMethods?.has("chat.cli.send") === true;
  }

  /** No CLI in Secure Mode chats (local models only) or agent group chats. */
  private cliAllowed(key = this.activeKey): boolean {
    if (this.embed) return false; // a workspace chat runs the workspace agent, never a coding CLI
    return !isSecureSessionKey(key) && !isGroupChatKey(key);
  }

  /** Plain reason the model picker shows on its subscription cards when CLIs can't be used here. */
  private cliBlockedReason(): string | null {
    if (this.embed) return `${this.embed.brand} chats use the workspace's AI team.`;
    if (isSecureSessionKey(this.activeKey)) return "Secure Mode chats stay on this computer's models.";
    if (isGroupChatKey(this.activeKey)) return "Group chats use each agent's own model.";
    return null;
  }

  /** Model picker card → same path as the mode switcher / `/cli` (folder + model defaults, checks). */
  private async onPickerRoute(route: ChatRoute, model?: string | null) {
    if (route.mode !== "cli" || this.embed) {
      await this.setRoute(AGENT_ROUTE);
      return;
    }
    await this.runRouteCommand({ kind: "cli", backend: route.backend });
    // The picker's model step: a model of THIS CLI, or null = its default.
    if (model !== undefined && this.route.mode === "cli" && this.route.backend === route.backend) {
      const { model: _prev, ...rest } = this.route;
      await this.setRoute(model ? { ...rest, model } : rest, { announce: false });
    }
  }

  /** Route that actually applies to the open thread. */
  private effectiveRoute(): ChatRoute {
    return this.cliAllowed() ? this.route : AGENT_ROUTE;
  }

  private async loadCliBackends(force = false) {
    if (!this.client || !this.connected) return;
    if (!force && this.cliBackends.length && Date.now() - this.cliBackendsLoadedAt < 60_000) return;
    this.cliBackendsLoadedAt = Date.now();
    const client = this.client;
    // Fast list first (installed + version), so the switcher never sits on "Checking…";
    // cliRouting.status (sign-in state, can take seconds) refines it when it lands.
    const quick = client
      .request<{ active?: string; backends?: Array<{ id: string; install?: { installed: boolean; version?: string } }> }>(
        "coder.backends.list",
        {},
      )
      .then((res) => {
        this.defaultCli = normalizeBackend(res?.active) ?? this.defaultCli;
        return res;
      })
      .then((res) =>
        (res?.backends ?? [])
          .map((b) => backendInfoFromRouting({ id: b.id, installed: Boolean(b.install?.installed), version: b.install?.version }))
          .filter((b): b is CliBackendInfo => Boolean(b)),
      )
      .catch(() => [] as CliBackendInfo[]);
    const full = client
      .request<CliRoutingStatus>("cliRouting.status", {}, { timeoutMs: 30_000 })
      .then((st) =>
        (st?.backends ?? []).map((b) => backendInfoFromRouting(b)).filter((b): b is CliBackendInfo => Boolean(b)),
      )
      .catch(() => null);
    let refined = false;
    void quick.then((rows) => {
      if (!refined && rows.length) this.applyCliBackends(rows);
    });
    const rows = await full;
    if (rows?.length) {
      refined = true;
      this.applyCliBackends(rows);
    } else if (!this.cliBackends.length) {
      this.applyCliBackends(await quick);
    }
  }

  private applyCliBackends(rows: CliBackendInfo[]) {
    const server = this.cliServer();
    const byId = new Map(rows.map((r) => [r.id, r]));
    const rank = (b: CliBackendInfo) => (b.needsUpdate ? 3 : b.status === "ready" ? 0 : b.status === "login" ? 1 : 2);
    this.cliBackends = CLI_BACKENDS.map((id): CliBackendInfo => {
      const info = byId.get(id) ?? { id, label: CLI_LABELS[id], status: "unavailable", detail: "Not installed" };
      // Without chat.cli on the gateway only Claude Code can chat (through the /claude bridge).
      return server || id === "claude-code" || info.status === "unavailable" ? info : { ...info, needsUpdate: true };
    }).sort((a, b) => rank(a) - rank(b));
  }

  private async loadCliFolders() {
    const repos: SwitcherFolder[] = [];
    if (this.client && this.connected) {
      try {
        const res = await this.client.request<{ repos?: Array<{ root?: string; name?: string }> }>(
          "projects.repo.repos.list",
          {},
        );
        for (const r of res?.repos ?? []) if (r.root) repos.push({ path: r.root, label: r.name, kind: "repo" });
      } catch {
        /* older gateway: recent folders only */
      }
    }
    this.cliFolders = this.withRecentFolders(repos.filter((f) => f.kind === "repo"));
  }

  private withRecentFolders(repos: SwitcherFolder[] = this.cliFolders.filter((f) => f.kind === "repo")): SwitcherFolder[] {
    const recent = readRecentFolders()
      .filter((p) => !repos.some((r) => r.path === p))
      .map((path): SwitcherFolder => ({ path, kind: "recent" }));
    return [...repos, ...recent];
  }

  /** Thread key the route is saved under (null = the not-yet-created chat). */
  private routeKey(): string | null {
    return this.activeKey && !isGroupChatKey(this.activeKey) ? this.activeKey : null;
  }

  private routeLabel(r: ChatRoute = this.effectiveRoute()): string {
    return r.mode === "cli" ? CLI_LABELS[r.backend] : this.agentLabel(this.currentAgentId());
  }

  private async setRoute(next: ChatRoute, opts: { announce?: boolean } = {}) {
    if (next.mode === "cli" && !this.cliAllowed()) {
      this.showToast("CLI mode isn't available in Secure Mode or group chats.");
      return;
    }
    const prev = this.route;
    const key = this.routeKey();
    this.route = next;
    writeRoute(key, next);
    if (next.mode === "cli" && next.cwd) {
      rememberFolder(next.cwd);
      this.cliFolders = this.withRecentFolders();
    }
    if (opts.announce !== false && routeId(prev) !== routeId(next)) this.showToast(`Switched to ${this.routeLabel(next)}`);
    if (!key || !this.client || !this.connected) return;
    if (this.cliServer()) {
      void this.client
        .request("chat.cli.mode", {
          sessionKey: key,
          mode: next.mode,
          // model: null = back to this CLI's default (the gateway forgets the old pick).
          ...(next.mode === "cli"
            ? { backend: next.backend, ...(next.cwd ? { cwd: next.cwd } : {}), model: next.model ?? null }
            : {}),
        })
        .catch(() => undefined);
    } else if (readLegacyBridge(key) && (next.mode !== "cli" || next.backend !== "claude-code")) {
      // Fallback path: hand the thread back from Claude Code to the agent.
      writeLegacyBridge(key, null);
      void this.bridgeControl(key, "/claude off");
    }
  }

  // ── CLI sessions (every CLI's /resume list in the switcher) ─────────

  private cliSessionsServer(): boolean {
    return this.client?.serverMethods?.has("cli.resume.list") === true;
  }

  private async loadCliSessions(query: CliSessionsQuery = this.cliSessionsQuery, more = false) {
    if (!this.client || !this.connected || !this.cliSessionsServer()) return;
    this.cliSessionsQuery = query;
    const seq = ++this.cliSessionsSeq;
    const offset = more && this.cliSessions ? this.cliSessions.sessions.length : 0;
    this.cliSessionsLoading = true;
    try {
      const res = await this.client.request(
        "cli.resume.list",
        {
          ...(query.backend ? { backend: query.backend } : {}),
          ...(query.query.trim() ? { query: query.query.trim() } : {}),
          ...(query.cwd ? { cwd: query.cwd } : {}),
          ...(query.openOnly ? { openOnly: true } : {}),
          limit: 60,
          offset,
        },
        { timeoutMs: 60_000 },
      );
      if (seq !== this.cliSessionsSeq) return;
      const list = parseSessionsList(res);
      this.cliSessions = more && this.cliSessions ? { ...list, sessions: [...this.cliSessions.sessions, ...list.sessions] } : list;
    } catch {
      if (seq === this.cliSessionsSeq && !this.cliSessions) this.cliSessions = null;
    } finally {
      if (seq === this.cliSessionsSeq) this.cliSessionsLoading = false;
    }
  }

  /** Rename a CLI session in the picker (persisted by the gateway, `cli.resume.rename`). */
  private async renameCliSession(session: CliSessionRow, title: string) {
    if (!this.client || !this.cliSessions) return;
    if (!this.client.supports("cli.resume.rename")) {
      this.showToast("Renaming CLI sessions arrives after the gateway restarts onto this update.");
      return;
    }
    const prev = this.cliSessions;
    const apply = (t: string, renamed: boolean) =>
      this.cliSessions && {
        ...this.cliSessions,
        sessions: this.cliSessions.sessions.map((r) => (r.backend === session.backend && r.id === session.id ? { ...r, title: t, renamed } : r)),
      };
    if (title) this.cliSessions = apply(title, true);
    try {
      const res = await this.client.request<{ title?: string }>("cli.resume.rename", { backend: session.backend, id: session.id, title });
      if (res?.title) this.cliSessions = apply(res.title, Boolean(title));
    } catch (err) {
      this.cliSessions = prev;
      this.showToast(`Could not rename: ${String((err as Error)?.message ?? err).replace(/^Error:\s*/, "")}`);
    }
  }

  private onCliSessionsChanged(payload: unknown) {
    const changed = parseSessionRows((payload as { sessions?: unknown } | null)?.sessions);
    if (!changed.length) return;
    if (this.cliSessions) {
      this.cliSessions = { ...this.cliSessions, sessions: mergeChangedSessions(this.cliSessions.sessions, changed, this.cliSessionsQuery) };
    }
    // The bound session changed on disk (a terminal turn, or ours finishing): re-read it.
    if (changeTouchesLink(this.cliLink, changed) && !this.chat.chatRunId) {
      if (this.cliLinkReloadTimer) clearTimeout(this.cliLinkReloadTimer);
      this.cliLinkReloadTimer = setTimeout(() => {
        this.cliLinkReloadTimer = null;
        if (!this.chat.chatRunId) void this.loadHistory(true);
      }, 400);
    }
  }

  /** Track the open thread's bound session and keep the gateway watcher leased while it's open. */
  private setCliLink(link: CliLink | null) {
    this.cliLink = link;
    if (this.cliWatchTimer) clearInterval(this.cliWatchTimer);
    this.cliWatchTimer = null;
    if (!link || !this.client || !this.cliSessionsServer()) return;
    const lease = () => void this.client?.request("cli.resume.watch", { ms: 10 * 60_000 }).catch(() => undefined);
    lease();
    this.cliWatchTimer = setInterval(lease, 4 * 60_000);
  }

  /** Continue a CLI session in this chat: reuse its bound thread, else bind a new one. */
  private async pickCliSession(s: CliSessionRow) {
    if (!this.client || !this.connected) return;
    const existing = boundThreadFor(s, this.sessions.map((x) => x.key));
    if (existing) {
      if (existing !== this.activeKey) this.openSession(existing);
      return;
    }
    const key = this.mintKey();
    try {
      await this.client.request("cli.resume.bind", { sessionKey: key, backend: s.backend, id: s.id });
    } catch (err) {
      this.showToast(`Couldn't open that session: ${String((err as Error)?.message ?? err)}`);
      return;
    }
    const route = routeForSession(s);
    writeRoute(key, route);
    if (route.cwd) rememberFolder(route.cwd);
    this.sessions = [
      { key, kind: "direct", label: `${CLI_LABELS[s.backend]} · ${s.title}`, derivedTitle: s.title, updatedAt: Date.now() },
      ...this.sessions,
    ];
    notifyChatSessionsChanged({ key, reason: "create", source: "webchat" });
    this.openSession(key);
    this.showToast(`Continuing ${CLI_LABELS[s.backend]} session${s.cwd ? ` in ${folderName(s.cwd)}` : ""}`);
    if (this.cliSessions) {
      const origin = { kind: "chat" as const, sessionKey: key };
      this.cliSessions = {
        ...this.cliSessions,
        sessions: this.cliSessions.sessions.map((r) =>
          r.backend === s.backend && r.id === s.id ? { ...r, origins: [...(r.origins ?? []), origin] } : r,
        ),
      };
    }
  }

  /** Pull the thread's saved mode (and a turn still running) from the gateway. */
  private async syncCliState(key: string) {
    if (!this.cliServer() || !this.client || !this.cliAllowed(key)) return;
    try {
      const res = await this.client.request<{
        state?: { mode?: string; backend?: string; cwd?: string; models?: Record<string, string>; link?: unknown } | null;
        active?: { runId: string; backend: string; startedAt?: number } | null;
      }>("chat.cli.state", { sessionKey: key });
      if (this.activeKey !== key) return;
      const st = res?.state;
      this.setCliLink(parseLink(st?.link));
      const r = st ? parseRoute({ ...st, model: st.backend ? st.models?.[st.backend] : undefined }) : null;
      if (r && routeId(r) !== routeId(this.route)) {
        this.route = r;
        writeRoute(key, r);
      } else if (r?.mode === "cli" && this.route.mode === "cli" && (r.cwd !== this.route.cwd || r.model !== this.route.model)) {
        this.route = r;
        writeRoute(key, r);
      }
      if (res?.active && !this.chat.chatRunId) {
        // A CLI turn is still running (page reload / another device): follow it.
        this.chat.chatRunId = res.active.runId;
        this.chat.chatStream = "";
        this.chat.chatStreamStartedAt = res.active.startedAt ?? Date.now();
        this.cliRunBackend = (CLI_BACKENDS as readonly string[]).includes(res.active.backend)
          ? (res.active.backend as CliBackendId)
          : null;
        this.requestUpdate();
      }
    } catch {
      /* the local choice stands */
    }
  }

  /**
   * Send a gateway `/claude …` control message and wait for its reply (the
   * fallback CLI path on gateways without chat.cli). Resolves false on timeout.
   */
  private bridgeControl(key: string, text: string, timeoutMs = 60_000): Promise<boolean> {
    const client = this.client;
    if (!client) return Promise.resolve(false);
    const runId = generateUUID();
    return new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        window.clearTimeout(timer);
        this.controlWaiters.delete(runId);
        resolve(ok);
      };
      const timer = window.setTimeout(() => done(false), timeoutMs);
      this.controlWaiters.set(runId, () => done(true));
      client
        .request("chat.send", { sessionKey: key, message: text, deliver: false, idempotencyKey: runId })
        .catch(() => done(false));
    });
  }

  // ── InfiniBot tools (MCP) of a CLI chat ─────────────────────────────

  /** The open thread when it is a CLI chat on a gateway that reports tool health. */
  private cliMcpSession(): string | null {
    const ok = this.connected && this.client?.serverMethods?.has("chat.cli.mcpReset") === true;
    return ok && this.effectiveRoute().mode === "cli" && this.cliAllowed() ? this.routeKey() : null;
  }

  /** Called every second while the chat is open; asks the gateway only when it is time to. */
  private async tickCliMcp() {
    const key = this.cliMcpSession();
    if (key !== this.cliMcpKey) {
      this.cliMcpKey = key;
      this.cliMcp = null;
      this.cliMcpAt = 0;
    }
    if (!key || this.cliMcpBusy || document.hidden) return;
    const every = this.chat.chatRunId || this.cliMcp?.state === "reconnecting" ? CLI_MCP_POLL_RUNNING_MS : CLI_MCP_POLL_IDLE_MS;
    if (Date.now() - this.cliMcpAt < every) return;
    this.cliMcpAt = Date.now();
    const probe = this.cliMcp?.state === "unknown" && !this.cliMcpProbed.has(key);
    if (probe) this.cliMcpProbed.add(key);
    const res = await this.client!.request("chat.cli.mcpStatus", { sessionKey: key, probe }).catch(() => null);
    if (this.cliMcpKey !== key || this.cliMcpBusy) return;
    const next = parseCliMcp(res);
    if (next) this.cliMcp = next;
    // Nothing known about this thread yet: test it on the next tick.
    if (next?.state === "unknown" && !this.cliMcpProbed.has(key)) this.cliMcpAt = 0;
  }

  /** "Reset MCP": restart the thread's InfiniBot tools; the CLI conversation carries on. */
  private async runCliMcp(action: "reset" | "status") {
    const key = this.cliMcpSession();
    if (!key) {
      this.showToast(
        this.effectiveRoute().mode !== "cli"
          ? "This chat doesn't use a coding CLI, so there is nothing to reset."
          : this.routeKey()
            ? "Resetting tools needs the gateway update."
            : "Send a message first; a new chat starts with fresh tools.",
      );
      return;
    }
    if (this.cliMcpBusy) return;
    this.cliMcpBusy = true;
    this.cliMcpKey = key;
    try {
      const res = await this.client!.request(
        action === "reset" ? "chat.cli.mcpReset" : "chat.cli.mcpStatus",
        { sessionKey: key, ...(action === "status" ? { probe: true } : {}) },
      );
      const next = parseCliMcp(res);
      if (next && this.activeKey === key) {
        this.cliMcp = next;
        this.showToast(cliMcpToast(next, action));
      }
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : "Couldn't reset InfiniBot tools.");
    } finally {
      this.cliMcpBusy = false;
      this.cliMcpAt = Date.now();
    }
  }

  /** `/cli codex [folder]`, `/agent [id]`, `/mcp reset` typed in the composer. */
  private async runRouteCommand(cmd: NonNullable<ReturnType<typeof parseRouteCommand>>) {
    if (cmd.kind === "cli-unknown") {
      this.showToast(`Unknown CLI "${cmd.name}". Try claude, codex, opencode, gemini or grok.`);
      return;
    }
    if (cmd.kind === "mcp") {
      await this.runCliMcp(cmd.action);
      return;
    }
    if (cmd.kind === "agent") {
      await this.setRoute(AGENT_ROUTE);
      if (cmd.agentId) {
        const hit = this.agents.find((a) => a.id === cmd.agentId || (a.identity?.name ?? a.name ?? "").toLowerCase() === cmd.agentId!.toLowerCase());
        if (hit) this.pickAgent(hit.id);
        else this.showToast(`No agent "${cmd.agentId}".`);
      }
      return;
    }
    // Never block the switch on the (slow) status probe: use what's loaded, refresh in the background.
    void this.loadCliBackends();
    const last = readLastCli();
    const current = this.route.mode === "cli" ? this.route : null;
    const backend =
      cmd.backend ??
      current?.backend ??
      last?.backend ??
      pickDefaultCli(this.defaultCli, this.cliBackends) ??
      "claude-code";
    const info = this.cliBackends.find((b) => b.id === backend);
    if (info?.needsUpdate) {
      this.showToast(`${CLI_LABELS[backend]} chat needs the gateway update — Claude Code works now.`);
      return;
    }
    if (info?.status === "unavailable") {
      this.showToast(`${CLI_LABELS[backend]} isn't installed on this machine.`);
      return;
    }
    const cwd = cmd.cwd ?? (current?.cwd || (last?.backend === backend ? last.cwd : undefined) || last?.cwd);
    await this.setRoute({
      mode: "cli",
      backend,
      ...(cwd ? { cwd } : {}),
      ...(current?.backend === backend && current.model ? { model: current.model } : {}),
    });
  }

  /** Create the chat for the first message (shared by the agent and CLI paths). */
  private ensureThread(message: string): string {
    if (this.activeKey) {
      this.sessions = this.sessions.map((s) => (s.key === this.activeKey ? { ...s, updatedAt: Date.now() } : s));
      return this.activeKey;
    }
    const key = this.mintKey();
    this.announceKey(key);
    this.activeKey = key;
    this.chat.sessionKey = key;
    this.chat.chatLoadedSessionKey = key;
    adoptDraftRoute(key);
    this.sessions = [{ key, kind: "direct", derivedTitle: message.slice(0, 80) || "Image", updatedAt: Date.now() }, ...this.sessions];
    return key;
  }

  private async sendCli(message: string, route: Extract<ChatRoute, { mode: "cli" }>) {
    const info = this.cliBackends.find((b) => b.id === route.backend);
    if (info?.needsUpdate || (!this.cliServer() && route.backend !== "claude-code")) {
      this.showToast(`${CLI_LABELS[route.backend]} chat needs the gateway update — Claude Code works now.`);
      return;
    }
    // Attachments: the gateway saves them as files and hands the CLI their
    // paths (chat.cli.send), the way you'd point a terminal CLI at a file.
    // The legacy /claude bridge can't take them.
    const atts = this.attachments;
    if (atts.length && !this.cliServer()) {
      this.showToast("This gateway's Claude bridge can't take attachments — update the gateway or switch to Agent mode.");
      return;
    }
    const key = this.ensureThread(message || atts[0]?.fileName || "Attachment");
    if (route.cwd) rememberFolder(route.cwd);
    this.draft = "";
    if (this.input) this.input.style.height = "";
    resetToolStream(this.toolHost);
    this.stickToBottom = true;
    this.cliLiveTools = [];
    this.cliRunBackend = route.backend;
    const userMeta = {
      cli: { backend: route.backend, ...(route.cwd ? { cwd: route.cwd } : {}), ...(route.model ? { model: route.model } : {}) },
    };
    if (this.cliServer()) {
      const pending = sendChatMessage(this.chat, message, {
        rpc: {
          method: "chat.cli.send",
          params: { backend: route.backend, ...(route.cwd ? { cwd: route.cwd } : {}), ...(route.model ? { model: route.model } : {}) },
        },
        userMeta,
        ...(atts.length ? { attachments: atts } : {}),
      });
      this.attachments = [];
      this.requestUpdate();
      const ok = await pending;
      if (!ok) this.cliRunBackend = null;
    } else {
      // Fallback: the gateway's /claude bridge (interactive Claude Code in tmux).
      const want = route.cwd || "~";
      if (readLegacyBridge(key) !== want) {
        this.showToast(`Starting Claude Code in ${folderName(route.cwd)}…`);
        const ok = await this.bridgeControl(key, `/claude on ${want}`);
        if (!ok) {
          this.cliRunBackend = null;
          this.showToast("Claude Code didn't start — try again.");
          return;
        }
        writeLegacyBridge(key, want);
      }
      const pending = sendChatMessage(this.chat, message, { userMeta });
      this.requestUpdate();
      await pending;
    }
    this.requestUpdate();
    this.scheduleSessionsRefresh(1500);
  }

  /** Ctrl/Cmd+K inside the chat → the switcher palette (outside it, the nav search keeps Ctrl+K). */
  private onSwitchKey = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
    if (isGroupChatKey(this.activeKey)) return;
    const sw = this.renderRoot.querySelector<ChatModeSwitcher>("chat-mode-switcher");
    if (!sw) return;
    e.preventDefault();
    e.stopPropagation();
    void this.loadCliBackends();
    if (sw.isOpen) sw.close();
    else sw.openPalette();
  };

  /** Lock badge + toggle shown inside the composer. */
  private renderSecureComposerBits(badgeOnly = false) {
    const key = this.activeKey;
    const secureSession = isSecureSessionKey(key);
    const active = this.secureMode.active;
    if (this.secureMode.state.supported === false) return nothing;
    return html`
      ${secureSession
        ? html`<span
            class="wc-secure-badge ${active ? "" : "wc-secure-badge--locked"}"
            data-secure-composer-badge
            title=${active ? "Secure session · local models only" : "Secure session locked — turn on Secure Mode to send"}
          >
            ${icons.lock}<span class="wc-secure-badge__text">${active ? "Secure session · local models only" : "Secure session locked — turn on Secure Mode to send"}</span>
          </span>`
        : nothing}
      ${badgeOnly ? nothing : this.renderSecureToggle()}
    `;
  }

  private onComposerMoreOutside = (e: Event) => {
    const path = e.composedPath();
    if (path.some((n) => n instanceof HTMLElement && (n.classList.contains("wc-more-pop") || n.classList.contains("wc-more-btn")))) return;
    this.setComposerMore(false);
  };

  private setComposerMore(open: boolean) {
    this.composerMoreOpen = open;
    document.removeEventListener("pointerdown", this.onComposerMoreOutside, true);
    if (open) document.addEventListener("pointerdown", this.onComposerMoreOutside, true);
  }

  /** Phones: "…" in the composer row — the less-used controls, so the row stays one line. */
  private renderComposerMore(noSecure: boolean) {
    const secure = !noSecure && this.secureMode.state.supported !== false;
    return html`<button
        class="wc-icon-btn wc-more-btn ${this.composerMoreOpen ? "wc-more-btn--open" : ""}"
        type="button"
        title="More options"
        aria-label="More options"
        aria-haspopup="menu"
        aria-expanded=${this.composerMoreOpen ? "true" : "false"}
        data-testid="wc-composer-more"
        @click=${() => this.setComposerMore(!this.composerMoreOpen)}
      >${icons.moreVertical}</button>
      ${this.composerMoreOpen
        ? html`<div class="wc-more-pop" role="menu" data-testid="wc-composer-more-menu">
            ${secure ? html`<div class="wc-more-item wc-more-item--toggle">${this.renderSecureToggle()}</div>` : nothing}
            <button
              class="wc-more-item"
              type="button"
              role="menuitem"
              @click=${() => {
                this.setComposerMore(false);
                this.renderRoot.querySelector<HTMLElement & { toggleSettings?: () => void }>("chat-mic-button")?.toggleSettings?.();
              }}
            >${icons.sliders}<span>Speech settings</span></button>
          </div>`
        : nothing}`;
  }

  private renderSecureToggle() {
    const secureSession = isSecureSessionKey(this.activeKey);
    return html`
      <ib-secure-toggle
        compact
        mode="custom"
        .label=${this.tier === "mobile" ? "Secure" : "Secure Mode"}
        class="wc-secure-toggle"
        data-secure-surface="chat"
        .on=${secureSession}
        .busy=${this.secureBusy}
        .error=${this.secureError}
        @secure-toggle=${(e: CustomEvent<{ on: boolean }>) => void this.onSecureToggle(e.detail.on)}
      ></ib-secure-toggle>
    `;
  }

  private agentLabel(id: string): string {
    if (this.embed) {
      const role = this.embed.roles.find((r) => r.id === this.currentRole());
      if (role) return role.name;
    }
    const a = this.agents.find((x) => x.id === id);
    return a?.identity?.name || a?.name || id;
  }

  private agentEmoji(id: string): string | null {
    if (this.embed) return null;
    return sanitizeIdentityEmoji(this.agents.find((x) => x.id === id)?.identity?.emoji) ?? null;
  }

  private agentModel(id: string): string | null {
    return this.agents.find((x) => x.id === id)?.model ?? this.globalModel;
  }

  private isOverridden(row: GatewaySessionRow): boolean {
    // Older gateways don't send modelOverridden; infer it from the model.
    return row.modelOverridden ?? Boolean(row.model && row.model !== this.agentModel(agentIdFromKey(row.key) ?? ""));
  }

  private async onModelSelect(model: string | null) {
    const key = this.activeKey;
    if (!key) {
      this.draftModel = model;
      return;
    }
    const prev = this.sessions;
    const fallback = this.agentModel(this.currentAgentId());
    this.sessions = this.sessions.map((s) =>
      s.key === key ? { ...s, model: model ?? fallback ?? s.model, modelOverridden: Boolean(model) } : s,
    );
    const ok = await this.patchSession(key, { model });
    if (!ok) this.sessions = prev;
    else announceSessionModel({ sessionKey: key, model, source: this });
    this.scheduleSessionsRefresh(300);
  }

  private async onThinkingSelect(level: string | null) {
    const key = this.activeKey;
    if (!key) {
      this.draftThinking = level;
      return;
    }
    const prev = this.sessions;
    this.sessions = this.sessions.map((s) => (s.key === key ? { ...s, thinkingLevel: level ?? undefined } : s));
    const ok = await this.patchSession(key, { thinkingLevel: level });
    if (!ok) this.sessions = prev;
  }

  private pickAgent(id: string) {
    this.agentMenuOpen = false;
    this.agentFilter = "";
    if (id === this.currentAgentId()) return;
    this.draftAgentId = id;
    this.draftModel = null;
    // The agent is baked into the session key, so switching agents opens a
    // fresh chat with the new one (unless we're already on an empty draft).
    if (this.activeKey) this.openSession(null);
  }

  private async send(text?: string, mode?: ChatDeliveryMode) {
    // `/cli codex [folder]` / `/agent [id]`: switch the composer target, send nothing.
    const routeCmd = text === undefined && this.attachments.length === 0 ? parseRouteCommand(this.draft) : null;
    if (routeCmd) {
      this.draft = "";
      if (this.input) this.input.style.height = "";
      await this.runRouteCommand(routeCmd);
      return;
    }
    const message = (text ?? this.draft).trim();
    const atts = text === undefined ? this.attachments : [];
    if (this.simple && message) this.discovery = discoverFeature(message, "simple", pinnedModuleIds()) ?? this.discovery;
    if (atts.some((a) => ["reading", "uploading"].includes(a.extractionStatus ?? ""))) {
      this.showToast("Wait for attachments to finish uploading.");
      return;
    }
    if (atts.some((a) => a.extractionStatus === "failed")) {
      this.showToast("Retry or remove failed attachments before sending.");
      return;
    }
    if ((!message && atts.length === 0) || !this.client || !this.connected) return;
    if (this.chat.chatRunId || this.queueBusy) {
      // Mid-turn: a stop word still stops; anything else waits its turn in the
      // gateway queue (Alt+Enter = steer into the running turn).
      if (text === undefined && atts.length === 0 && isChatStopCommand(message)) {
        this.draft = "";
        if (this.input) this.input.style.height = "";
        await this.stop();
        return;
      }
      if (gatewayHasQueue(this.chat)) {
        const route = this.effectiveRoute();
        if (text === undefined) {
          this.draft = "";
          this.attachments = [];
          if (this.input) this.input.style.height = "";
        }
        const rpc =
          route.mode === "cli" && this.cliServer()
            ? {
                method: "chat.cli.send",
                params: {
                  backend: route.backend,
                  ...(route.cwd ? { cwd: route.cwd } : {}),
                  ...(route.model ? { model: route.model } : {}),
                },
              }
            : undefined;
        await this.queueMessage(message, atts, mode ?? "queue", rpc);
        return;
      }
      if (this.chat.chatRunId) {
        this.showToast("Still answering — this gateway can't queue messages yet.");
        return;
      }
    }
    if (message && !(await this.gateFirstSend(message))) return;
    const route = this.effectiveRoute();
    if (route.mode === "cli") {
      if (!message && atts.length === 0) return;
      this.lastSentText = message;
      this.subError = null;
      await this.sendCli(message, route);
      return;
    }
    this.cliRunBackend = null;
    this.lastSentText = message;
    this.subError = null;
    if (this.firstChat && !this.firstChat.sentAt && !this.firstChatIsDemo) {
      markFirstChatSent();
      this.firstChat = { ...this.firstChat, sentAt: Date.now() };
    }

    const freshThread = !this.activeKey;
    if (!this.activeKey) {
      const agentId = this.currentAgentId();
      const key = this.mintKey();
      this.announceKey(key);
      this.activeKey = key;
      this.chat.sessionKey = key;
      this.chat.chatLoadedSessionKey = key;
      const model = this.draftModel ?? this.agentModel(agentId);
      this.sessions = [
        {
          key,
          kind: "direct",
          derivedTitle: message.slice(0, 80) || "Image",
          updatedAt: Date.now(),
          model: model ?? undefined,
          modelOverridden: Boolean(this.draftModel),
          thinkingLevel: this.draftThinking ?? undefined,
        },
        ...this.sessions,
      ];
      // Pin the picked model/thinking on the new session before the first run.
      const patch: Record<string, unknown> = {};
      if (this.draftModel) patch.model = this.draftModel;
      if (this.draftThinking) patch.thinkingLevel = this.draftThinking;
      this.draftModel = null;
      this.draftThinking = null;
      if (Object.keys(patch).length) await this.patchSession(key, patch);
    } else {
      this.sessions = this.sessions.map((s) =>
        s.key === this.activeKey ? { ...s, updatedAt: Date.now() } : s,
      );
    }

    if (text === undefined) {
      this.draft = "";
      this.attachments = [];
      if (this.input) this.input.style.height = "";
    }
    resetToolStream(this.toolHost);
    this.stickToBottom = true;
    // Embedded workspace chat: the thread's first message carries the workspace facts.
    const embedRole = this.embed ? this.currentRole() : null;
    const wireMessage =
      this.embed && embedRole && (freshThread || this.embed.contextEveryTurn) && message
        ? wrapWorkspaceContext(this.embed.context(embedRole), message)
        : undefined;
    const pending = sendChatMessage(this.chat, message, {
      ...(atts.length ? { attachments: atts } : {}),
      ...(wireMessage ? { wireMessage } : {}),
    });
    this.requestUpdate();
    const ok = await pending;
    if (ok && wireMessage && freshThread && this.activeKey && message) {
      // The gateway would title the thread from the envelope: name it from what was typed.
      const key = this.activeKey;
      void this.labelThread(key, workspaceThreadTitle(message));
    }
    if (!ok && this.chat.lastError) {
      // chat.send itself failed (no brain, key rejected before a run started).
      const brain = this.brainIssueFor({ errorMessage: this.chat.lastError });
      if (brain) {
        this.subError = this.subErrorFromIssue(brain, message);
        this.chat.lastError = null;
      }
    }
    this.requestUpdate();
    this.scheduleSessionsRefresh(1500);
  }

  private async stop() {
    if (this.cliRunBackend && this.cliServer() && this.client) {
      // The gateway kills the CLI and answers with a "Stopped." final.
      await this.client.request("chat.cli.abort", { sessionKey: this.chat.sessionKey }).catch(() => undefined);
      return;
    }
    if (this.cliRunBackend === "claude-code" && this.activeKey && readLegacyBridge(this.activeKey)) {
      // Fallback path: /stop presses Esc in the bridged Claude Code.
      void this.bridgeControl(this.activeKey, "/stop", 10_000);
    }
    await abortChatRun(this.chat);
    this.requestUpdate();
  }

  private onInputKey(e: KeyboardEvent) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      // Mid-turn: Enter queues, Alt+Enter steers into the running turn.
      void this.send(undefined, e.altKey ? "steer" : undefined);
    }
  }

  private onInput(e: Event) {
    const el = e.target as HTMLTextAreaElement;
    this.draft = el.value;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }

  private updateAttachment(id: string, patch: Partial<ChatAttachment>) {
    this.attachments = this.attachments.map((attachment) =>
      attachment.id === id ? { ...attachment, ...patch } : attachment,
    );
  }

  private async prepareFile(file: File, id = generateUUID()) {
    if (!this.client) return;
    if (!this.attachments.some((attachment) => attachment.id === id)) {
      this.attachments = [
        ...this.attachments,
        {
          id,
          dataUrl: "",
          mimeType: normalizedFileMime(file),
          fileName: file.name,
          size: file.size,
          sourceFile: file,
          extractionStatus: "reading",
          uploadProgress: 0,
        },
      ];
    } else {
      this.updateAttachment(id, {
        extractionStatus: "reading",
        uploadProgress: 0,
        error: undefined,
      });
    }
    const onProgress = (progress: AttachmentPreparationProgress) => {
      this.updateAttachment(id, {
        extractionStatus: progress.phase === "error" ? "failed" : progress.phase,
        uploadProgress: progress.total
          ? Math.round((progress.loaded / progress.total) * 100)
          : undefined,
        error: progress.message,
      });
    };
    try {
      const ready = await prepareChatAttachment({
        file,
        client: this.client,
        sessionKey: this.chat.sessionKey || this.activeKey || "",
        onProgress,
      });
      this.attachments = this.attachments.map((attachment) =>
        attachment.id === id ? { ...ready, id } : attachment,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.updateAttachment(id, { extractionStatus: "failed", error: message });
      this.showToast(message);
    }
  }

  private addFiles(files: FileList | File[] | null) {
    if (!files) return;
    for (const file of Array.from(files)) {
      if (!isSupportedChatFile(file)) {
        this.showToast(
          `Unsupported file: ${file.name}. Use PDF, DOCX, XLSX, PPTX, TXT/MD, CSV, image, or video.`,
        );
        continue;
      }
      void this.prepareFile(file);
    }
  }

  private onPaste(e: ClipboardEvent) {
    const files = Array.from(e.clipboardData?.files ?? []).filter(isSupportedChatFile);
    if (files.length) {
      e.preventDefault();
      this.addFiles(files);
    }
  }

  private async copy(text: string, id: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    this.copiedId = id;
    window.setTimeout(() => {
      if (this.copiedId === id) this.copiedId = null;
    }, 1400);
  }

  private onThreadClick(e: MouseEvent) {
    if (handleRichLinkClick(e)) return;
    handleSnippetCopy(e);
  }

  private onScroll() {
    const el = this.scroller;
    if (!el) return;
    const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    // Following / unfollowing is the StickToBottom controller's call (it tells
    // the reader's own scrolls from content growth and never yanks a finger).
    if (this.sliding) return;
    if (el.scrollTop < 600) {
      // Older turns already in memory slide into the DOM window first; only
      // at the oldest loaded turn does scroll-back fetch a page.
      if (this.renderedWindow.start > 0) void this.slideWindow("older");
      else if (chatHistoryHasMore(this.chat) && !chatHistoryLoadingOlder(this.chat)) void this.loadOlder();
    } else if (fromBottom < 600 && this.turnWin.lastId !== null) {
      void this.slideWindow("newer");
    }
  }

  /** Long chats: only TURN_WINDOW turns are in the DOM; this slides them, keeping the view still. */
  private async slideWindow(dir: "older" | "newer") {
    const el = this.scroller;
    if (!el || this.sliding) return;
    const next =
      dir === "older"
        ? slideOlder(this.renderedWindow.ids, this.turnWin)
        : slideNewer(this.renderedWindow.ids, this.turnWin);
    if (!next) return;
    this.sliding = true;
    try {
      const anchors = this.captureAnchors();
      this.turnWin = next;
      this.requestUpdate();
      await this.updateComplete;
      this.restoreAnchors(anchors);
    } finally {
      this.sliding = false;
    }
    // Keep going while still at an edge (fast flicks).
    this.onScroll();
  }

  /** A few turns at the top of the viewport, measured before a re-render. */
  private captureAnchors(): Array<{ node: HTMLElement; top: number }> {
    const el = this.scroller;
    if (!el) return [];
    const viewTop = el.getBoundingClientRect().top;
    const nodes = [...el.querySelectorAll<HTMLElement>(".wc-col > .wc-user, .wc-col > .wc-asst, .wc-col > .wc-divider")];
    const first = Math.max(0, nodes.findIndex((n) => n.getBoundingClientRect().bottom > viewTop));
    return nodes.slice(first, first + 4).map((node) => ({ node, top: node.getBoundingClientRect().top }));
  }

  /** Shift scrollTop so the first surviving anchor is exactly where it was. */
  private restoreAnchors(anchors: Array<{ node: HTMLElement; top: number }>) {
    const el = this.scroller;
    const a = anchors.find((x) => x.node.isConnected);
    if (el && a) el.scrollTop += a.node.getBoundingClientRect().top - a.top;
  }

  /** Prepend the next older page, keeping what is on screen where it is. */
  private async loadOlder() {
    const el = this.scroller;
    if (!el || chatHistoryLoadingOlder(this.chat)) return;
    const key = this.chat.sessionKey;
    const t0 = performance.now();
    // Measured BEFORE the older page can render (Lit re-renders as soon as the
    // state changes); the top turn can be re-keyed when older assistant
    // messages merge into it, so a few are kept and the first survivor wins.
    const anchors = this.captureAnchors();
    this.stickToBottom = false;
    // Pin the window to what is on screen so the older page lands above it.
    if (this.turnWin.lastId === null && this.renderedWindow.ids.length) {
      const { start, end, ids } = this.renderedWindow;
      this.turnWin = { firstId: ids[start] ?? null, lastId: end >= ids.length ? null : (ids[end - 1] ?? null) };
    }
    const added = await loadOlderChatHistory(this.chat);
    if (key !== this.chat.sessionKey) return;
    this.requestUpdate();
    await this.updateComplete;
    this.restoreAnchors(anchors);
    if (!added) return;
    (window as unknown as { __ibChatPerf?: unknown[] }).__ibChatPerf?.push({ kind: "older", added, ms: performance.now() - t0 });
    // Still near the top? slide the new turns in / fetch more.
    this.onScroll();
  }

  /** Desktop: is the chats sidebar collapsed to the icon rail? */
  private isRail(): boolean {
    if (this.tier === "wide") return this.prefWide ?? false;
    if (this.tier === "mid") return this.prefMid ?? true;
    return false;
  }

  private setRail(rail: boolean) {
    const mid = this.tier === "mid";
    if (mid) this.prefMid = rail;
    else this.prefWide = rail;
    try {
      localStorage.setItem(mid ? COLLAPSE_KEY_MID : COLLAPSE_KEY, rail ? "1" : "0");
    } catch {
      /* ignore */
    }
  }

  private toggleSidebar() {
    if (this.tier === "mobile") {
      this.drawerOpen = !this.drawerOpen;
      return;
    }
    this.setRail(!this.isRail());
  }

  /** Rail search button: expand the sidebar and jump into the search box. */
  private openSearch() {
    if (this.tier === "mobile") this.drawerOpen = true;
    else this.setRail(false);
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>(".wc-search input")?.focus());
  }

  private onListScroll(e: Event) {
    const scrolled = (e.target as HTMLElement).scrollTop > 2;
    if (scrolled !== this.listScrolled) this.listScrolled = scrolled;
  }

  // Swipe-left to dismiss the mobile drawer.
  private onTouchStart(e: TouchEvent) {
    if (this.tier !== "mobile") return;
    this.touchX = e.touches[0]?.clientX ?? null;
    this.touchDx = 0;
  }

  private onTouchMove(e: TouchEvent) {
    if (this.touchX == null) return;
    this.touchDx = Math.min(0, (e.touches[0]?.clientX ?? this.touchX) - this.touchX);
    const side = this.renderRoot.querySelector<HTMLElement>(".wc-side");
    if (side) {
      side.style.transition = "none";
      side.style.transform = `translateX(${this.touchDx}px)`;
    }
  }

  private onTouchEnd() {
    if (this.touchX == null) return;
    const side = this.renderRoot.querySelector<HTMLElement>(".wc-side");
    if (side) {
      side.style.transition = "";
      side.style.transform = "";
    }
    if (this.touchDx < -60) this.drawerOpen = false;
    this.touchX = null;
    this.touchDx = 0;
  }

  // ── transcript model ────────────────────────────────────────────────

  private buildTurns(): Turn[] {
    const turns: Turn[] = [];
    const results = new Map<string, string>();
    const cut = new Map<string, number>();
    const failed = new Set<string>();
    const msgs = (this.chat.chatMessages ?? []) as Record<string, unknown>[];
    for (const m of msgs) {
      if (isToolResultMsg(m) && typeof m.toolCallId === "string") {
        results.set(m.toolCallId, toolResultText(m));
        const t = truncatedInfo(m);
        if (t) cut.set(m.toolCallId, t.index);
        if (m.isError === true || m.is_error === true) failed.add(m.toolCallId);
      }
    }
    const consumed = new Set<string>();
    // Agent | CLI routing: every turn knows who it went to; a change of target
    // gets a "Switched to …" divider. `legacyRoute` follows the gateway's
    // /claude bridge notices (the CLI fallback on older gateways).
    let prevRoute: RouteId = "agent";
    let legacyRoute: RouteId | null = null;
    const enterRoute = (r: RouteId, id: string) => {
      if (r === prevRoute) return;
      turns.push({ role: "divider", id: `div-${id}`, to: r });
      prevRoute = r;
    };
    const assistantTurn = (id: string, route: RouteId = prevRoute): Extract<Turn, { role: "assistant" }> => {
      const last = turns[turns.length - 1];
      if (last?.role === "assistant" && (last.route ?? "agent") === route) return last;
      enterRoute(route, id);
      const t: Turn = { role: "assistant", id, blocks: [], route };
      turns.push(t);
      return t;
    };

    msgs.forEach((m, i) => {
      const role = String(m.role ?? "").toLowerCase();
      // Stable across prepended pages: the absolute transcript index, not the array index.
      const id = String(
        m.id ?? m.clientMsgId ?? m.runId ?? (typeof m.__hi === "number" ? `h${m.__hi}` : `${i}-${m.timestamp ?? ""}`),
      );
      if (role === "assistant") {
        const notice = claudeBridgeNotice(extractText(m) ?? "");
        if (notice) {
          legacyRoute = notice === "on" ? "claude-code" : null;
          return;
        }
      }
      const msgRoute: RouteId = messageRoute(m) !== "agent" ? messageRoute(m) : (legacyRoute ?? "agent");
      if (role === "user") {
        // Sub-agent completion announce: model-facing prompt, never a bubble —
        // it lands in the completion queue (badge + panel) instead.
        if (isSubagentAnnounceMessage(m)) {
          noteChatMessageForQueue(m, parseSubagentAnnounces);
          return;
        }
        const text = cleanUserText(extractText(m) ?? "");
        const images = contentArray(m)
          .filter((c) => c.type === "image")
          .map((c) => {
            const src = c.source as Record<string, unknown> | undefined;
            const data = typeof src?.data === "string" ? src.data : typeof c.data === "string" ? c.data : "";
            if (!data) return "";
            if (data.startsWith("data:")) return data;
            const mime = (src?.media_type as string) || (c.mimeType as string) || "image/png";
            return `data:${mime};base64,${data}`;
          })
          .filter(Boolean);
        if (!text.trim() && images.length === 0) return;
        enterRoute(msgRoute, id);
        turns.push({ role: "user", id, text, images, route: msgRoute, ...(isVoiceMessage(m) ? { voice: true } : {}) });
        return;
      }
      if (isToolResultMsg(m)) {
        const callId = typeof m.toolCallId === "string" ? m.toolCallId : "";
        if (callId && consumed.has(callId)) return;
        const name = (m.toolName as string) || (m.tool_name as string) || "tool";
        assistantTurn(id).blocks.push({
          kind: "tool",
          tool: { id: callId || id, name, result: toolResultText(m), truncatedIndex: truncatedInfo(m)?.index, isError: m.isError === true || m.is_error === true },
        });
        return;
      }
      if (role !== "assistant") return;
      const turn = assistantTurn(id, msgRoute);
      if (isVoiceMessage(m)) turn.voice = true;
      if (Array.isArray(m.voiceTools)) turn.voiceTools = (m.voiceTools as unknown[]).filter((x): x is string => typeof x === "string");
      const cliMeta = m.cli as { cwd?: unknown; model?: unknown } | undefined;
      if (typeof cliMeta?.cwd === "string") turn.cwd = cliMeta.cwd;
      // Who answered: the CLI turn's resolved model (chat.cli.send stamps it).
      if (typeof cliMeta?.model === "string" && cliMeta.model) turn.model = cliMeta.model;
      const cliTools = cliToolsToBlocks(m.cliTools);
      if (cliTools.length) turn.blocks.push({ kind: "cli-tools", tools: cliTools });
      const isTimeoutNotice = m.provider === "infinibot" && m.model === TURN_TIMEOUT_MODEL;
      if (isTimeoutNotice) turn.timeoutNotice = true;
      // "infinibot/*" rows are gateway-synthesized (delivery mirrors), not a model.
      if (typeof m.model === "string" && m.model && m.provider !== "infinibot") {
        turn.model = typeof m.provider === "string" && m.provider ? `${m.provider}/${m.model}` : m.model;
      }
      const items = contentArray(m);
      if (items.length === 0) {
        const text = extractText(m);
        if (text?.trim()) turn.blocks.push({ kind: "text", text, notice: isTimeoutNotice });
        return;
      }
      let textBuf: string[] = [];
      const flush = () => {
        const joined = extractText({ role: "assistant", content: textBuf.join("\n") }) ?? "";
        if (joined.trim()) turn.blocks.push({ kind: "text", text: joined, notice: isTimeoutNotice });
        textBuf = [];
      };
      for (const item of items) {
        if (item.type === "text" && typeof item.text === "string") {
          textBuf.push(item.text);
        } else if (isToolCallItem(item)) {
          flush();
          const callId = String(item.id ?? item.toolCallId ?? "");
          if (callId) consumed.add(callId);
          turn.blocks.push({
            kind: "tool",
            tool: {
              id: callId || `${id}-${turn.blocks.length}`,
              name: String(item.name ?? "tool"),
              args: item.arguments ?? item.args ?? item.input,
              result: callId ? results.get(callId) : undefined,
              truncatedIndex: callId ? cut.get(callId) : undefined,
              isError: failed.has(callId),
            },
          });
        }
      }
      flush();
      if (turn.blocks.length === 0 && typeof m.errorMessage === "string") {
        turn.blocks.push({ kind: "text", text: formatAssistantTurnError(m) ?? "⚠️ Request failed." });
      }
    });

    // A voice call bound to this chat is answering (its run isn't ours): stream it too.
    if (!this.chat.chatRunId && this.voiceRunId && this.chat.chatStream?.trim()) {
      const turn = assistantTurn(`voice-${this.voiceRunId}`, "agent");
      turn.streaming = true;
      turn.voice = true;
      turn.blocks.push({ kind: "text", text: this.chat.chatStream });
    }
    // Live run: streamed tool calls + streaming text.
    if (this.chat.chatRunId) {
      const turn = assistantTurn(`live-${this.chat.chatRunId}`, this.cliRunBackend ?? "agent");
      turn.streaming = true;
      if (this.cliLiveTools.length) turn.blocks.push({ kind: "cli-tools", tools: this.cliLiveTools });
      for (const tm of unpersistedToolMessages(this.chat.chatMessages, this.toolHost.chatToolMessages)) {
        const items = contentArray(tm);
        const call = items.find((c) => isToolCallItem(c));
        const res = items.find((c) => String(c.type).toLowerCase() === "toolresult");
        turn.blocks.push({
          kind: "tool",
          tool: {
            id: String(tm.toolCallId ?? generateUUID()),
            name: String(call?.name ?? "tool"),
            args: call?.arguments,
            result: typeof res?.text === "string" ? res.text : undefined,
            pending: !res,
            startedAt: typeof tm.startedAt === "number" ? tm.startedAt : undefined,
            endedAt: typeof tm.endedAt === "number" ? tm.endedAt : undefined,
            isError: tm.isError === true,
          },
        });
      }
      const stream = this.chat.chatStream;
      if (stream && stream.trim() && !streamAlreadyPersisted(this.chat.chatMessages, stream))
        turn.blocks.push({ kind: "text", text: stream });
    }
    // Switched target but nothing sent yet: show the divider now.
    if (turns.length && !this.chat.chatRunId) enterRoute(routeId(this.effectiveRoute()), "pending");
    // Drop assistant turns that ended up with nothing renderable.
    return turns.filter((t) => t.role !== "assistant" || t.blocks.length > 0 || t.streaming);
  }

  // ── render ──────────────────────────────────────────────────────────

  render() {
    const mobile = this.tier === "mobile";
    const rail = this.isRail();
    const simple = this.simple;
    const calm = !this.fullOptions;
    // Simple: no own sidebar; on phones the menu button opens the app's simple drawer.
    const drawerClosed = simple ? mobile : mobile && !this.drawerOpen;
    const cls = [
      "wc",
      simple ? "wc--simple" : "",
      `wc--${this.tier}`,
      rail ? "wc--rail" : "",
      drawerClosed ? "wc--collapsed" : "",
      this.navCollapsed ? "wc--nav-collapsed" : "wc--nav-expanded",
      `wc--w-${calm ? "centered" : this.viewPrefs.width}`,
      this.embed ? "wc--embed" : "",
    ].join(" ");
    // Simple: the calm centered column (ChatGPT-like) unless the Options toggle is open,
    // where the view controls (width, text size) apply exactly as in Advanced.
    const viewVars = Object.entries(chatViewStyleVars(calm ? { ...this.viewPrefs, width: "centered" } : this.viewPrefs))
      .map(([k, v]) => `${k}:${v}`)
      .join(";");
    return html`
      <div class=${cls} style=${viewVars}>
        ${mobile && !simple
          ? html`<div
              class="wc-backdrop ${this.drawerOpen ? "wc-backdrop--on" : ""}"
              @click=${() => (this.drawerOpen = false)}
            ></div>`
          : nothing}
        ${simple ? nothing : rail ? this.renderRail() : this.renderSidebar(drawerClosed)}
        <section class="wc-main">
          ${isGroupChatKey(this.activeKey)
            ? html`<ib-group-chat
                class="wc-group"
                .client=${this.client}
                .connected=${this.connected}
                .sessionKey=${this.activeKey ?? ""}
                .agents=${this.agents}
                .defaultAgentId=${this.defaultAgentId}
                .showMenuButton=${drawerClosed}
                .viewControls=${mobile ? "compact" : "full"}
                @toggle-sidebar=${() => this.toggleSidebar()}
                @group-renamed=${(e: CustomEvent<{ key: string; title: string }>) => this.onGroupRenamed(e)}
                @group-activity=${() => this.scheduleSessionsRefresh(1500)}
                @secure-group-new=${() => this.openGroupDialog(true)}
              ></ib-group-chat>`
            : html`${this.renderTopbar(drawerClosed)} ${this.renderThread()}`}
        </section>
        ${this.groupDialogOpen
          ? html`<ib-group-chat-dialog
              .agents=${this.agents}
              .defaultAgentId=${this.defaultAgentId}
              .client=${this.client}
              .initial=${{ binding: this.groupDialogDefaults, secure: this.groupDialogSecure }}
              .connected=${this.connected}
              .busy=${this.groupDialogBusy}
              .error=${this.groupDialogError}
              @cancel=${() => (this.groupDialogOpen = false)}
              @submit=${(e: CustomEvent<GroupDialogValue>) => void this.createGroup(e.detail)}
            ></ib-group-chat-dialog>`
          : nothing}
        ${this.toast ? html`<div class="wc-toast" role="status">${this.toast}</div>` : nothing}
      </div>
    `;
  }

  private renderRail() {
    return html`
      <aside class="wc-side wc-side--rail" aria-label="Chats">
        <button class="wc-rail-btn" title="Expand chats" aria-label="Expand chats" @click=${() => this.toggleSidebar()}>
          ${sidebarIcon}
        </button>
        <button class="wc-rail-btn wc-rail-btn--new" title="New chat" aria-label="New chat" @click=${() => this.newChat()}>
          ${icons.plus}
        </button>
        ${this.groupsSupported()
          ? html`<button class="wc-rail-btn" title="New group chat" aria-label="New group chat" @click=${() => this.openGroupDialog()}>
              ${icons.users}
            </button>`
          : nothing}
        <button class="wc-rail-btn" title="Search chats" aria-label="Search chats" @click=${() => this.openSearch()}>
          ${icons.search}
        </button>
      </aside>
    `;
  }

  private renderSidebar(hidden: boolean) {
    const q = this.search.trim().toLowerCase();
    // Agent-contact chats show in the Agents group above, never twice in the list.
    const listed = withoutContactSessions(this.sessions);
    const rows = q
      ? listed.filter((s) => sessionTitle(s).toLowerCase().includes(q) || s.key.toLowerCase().includes(q))
      : listed;
    const pinned = rows.filter((r) => r.pinned);
    const groups = new Map<string, GatewaySessionRow[]>();
    const now = new Date();
    this.multiAgent = new Set(this.sessions.map((s) => agentIdFromKey(s.key))).size > 1;
    for (const r of rows) {
      if (r.pinned) continue;
      const b = dayBucket(r.updatedAt, now);
      if (!groups.has(b)) groups.set(b, []);
      groups.get(b)!.push(r);
    }
    const mobile = this.tier === "mobile";
    return html`
      <aside
        class="wc-side"
        data-learn-id="chat-sessions"
        aria-label="Chats"
        aria-hidden=${hidden ? "true" : "false"}
        ?inert=${hidden}
        @touchstart=${(e: TouchEvent) => this.onTouchStart(e)}
        @touchmove=${(e: TouchEvent) => this.onTouchMove(e)}
        @touchend=${() => this.onTouchEnd()}
        @touchcancel=${() => this.onTouchEnd()}
      >
        <div class="wc-side-inner">
          <div class="wc-side-top ${this.listScrolled ? "wc-side-top--scrolled" : ""}">
            <div class="wc-side-head">
              <span class="wc-brand">Chats</span>
              ${this.sessionsLoaded && listed.length
                ? html`<span class="wc-brand-count">${listed.length}</span>`
                : nothing}
              <span class="wc-side-head-spacer"></span>
              <button
                class="wc-icon-btn"
                title=${mobile ? "Close" : "Collapse chats"}
                aria-label=${mobile ? "Close chats" : "Collapse chats"}
                @click=${() => this.toggleSidebar()}
              >
                ${mobile ? icons.x : sidebarIcon}
              </button>
            </div>
            <div class="wc-new-row">
              <button class="wc-new" data-learn-id="chat-new" @click=${() => this.newChat()}>
                <span class="wc-new-ico">${icons.plus}</span>
                <span>New chat</span>
              </button>
              ${this.groupsSupported()
                ? html`<button
                    class="wc-new wc-new--group"
                    data-learn-id="chat-new-group"
                    title="New group chat with several agents"
                    @click=${() => this.openGroupDialog()}
                  >
                    <span class="wc-new-ico">${icons.users}</span>
                    <span>Group</span>
                  </button>`
                : nothing}
            </div>
            <label class="wc-search">
              <span class="wc-search-ico">${icons.search}</span>
              <input
                type="search"
                data-learn-id="chat-search"
                placeholder="Search chats"
                aria-label="Search chats"
                .value=${this.search}
                @input=${(e: Event) => (this.search = (e.target as HTMLInputElement).value)}
                @keydown=${(e: KeyboardEvent) => {
                  if (e.key === "Escape" && this.search) {
                    e.stopPropagation();
                    this.search = "";
                  }
                }}
              />
            </label>
          </div>
          <nav class="wc-list" @scroll=${(e: Event) => this.onListScroll(e)}>
            ${this.embed
              ? nothing
              : html`<ib-agent-contacts
                  variant="advanced"
                  .client=${this.connected ? this.client : null}
                  .search=${q}
                  @agent-contact-open=${() => {
                    if (this.tier === "mobile") this.drawerOpen = false;
                  }}
                ></ib-agent-contacts>`}
            ${pinned.length ? this.renderGroup("Pinned", pinned, true) : nothing}
            ${BUCKET_ORDER.filter((b) => groups.has(b)).map((b) => this.renderGroup(b, groups.get(b)!))}
            ${this.sessionsLoaded && rows.length === 0 ? this.renderListEmpty(q) : nothing}
            ${!this.sessionsLoaded
              ? html`<div class="wc-list-skel" aria-label="Loading chats">
                  ${[0, 1, 2, 3, 4].map(() => html`<div class="wc-list-skel-row"><i></i><i></i></div>`)}
                </div>`
              : nothing}
          </nav>
        </div>
      </aside>
    `;
  }

  private renderListEmpty(q: string) {
    if (q) {
      return html`<div class="wc-list-empty">
        <span class="wc-list-empty-ico">${icons.search}</span>
        <div class="wc-list-empty-title">No matches</div>
        <div class="wc-list-empty-sub">Nothing found for “${this.search.trim()}”.</div>
        <button class="wc-list-empty-btn" @click=${() => (this.search = "")}>Clear search</button>
      </div>`;
    }
    return html`<div class="wc-list-empty">
      <span class="wc-list-empty-ico">${icons.messageSquare}</span>
      <div class="wc-list-empty-title">No chats yet</div>
      <div class="wc-list-empty-sub">Your conversations will show up here.</div>
      <button class="wc-list-empty-btn" @click=${() => this.newChat()}>Start a chat</button>
    </div>`;
  }

  private renderGroup(label: string, rows: GatewaySessionRow[], isPinned = false) {
    return html`
      <section class="wc-group ${isPinned ? "wc-group--pinned" : ""}">
        <div class="wc-group-label">
          ${isPinned ? html`<span class="wc-group-ico">${pinIcon}</span>` : nothing}
          <span>${label}</span>
          <span class="wc-group-count">${rows.length}</span>
        </div>
        ${repeat(rows, (r) => r.key, (r) => this.renderSessionItem(r))}
      </section>
    `;
  }

  private renderSessionItem(r: GatewaySessionRow) {
    const active = r.key === this.activeKey;
    if (this.renamingKey === r.key) {
      return html`<div class="wc-item wc-item--active wc-item--renaming">
        <input
          class="wc-rename"
          .value=${this.renameValue}
          @input=${(e: Event) => (this.renameValue = (e.target as HTMLInputElement).value)}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === "Enter") void this.commitRename();
            if (e.key === "Escape") this.renamingKey = null;
          }}
          @blur=${() => void this.commitRename()}
        />
      </div>`;
    }
    const agentId = agentIdFromKey(r.key);
    const when = relTimeAgo(r.updatedAt);
    const group = isGroupChatKey(r.key);
    const status = navStatusFor(r.key, {
      running: active && Boolean(this.chat.chatRunId),
      nameOf: (id) => this.agentLabel(id),
    });
    const working = status.kind === "typing" || status.kind === "working";
    const aria = navStatusAria(status);
    return html`
      <div
        class="wc-item ${active ? "wc-item--active" : ""} ${working ? "wc-item--working" : ""} ${status.unread ? "wc-item--unread" : ""}"
        role="button"
        tabindex="0"
        aria-current=${active ? "page" : "false"}
        aria-label=${`${sessionTitle(r)}${aria ? `, ${aria}` : ""}`}
        data-session-key=${r.key}
        data-nav-status=${status.kind}
        title=${`${sessionTitle(r)}${when ? ` · ${when}` : ""} — double-click to rename`}
        @click=${() => this.openSession(r.key)}
        @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this.openSession(r.key)}
        @pointerenter=${() => !active && !group && void prefetchChatHistory(this.client, r.key)}
        @focus=${() => !active && !group && void prefetchChatHistory(this.client, r.key)}
      >
        ${renderNavAvatar(this.rowAvatar(r.key, agentId, group), status, { size: 30 })}
        <div class="wc-item-main">
          <span class="wc-item-title" @dblclick=${(e: Event) => {
            e.stopPropagation();
            this.startRename(r);
          }}>${isSecureSessionKey(r.key) ? html`<span class="wc-item-secure" title="Secure Mode session">${icons.lock}</span>` : nothing}${sessionTitle(r)}</span>
          <span class="wc-item-meta">
            ${status.kind === "idle"
              ? html`${group
                  ? html`<span class="wc-item-agent">Group chat</span>`
                  : agentId && this.multiAgent
                    ? html`<span class="wc-item-agent">${this.agentLabel(agentId)}</span>`
                    : nothing}${when ? html`<span class="wc-item-time">${when}</span>` : nothing}`
              : html`<span
                  class="wc-item-status"
                  data-testid=${working ? "session-working" : "session-status"}
                  title=${status.label}
                >${renderNavStatusLine(status, (id, name) => this.miniAvatar(id, name))}</span>`}
          </span>
        </div>
        <span class="wc-item-actions" @click=${(e: Event) => e.stopPropagation()}>
          <button class="wc-mini" title="Rename" aria-label="Rename" @click=${() => this.startRename(r)}>${icons.edit}</button>
          <button
            class="wc-mini ${r.pinned ? "wc-mini--on" : ""}"
            title=${r.pinned ? "Unpin" : "Pin"}
            aria-label=${r.pinned ? "Unpin" : "Pin"}
            @click=${() => void this.togglePin(r)}
          >
            ${pinIcon}
          </button>
          <button class="wc-mini wc-mini--danger" title="Delete" aria-label="Delete" @click=${() => void this.deleteSession(r)}>
            ${icons.trash}
          </button>
        </span>
      </div>
    `;
  }

  /** Row avatar: the agent's, or a group's photo / member collage. */
  private rowAvatar(key: string, agentId: string | null, group: boolean) {
    if (this.embed) {
      const role = workspaceRoleFromKey(key, this.embed.scope, this.embed.roles) ?? "";
      return html`<span class="wc-av wc-av--role" aria-hidden="true">${this.embed.roleIcon?.(role) ?? icons.bot}</span>`;
    }
    if (group) {
      const photo = groupPhotoUrl(key);
      if (photo) return html`<img class="wc-av" src=${photo} alt="" draggable="false" />`;
      const members = groupMembersOf(key) ?? [];
      if (members.length >= 2) {
        return html`<span class="wc-av wc-av--collage" aria-hidden="true">${members
          .slice(0, members.length >= 4 ? 4 : 2)
          .map((id) => this.miniAvatar(id, this.agentLabel(id)))}</span>`;
      }
      return html`<span class="wc-av wc-av--group" aria-hidden="true">${icons.users}</span>`;
    }
    return renderMemberAvatar({
      id: agentId ?? this.defaultAgentId,
      name: this.agentLabel(agentId ?? this.defaultAgentId),
      cls: "wc-av",
      agents: this.agents,
      defaultAgentId: this.defaultAgentId,
      logoSize: 16,
    });
  }

  private miniAvatar(id: string, name: string) {
    return renderMemberAvatar({ id, name, cls: "wc-av-mini", agents: this.agents, defaultAgentId: this.defaultAgentId, logoSize: 10 });
  }

  private renderTopbar(drawerClosed: boolean) {
    const agentId = this.currentAgentId();
    const active = this.sessions.find((s) => s.key === this.activeKey);
    // An agent contact's chat is titled by the contact (its pinned name/label).
    const contact = agentContacts.state.contacts.find((c) => c.sessionKey === this.activeKey);
    const title = contact ? contactTitle(contact) : active ? sessionTitle(active) : this.activeKey ? "Chat" : "New chat";
    const f = this.agentFilter.trim().toLowerCase();
    const list = this.agents.filter(
      (a) => !f || a.id.toLowerCase().includes(f) || (a.identity?.name ?? a.name ?? "").toLowerCase().includes(f),
    );
    return html`
      <header class="wc-top" data-learn-id="chat-topbar">
        ${drawerClosed
          ? html`<button class="wc-icon-btn" data-learn-id="chat-open-sessions" title=${this.simple ? "Menu" : "Open chats"} aria-label=${this.simple ? "Open menu" : "Open chats"} @click=${() => (this.simple ? window.dispatchEvent(new CustomEvent(SIMPLE_NAV_OPEN_EVENT)) : this.toggleSidebar())}>${this.simple ? icons.menu : sidebarIcon}</button>
              <button class="wc-icon-btn" title="New chat" aria-label="New chat" @click=${() => this.newChat()}>${icons.penLine}</button>`
          : nothing}
        ${this.simple
          ? html`<button
              class="wc-opts-toggle ${this.simpleOptionsOpen ? "wc-opts-toggle--on" : ""}"
              type="button"
              data-testid="simple-chat-options"
              aria-expanded=${this.simpleOptionsOpen ? "true" : "false"}
              title=${this.simpleOptionsOpen ? "Hide chat options" : "Show all chat options"}
              @click=${() => (this.simpleOptionsOpen = !this.simpleOptionsOpen)}
            >${icons.sliders}<span>Options</span><span class="wc-opts-chev">${icons.chevronDown}</span></button>`
          : nothing}
        ${!this.fullOptions ? nothing : html`<div class="wc-agent">
          <button
            class="wc-agent-btn"
            data-learn-id="chat-agent-picker"
            aria-haspopup="listbox"
            aria-expanded=${this.agentMenuOpen ? "true" : "false"}
            @click=${() => (this.agentMenuOpen = !this.agentMenuOpen)}
          >
            ${this.embed
              ? html`<span class="wc-agent-emoji wc-agent-ico">${this.embed.roleIcon?.(this.currentRole() ?? "") ?? icons.bot}</span>`
              : this.agentEmoji(agentId) ? html`<span class="wc-agent-emoji">${this.agentEmoji(agentId)}</span>` : nothing}
            <span class="wc-agent-name">${this.agentLabel(agentId)}</span>
            <span class="wc-chev">${icons.chevronDown}</span>
          </button>
          ${this.agentMenuOpen && this.embed
            ? this.renderRoleMenu()
            : this.agentMenuOpen
            ? html`<div class="wc-agent-menu" role="listbox">
                <input
                  class="wc-agent-filter"
                  data-learn-id="chat-agent-filter"
                  placeholder="Search agents"
                  .value=${this.agentFilter}
                  @input=${(e: Event) => (this.agentFilter = (e.target as HTMLInputElement).value)}
                />
                <div class="wc-agent-list">
                  ${list.map(
                    (a) => html`<button
                      class="wc-agent-opt ${a.id === agentId ? "wc-agent-opt--on" : ""}"
                      role="option"
                      aria-selected=${a.id === agentId ? "true" : "false"}
                      @click=${() => this.pickAgent(a.id)}
                    >
                      <span class="wc-agent-emoji">${sanitizeIdentityEmoji(a.identity?.emoji) ?? "◆"}</span>
                      <span class="wc-agent-opt-name">${a.identity?.name || a.name || a.id}</span>
                      <span class="wc-agent-opt-id">${a.id}</span>
                      ${a.id === agentId ? html`<span class="wc-agent-check">${icons.check}</span>` : nothing}
                    </button>`,
                  )}
                  ${list.length === 0 ? html`<div class="wc-agent-none">No agents</div>` : nothing}
                </div>
              </div>`
            : nothing}
        </div>`}
        ${this.fullOptions && !this.embed ? this.renderModeChip() : nothing}
        <webchat-model-picker
          data-learn-id="chat-model-picker"
          ?brainChoices=${!this.embed}
          ?simple=${!this.fullOptions}
          .route=${this.effectiveRoute()}
          .cliBlockedReason=${this.cliBlockedReason()}
          ?chatCliServer=${this.cliServer()}
          .client=${this.client}
          .connected=${this.connected}
          .value=${active?.model ?? this.draftModel ?? this.agentModel(agentId)}
          .defaultModel=${this.agentModel(agentId)}
          .overridden=${active ? this.isOverridden(active) : Boolean(this.draftModel)}
          .thinkingLevel=${active ? active.thinkingLevel ?? null : this.draftThinking}
          .mobile=${this.tier === "mobile"}
          @model-select=${(e: CustomEvent<{ model: string | null }>) => void this.onModelSelect(e.detail.model)}
          @thinking-select=${(e: CustomEvent<{ level: string | null }>) => void this.onThinkingSelect(e.detail.level)}
          @route-select=${(e: CustomEvent<{ route: ChatRoute; model?: string | null }>) =>
            void this.onPickerRoute(e.detail.route, e.detail.model)}
        ></webchat-model-picker>
        <div class="wc-top-title" title=${title}>${title}</div>
        ${!this.fullOptions || this.tier === "mobile" ? nothing : html`<ib-chat-view-controls ?compact=${this.tier === "mobile"} data-learn-id="chat-view-controls"></ib-chat-view-controls>`}
        ${!this.connected ? html`<span class="wc-offline">Offline</span>` : nothing}
      </header>
    `;
  }

  /** Embedded: the workspace's roles in the agent picker (same menu, its own roster). */
  private renderRoleMenu() {
    const e = this.embed!;
    const cur = this.currentRole();
    const f = this.agentFilter.trim().toLowerCase();
    const list = e.roles.filter((r) => !f || r.name.toLowerCase().includes(f) || (r.short ?? "").toLowerCase().includes(f));
    return html`<div class="wc-agent-menu" role="listbox" aria-label="${e.brand} team">
      <input
        class="wc-agent-filter"
        placeholder="Search the team"
        .value=${this.agentFilter}
        @input=${(ev: Event) => (this.agentFilter = (ev.target as HTMLInputElement).value)}
      />
      <div class="wc-agent-list">
        ${list.map(
          (r) => html`<button
            class="wc-agent-opt ${r.id === cur ? "wc-agent-opt--on" : ""}"
            role="option"
            data-role=${r.id}
            aria-selected=${r.id === cur ? "true" : "false"}
            @click=${() => this.pickRole(r.id)}
          >
            <span class="wc-agent-emoji wc-agent-ico">${e.roleIcon?.(r.id) ?? icons.bot}</span>
            <span class="wc-role-txt"><span class="wc-agent-opt-name">${r.name}</span>${r.short ? html`<small>${r.short}</small>` : nothing}</span>
            ${r.id === cur ? html`<span class="wc-agent-check">${icons.check}</span>` : nothing}
          </button>`,
        )}
        ${list.length === 0 ? html`<div class="wc-agent-none">No one by that name</div>` : nothing}
      </div>
    </div>`;
  }

  /** Thread header: who this chat talks to right now (click → the switcher). */
  private renderModeChip() {
    if (isGroupChatKey(this.activeKey)) return nothing;
    const r = this.effectiveRoute();
    const open = () => {
      void this.loadCliBackends();
      this.renderRoot.querySelector<ChatModeSwitcher>("chat-mode-switcher")?.openPalette();
    };
    return r.mode === "cli"
      ? html`<button class="wc-mode-chip wc-mode-chip--cli" data-mode-chip="cli" title=${`CLI mode · ${CLI_LABELS[r.backend]} in ${r.cwd ?? "your home folder"}${r.model ? ` · ${r.model}` : ""} (Ctrl+K to switch)`} @click=${open}>
          ${cliLogo(r.backend, 14)}<span class="wc-mode-chip-lbl">${CLI_LABELS[r.backend]}</span><span class="wc-mode-chip-sub">${folderName(r.cwd)}</span>
        </button>`
      : html`<button class="wc-mode-chip" data-mode-chip="agent" title="Agent mode · Ctrl+K to switch to a coding CLI" @click=${open}>
          ${icons.bot}<span class="wc-mode-chip-lbl">Agent</span>
        </button>`;
  }

  /** `/cli …` and `/agent` suggestions while typing a slash command. */
  private renderThread() {
    const turns = this.buildTurns();
    const loading = this.chat.chatLoading && turns.length === 0 && Boolean(this.activeKey);
    const empty = !loading && turns.length === 0;
    void this.setupTick;
    const setup = empty && !this.activeKey ? this.renderSetupConversation() : null;
    if (setup) {
      // Chat-first onboarding: the setup is the conversation; the composer stays live below it.
      return html`
        <div class="wc-scroll wc-scroll--setup">
          <div class="wc-col">${setup}</div>
        </div>
        <div class="wc-dock">
          <div class="wc-col">
            ${this.simple && this.discovery ? renderDiscoveryChip(this.discovery, () => (this.discovery = null)) : nothing}
            ${this.renderComposer(false)}
          </div>
        </div>
      `;
    }
    if (empty && this.firstChat && !this.firstChat.sentAt && !this.activeKey) return this.renderFirstChat(this.firstChat);
    if (empty) {
      const agentId = this.currentAgentId();
      const hour = new Date().getHours();
      const greet = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
      return html`
        <div class="wc-empty">
          <div class="wc-empty-inner">
            ${this.renderAgentAvatar("wc-empty-avatar", agentId)}
            <h1 class="wc-greet">${greet}</h1>
            <p class="wc-sub">Chatting with <strong>${this.agentLabel(agentId)}</strong>${this.embed ? html` at <strong>${this.embed.brand}</strong>` : nothing}. How can I help?</p>
            ${this.renderEmbedFacts()}
            ${this.embed
              ? nothing
              : html`${this.renderSetupChip()}
                  <!-- A setup card offered into a chat with no messages yet must still show. -->
                  <ib-setup-offer-cards session-key=${this.activeKey ?? this.chat.sessionKey ?? ""} style="display:block;text-align:left"></ib-setup-offer-cards>
                  <channel-access-requests variant="chat" style="display:block;text-align:left"></channel-access-requests>`}
            ${this.renderComposer(true)}
            <div class="wc-chips" data-learn-id="chat-suggestions">
              ${(this.embed ? (this.embed.starters?.(this.currentRole() ?? "") ?? []) : SUGGESTIONS).map(
                (s) => html`<button class="wc-chip" @click=${() => void this.send(s.prompt)}>
                  <span class="wc-chip-title">${s.title}</span>
                  <span class="wc-chip-sub">${s.prompt}</span>
                </button>`,
              )}
            </div>
          </div>
        </div>
      `;
    }
    if (this.subError && !this.chat.chatRunId) {
      // The card says it in plain words; drop the trailing warning text turn.
      const last = turns[turns.length - 1];
      if (last?.role === "assistant" && last.blocks.every((b) => b.kind === "text" && /^\s*⚠️/.test(b.text))) turns.pop();
    }
    const lastAssistant = [...turns].reverse().find((t) => t.role === "assistant");
    // Windowed rendering: a long thread keeps only a bounded slice in the DOM.
    const ids = turns.map((t) => t.id);
    const win = resolveTurnWindow(ids, this.turnWin);
    this.renderedWindow = { ...win, ids };
    const visibleTurns = win.start === 0 && win.end === turns.length ? turns : turns.slice(win.start, win.end);
    return html`
      <div class="wc-scroll" @scroll=${() => this.onScroll()} @click=${(e: MouseEvent) => this.onThreadClick(e)}>
        <div class="wc-col">
          ${!loading && win.start === 0 && chatHistoryHasMore(this.chat)
            ? html`<div class="wc-older" data-history-older>
                ${chatHistoryLoadingOlder(this.chat)
                  ? html`<span class="wc-older-spin"></span>Loading earlier messages…`
                  : html`<button class="wc-older-btn" @click=${() => void this.loadOlder()}>Load earlier messages</button>`}
              </div>`
            : nothing}
          ${loading
            ? html`<div class="wc-skel" data-history-skeleton><div></div><div></div><div></div></div>`
            : repeat(visibleTurns, (t) => t.id, (t) =>
                t.role === "user"
                  ? this.renderUserTurn(t, turns)
                  : t.role === "divider"
                    ? this.renderDivider(t)
                    : this.renderAssistantTurn(t, t === lastAssistant, turns),
              )}
          ${this.embed
            ? nothing
            : html`<!-- Setup cards from this chat ("Let InfiniBot use X": offer_setup / browser_connect, any brain). -->
                <ib-setup-offer-cards session-key=${this.activeKey ?? this.chat.sessionKey ?? ""}></ib-setup-offer-cards>
                <!-- Someone DMed one of your bots (Discord/Telegram/Slack…) and waits for your OK: Approve / Deny. -->
                <channel-access-requests variant="chat"></channel-access-requests>`}
          ${this.chat.lastError && !this.chat.chatRunId && !this.subError
            ? html`<div class="wc-error">${this.chat.lastError}</div>`
            : nothing}
          ${this.subError && !this.chat.chatRunId
            ? html`<ib-chat-subscription-card
                .code=${this.subError.code}
                .message=${this.subError.message}
                .text=${this.subError.text}
                .kind=${this.subError.kind ?? ""}
                .heading=${this.subError.heading ?? ""}
                .reason=${this.subError.reason ?? ""}
                .provider=${this.subError.provider ?? ""}
                @brain-setup=${(e: CustomEvent<{ route: string; provider?: string; kind: string; text?: string }>) => this.onBrainSetup(e)}
                @resend=${(e: CustomEvent<{ text: string }>) => {
                  const text = e.detail.text;
                  this.subError = null;
                  if (text) void this.send(text);
                }}
                @dismiss=${() => (this.subError = null)}
              ></ib-chat-subscription-card>`
            : nothing}
          ${this.brainResume && !this.chat.chatRunId
            ? html`<div class="wc-brain-resume" role="status" data-testid="chat-brain-resume">
                <span class="wc-brain-resume__text"><strong>Welcome back.</strong> Your AI brain is set up — send your message again?</span>
                <span class="wc-brain-resume__msg">“${this.brainResume.text.length > 140 ? `${this.brainResume.text.slice(0, 137)}…` : this.brainResume.text}”</span>
                <span class="wc-brain-resume__row">
                  <button class="wc-brain-resume__btn" data-testid="chat-brain-resend" @click=${() => {
                    const text = this.brainResume?.text ?? "";
                    this.brainResume = null;
                    if (text) void this.send(text);
                  }}>Resend</button>
                  <button class="wc-brain-resume__link" @click=${() => (this.brainResume = null)}>Not now</button>
                </span>
              </div>`
            : nothing}
        </div>
      </div>
      <div class="wc-dock">
        ${this.showJump
          ? html`<button
              class="wc-jump ${this.chat.chatRunId || this.voiceRunId ? "wc-jump--live" : ""}"
              type="button"
              aria-label="Jump to latest message"
              @click=${() => this.stick.jump()}
            >${icons.arrowDown}<span>${this.chat.chatRunId || this.voiceRunId ? "New reply" : "Latest"}</span></button>`
          : nothing}
        <div class="wc-col">
          ${isSecureSessionKey(this.activeKey)
            ? html`<ib-secure-research-card mode="session" .sessionKey=${this.activeKey}></ib-secure-research-card>`
            : nothing}
          ${this.renderSetupChip()}
          <!-- Agent → user questions / secret requests from this chat (opens the modal). -->
          <ib-user-input-chip session-key=${this.activeKey ?? ""}></ib-user-input-chip>
          <!-- Schedule cards + proposals from this chat (schedule_show / schedule_propose / cron tool). -->
          <ib-schedule-cards session-key=${this.activeKey ?? ""}></ib-schedule-cards>
          ${this.simple && this.discovery ? renderDiscoveryChip(this.discovery, () => (this.discovery = null)) : nothing}
          ${this.renderComposer(false)}
        </div>
      </div>
    `;
  }

  /** Welcome after onboarding: one-tap starters from the user's goals and a pointer to the input. */
  private renderFirstChat(fc: FirstChatHandoff): TemplateResult {
    const agentId = this.currentAgentId();
    // Name the account the chat really runs on (the gateway's current default
    // model) so it can't drift from the handoff saved at onboarding time.
    const account = accountForModel(this.agentModel(agentId)) ?? fc.account;
    return html`
      <div class="wc-empty">
        <div class="wc-empty-inner wc-first" data-testid="chat-first-welcome">
          <style>${SETUP_OFFER_CSS}${ASSISTANT_INTRO_CSS}</style>
          ${renderAssistantIntro({
            state: this.intro,
            draft: this.introDraft,
            onDraft: (v) => (this.introDraft = v),
            onName: (n) => void this.nameAssistant(n),
            onRename: () => (this.intro = { ...this.intro, step: "name" }),
            avatar: this.renderAgentAvatar("wc-empty-avatar", agentId),
            renderCard: (r) => renderOfferCard(r, getSetupOfferState()),
          })}
          ${this.intro.step === "named"
            ? html`<p class="wc-sub">
                ${account ? html`I'm connected through your <strong>${/account$/i.test(account) ? account : `${account} account`}</strong>. ` : nothing}Or tap one of these to start.
              </p>`
            : nothing}
          ${this.intro.step === "named" ? html`<div class="wc-chips wc-first-chips" data-learn-id="chat-first-starters">
            ${fc.starters.map(
              (st, n) => html`<button class="wc-chip wc-first-chip" data-testid=${`onb-first-chat-starter-${n}`} @click=${() => void this.send(st.prompt)}>
                <span class="wc-chip-title">${st.title}</span>
                <span class="wc-chip-sub">${st.prompt}</span>
              </button>`,
            )}
          </div>` : nothing}
          <p class="wc-first-hint" aria-hidden="true">${icons.arrowDown}<span>Or type anything you like here</span></p>
          ${this.renderComposer(true)}
        </div>
      </div>
    `;
  }

  private renderUserTurn(t: Extract<Turn, { role: "user" }>, _turns: Turn[]): TemplateResult {
    if (this.editingId === t.id) {
      return html`<div class="wc-user wc-user--edit">
        <textarea
          class="wc-edit"
          .value=${this.editValue}
          @input=${(e: Event) => (this.editValue = (e.target as HTMLTextAreaElement).value)}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              this.submitEdit();
            }
            if (e.key === "Escape") this.editingId = null;
          }}
        ></textarea>
        <div class="wc-edit-actions">
          <button class="wc-btn" @click=${() => (this.editingId = null)}>Cancel</button>
          <button class="wc-btn wc-btn--primary" @click=${() => this.submitEdit()}>Send</button>
        </div>
      </div>`;
    }
    return html`
      <div class="wc-user">
        ${t.images.length
          ? html`<div class="wc-user-imgs">${t.images.map(
              (src) => html`<span class="wc-img-wrap"><img src=${src} alt="attachment" /><button
                  type="button"
                  class="wc-img-ocr chat-attachment-ocr"
                  title="Extracted text and description (local OCR)"
                  aria-label="Show extracted text and description"
                  @click=${() =>
                    void import("../components/file-context-panel").then((m) =>
                      m.openAttachmentContext(src, "Chat attachment", this.chat.sessionKey),
                    )}
                >${icons.scrollText}<span>Text</span></button></span>`,
            )}</div>`
          : nothing}
        ${t.text.trim() ? renderWcUserBubble(t.text) : nothing}
        ${t.text.trim() && !isSecureSessionKey(this.chat.sessionKey ?? "") ? html`<ib-message-translate .text=${t.text}></ib-message-translate>` : nothing}
        ${t.voice ? html`<div class="wc-user-route">${voiceBadge("You said this on a voice call")}</div>` : nothing}
        ${t.route && t.route !== "agent"
          ? html`<div class="wc-user-route"><span class="wc-route-badge" data-route-badge=${t.route} title=${`Sent to ${CLI_LABELS[t.route]}`}>${cliLogo(t.route, 11)}to ${CLI_LABELS[t.route]}</span></div>`
          : nothing}
        <div class="wc-actions wc-actions--user">
          <button class="wc-mini" title="Copy" @click=${() => void this.copy(t.text, t.id)}>
            ${this.copiedId === t.id ? icons.check : icons.copy}
          </button>
          <button
            class="wc-mini"
            title="Edit & resend"
            ?disabled=${Boolean(this.chat.chatRunId)}
            @click=${() => {
              this.editingId = t.id;
              this.editValue = t.text;
            }}
          >
            ${icons.edit}
          </button>
        </div>
      </div>
    `;
  }

  private submitEdit() {
    const text = this.editValue.trim();
    this.editingId = null;
    if (text) void this.send(text);
  }

  private renderDivider(t: Extract<Turn, { role: "divider" }>) {
    const label = t.to === "agent" ? this.agentLabel(this.currentAgentId()) : CLI_LABELS[t.to];
    return html`<div class="wc-divider" role="separator" data-route-divider=${t.to}>
      <span class="wc-divider-chip">
        ${t.to === "agent" ? icons.bot : cliLogo(t.to, 13)}
        Switched to ${label}
      </span>
    </div>`;
  }

  /** A run of tool calls as one collapsed line; pictures and video they made stay in view under it. */
  private renderStack(first: string, tools: ToolBlock[], t: Extract<Turn, { role: "assistant" }>, turnText: string) {
    // CLI call ids can restart in every reply ("cli-tool-0"): add the reply.
    const id = `stack:${/^cli-tool-/.test(first) ? `${t.id}:` : ""}${first}`;
    const shown = [...tools].reverse().find((tool) => tool.pending) ?? tools[tools.length - 1]!;
    return html`${renderToolStack({
      tools,
      target: toolTarget(shown.name, shown.args),
      open: this.openTools.has(id),
      onToggle: (open) => this.setToolOpen(id, open),
      now: this.nowTick,
      cli: t.blocks.some((b) => b.kind === "cli-tools"),
      body: () => tools.map((tool) => this.renderTool(tool)),
    })}${tools.map((tool) =>
      !tool.pending && tool.result
        ? html`<ib-chat-rich mode="media" .text=${tool.result.slice(0, 20000)} .exclude=${turnText}></ib-chat-rich>`
        : nothing,
    )}`;
  }

  /** Live mini agent mesh for the sub-agents this reply spawned (rebuilt from its tool calls on reload). */
  private renderAgentMesh(t: Extract<Turn, { role: "assistant" }>, cli: CliBackendId | null) {
    const tools: ToolBlock[] = [];
    for (const b of t.blocks) {
      if (b.kind === "tool") tools.push(b.tool);
      else if (b.kind === "cli-tools") tools.push(...b.tools);
    }
    if (!tools.length) return nothing;
    const spawns = extractSpawns(tools);
    if (!spawns.length) return nothing;
    const agentId = this.currentAgentId();
    return html`<ib-chat-agent-mesh
      .client=${this.client}
      .spawns=${spawns}
      .cardId=${t.id}
      .parentName=${cli ? CLI_LABELS[cli] : this.agentLabel(agentId)}
      .parentLogo=${cli ? backendLogo(cli) : null}
    ></ib-chat-agent-mesh>`;
  }

  private renderAssistantTurn(t: Extract<Turn, { role: "assistant" }>, isLast: boolean, turns: Turn[]) {
    const agentId = this.currentAgentId();
    const cli = t.route && t.route !== "agent" ? t.route : null;
    const fullText = t.blocks
      .filter((b): b is Extract<Block, { kind: "text" }> => b.kind === "text")
      .map((b) => b.text)
      .join("\n\n");
    const hasText = fullText.trim().length > 0;
    return html`
      <div class="wc-asst">
        <div class="wc-asst-head">
          ${cli
            ? html`<span class="wc-avatar wc-avatar--cli">${cliLogo(cli, 16)}</span>
                <span class="wc-asst-name">${CLI_LABELS[cli]}</span>
                <span class="wc-route-badge wc-route-badge--cli" data-route-badge=${cli} title=${t.cwd ? `CLI in ${t.cwd}` : "Coding CLI"}>CLI${t.cwd ? html` · ${folderName(t.cwd)}` : nothing}</span>`
            : this.embed
              ? html`${this.renderAgentAvatar("wc-avatar", agentId)}<span class="wc-asst-name">${this.agentLabel(agentId)}</span>`
              : renderWcAgentHead({ name: this.agentLabel(agentId), streaming: Boolean(t.streaming), live: isLast, voice: Boolean(t.voice) })}
          ${t.voice && cli ? voiceBadge("Spoken on a voice call") : nothing}
          ${t.model
            ? html`<span class="wc-asst-model" data-testid="wc-answered-by" title=${`Answered by ${cli ? `${CLI_LABELS[cli]} · ` : ""}${t.model}`}>${t.model}</span>`
            : nothing}
        </div>
        <div class="wc-asst-body">
          ${stackBlocks(t.blocks, (b) => (b.kind === "cli-tools" ? b.tools : b.kind === "tool" && !standsAlone(b.tool) ? [b.tool] : null)).map((s) => {
            if (s.kind === "stack") return this.renderStack(s.id, s.tools, t, fullText);
            const b = s.block;
            if (b.kind === "tool") return this.renderTool(b.tool);
            if (b.kind !== "text") return nothing;
            return renderWcMarkdownBlock(b.text, {
              notice: Boolean(b.notice),
              streaming: Boolean(t.streaming),
              interactive: isLast && !t.streaming,
              onQuickReply: (text) => void this.send(text),
            });
          })}
          ${t.voiceTools?.length ? renderWcVoiceTools(t.voiceTools) : nothing}
          ${this.renderAgentMesh(t, cli)}
          ${t.streaming && !hasText && this.runtimeStatus
            ? this.renderRuntimeStatus(this.runtimeStatus)
            : nothing}
          ${t.streaming && !hasText && this.compactingRunId && this.compactingRunId === this.chat.chatRunId
            ? html`<div class="wc-compacting" role="status" aria-live="polite" data-testid="wc-compacting">
                Compacting context…
              </div>`
            : nothing}
          ${t.streaming && !hasText && (!this.runtimeStatus || this.runtimeStatus.phase === "failed")
            ? this.renderThinking(t)
            : nothing}
          ${t.streaming && hasText ? wcCaret : nothing}
          ${!t.streaming && fullText.trim() && !isSecureSessionKey(this.chat.sessionKey ?? "")
            ? html`<ib-message-translate .text=${fullText}></ib-message-translate>`
            : nothing}
          ${t.timeoutNotice && isLast && !t.streaming
            ? html`<div class="wc-timeout-actions">
                <button
                  class="wc-btn wc-btn--primary wc-continue"
                  title="Resume from the results gathered so far"
                  ?disabled=${Boolean(this.chat.chatRunId) || !this.connected}
                  @click=${() => void this.send(CONTINUE_PROMPT)}
                >
                  ${icons.arrowUp} Continue
                </button>
                <span class="wc-timeout-hint">Picks up from the gathered results.</span>
              </div>`
            : nothing}
        </div>
        ${
          !t.streaming && hasText
            ? html`<div class="wc-actions">
              <button
                class="wc-mini"
                title="Copy as plain text"
                aria-label="Copy as plain text"
                @click=${() =>
                  void this.copy(
                    markdownToPlainText(fullText, toSanitizedMarkdownHtml(fullText)),
                    t.id,
                  )}
              >
                ${this.copiedId === t.id ? icons.check : icons.copy}
              </button>
              <ib-response-actions
                .markdown=${fullText}
                .sessionKey=${this.chat.sessionKey}
                .secure=${isSecureSessionKey(this.chat.sessionKey)}
                .client=${this.client}
              ></ib-response-actions>
              ${
                isLast
                  ? html`<button
                    class="wc-mini"
                    title="Regenerate (resends your last message)"
                    ?disabled=${Boolean(this.chat.chatRunId)}
                    @click=${() => this.regenerate(turns)}
                  >
                    ${icons.refresh}
                  </button>`
                : nothing}
            </div>`
          : nothing}
      </div>
    `;
  }

  /**
   * Live "Thinking… 1m20s" while the model generates: counted from the run
   * start or the last finished tool call. Hidden while a tool is running (its
   * card shows its own elapsed time).
   */
  private renderThinking(t: Extract<Turn, { role: "assistant" }>) {
    const tools = t.blocks.flatMap((b) => (b.kind === "tool" ? [b.tool] : []));
    if (tools.some((x) => x.pending)) return nothing;
    const lastEnd = Math.max(0, ...tools.map((x) => x.endedAt ?? 0));
    const since = Math.max(this.chat.chatStreamStartedAt ?? 0, lastEnd);
    return renderWcStatusRow(html`Thinking…${since ? html` <b>${formatElapsed(this.nowTick - since)}</b>` : nothing}`);
  }

  private regenerate(turns: Turn[]) {
    const lastUser = [...turns].reverse().find((t): t is Extract<Turn, { role: "user" }> => t.role === "user");
    if (lastUser?.text.trim()) void this.send(lastUser.text);
  }

  private renderTool(tool: ToolBlock) {
    // Secure research: approval card (editable outbound queries) → result card.
    if (tool.name === "secure_research") {
      return html`<ib-secure-research-card
        .sessionKey=${this.activeKey}
        .running=${Boolean(tool.pending)}
        .result=${tool.pending ? null : (tool.result ?? null)}
      ></ib-secure-research-card>`;
    }
    // Agent-invokable chat panel (show_panel) → live inline card.
    const panel = tool.pending ? null : extractPanelRef(tool.result);
    if (panel) return renderChatPanelRef(panel);
    const args = this.openTools.has(tool.id) ? formatArgs(tool.args) : "";
    return html`
      <details class="wc-tool ${tool.pending ? "wc-tool--pending" : ""}" ?open=${this.openTools.has(tool.id)} @toggle=${(e: Event) => this.onToolToggle(tool.id, e)}>
        <summary>
          <span class="wc-tool-ico">${tool.pending ? icons.loader : icons.wrench}</span>
          <span class="wc-tool-name">${tool.name}</span>
          <span class="wc-tool-state">${this.toolStateLabel(tool)}</span>
          <span class="wc-chev">${icons.chevronRight}</span>
        </summary>
        ${!this.openTools.has(tool.id)
          ? nothing
          : html`${args ? html`<div class="wc-tool-sec"><div class="wc-tool-lbl">Input</div><pre>${args}</pre></div>` : nothing}
        ${tool.result != null && tool.result !== ""
          ? html`<div class="wc-tool-sec"><div class="wc-tool-lbl">Output</div><pre>${tool.result.length > 8000 && tool.truncatedIndex === undefined ? `${tool.result.slice(0, 8000)}\n… (truncated)` : tool.result}</pre>
              ${tool.truncatedIndex !== undefined
                ? html`<button class="wc-tool-more" data-expand-tool=${tool.truncatedIndex} @click=${(e: Event) => this.expandTool(e, tool.truncatedIndex!)}>Show full output</button>`
                : nothing}</div>`
          : nothing}`}
      </details>
    `;
  }

  /** Tool details render their Input/Output only while open (long chats have thousands). */
  private openTools = new Set<string>();

  /** Which slice of a long thread is in the DOM (see chat/turn-window.ts). */
  private turnWin: TurnWindow = FOLLOW_NEWEST;
  private renderedWindow: { start: number; end: number; ids: string[] } = { start: 0, end: 0, ids: [] };
  private sliding = false;

  private onToolToggle(id: string, e: Event) {
    const open = (e.currentTarget as HTMLDetailsElement).open;
    if (open === this.openTools.has(id)) return;
    this.setToolOpen(id, open);
  }

  private setToolOpen(id: string, open: boolean) {
    if (open) {
      this.openTools.add(id);
      this.stick.readerExpanded();
    } else this.openTools.delete(id);
    this.requestUpdate();
  }

  private async expandTool(e: Event, index: number) {
    const btn = e.currentTarget as HTMLButtonElement | null;
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Loading…";
    }
    const ok = await expandTruncatedMessage(this.chat, index).catch(() => false);
    if (!ok && btn) {
      btn.disabled = false;
      btn.textContent = "Couldn't load — retry";
    }
    this.requestUpdate();
  }

  private toolStateLabel(tool: ToolBlock): string {
    if (tool.pending) {
      return tool.startedAt ? `running… ${formatElapsed(this.nowTick - tool.startedAt)}` : "running…";
    }
    const took =
      tool.startedAt && tool.endedAt ? ` · ${formatElapsed(tool.endedAt - tool.startedAt)}` : "";
    if (tool.isError) return `failed${took}`;
    return tool.result != null ? `done${took}` : "";
  }

  private renderComposer(hero: boolean) {
    const running = Boolean(this.chat.chatRunId);
    const attachmentsReady = this.attachments.every(
      (attachment) =>
        !["reading", "uploading", "failed"].includes(attachment.extractionStatus ?? ""),
    );
    const canSend =
      (this.draft.trim().length > 0 || this.attachments.length > 0) &&
      this.connected &&
      attachmentsReady;
    // Phones: one compact toolbar row — less-used controls live in the "…" menu.
    const phone = this.tier === "mobile";
    return html`
      <ib-local-speed .sessionKey=${isGroupChatKey(this.activeKey) ? null : this.chat.sessionKey}></ib-local-speed>
      ${this.chat.sessionKey && !isGroupChatKey(this.activeKey)
        ? html`<chat-call-blob .sessionKey=${this.chat.sessionKey}></chat-call-blob>`
        : nothing}
      <chat-completion-queue ?overlay=${!hero && this.tier === "mobile"}></chat-completion-queue>
      ${this.queue.items.length && !isGroupChatKey(this.activeKey)
        ? html`<ib-chat-queue-tray
            class="wc-queue-tray"
            .items=${this.queue.items}
            .paused=${this.queue.paused}
            .busy=${running || this.queueBusy}
            @queue-remove=${(e: CustomEvent<{ id: string }>) =>
              void this.queueAction(() => removeQueued(this.chat, this.queue, e.detail.id))}
            @queue-edit=${(e: CustomEvent<{ id: string; message: string }>) =>
              void this.queueAction(() => editQueued(this.chat, this.queue, e.detail.id, e.detail.message))}
            @queue-reorder=${(e: CustomEvent<{ ids: string[] }>) =>
              void this.queueAction(() => reorderQueued(this.chat, this.queue, e.detail.ids))}
            @queue-send-now=${(e: CustomEvent<{ id: string; mode: "interrupt" | "steer" }>) =>
              void this.queueAction(() => sendQueuedNow(this.chat, this.queue, e.detail.id, e.detail.mode))}
            @queue-resume=${() => void this.queueAction(() => resumeQueue(this.chat, this.queue))}
            @queue-clear=${() => void this.queueAction(() => clearQueued(this.chat, this.queue))}
          ></ib-chat-queue-tray>`
        : nothing}
      <div
        class="wc-composer ${hero ? "wc-composer--hero" : ""} ${isSecureSessionKey(this.activeKey) ? "wc-composer--secure" : ""}"
        data-learn-id="chat-composer"
        @dragover=${(e: DragEvent) => {
          if (e.dataTransfer?.types.includes("Files")) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
          }
        }}
        @drop=${(e: DragEvent) => {
          if (e.dataTransfer?.files?.length) {
            e.preventDefault();
            this.addFiles(e.dataTransfer.files);
          }
        }}
      >
        ${
          this.attachments.length
            ? html`<div class="wc-atts">
              ${this.attachments.map(
                (a) => html`<ib-chat-attachment-chip
                  .attachment=${a}
                  .client=${this.client}
                  .sessionKey=${this.chat.sessionKey}
                  @attachment-remove=${() => (this.attachments = this.attachments.filter((x) => x.id !== a.id))}
                  @attachment-update=${(e: CustomEvent<ChatAttachment>) => this.updateAttachment(a.id, e.detail)}
                  @attachment-status=${(e: CustomEvent<ChatAttachment>) => this.updateAttachment(a.id, e.detail)}
                  @attachment-retry=${() => a.sourceFile && void this.prepareFile(a.sourceFile, a.id)}
                ></ib-chat-attachment-chip>`,
              )}
            </div>`
          : nothing}
        <textarea
          class="wc-input"
          data-ib-composer=${isGroupChatKey(this.activeKey) ? "webchat-group" : "webchat"}
          data-learn-id="chat-input"
          rows="1"
          placeholder=${!this.connected
            ? "Connecting to gateway…"
            : running && gatewayHasQueue(this.chat)
              ? "Queue a message — it runs after this turn"
            : this.effectiveRoute().mode === "cli"
              ? `Message ${this.routeLabel()} in ${folderName((this.effectiveRoute() as { cwd?: string }).cwd)}…`
              : `Message ${this.agentLabel(this.currentAgentId())}…`}
          .value=${this.draft}
          @input=${(e: Event) => this.onInput(e)}
          @keydown=${(e: KeyboardEvent) => this.onInputKey(e)}
          @paste=${(e: ClipboardEvent) => this.onPaste(e)}
        ></textarea>
        <div class="wc-composer-row">
          <button class="wc-icon-btn" title="Attach document, image, or video" aria-label="Attach document, image, or video" @click=${() => this.fileInput?.click()}>${icons.paperclip}</button>
          <input
            class="wc-file"
            type="file"
            accept=${CHAT_ATTACHMENT_ACCEPT}
            multiple
            hidden
            @change=${(e: Event) => {
              const el = e.target as HTMLInputElement;
              this.addFiles(el.files);
              el.value = "";
            }}
          />
          <chat-mic-button
            ?disabled=${!this.connected}
            ?compact=${phone}
            .gateway=${this.client}
            @stt-transcript=${(e: CustomEvent<{ text: string }>) => {
              this.draft = e.detail.text;
            }}
            @stt-send=${() => setTimeout(() => void this.send(), 50)}
          ></chat-mic-button>
          ${this.chat.sessionKey
            ? html`<chat-call-button .sessionKey=${this.chat.sessionKey} source="webchat" ?show-label=${!phone}></chat-call-button>`
            : nothing}
          ${(!this.fullOptions && !isSecureSessionKey(this.activeKey)) || this.embed
            ? nothing
            : phone
              ? this.renderSecureComposerBits(true)
              : this.renderSecureComposerBits()}
          ${phone ? this.renderComposerMore(Boolean(this.embed) || (!this.fullOptions && !isSecureSessionKey(this.activeKey))) : nothing}
          ${!this.fullOptions ? html`<span class="wc-hint-spacer"></span>` : html`<span class="wc-hint">Enter to send · Shift+Enter for newline</span>`}
          ${!this.fullOptions && !this.embed && this.cliMcp
            ? html`<chat-mode-switcher
                data-mcp-only
                .route=${this.effectiveRoute()}
                .mcp=${this.cliMcp}
                ?mcpBusy=${this.cliMcpBusy}
                ?compact=${this.tier === "mobile"}
                mcpOnly
                @mcp-reset=${() => void this.runCliMcp("reset")}
              ></chat-mode-switcher>`
            : nothing}
          ${isGroupChatKey(this.activeKey) || !this.fullOptions || this.embed
            ? nothing
            : html`<chat-mode-switcher
                data-learn-id="chat-mode-switcher"
                .route=${this.effectiveRoute()}
                .agents=${this.agents.map((a) => ({ id: a.id, name: a.identity?.name || a.name || a.id }))}
                .agentId=${this.currentAgentId()}
                .backends=${this.cliBackends}
                .folders=${this.cliFolders}
                .sessions=${this.cliSessions}
                .sessionsLoading=${this.cliSessionsLoading}
                .boundSession=${this.cliLink}
                .mcp=${this.cliMcp}
                ?mcpBusy=${this.cliMcpBusy}
                @mcp-reset=${() => void this.runCliMcp("reset")}
                ?compact=${this.tier === "mobile"}
                ?disabled=${running || !this.cliAllowed()}
                @switcher-toggle=${(e: CustomEvent<{ open: boolean }>) => {
                  if (e.detail.open) {
                    void loadCliModels(this.client).then(() =>
                      this.renderRoot.querySelector<ChatModeSwitcher>("chat-mode-switcher")?.requestUpdate(),
                    );
                    void this.loadCliBackends();
                    void this.loadCliFolders();
                    void this.loadCliSessions();
                  }
                }}
                @cli-sessions-query=${(e: CustomEvent<{ query: CliSessionsQuery; more?: boolean }>) =>
                  void this.loadCliSessions(e.detail.query, e.detail.more === true)}
                @cli-session-pick=${(e: CustomEvent<{ session: CliSessionRow }>) => void this.pickCliSession(e.detail.session)}
                @cli-session-rename=${(e: CustomEvent<{ session: CliSessionRow; title: string }>) => void this.renameCliSession(e.detail.session, e.detail.title)}
                @route-change=${(e: CustomEvent<{ route: ChatRoute }>) => void this.setRoute(e.detail.route)}
                @agent-change=${(e: CustomEvent<{ agentId: string }>) => this.pickAgent(e.detail.agentId)}
                @cli-requested=${async (e: Event) => {
                  const first = !readLastCli();
                  await this.runRouteCommand({ kind: "cli", backend: null });
                  // First time in CLI mode: show the list so the folder / other CLIs are visible.
                  if (first && this.route.mode === "cli") (e.target as ChatModeSwitcher).openPalette();
                }}
              ></chat-mode-switcher>`}
          ${running
            ? html`<button
                  class="wc-send wc-send--queue"
                  data-learn-id="chat-send"
                  data-queue-send
                  title="Queue — runs after this turn (Alt+Enter to steer it in now)"
                  aria-label="Queue message"
                  ?disabled=${!canSend}
                  @click=${() => void this.send()}
                >${icons.arrowUp}</button><button class="wc-send wc-send--stop" title="Stop" @click=${() => void this.stop()}>${icons.stop}</button>`
            : html`<button class="wc-send" data-learn-id="chat-send" title="Send" ?disabled=${!canSend} @click=${() => void this.send()}>${icons.arrowUp}</button>`}
        </div>
      </div>
    `;
  }

  static styles = [webchatStyles, embedStyles];
}

declare global {
  interface HTMLElementTagNameMap {
    "webchat-view": WebchatView;
  }
}
