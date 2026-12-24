/**
 * Hand-written guides for the setups that need judgment: AI brain + keys,
 * Business & Agency connections, messaging channels, phone /
 * remote access, KinglyVault link, FlyPic, Robovoice, Content Intelligence,
 * Solatrix agent access and voice. Everything else is generated from plugin
 * manifests and Learn walkthroughs (generate.ts).
 *
 * Every `target` must exist in the UI target registry (coverage test).
 */

import {
  PLANS_ACTION,
  RETRY_ACTION,
  enablePluginAction,
  namedSecretAction,
  openTargetAction,
  secretAction,
  urlAction,
} from "./roadblocks.js";
import type { GuideDef, GuidePrerequisite, Roadblock } from "./types.js";

function pluginOn(plugin: string, name: string): GuidePrerequisite {
  return {
    id: `plugin-${plugin}`,
    title: `${name} is on`,
    probe: { kind: "plugin-enabled", plugin },
    roadblock: {
      code: "plugin-disabled",
      title: `${name} is off`,
      fix: `Turn ${name} on in Plugins (the On/off switch on its card). It loads in a few seconds.`,
      actions: [enablePluginAction(plugin, name)],
    },
  };
}

const channelPlanGate: Roadblock = {
  code: "plan-gate",
  match: ["paused on free", "not on your plan", "upgrade to (use|add)"],
  title: "Your plan leaves this channel out",
  fix: "On InfiniBot Cloud's Free plan this channel is locked. Upgrade to unlock it — your saved settings stay as they are.",
  actions: [PLANS_ACTION],
};

// ── AI brain + API keys ─────────────────────────────────────────────────────

const aiBrain: GuideDef = {
  id: "ai-brain",
  title: "Connect an AI brain (API key + model)",
  summary:
    "Add a model provider key (OpenAI, Anthropic, OpenRouter, Groq…) in API keys, then pick the model your agents use.",
  keywords: [
    "api key",
    "add api key",
    "ai brain",
    "model provider",
    "connect openai",
    "connect anthropic",
    "openrouter key",
    "no api key found",
    "set up model",
    "choose model",
  ],
  covers: [
    "copilot-proxy",
    "google-antigravity-auth",
    "google-gemini-cli-auth",
    "qwen-portal-auth",
  ],
  steps: [
    {
      id: "open-keys",
      title: "API keys",
      target: "page:apikeys",
      text: "This page holds every model provider key. Keys are stored encrypted on your gateway and never shown again.",
      why: "Agents need at least one working provider key (or a signed-in CLI brain) to think.",
      check: { kind: "route", route: "/apikeys" },
    },
    {
      id: "add",
      title: "Add a key",
      target: "control:apikeys/add",
      text: "Click **+ Add credential** (the add-key button).",
      check: { kind: "click" },
    },
    {
      id: "provider",
      title: "Pick the provider",
      target: "control:apikeys/dialog/provider",
      text: "Choose who issued the key.",
      enter:
        "OpenRouter is the easiest single key for many models; Anthropic / OpenAI if you have their keys.",
      check: { kind: "manual" },
    },
    {
      id: "paste",
      title: "Paste the key",
      target: "control:apikeys/dialog/key",
      text: "Paste the whole key from the provider's console.",
      enter: "e.g. sk-… / sk-ant-… / sk-or-…  (no spaces).",
      why: "Prefer typing it here or in the secure key form — never paste keys into chat.",
      sensitive: true,
      check: { kind: "filled", minLength: 8 },
      roadblocks: [
        {
          code: "missing-key",
          title: "No key yet",
          fix: "Create one in the provider's console (OpenRouter: openrouter.ai/keys, Anthropic: console.anthropic.com, OpenAI: platform.openai.com/api-keys), or let me open the secure key form for you.",
          actions: [
            secretAction("openrouter", "Add an OpenRouter key securely"),
            urlAction("https://openrouter.ai/keys", "Get an OpenRouter key"),
          ],
        },
      ],
    },
    {
      id: "save",
      title: "Save",
      target: "control:apikeys/dialog/save",
      text: "Click **Save**. InfiniBot tests the key before storing it.",
      check: { kind: "state", probe: { kind: "model-ready" } },
      roadblocks: [
        {
          code: "invalid-key",
          title: "The provider rejected the key",
          fix: "Copy the key again (the whole thing), check it belongs to the provider you picked and that the account has credit, then Save again.",
          actions: [RETRY_ACTION],
        },
      ],
    },
    {
      id: "model",
      title: "Pick the model",
      target: "control:chat/model-picker",
      text: "Choose which model answers in chat. You can change it any time, per chat.",
      optional: true,
    },
  ],
  completion: { kind: "model-ready" },
  roadblocks: [
    {
      code: "missing-key",
      title: "No provider key yet",
      fix: "Add one through the secure key form — it's stored like Setup › AI brain and works immediately.",
      actions: [secretAction("openrouter", "Add a key securely")],
    },
    {
      code: "plan-gate",
      title: "Hosted AI needs a plan",
      fix: "On InfiniBot Cloud, hosted models come with a plan — or bring your own key (free).",
      actions: [PLANS_ACTION, secretAction("openrouter", "Use my own key")],
    },
  ],
  source: "curated",
  order: 1,
};

// ── Business & Agency connections ───────────────────────────────────────────

const businessAgency: GuideDef = {
  id: "business-agency-connections",
  title: "Business & Agency: connect revenue and add your first client",
  summary:
    "Turn on Business & Agency, connect Whop or Stripe (read-only) so every payment lands in the hub, then add a client to the CRM and pick the agency in the top bar.",
  pluginId: "business-agency",
  keywords: [
    "business and agency",
    "agency connections",
    "business connections",
    "connect stripe",
    "connect whop",
    "revenue",
    "add client",
    "crm",
    "integrations",
    "business hub",
  ],
  prerequisites: [pluginOn("business-agency", "Business & Agency")],
  steps: [
    {
      id: "hq",
      title: "Business HQ",
      target: "page:business-hq",
      text: "Your business at a glance: KPIs, setup progress and what needs you today.",
      check: { kind: "route", route: "/business-hq" },
    },
    {
      id: "revenue",
      title: "Revenue",
      target: "page:hub/revenue",
      text: "Business Hub › **Revenue** links Whop companies and Stripe accounts.",
      check: { kind: "route", route: "/hub?view=revenue" },
    },
    {
      id: "connect",
      title: "Connect Whop or Stripe",
      target: "control:hub/revenue/connect",
      text: "Click **Connect Whop or Stripe**. Keys already on this machine are offered first.",
      check: { kind: "visible", selector: '.modal[aria-label="Connect revenue"]' },
    },
    {
      id: "key",
      title: "Paste a read-only key",
      target: "control:hub/revenue/connect-key",
      text: "Whop: a company API key (apik_…) + company id (biz_…). Stripe: a **restricted** key with read access (rk_live_…).",
      why: "InfiniBot only reads — it never creates, changes or refunds anything.",
      sensitive: true,
      check: { kind: "filled", minLength: 8 },
      roadblocks: [
        {
          code: "missing-key",
          title: "No key at hand",
          fix: "Create one: Whop › Developer › API keys (company key), or Stripe › Developers › API keys › Create restricted key (read on Charges, Invoices, Subscriptions, Refunds, Disputes, Payouts, Balance). Or store it securely through me.",
          actions: [
            namedSecretAction(
              "stripe-restricted-key",
              "Store a Stripe key securely",
              "STRIPE_API_KEY",
            ),
            namedSecretAction("whop-api-key", "Store a Whop key securely", "WHOP_API_KEY"),
            urlAction("https://dashboard.stripe.com/apikeys", "Open Stripe API keys"),
          ],
        },
      ],
    },
    {
      id: "import",
      title: "Connect & import",
      target: "control:hub/revenue/connect-submit",
      text: "Click **Connect & import history** — every payment since day one is imported in the background.",
      check: { kind: "gone", selector: '.modal[aria-label="Connect revenue"]' },
      roadblocks: [
        {
          code: "invalid-key",
          match: ["401", "invalid", "unauthori", "permission"],
          title: "The provider refused the key",
          fix: "Stripe: the restricted key needs READ on Charges, Invoices, Subscriptions, Refunds, Disputes, Payouts and Balance. Whop: use a company API key (not an app key) and the matching biz_ id.",
          actions: [RETRY_ACTION],
        },
      ],
    },
    {
      id: "clients",
      title: "Clients",
      target: "page:clients",
      text: "The CRM: clients, revenue, pipeline and activity.",
      check: { kind: "route", route: "/clients" },
    },
    {
      id: "add-client",
      title: "Add a client",
      target: "control:clients/add",
      text: "Click **+ ADD**, fill name / company / email, and save. Agents can add clients for you too.",
      check: { kind: "visible", selector: '.crm-nc[role="dialog"]' },
    },
    {
      id: "agency",
      title: "Pick the agency",
      target: "plugin:business-agency/topbar/agency-selector",
      text: "Running several businesses or agencies? Switch which one you're working in here.",
      optional: true,
    },
  ],
  roadblocks: [
    {
      code: "invalid-key",
      match: ["401", "invalid api key", "unauthori", "refused"],
      title: "The provider refused the key",
      fix: "Stripe: use a RESTRICTED key with read access to Charges, Invoices, Subscriptions, Refunds, Disputes, Payouts and Balance. Whop: use a company API key (not an app key) with the matching biz_ id. Paste it again, then retry.",
      actions: [
        urlAction("https://dashboard.stripe.com/apikeys", "Open Stripe API keys"),
        RETRY_ACTION,
      ],
    },
  ],
  source: "curated",
  order: 6,
};

// ── Messaging channels ──────────────────────────────────────────────────────

const telegram: GuideDef = {
  id: "channel:telegram",
  title: "Connect Telegram",
  summary:
    "Create a bot with @BotFather, paste its token into the Telegram card, start it, then message your bot to pair your chat.",
  covers: ["telegram"],
  keywords: ["telegram", "connect telegram", "telegram bot", "botfather", "telegram token"],
  steps: [
    {
      id: "channels",
      title: "Channels",
      target: "page:channels",
      text: "Every messaging app your agents can talk through.",
      check: { kind: "route", route: "/channels" },
    },
    {
      id: "card",
      title: "The Telegram card",
      target: "control:channels/telegram",
      text: "Open the Telegram card. The guided setup walks through the bot token.",
    },
    {
      id: "token",
      title: "Paste the bot token",
      route: "/channels",
      selector: '[data-learn-id="telegram-guided-setup"]',
      text: "In Telegram, message **@BotFather** → /newbot → copy the token (123456:ABC…) and paste it here.",
      sensitive: true,
      check: { kind: "state", probe: { kind: "channel-configured", channel: "telegram" } },
      roadblocks: [
        {
          code: "missing-key",
          title: "No bot token yet",
          fix: "Open Telegram, message @BotFather, send /newbot, pick a name and username, and copy the token it gives you.",
          actions: [
            urlAction("https://t.me/BotFather", "Open @BotFather"),
            namedSecretAction(
              "telegram-bot-token",
              "Store the bot token securely",
              "TELEGRAM_BOT_TOKEN",
            ),
          ],
        },
        {
          code: "invalid-key",
          match: ["401", "unauthorized", "not found"],
          title: "Telegram rejected the token",
          fix: "Copy the token again from @BotFather (/mybots › your bot › API Token) — it has a number, a colon, then letters.",
          actions: [RETRY_ACTION],
        },
      ],
    },
    {
      id: "pair",
      title: "Say hi to your bot",
      route: "/channels",
      target: "control:channels/telegram",
      text: "Open your bot in Telegram and send it a message — that pairs your chat as the owner.",
      check: { kind: "manual" },
    },
  ],
  roadblocks: [channelPlanGate],
  source: "curated",
  order: 10,
};

const discord: GuideDef = {
  id: "channel:discord",
  title: "Connect Discord",
  summary:
    "Create a bot in the Discord Developer Portal, enable Message Content intent, invite it to your server, and paste its token.",
  covers: ["discord"],
  keywords: ["discord", "connect discord", "discord bot", "discord token"],
  steps: [
    {
      id: "card",
      title: "The Discord card",
      target: "control:channels/discord",
      text: "Discord connects through a bot you create once.",
    },
    {
      id: "token",
      title: "Paste the bot token",
      target: "control:channels/discord",
      text: "Developer Portal → **New Application** → Bot → **Reset Token** → copy. Turn on **Message Content Intent**, then invite the bot (OAuth2 › URL Generator › bot).",
      sensitive: true,
      check: { kind: "state", probe: { kind: "channel-configured", channel: "discord" } },
      roadblocks: [
        {
          code: "missing-key",
          title: "No bot token yet",
          fix: "Create an application at discord.com/developers/applications, add a Bot, reset and copy its token.",
          actions: [
            urlAction("https://discord.com/developers/applications", "Open the Developer Portal"),
            namedSecretAction(
              "discord-bot-token",
              "Store the bot token securely",
              "DISCORD_BOT_TOKEN",
            ),
          ],
        },
        {
          code: "permission",
          match: ["intent", "missing access", "50001"],
          title: "The bot can't read messages",
          fix: "Turn on Message Content Intent (Developer Portal › Bot) and make sure the bot was invited to the server with Read/Send Messages.",
          actions: [RETRY_ACTION],
        },
      ],
    },
  ],
  roadblocks: [channelPlanGate],
  source: "curated",
  order: 11,
};

const whatsapp: GuideDef = {
  id: "channel:whatsapp",
  title: "Connect WhatsApp",
  summary: "Show the QR on the WhatsApp card and scan it from WhatsApp › Linked devices.",
  covers: ["whatsapp"],
  keywords: ["whatsapp", "connect whatsapp", "whatsapp qr", "link whatsapp"],
  steps: [
    {
      id: "card",
      title: "The WhatsApp card",
      target: "control:channels/whatsapp",
      text: "WhatsApp links like WhatsApp Web — by scanning a QR.",
    },
    {
      id: "qr",
      title: "Show the QR",
      target: "control:channels/whatsapp/connect",
      text: "Click **Show QR**, then on your phone: WhatsApp › Settings › **Linked devices** › Link a device, and scan.",
      check: { kind: "state", probe: { kind: "channel-configured", channel: "whatsapp" } },
      roadblocks: [
        {
          code: "not-connected",
          match: ["qr (expired|timeout)", "logged out", "515"],
          title: "The QR expired",
          fix: "QR codes refresh every ~20 seconds. Click Show QR again and scan straight away.",
          actions: [RETRY_ACTION],
        },
      ],
    },
  ],
  roadblocks: [channelPlanGate],
  source: "curated",
  order: 12,
};

// ── Phone / remote access ───────────────────────────────────────────────────

const remoteAccess: GuideDef = {
  id: "remote-access",
  title: "Phone & remote access",
  summary:
    "Pair the InfiniBot phone app by QR and choose how it reaches this gateway (Tunnel, LAN or Tailscale).",
  keywords: [
    "remote access",
    "phone",
    "mobile app",
    "tailscale",
    "connect phone",
    "pair phone",
    "access from anywhere",
  ],
  availability: {
    cloud: false,
    note: "Self-hosted gateways. On Cloud your workspace is already reachable.",
  },
  steps: [
    {
      id: "mobile",
      title: "Phone",
      target: "page:mobile",
      text: "Everything for the phone app: pairing, connection mode and builds.",
      check: { kind: "route", route: "/mobile" },
    },
    {
      id: "pair",
      title: "Scan to pair",
      target: "control:mobile/connect-phone",
      text: "Click **Reveal QR** and scan it with the InfiniBot app. The QR holds your gateway URL + sign-in, so only show it to your own phone.",
      check: { kind: "manual" },
    },
    {
      id: "mode",
      title: "How the phone reaches you",
      target: "learn:mobile-connection-mode",
      text: "**Tunnel** works anywhere; **LAN** is fastest on the same Wi-Fi; **Tailscale** works over your private tailnet.",
      enter: "Away from home a lot? Pick Tailscale (install it on both devices) or Tunnel.",
      roadblocks: [
        {
          code: "network",
          title: "The phone can't reach the gateway",
          fix: "Same Wi-Fi for LAN; for Tailscale, both devices signed in to the same tailnet; otherwise use Tunnel.",
          actions: [RETRY_ACTION],
        },
      ],
    },
    {
      id: "url",
      title: "Gateway URL",
      target: "learn:mobile-gateway-url",
      text: "Pre-filled from this gateway. Paste a public URL (Tailscale Serve, Cloudflare Tunnel) if the phone is on another network.",
      optional: true,
    },
  ],
  source: "curated",
  order: 15,
};

// ── KinglyVault link ────────────────────────────────────────────────────────

const kinglyVault: GuideDef = {
  id: "kinglyvault-link",
  title: "Link your KinglyVault account",
  summary:
    "Link this InfiniBot to KinglyVault so purchased plugins and member perks unlock here — one sign-in, no keys.",
  covers: ["kinglyvault-relay"],
  keywords: [
    "kinglyvault",
    "kingly vault",
    "kv",
    "link kinglyvault",
    "purchases",
    "paid plugins",
    "member",
  ],
  steps: [
    {
      id: "plugins",
      title: "Plugins",
      target: "page:plugins",
      text: "Plugins and your purchases live here.",
      check: { kind: "route", route: "/plugins" },
    },
    {
      id: "link",
      title: "Connect KinglyVault",
      target: "control:plugins/kinglyvault-link",
      text: "Click **Connect** and approve in the KinglyVault tab that opens. Come back here when it says linked.",
      check: { kind: "text", match: "linked|connected" },
      roadblocks: [
        {
          code: "oauth-error",
          title: "The link didn't finish",
          fix: "Finish signing in to KinglyVault in the tab that opened (same browser), approve the device, then return here. Pop-up blocked? Allow pop-ups for this site and click Connect again.",
          actions: [RETRY_ACTION],
        },
        {
          code: "plan-gate",
          title: "That plugin needs a purchase",
          fix: "Paid plugins unlock after purchase on KinglyVault; your link then picks it up automatically.",
          actions: [PLANS_ACTION],
        },
      ],
    },
  ],
  source: "curated",
  order: 16,
};

// ── FlyPic ──────────────────────────────────────────────────────────────────

const flypic: GuideDef = {
  id: "flypic-connect",
  title: "Connect FlyPic (image & video generation)",
  summary:
    "Turn on FlyPic, open Provider settings and paste your FlyPic API token so agents can generate images and videos.",
  pluginId: "flypic",
  keywords: ["flypic", "connect flypic", "image generation", "video generation", "flypic token"],
  prerequisites: [pluginOn("flypic", "FlyPic")],
  steps: [
    {
      id: "page",
      title: "FlyPic studio",
      target: "page:flypic",
      text: "FlyPic generates images and videos with your own provider keys.",
      check: { kind: "route", route: "/flypic" },
    },
    {
      id: "settings",
      title: "Provider settings",
      route: "/flypic",
      selector: ".fp-settings > summary",
      text: "Click **Provider settings** to expand it.",
      check: { kind: "click" },
    },
    {
      id: "token",
      title: "Your FlyPic API token",
      route: "/flypic",
      selector: "[data-key]",
      text: "Paste a FlyPic API token (create one at **flypic.ai → /mcp**). It's write-only after saving.",
      sensitive: true,
      check: { kind: "filled", minLength: 8 },
      roadblocks: [
        {
          code: "missing-key",
          title: "No FlyPic token yet",
          fix: "Sign in at flypic.ai, open /mcp, create a token and paste it here — or store it securely through me.",
          actions: [
            urlAction("https://flypic.ai/mcp", "Open flypic.ai/mcp"),
            namedSecretAction(
              "flypic-api-key",
              "Store the FlyPic token securely",
              "FLYPIC_API_KEY",
            ),
          ],
        },
      ],
    },
    {
      id: "save",
      title: "Save",
      route: "/flypic",
      selector: ".fp-settings .fp-btn",
      text: "**Save** applies right away — no restart.",
      check: { kind: "click" },
    },
  ],
  roadblocks: [
    {
      code: "missing-key",
      match: ["byok", "provider key", "no .*key"],
      title: "A generation model needs its provider key",
      fix: "FlyPic is bring-your-own-key: each model uses your own provider key (e.g. fal, OpenAI). Add the key the error names.",
      actions: [secretAction("fal", "Add a fal key securely")],
    },
  ],
  // Only offered where the FlyPic plugin is installed (it is not part of the open-source build).
  requires: ["page:flypic"],
  source: "curated",
  order: 20,
};

// ── Robovoice ───────────────────────────────────────────────────────────────

const robovoice: GuideDef = {
  id: "robovoice-connect",
  title: "Connect Robovoice (cloud voice)",
  summary:
    "Point InfiniBot at Robovoice cloud or your own stack, paste the edge token, test the connection and map agents to characters.",
  pluginId: "robovoice",
  keywords: ["robovoice", "cloud voice", "connect robovoice", "edge token", "voice characters"],
  prerequisites: [pluginOn("robovoice", "Robovoice")],
  steps: [
    {
      id: "page",
      title: "Robovoice",
      target: "learn:robovoice-header",
      text: "Where cloud voice is connected and agents get their characters.",
      check: { kind: "route", route: "/robovoice" },
    },
    {
      id: "url",
      title: "Robovoice URL",
      target: "learn:robovoice-url",
      text: "Cloud: **https://robovoice.io**. Self-hosted: usually http://<host>:3011.",
      check: { kind: "filled" },
    },
    {
      id: "token",
      title: "Edge token",
      target: "learn:robovoice-secret-edgeToken",
      text: "Run **robovoice login** in the Robovoice CLI and paste the rve_… edge token.",
      sensitive: true,
      check: { kind: "filled", minLength: 8 },
      roadblocks: [
        {
          code: "missing-key",
          title: "No edge token yet",
          fix: "Install the Robovoice CLI, run `robovoice login`, and copy the rve_… token it prints.",
          actions: [namedSecretAction("robovoice-edge-token", "Store the edge token securely")],
        },
      ],
    },
    {
      id: "test",
      title: "Test connection",
      target: "learn:robovoice-test",
      text: "**Test connection** checks health and the character list; **Save** stores the settings.",
      check: { kind: "manual" },
      roadblocks: [
        {
          code: "network",
          title: "Robovoice can't be reached",
          fix: "Check the URL (https for cloud), that a self-hosted stack is running, then test again.",
          actions: [RETRY_ACTION],
        },
      ],
    },
    {
      id: "mapping",
      title: "Map agents to characters",
      target: "learn:robovoice-mapping-table",
      text: "Pick a character for each agent — saved instantly.",
      optional: true,
    },
  ],
  // Only offered where the Robovoice plugin is installed.
  requires: ["plugin:robovoice/enable"],
  source: "curated",
  order: 21,
};

// ── Content Studio / Intelligence ───────────────────────────────────────────

const contentIntel: GuideDef = {
  id: "content-intel-connect",
  title: "Content Intelligence: bring in your reels",
  summary:
    "Open Content Studio › Intelligence and import your Instagram reels (Meta Business Suite CSV) so agents can score and learn from them.",
  pluginId: "content-studio",
  keywords: [
    "content intelligence",
    "content intel",
    "import reels",
    "instagram csv",
    "content studio",
    "connect instagram",
  ],
  prerequisites: [pluginOn("content-studio", "Content Studio")],
  steps: [
    {
      id: "pages",
      title: "Content Studio",
      target: "page:content-pages",
      text: "Pages and Intelligence live here.",
      check: { kind: "route", route: "/content-pages" },
    },
    {
      id: "intel",
      title: "Open Intelligence",
      route: "/content-pages",
      selector: 'a.host-subtabs__tab[data-host-view="intel"]',
      text: "Click **Intelligence**.",
      check: { kind: "click" },
    },
    {
      id: "start",
      title: "Start with your data",
      target: "learn:content-intel-onboarding",
      text: "Until you import reels, this is the starting point.",
    },
    {
      id: "import",
      title: "Import an Instagram CSV",
      target: "learn:content-intel-import",
      text: "Export reels as CSV from **Meta Business Suite**, then import it here by its file path on the gateway machine.",
      roadblocks: [
        {
          code: "not-connected",
          match: ["enoent", "no such file", "not found"],
          title: "The file isn't on the gateway machine",
          fix: "The path must exist on the computer running InfiniBot (not your phone). Copy the CSV there and use its full path.",
          actions: [RETRY_ACTION],
        },
      ],
    },
  ],
  source: "curated",
  order: 22,
};

// ── Solatrix agent access ───────────────────────────────────────────────────

const solatrix: GuideDef = {
  id: "solatrix-agent-access",
  title: "Solatrix: let agents use your wallets safely",
  summary:
    "Turn on Solatrix, choose the agent access mode (Off / Read-only / Trade with approval / Full), and set limits.",
  pluginId: "solatrix",
  keywords: [
    "solatrix",
    "agent access",
    "wallet access",
    "let agent trade",
    "read my wallet",
    "solana",
  ],
  prerequisites: [pluginOn("solatrix", "Solatrix")],
  steps: [
    {
      id: "access",
      title: "Agent access",
      target: "plugin:solatrix/settings/agent-access",
      text: "Decide what agents may do with your wallets.",
    },
    {
      id: "mode",
      title: "Pick the mode",
      target: "control:solatrix/agent-access/mode",
      text: "**Read-only** lets agents see balances. **Trade with approval** makes every trade wait for your OK.",
      enter: "Start with Read-only.",
      check: { kind: "click" },
    },
    {
      id: "limits",
      title: "Limits",
      target: "control:solatrix/agent-access/limits",
      text: "Caps per trade and per day.",
      optional: true,
    },
  ],
  // Only offered where the Solatrix plugin is installed.
  requires: ["plugin:solatrix/enable"],
  source: "curated",
  order: 23,
};

// ── Voice ───────────────────────────────────────────────────────────────────

const voice: GuideDef = {
  id: "voice-setup",
  title: "Set up voice",
  summary: "Turn on local voice (default) or pick a provider, then talk to your agents.",
  covers: ["voice-call"],
  keywords: ["voice", "set up voice", "talk to agent", "microphone", "wake word", "tts"],
  steps: [
    {
      id: "page",
      title: "Voice",
      target: "page:voice",
      text: "Talk to your agents. Local voice runs on your computer and is the default.",
      check: { kind: "route", route: "/voice" },
    },
    {
      id: "setup",
      title: "Voice setup",
      target: "learn:voice-setup-card",
      text: "Pick local voice (free, private) or a cloud provider.",
    },
    {
      id: "provider",
      title: "Speech provider",
      target: "learn:voice-provider",
      text: "Which engine hears and speaks.",
      optional: true,
    },
  ],
  completion: { kind: "setup-ready", check: "voice" },
  roadblocks: [
    {
      code: "permission",
      match: ["notallowederror", "microphone", "permission denied"],
      title: "The browser blocked the microphone",
      fix: "Click the lock/camera icon in the address bar, allow the microphone for this site, then reload.",
      actions: [RETRY_ACTION],
    },
  ],
  source: "curated",
  order: 3,
};

export const CURATED_GUIDES: GuideDef[] = [
  aiBrain,
  voice,
  businessAgency,
  telegram,
  discord,
  whatsapp,
  remoteAccess,
  kinglyVault,
  flypic,
  robovoice,
  contentIntel,
  solatrix,
];
