/**
 * Optional runtime adapter for `@whiskeysockets/baileys`.
 *
 * `@whiskeysockets/baileys` depends on GPL-3.0 `libsignal` and is excluded from
 * the Apache-2.0 open-core distribution (`infinibot-os`). Keeping all static
 * types, protocol constants, and message-envelope helpers local lets core build
 * and run cleanly without Baileys installed, while loading it dynamically when
 * present (private builds or user-installed external WhatsApp plugin).
 */

export const DisconnectReason = {
  connectionClosed: 428,
  connectionLost: 408,
  connectionReplaced: 440,
  timedOut: 408,
  loggedOut: 401,
  badSession: 500,
  restartRequired: 515,
  multideviceMismatch: 411,
  forbidden: 403,
  unavailableService: 503,
} as const;

export type WAPresence = "unavailable" | "available" | "composing" | "recording" | "paused";

export type AnyMessageContent = Record<string, unknown>;

export interface ConnectionState {
  connection?: "open" | "connecting" | "close";
  lastDisconnect?: {
    error?: unknown;
    date?: Date;
  };
  isNewLogin?: boolean;
  qr?: string;
  receivedPendingNotifications?: boolean;
  isOnline?: boolean;
}

export namespace proto {
  export interface IContextInfo {
    stanzaId?: string | null;
    participant?: string | null;
    mentionedJid?: string[] | null;
    quotedMessage?: IMessage | null;
    [key: string]: unknown;
  }

  export interface IContactMessage {
    displayName?: string | null;
    vcard?: string | null;
    contextInfo?: IContextInfo | null;
  }

  export interface IMessage {
    conversation?: string | null;
    extendedTextMessage?: { text?: string | null; contextInfo?: IContextInfo | null } | null;
    imageMessage?: {
      caption?: string | null;
      mimetype?: string | null;
      contextInfo?: IContextInfo | null;
    } | null;
    videoMessage?: {
      caption?: string | null;
      mimetype?: string | null;
      contextInfo?: IContextInfo | null;
    } | null;
    documentMessage?: {
      caption?: string | null;
      mimetype?: string | null;
      fileName?: string | null;
      contextInfo?: IContextInfo | null;
    } | null;
    audioMessage?: {
      mimetype?: string | null;
      contextInfo?: IContextInfo | null;
    } | null;
    stickerMessage?: {
      mimetype?: string | null;
      contextInfo?: IContextInfo | null;
    } | null;
    contactMessage?: IContactMessage | null;
    contactsArrayMessage?: {
      contacts?: IContactMessage[] | null;
      contextInfo?: IContextInfo | null;
    } | null;
    locationMessage?: {
      degreesLatitude?: number | null;
      degreesLongitude?: number | null;
      name?: string | null;
      address?: string | null;
      comment?: string | null;
      accuracyInMeters?: number | null;
      isLive?: boolean | null;
      contextInfo?: IContextInfo | null;
    } | null;
    liveLocationMessage?: {
      degreesLatitude?: number | null;
      degreesLongitude?: number | null;
      caption?: string | null;
      accuracyInMeters?: number | null;
      contextInfo?: IContextInfo | null;
    } | null;
    buttonsResponseMessage?: { contextInfo?: IContextInfo | null } | null;
    listResponseMessage?: { contextInfo?: IContextInfo | null } | null;
    templateButtonReplyMessage?: { contextInfo?: IContextInfo | null } | null;
    interactiveResponseMessage?: { contextInfo?: IContextInfo | null } | null;
    buttonsMessage?: { contextInfo?: IContextInfo | null } | null;
    listMessage?: { contextInfo?: IContextInfo | null } | null;
    ephemeralMessage?: { message?: IMessage | null } | null;
    viewOnceMessage?: { message?: IMessage | null } | null;
    viewOnceMessageV2?: { message?: IMessage | null } | null;
    viewOnceMessageV2Extension?: { message?: IMessage | null } | null;
    documentWithCaptionMessage?: { message?: IMessage | null } | null;
    editedMessage?: { message?: IMessage | null } | null;
    groupMentionedMessage?: { message?: IMessage | null } | null;
    deviceSentMessage?: { message?: IMessage | null } | null;
    [key: string]: unknown;
  }

  export interface IMessageKey {
    remoteJid?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    participant?: string | null;
  }

  export interface IWebMessageInfo {
    key?: IMessageKey | null;
    message?: IMessage | null;
    messageTimestamp?: number | string | { toNumber?: () => number } | null;
    pushName?: string | null;
    [key: string]: unknown;
  }
}

export type WAMessage = proto.IWebMessageInfo;

export interface WASocket {
  ev: {
    on: (event: string, listener: (...args: any[]) => void) => void;
    off?: (event: string, listener: (...args: any[]) => void) => void;
    removeListener?: (event: string, listener: (...args: any[]) => void) => void;
  };
  ws?: {
    close: () => void;
    on?: (event: string, listener: (...args: any[]) => void) => void;
  };
  user?: { id?: string; lid?: string; name?: string };
  logger?: unknown;
  signalRepository?: {
    lidMapping?: {
      getPNForLID?: (lid: string) => Promise<string | null>;
      getLIDForPN?: (pn: string) => Promise<string | null>;
    };
  };
  sendMessage: (jid: string, content: AnyMessageContent, options?: unknown) => Promise<unknown>;
  sendPresenceUpdate: (presence: WAPresence, jid?: string) => Promise<unknown>;
  readMessages: (
    keys: Array<{
      remoteJid?: string | null;
      id?: string | null;
      participant?: string | null;
      fromMe?: boolean;
    }>,
  ) => Promise<unknown>;
  groupMetadata: (jid: string) => Promise<{
    subject?: string;
    participants?: Array<{ id: string }>;
  }>;
  updateMediaMessage?: (msg: WAMessage) => Promise<WAMessage>;
  requestPairingCode?: (phoneNumber: string) => Promise<string>;
  [key: string]: unknown;
}

export interface BaileysRuntimeModule {
  DisconnectReason?: typeof DisconnectReason;
  fetchLatestBaileysVersion: () => Promise<{
    version: [number, number, number];
    isLatest?: boolean;
  }>;
  makeCacheableSignalKeyStore: (keys: unknown, logger?: unknown) => unknown;
  makeWASocket: (config: Record<string, unknown>) => WASocket;
  useMultiFileAuthState: (folder: string) => Promise<{
    state: { creds: unknown; keys: unknown };
    saveCreds: () => Promise<void> | void;
  }>;
  downloadMediaMessage: (
    message: WAMessage,
    type: "buffer" | "stream",
    options: Record<string, unknown>,
    ctx?: { reuploadRequest?: unknown; logger?: unknown },
  ) => Promise<Buffer | NodeJS.ReadableStream>;
  isJidGroup?: (jid: string | undefined) => boolean | undefined;
  normalizeMessageContent?: (
    content: proto.IMessage | null | undefined,
  ) => proto.IMessage | undefined;
  extractMessageContent?: (
    content: proto.IMessage | null | undefined,
  ) => proto.IMessage | undefined;
  getContentType?: (content: proto.IMessage | undefined) => string | undefined;
}

export const WHATSAPP_BAILEYS_INSTALL_HINT =
  "WhatsApp Web requires the optional '@whiskeysockets/baileys' package (excluded from the Apache-2.0 open-core distribution because it depends on GPL-3.0 libsignal). Install '@whiskeysockets/baileys' separately or use an external WhatsApp plugin to enable WhatsApp Web.";

export function isJidGroup(jid: string | null | undefined): boolean {
  return typeof jid === "string" && jid.endsWith("@g.us");
}

const WRAPPER_KEYS = [
  "ephemeralMessage",
  "viewOnceMessage",
  "viewOnceMessageV2",
  "viewOnceMessageV2Extension",
  "documentWithCaptionMessage",
  "editedMessage",
  "groupMentionedMessage",
  "deviceSentMessage",
] as const;

export function normalizeMessageContent(
  content: proto.IMessage | null | undefined,
): proto.IMessage | undefined {
  if (!content || typeof content !== "object") return undefined;
  let current: proto.IMessage | null | undefined = content;
  for (let i = 0; i < 6 && current && typeof current === "object"; i++) {
    let unwrapped: proto.IMessage | null | undefined;
    for (const key of WRAPPER_KEYS) {
      const wrapper = current[key] as { message?: proto.IMessage | null } | null | undefined;
      if (wrapper && typeof wrapper === "object" && wrapper.message) {
        unwrapped = wrapper.message;
        break;
      }
    }
    if (!unwrapped) break;
    current = unwrapped;
  }
  return current ?? undefined;
}

export function extractMessageContent(
  content: proto.IMessage | null | undefined,
): proto.IMessage | undefined {
  return normalizeMessageContent(content);
}

export function getContentType(content: proto.IMessage | undefined): string | undefined {
  if (!content || typeof content !== "object") return undefined;
  const keys = Object.keys(content);
  return keys.find(
    (k) =>
      (k === "conversation" || k.endsWith("Message")) &&
      k !== "senderKeyDistributionMessage" &&
      k !== "messageContextInfo" &&
      content[k] != null,
  );
}

const BAILEYS_SPECIFIER: string = "@whiskeysockets/baileys";

export async function loadBaileys(): Promise<BaileysRuntimeModule> {
  try {
    const mod = (await import(BAILEYS_SPECIFIER)) as unknown as BaileysRuntimeModule & {
      default?: BaileysRuntimeModule;
    };
    const resolved =
      typeof mod.makeWASocket === "function" || typeof mod.downloadMediaMessage === "function"
        ? mod
        : (mod.default ?? mod);
    return resolved;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`${WHATSAPP_BAILEYS_INSTALL_HINT} (${detail})`);
  }
}
