/**
 * Per-channel setup guides for the Channels / Connections setup sheet:
 * where to get each credential (step by step, with links), the essential
 * fields shown first, and which guided walkthrough (src/guides) exists.
 *
 * `fields[].path` is relative to `channels.<id>` and MUST exist in that
 * channel's config schema (channels.setup-guides.test.ts checks this against
 * the real plugin schemas). Everything else the backend supports is still
 * editable under "All settings" (rendered from the live schema).
 */

export type SetupFieldKind =
  | "secret"
  | "secret-text"
  | "text"
  | "url"
  | "number"
  | "select"
  | "list"
  | "toggle";

export type SetupField = {
  path: string;
  label: string;
  kind: SetupFieldKind;
  placeholder?: string;
  help?: string;
  required?: boolean;
  options?: Array<{ value: string; label: string }>;
  /** Only shown when another field has this value (e.g. Slack http mode). */
  when?: { path: string; equals: string };
  /** Client-side shape check (never sent anywhere). */
  pattern?: RegExp;
  patternHint?: string;
};

export type SetupStep = { title: string; body: string; link?: { href: string; label: string } };

export type ChannelSetupGuide = {
  title: string;
  tagline: string;
  steps: SetupStep[];
  links: Array<{ href: string; label: string }>;
  fields: SetupField[];
  /** guides.start id when a guided walkthrough exists. */
  guideId?: string;
  /** Linked by QR / login on the channel card instead of a token. */
  loginNote?: string;
};

const DM_POLICY_OPTIONS = [
  { value: "pairing", label: "Pairing: new people get a code you approve" },
  { value: "allowlist", label: "Allowlist only" },
  { value: "open", label: "Open: anyone can message" },
  { value: "disabled", label: "Off: ignore direct messages" },
];

const GROUP_POLICY_OPTIONS = [
  { value: "allowlist", label: "Allowlisted groups only" },
  { value: "open", label: "Any group the bot is in" },
  { value: "disabled", label: "Off: ignore groups" },
];

const dmPolicy = (path = "dmPolicy"): SetupField => ({
  path,
  label: "Who can DM the bot",
  kind: "select",
  options: DM_POLICY_OPTIONS,
  help: "Pairing is the safe default: strangers get a one-time code you approve.",
});
const allowFrom = (path = "allowFrom", what = "user ids or handles"): SetupField => ({
  path,
  label: "Allowed senders",
  kind: "list",
  placeholder: "one per line",
  help: `Comma or newline separated ${what}. Use * to allow everyone (needed for Open).`,
});
const groupPolicy = (path = "groupPolicy"): SetupField => ({
  path,
  label: "Groups / channels",
  kind: "select",
  options: GROUP_POLICY_OPTIONS,
});
const requireMention: SetupField = {
  path: "requireMention",
  label: "Only answer when @mentioned in groups",
  kind: "toggle",
};

/** Discord permission bits used by the invite-link generator. */
export const DISCORD_PERMISSIONS = [
  { bit: 1n << 10n, key: "view", label: "View Channels", required: true },
  { bit: 1n << 11n, key: "send", label: "Send Messages", required: true },
  { bit: 1n << 16n, key: "history", label: "Read Message History", required: true },
  { bit: 1n << 38n, key: "threads", label: "Send Messages in Threads", required: false },
  { bit: 1n << 35n, key: "createThreads", label: "Create Public Threads", required: false },
  { bit: 1n << 14n, key: "embed", label: "Embed Links", required: false },
  { bit: 1n << 15n, key: "attach", label: "Attach Files", required: false },
  { bit: 1n << 6n, key: "react", label: "Add Reactions", required: false },
  { bit: 1n << 13n, key: "manage", label: "Manage Messages (pin / delete)", required: false },
  { bit: 1n << 31n, key: "commands", label: "Use Application Commands", required: false },
] as const;

export const DISCORD_DEFAULT_PERMISSION_KEYS = [
  "view",
  "send",
  "history",
  "threads",
  "embed",
  "attach",
  "react",
  "commands",
];

export function discordPermissionValue(keys: readonly string[]): string {
  let total = 0n;
  for (const p of DISCORD_PERMISSIONS) if (keys.includes(p.key)) total |= p.bit;
  return total.toString();
}

/** OAuth2 invite URL for a bot (scopes bot + applications.commands). */
export function buildDiscordInviteUrl(clientId: string, keys: readonly string[], guildId?: string): string | null {
  const id = clientId.trim();
  if (!/^\d{15,22}$/.test(id)) return null;
  const params = new URLSearchParams({
    client_id: id,
    permissions: discordPermissionValue(keys),
    scope: "bot applications.commands",
  });
  if (guildId && /^\d{15,22}$/.test(guildId.trim())) {
    params.set("guild_id", guildId.trim());
    params.set("disable_guild_select", "true");
  }
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

/**
 * A Discord bot token's first segment is the base64 bot user id, which is
 * also the application (client) id for bots: pre-fills the invite generator.
 */
export function discordClientIdFromToken(token: string): string | null {
  const first = token.trim().replace(/^Bot\s+/i, "").split(".")[0] ?? "";
  if (!first) return null;
  try {
    const decoded = atob(first.replace(/-/g, "+").replace(/_/g, "/"));
    return /^\d{15,22}$/.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

export const CHANNEL_SETUP_GUIDES: Record<string, ChannelSetupGuide> = {
  discord: {
    title: "Discord",
    tagline: "A bot in your servers and DMs.",
    guideId: "channel:discord",
    steps: [
      {
        title: "Create an application",
        body: "Open the Discord Developer Portal and click New Application. Give it your bot's name.",
        link: { href: "https://discord.com/developers/applications", label: "Open Developer Portal" },
      },
      {
        title: "Copy the bot token",
        body: "Go to the Bot tab, click Reset Token, confirm, and copy the token. Paste it below. Discord only shows it once.",
      },
      {
        title: "Turn on Message Content Intent",
        body: "Still on the Bot tab, under Privileged Gateway Intents, switch on Message Content Intent (and Server Members Intent if you want member lookups). Save changes.",
      },
      {
        title: "Invite the bot",
        body: "Use the invite-link generator below (or OAuth2 › URL Generator with scopes bot + applications.commands), open the link and pick your server.",
      },
      {
        title: "Test, then save",
        body: "Click Test connection. Once it shows your bot's name, Save & apply. Only Discord reconnects.",
      },
      {
        title: "Choose who can DM your agent",
        body: "Under \"Who can DM your agent\": Ask me first (strangers wait while you tap Approve here or on Telegram), only people on your list, or anyone. Running a server (welcome flows, roles, moderation, signals) is a separate job: set that up with the Community Manager plugin.",
      },
    ],
    links: [
      { href: "https://discord.com/developers/applications", label: "Developer Portal" },
      { href: "https://discord.com/developers/docs/topics/gateway#privileged-intents", label: "About intents" },
    ],
    fields: [
      {
        path: "token",
        label: "Bot token",
        kind: "secret",
        required: true,
        placeholder: "MTIz…  (Bot tab › Reset Token)",
        pattern: /^(Bot\s+)?[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/,
        patternHint: "A Discord bot token has three parts separated by dots.",
      },
      dmPolicy("dm.policy"),
      allowFrom("dm.allowFrom", "Discord user ids"),
      groupPolicy(),
      { path: "allowBots", label: "Let other bots trigger replies", kind: "toggle" },
      {
        path: "intents.guildMembers",
        label: "Server Members intent",
        kind: "toggle",
        help: "Needed for join events, roles and member lookups. Also switch it on in the Developer Portal (Bot › Privileged Gateway Intents).",
      },
    ],
  },
  telegram: {
    title: "Telegram",
    tagline: "A bot people message in Telegram.",
    guideId: "channel:telegram",
    steps: [
      {
        title: "Create a bot",
        body: "In Telegram, open @BotFather, send /newbot, choose a name and a username ending in bot.",
        link: { href: "https://t.me/BotFather", label: "Open @BotFather" },
      },
      { title: "Copy the token", body: "BotFather replies with a token like 123456:ABC-DEF…. Paste it below." },
      {
        title: "Groups (optional)",
        body: "To use the bot in groups, add it to the group. Turn privacy mode off in BotFather (/setprivacy) if it should read every message.",
      },
      { title: "Test, then save", body: "Test connection shows the bot's @username. Save & apply reconnects only Telegram." },
    ],
    links: [{ href: "https://core.telegram.org/bots/tutorial", label: "Telegram bot tutorial" }],
    fields: [
      {
        path: "botToken",
        label: "Bot token",
        kind: "secret",
        required: true,
        placeholder: "123456789:ABC…",
        pattern: /^\d{5,}:[\w-]{30,}$/,
        patternHint: "Numbers, a colon, then about 35 letters.",
      },
      { path: "defaultChatId", label: "Default chat id (for notifications)", kind: "text", placeholder: "e.g. 123456789" },
      dmPolicy(),
      allowFrom("allowFrom", "Telegram user ids or @usernames"),
      groupPolicy(),
      { path: "webhookUrl", label: "Webhook URL (leave empty for polling)", kind: "url", placeholder: "https://…/telegram" },
      { path: "webhookSecret", label: "Webhook secret", kind: "secret", when: { path: "webhookUrl", equals: "*" } },
    ],
  },
  slack: {
    title: "Slack",
    tagline: "A Slack app in your workspace.",
    steps: [
      {
        title: "Create a Slack app",
        body: "At api.slack.com/apps click Create New App › From scratch and pick your workspace.",
        link: { href: "https://api.slack.com/apps", label: "Open Slack apps" },
      },
      {
        title: "Turn on Socket Mode",
        body: "Settings › Socket Mode › Enable. Create an App-Level Token with connections:write and copy it (xapp-…).",
      },
      {
        title: "Add bot scopes",
        body: "OAuth & Permissions › Bot Token Scopes: app_mentions:read, chat:write, channels:history, groups:history, im:history, im:read, im:write, mpim:history, reactions:write, users:read, files:write.",
      },
      {
        title: "Subscribe to events",
        body: "Event Subscriptions › Enable › Subscribe to bot events: app_mention, message.channels, message.groups, message.im, message.mpim.",
      },
      {
        title: "Install and copy the bot token",
        body: "Install App › Install to Workspace, then copy the Bot User OAuth Token (xoxb-…). Invite the bot into channels with /invite @yourbot.",
      },
    ],
    links: [
      { href: "https://api.slack.com/apps", label: "Slack apps" },
      { href: "https://api.slack.com/apis/socket-mode", label: "Socket Mode" },
    ],
    fields: [
      {
        path: "mode",
        label: "Connection mode",
        kind: "select",
        options: [
          { value: "socket", label: "Socket Mode (no public URL needed)" },
          { value: "http", label: "HTTP events (needs a public URL)" },
        ],
      },
      { path: "botToken", label: "Bot token", kind: "secret", required: true, placeholder: "xoxb-…", pattern: /^xoxb-/, patternHint: "Starts with xoxb-" },
      { path: "appToken", label: "App-level token", kind: "secret", placeholder: "xapp-…", pattern: /^xapp-/, patternHint: "Starts with xapp-", when: { path: "mode", equals: "socket|" } },
      { path: "signingSecret", label: "Signing secret", kind: "secret", when: { path: "mode", equals: "http" } },
      { path: "webhookPath", label: "Events path", kind: "text", placeholder: "/slack/events", when: { path: "mode", equals: "http" } },
      { path: "userToken", label: "User token (optional, for search)", kind: "secret", placeholder: "xoxp-…" },
      requireMention,
      dmPolicy("dm.policy"),
      allowFrom("dm.allowFrom", "Slack member ids (U…)"),
      groupPolicy(),
    ],
  },
  whatsapp: {
    title: "WhatsApp",
    tagline: "Your WhatsApp, linked like WhatsApp Web.",
    guideId: "channel:whatsapp",
    loginNote: "WhatsApp has no token: click Show QR on the WhatsApp card and scan it from your phone.",
    steps: [
      { title: "Show the QR", body: "On the WhatsApp card click Show QR." },
      { title: "Scan it", body: "On your phone: WhatsApp › Settings › Linked devices › Link a device, then scan. Codes refresh every ~20 seconds." },
      { title: "Choose who can message", body: "Set the DM policy and allowlist below, then Save & apply." },
    ],
    links: [{ href: "https://faq.whatsapp.com/1317564962315842", label: "Linked devices help" }],
    fields: [
      dmPolicy(),
      allowFrom("allowFrom", "phone numbers in international format (+15551234567)"),
      groupPolicy(),
      { path: "selfChatMode", label: "Answer in my own 'Message yourself' chat", kind: "toggle" },
      { path: "sendReadReceipts", label: "Send read receipts", kind: "toggle" },
    ],
  },
  signal: {
    title: "Signal",
    tagline: "A Signal number via signal-cli.",
    steps: [
      {
        title: "Install signal-cli",
        body: "Install signal-cli on this machine (or run its REST daemon) and register or link a number.",
        link: { href: "https://github.com/AsamK/signal-cli", label: "signal-cli" },
      },
      { title: "Enter the number", body: "Put the bot's number below in +country format. InfiniBot can start signal-cli for you (Auto start)." },
      { title: "Test, then save", body: "Test connection checks the signal-cli daemon answers." },
    ],
    links: [{ href: "https://github.com/AsamK/signal-cli/wiki", label: "signal-cli wiki" }],
    fields: [
      { path: "account", label: "Signal number", kind: "text", required: true, placeholder: "+15551234567" },
      { path: "httpUrl", label: "signal-cli daemon URL", kind: "url", placeholder: "http://127.0.0.1:8080" },
      { path: "cliPath", label: "signal-cli path", kind: "text", placeholder: "signal-cli" },
      { path: "autoStart", label: "Start signal-cli automatically", kind: "toggle" },
      dmPolicy(),
      allowFrom("allowFrom", "phone numbers"),
      groupPolicy(),
    ],
  },
  imessage: {
    title: "iMessage",
    tagline: "Messages on a Mac (imsg CLI).",
    steps: [
      {
        title: "On a Mac signed in to Messages",
        body: "Install the imsg CLI and give your terminal Full Disk Access (System Settings › Privacy & Security).",
        link: { href: "https://github.com/steipete/imsg", label: "imsg CLI" },
      },
      { title: "Remote Mac (optional)", body: "Gateway on another machine? Set Remote host to user@mac so it runs imsg over SSH." },
    ],
    links: [{ href: "https://support.apple.com/guide/mac-help/change-privacy-security-settings-mchl211c911f/mac", label: "Full Disk Access" }],
    fields: [
      { path: "cliPath", label: "imsg path", kind: "text", placeholder: "imsg" },
      { path: "dbPath", label: "Messages database", kind: "text", placeholder: "~/Library/Messages/chat.db" },
      { path: "remoteHost", label: "Remote host (SSH)", kind: "text", placeholder: "user@my-mac.local" },
      {
        path: "service",
        label: "Send as",
        kind: "select",
        options: [
          { value: "auto", label: "Auto" },
          { value: "imessage", label: "iMessage" },
          { value: "sms", label: "SMS" },
        ],
      },
      dmPolicy(),
      allowFrom("allowFrom", "phone numbers or Apple ID emails"),
      groupPolicy(),
    ],
  },
  msteams: {
    title: "Microsoft Teams",
    tagline: "An Azure bot in Teams.",
    steps: [
      {
        title: "Create an Azure Bot",
        body: "In the Azure portal create an Azure Bot (single tenant). Copy its Microsoft App ID and Tenant ID.",
        link: { href: "https://portal.azure.com/#create/Microsoft.AzureBot", label: "Create Azure Bot" },
      },
      { title: "Create a client secret", body: "Bot › Configuration › Manage password › New client secret. Copy the value (App password)." },
      {
        title: "Point it at InfiniBot",
        body: "Set the Messaging endpoint to https://<your public host>/api/messages (the webhook path below), and enable the Microsoft Teams channel.",
      },
      { title: "Install in Teams", body: "Upload the app manifest in Teams (Apps › Manage your apps › Upload) and add the bot to a team or chat." },
    ],
    links: [{ href: "https://learn.microsoft.com/azure/bot-service/bot-service-quickstart-registration", label: "Azure Bot registration" }],
    fields: [
      { path: "appId", label: "App ID", kind: "text", required: true, placeholder: "00000000-0000-…" },
      { path: "appPassword", label: "App password (client secret)", kind: "secret", required: true },
      { path: "tenantId", label: "Tenant ID", kind: "text", required: true },
      { path: "webhook.path", label: "Webhook path", kind: "text", placeholder: "/api/messages" },
      { path: "webhook.port", label: "Webhook port", kind: "number", placeholder: "3978" },
      requireMention,
      dmPolicy(),
      allowFrom("allowFrom", "AAD object ids or emails"),
      groupPolicy(),
    ],
  },
  googlechat: {
    title: "Google Chat",
    tagline: "A Chat app in Google Workspace.",
    steps: [
      {
        title: "Enable the Chat API",
        body: "In Google Cloud console enable the Google Chat API for a project.",
        link: { href: "https://console.cloud.google.com/apis/library/chat.googleapis.com", label: "Enable Chat API" },
      },
      {
        title: "Create a service account key",
        body: "IAM & Admin › Service accounts › Create, then Keys › Add key › JSON. Paste the whole JSON below (or a path to the file).",
        link: { href: "https://console.cloud.google.com/iam-admin/serviceaccounts", label: "Service accounts" },
      },
      {
        title: "Configure the Chat app",
        body: "Chat API › Configuration: set the HTTP endpoint URL to your public URL + the webhook path below, and copy the audience (app URL or project number).",
      },
    ],
    links: [{ href: "https://developers.google.com/workspace/chat/quickstart/gcf-app", label: "Chat app quickstart" }],
    fields: [
      { path: "serviceAccount", label: "Service account JSON", kind: "secret-text", placeholder: '{"type":"service_account",…}' },
      { path: "serviceAccountFile", label: "…or service account file path", kind: "text", placeholder: "/path/key.json" },
      {
        path: "audienceType",
        label: "Audience type",
        kind: "select",
        options: [
          { value: "app-url", label: "App URL" },
          { value: "project-number", label: "Project number" },
        ],
      },
      { path: "audience", label: "Audience", kind: "text", placeholder: "https://… or 1234567890" },
      { path: "webhookPath", label: "Webhook path", kind: "text", placeholder: "/googlechat" },
      { path: "webhookUrl", label: "Public webhook URL", kind: "url" },
      requireMention,
      dmPolicy("dm.policy"),
      allowFrom("dm.allowFrom", "user emails or users/… ids"),
      groupPolicy(),
    ],
  },
  matrix: {
    title: "Matrix",
    tagline: "Any Matrix homeserver (Element etc.).",
    steps: [
      { title: "Make a bot account", body: "Register a user for the bot on your homeserver (for example in Element)." },
      {
        title: "Get an access token",
        body: "Element › Settings › Help & About › Access token (or enter the password and InfiniBot logs in).",
        link: { href: "https://app.element.io", label: "Open Element" },
      },
      { title: "Invite it", body: "Invite the bot to rooms; Auto join can accept invites for you." },
    ],
    links: [{ href: "https://matrix.org/docs/", label: "Matrix docs" }],
    fields: [
      { path: "homeserver", label: "Homeserver URL", kind: "url", required: true, placeholder: "https://matrix.org" },
      { path: "userId", label: "Bot user id", kind: "text", required: true, placeholder: "@mybot:matrix.org" },
      { path: "accessToken", label: "Access token", kind: "secret" },
      { path: "password", label: "…or password", kind: "secret" },
      { path: "encryption", label: "End-to-end encryption", kind: "toggle" },
      {
        path: "autoJoin",
        label: "Accept room invites",
        kind: "select",
        options: [
          { value: "always", label: "Always" },
          { value: "allowlist", label: "Allowlisted only" },
          { value: "off", label: "Never" },
        ],
      },
      dmPolicy("dm.policy"),
      allowFrom("dm.allowFrom", "Matrix user ids"),
      groupPolicy(),
    ],
  },
  mattermost: {
    title: "Mattermost",
    tagline: "A bot account on your Mattermost server.",
    steps: [
      { title: "Create a bot account", body: "Mattermost › Integrations › Bot Accounts › Add Bot Account (enable bot accounts in System Console if hidden)." },
      { title: "Copy its token", body: "Create a new token for the bot and copy it. Add the bot to your team and channels." },
    ],
    links: [{ href: "https://developers.mattermost.com/integrate/reference/bot-accounts/", label: "Bot accounts" }],
    fields: [
      { path: "baseUrl", label: "Server URL", kind: "url", required: true, placeholder: "https://chat.example.com" },
      { path: "botToken", label: "Bot token", kind: "secret", required: true },
      {
        path: "chatmode",
        label: "Reply when",
        kind: "select",
        options: [
          { value: "oncall", label: "@mentioned" },
          { value: "onmessage", label: "Every message" },
          { value: "onchar", label: "Message starts with a prefix" },
        ],
      },
      requireMention,
      dmPolicy(),
      allowFrom("allowFrom", "usernames or user ids"),
      groupPolicy(),
    ],
  },
  "nextcloud-talk": {
    title: "Nextcloud Talk",
    tagline: "A Talk bot on your Nextcloud.",
    steps: [
      {
        title: "Install the bot",
        body: "On the Nextcloud server run: occ talk:bot:install \"InfiniBot\" <shared-secret> <public webhook URL>. Use the same secret below.",
        link: { href: "https://nextcloud-talk.readthedocs.io/en/latest/bots/", label: "Talk bots" },
      },
      { title: "Enable it in rooms", body: "In a conversation › Settings › Bots, enable InfiniBot." },
    ],
    links: [{ href: "https://nextcloud-talk.readthedocs.io/en/latest/bots/", label: "Talk bot docs" }],
    fields: [
      { path: "baseUrl", label: "Nextcloud URL", kind: "url", required: true, placeholder: "https://cloud.example.com" },
      { path: "botSecret", label: "Bot shared secret", kind: "secret", required: true },
      { path: "webhookPublicUrl", label: "Public webhook URL", kind: "url" },
      { path: "webhookPort", label: "Webhook port", kind: "number" },
      { path: "apiUser", label: "API user (optional)", kind: "text" },
      { path: "apiPassword", label: "API app password", kind: "secret" },
      dmPolicy(),
      allowFrom("allowFrom", "Nextcloud user ids"),
      groupPolicy(),
    ],
  },
  bluebubbles: {
    title: "BlueBubbles",
    tagline: "iMessage through a BlueBubbles server.",
    steps: [
      {
        title: "Run BlueBubbles Server",
        body: "Install BlueBubbles Server on a Mac signed in to Messages.",
        link: { href: "https://bluebubbles.app/install/", label: "Install BlueBubbles" },
      },
      { title: "Copy URL + password", body: "Server app › Settings: copy the server URL and the API password." },
    ],
    links: [{ href: "https://docs.bluebubbles.app/", label: "BlueBubbles docs" }],
    fields: [
      { path: "serverUrl", label: "Server URL", kind: "url", required: true },
      { path: "password", label: "Server password", kind: "secret", required: true },
      { path: "webhookPath", label: "Webhook path", kind: "text" },
      dmPolicy(),
      allowFrom("allowFrom", "phone numbers or emails"),
      groupPolicy(),
    ],
  },
  zalo: {
    title: "Zalo",
    tagline: "A Zalo Official Account bot.",
    steps: [
      {
        title: "Create a bot",
        body: "Create a bot on the Zalo Bot platform and copy its token.",
        link: { href: "https://bot.zaloplatforms.com", label: "Zalo Bot platform" },
      },
    ],
    links: [{ href: "https://bot.zaloplatforms.com", label: "Zalo Bot platform" }],
    fields: [
      { path: "botToken", label: "Bot token", kind: "secret", required: true },
      { path: "webhookUrl", label: "Webhook URL (leave empty for polling)", kind: "url" },
      { path: "webhookSecret", label: "Webhook secret", kind: "secret" },
      dmPolicy(),
      allowFrom("allowFrom", "Zalo user ids"),
    ],
  },
  zalouser: {
    title: "Zalo (personal)",
    tagline: "Your personal Zalo account.",
    loginNote: "Zalo personal links by QR login: run the login from the channel card or `infinibot channels login zalouser`.",
    steps: [{ title: "Log in by QR", body: "Start the login and scan the QR with the Zalo app." }],
    links: [],
    fields: [
      { path: "profile", label: "Profile name", kind: "text", placeholder: "default" },
      dmPolicy(),
      allowFrom("allowFrom", "Zalo user ids"),
      groupPolicy(),
    ],
  },
  tlon: {
    title: "Tlon",
    tagline: "Your Urbit ship via Tlon.",
    steps: [
      { title: "Get your ship's code", body: "In Landscape/Tlon, open settings and copy your ship's access code (+code)." },
    ],
    links: [{ href: "https://tlon.io", label: "Tlon" }],
    fields: [
      { path: "ship", label: "Ship", kind: "text", required: true, placeholder: "~sampel-palnet" },
      { path: "url", label: "Ship URL", kind: "url", required: true },
      { path: "code", label: "Access code", kind: "secret", required: true },
      { path: "groupChannels", label: "Group channels", kind: "list", placeholder: "one per line" },
      { path: "dmAllowlist", label: "DM allowlist", kind: "list", placeholder: "~ship per line" },
    ],
  },
  nostr: {
    title: "Nostr",
    tagline: "Encrypted DMs over Nostr relays.",
    steps: [
      { title: "Use a key for the bot", body: "Paste the bot's private key (nsec… or hex). Make a fresh one for the bot, never your personal key." },
      { title: "Pick relays", body: "Add a few relays (wss://…) people use to reach you." },
    ],
    links: [{ href: "https://nostr.how/en/get-started", label: "Nostr basics" }],
    fields: [
      { path: "privateKey", label: "Private key", kind: "secret", required: true, placeholder: "nsec1…" },
      { path: "relays", label: "Relays", kind: "list", placeholder: "wss://relay.damus.io" },
      dmPolicy(),
      allowFrom("allowFrom", "npubs"),
    ],
  },
  line: {
    title: "LINE",
    tagline: "A LINE Messaging API channel.",
    steps: [
      {
        title: "Create a Messaging API channel",
        body: "In the LINE Developers console create a provider and a Messaging API channel.",
        link: { href: "https://developers.line.biz/console/", label: "LINE Developers console" },
      },
      { title: "Copy the credentials", body: "Basic settings › Channel secret; Messaging API › Channel access token (long-lived, Issue)." },
      { title: "Set the webhook", body: "Messaging API › Webhook URL: your public URL + the webhook path below. Turn Use webhook on." },
    ],
    links: [{ href: "https://developers.line.biz/en/docs/messaging-api/getting-started/", label: "Messaging API guide" }],
    fields: [
      { path: "channelAccessToken", label: "Channel access token", kind: "secret", required: true },
      { path: "channelSecret", label: "Channel secret", kind: "secret", required: true },
      { path: "webhookPath", label: "Webhook path", kind: "text", placeholder: "/line/webhook" },
      dmPolicy(),
      allowFrom("allowFrom", "LINE user ids"),
      groupPolicy(),
    ],
  },
  twitch: {
    title: "Twitch",
    tagline: "A chat bot in your Twitch channel.",
    steps: [
      {
        title: "Register an app",
        body: "In the Twitch developer console register an application and copy its Client ID (and secret for auto refresh).",
        link: { href: "https://dev.twitch.tv/console/apps", label: "Twitch dev console" },
      },
      {
        title: "Get a chat token",
        body: "Sign in as the bot account and generate an OAuth token with chat:read and chat:edit (e.g. twitchtokengenerator.com).",
        link: { href: "https://twitchtokengenerator.com", label: "Token generator" },
      },
    ],
    links: [{ href: "https://dev.twitch.tv/docs/irc/authenticate-bot/", label: "Authenticate a chat bot" }],
    fields: [
      { path: "username", label: "Bot username", kind: "text", required: true },
      { path: "accessToken", label: "OAuth access token", kind: "secret", required: true, placeholder: "oauth:…" },
      { path: "clientId", label: "Client ID", kind: "text" },
      { path: "channel", label: "Channel to join", kind: "text", required: true },
      { path: "clientSecret", label: "Client secret (token refresh)", kind: "secret" },
      { path: "refreshToken", label: "Refresh token", kind: "secret" },
      { path: "requireMention", label: "Only answer when @mentioned", kind: "toggle" },
      allowFrom("allowFrom", "Twitch user ids"),
    ],
  },
};

/** Generic guide for a channel plugin we have no curated steps for. */
export function genericGuide(id: string, label: string): ChannelSetupGuide {
  return {
    title: label,
    tagline: "Channel plugin",
    steps: [
      { title: "Fill in the settings", body: "Every option this channel supports is listed under All settings." },
      { title: "Test, then save", body: "Test connection checks the credentials before anything is saved." },
    ],
    links: [{ href: `https://docs.infinibot.ai/channels/${encodeURIComponent(id)}`, label: "Channel docs" }],
    fields: [],
  };
}

export function guideFor(id: string, label?: string): ChannelSetupGuide {
  return CHANNEL_SETUP_GUIDES[id] ?? genericGuide(id, label ?? id);
}
