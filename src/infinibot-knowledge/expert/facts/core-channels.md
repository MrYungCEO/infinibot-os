---
pack: core
title: InfiniBot — chat channels (Telegram, Discord, WhatsApp…)
---

## core.channels.overview | Which chat apps InfiniBot can talk on
kind: concept
keywords: channels, messaging apps, telegram, discord, whatsapp, slack, signal, imessage, teams, matrix, connect a chat app
nav: page:channels, nav:sidebar/channels, setup-check:channels
appliesTo: desktop, cloud, selfhost

Your agents can answer on chat apps through **channels**: Telegram, Discord, WhatsApp, Slack, Signal, iMessage (and BlueBubbles), Google Chat, LINE, Matrix, Mattermost, Microsoft Teams, Nextcloud Talk, Nostr, Twitch, Zalo and Tlon. Each uses **your own** bot or account; InfiniBot doesn't provide a shared bot.

Connect them on **Settings › Channels**: each app has a card to connect, configure and probe it. Until one is connected the sidebar shows the soft "needs setup" glow for **Messaging channel**. **Channels › Inbox** collects threads from every connected channel in one place, with replies and draft approvals.

## core.channels.telegram-setup | Connect a Telegram bot (guided setup)
kind: howto
keywords: telegram setup, botfather, telegram token, connect telegram bot, found you, telegram test message
nav: page:channels, control:channels/telegram
rpc: telegram.setup.verify, telegram.setup.capture.start, telegram.setup.confirm, telegram.setup.test
settings: channels.telegram.botToken, channels.telegram.dmPolicy
appliesTo: desktop, cloud, selfhost

On **Settings › Channels › Telegram** the wizard walks you through it:

1. **Create your bot** with @BotFather (`/newbot`) and paste the token (a number, a colon, then about 35 letters and digits).
2. **Check the token**: InfiniBot shows the bot's name and @username.
3. **Find you**: open the `t.me/<bot>?start=…` link (or QR) and press **Start**. InfiniBot shows "Found you"; confirming makes you the owner and default chat. Someone else messaging the bot during setup can't claim it.
4. **Test**: sends "✅ InfiniBot is connected".

The bot starts without a manual restart. The token is never shown back in full or logged.

## core.channels.telegram-silent | Telegram bot doesn't answer
kind: troubleshoot
keywords: telegram bot silent, telegram not responding, bot doesn't reply, telegram stopped working, sendMessage failed, setMyCommands failed
nav: page:channels, control:channels/telegram, page:logs
rpc: telegram.setup.summary, telegram.setup.test
appliesTo: desktop, cloud, selfhost

Check in this order:

- **Are you approved?** By default unknown senders get a pairing code and are ignored until approved (see the pairing entry). Commands like `/status` need approval too, even in open groups.
- **Is the channel running?** Settings › Channels › Telegram shows its status; **Send a test** proves the bot can post.
- **Another app owns the bot.** One token can only be polled by one program. If the wizard says the bot is on another app's webhook, use **Disconnect the other app**; if another program is polling it, stop that program (or the other InfiniBot).
- **Network**: `setMyCommands failed` or `sendMessage` errors in **Logs** usually mean blocked HTTPS/DNS to `api.telegram.org` or broken IPv6. Fix IPv6 or force IPv4, then restart.
- Cloud Free has no Telegram.

## core.channels.telegram-groups | Telegram bot ignores messages in a group
kind: troubleshoot
keywords: telegram group, privacy mode, setprivacy, bot only answers mentions, group messages ignored, requireMention
nav: control:channels/telegram
appliesTo: desktop, cloud, selfhost

Telegram bots start in **Privacy Mode** and only see some group messages. To let the bot see everything, either:

- in @BotFather send `/setprivacy` → **Disable**, then **remove and re-add** the bot to the group (Telegram requires this), or
- make the bot a group **admin**.

Also check the group is allowed: if you limited groups, it must be listed (or `"*"`). To answer without being mentioned, the group needs `requireMention: false` in its config; the `/activation always` command only lasts for the session. The setup wizard's **add a group** step uses a `?startgroup=` link and saves the group for you.

## core.channels.discord-setup | Connect a Discord bot
kind: howto
keywords: discord setup, discord bot token, message content intent, server members intent, invite bot, discord developer portal
nav: page:channels, control:channels/discord
settings: channels.discord.token, channels.discord.dm.policy, channels.discord.intents.guildMembers
appliesTo: desktop, cloud, selfhost

1. In the Discord Developer Portal create an application and a **Bot**, then **Reset Token** and copy it.
2. Under **Bot › Privileged Gateway Intents** turn on **Message Content Intent** (required) and **Server Members Intent** (recommended). Presence isn't needed.
3. Paste the token on **Settings › Channels › Discord**.
4. Invite the bot to your server with message permissions (a private server is fine if you only want DMs).
5. DM the bot: you get a pairing request to approve (see the pairing entry).

For a fully managed server (welcome, moderation, tickets) use the **Community Manager** plugin, which runs this setup as a guided wizard.

## core.channels.discord-silent | Discord bot is online but never replies
kind: troubleshoot
keywords: discord bot not replying, used disallowed intents, discord silent, discord no response in channel, discord dm not working
nav: control:channels/discord, page:logs
settings: channels.discord.dm.policy
appliesTo: desktop, cloud, selfhost

- **"Used disallowed intents"** or connects but never reacts: turn on **Message Content Intent** (and Server Members Intent) in the Developer Portal, then restart.
- **Silent in a server channel**: the bot lacks View / Send / Read History there, your config requires a mention, or the server/channel isn't on the allowlist. By default servers are allowlist-only once you configure Discord: add the server under guilds or set the group policy to open.
- **DMs don't work**: you haven't been approved yet (pairing), or DMs are disabled.
- **Cloud Starter**: Discord only answers while the workspace is awake; it can't wake a sleeping Machine.

Run `infinibot channels status --probe` for automatic checks.

## core.channels.pairing | Someone DMed your bot: approve the access request (no terminal)
kind: howto
keywords: pairing request, approve pairing, access request, pairing code, discord pairing, telegram pairing, does not support pairing, new user dm
nav: page:channels, modal:approvals, control:topbar/approvals
rpc: channels.pairing.list, channels.pairing.approve, channels.pairing.deny
tools: channel_access
appliesTo: desktop, cloud, selfhost

With the default DM policy **pairing**, a stranger who DMs your bot gets a code and waits. You no longer need the terminal: the request appears at once as an approval card in the **Approvals inbox** (top bar), on **Settings › Channels › Pending access requests**, at the top of your chat, on your phone, and in Telegram with **Approve / Deny** buttons. Approving adds the person to that channel's approved list and tells them.

Requests expire after **1 hour**; the person just messages the bot again for a new one. Agents can't approve on their own: only you can. The old `infinibot pairing approve <channel> <code>` still works.

## core.channels.dm-policy | Who may DM the bot: pairing, allowlist or open
kind: concept
keywords: dm policy, allowlist, allowFrom, open dms, who can message bot, remove approved user, block user
nav: page:channels
rpc: channels.allowlist.get, channels.allowlist.add, channels.allowlist.remove
settings: channels.telegram.dmPolicy, channels.discord.dm.policy, channels.whatsapp.dmPolicy
update: config
appliesTo: desktop, cloud, selfhost

Each channel card on **Settings › Channels** has a DM access section:

- **Pairing** (default): unknown people get a code and you approve them once.
- **Allowlist**: only listed user ids or usernames get answers; everyone else is ignored.
- **Open**: anyone can talk to the bot. Use with care: every message runs your agent and costs you model usage.

The same section lists the people you already approved, with remove. For Telegram use the numeric user id (the bot's own username is not a user). Changes apply without a restart.

## core.channels.telegram-approvals | Approve agent requests from Telegram
kind: howto
keywords: telegram approvals, approve from phone, approval buttons, approval_required, approve in telegram
nav: modal:approvals, control:topbar/approvals
rpc: approvals.list, approvals.resolve
tools: request_approval, wait_approval
appliesTo: desktop, cloud, selfhost

When an agent wants to do something risky (restart the gateway, change config, delete something, message many people, change trading risk, import a transfer), it asks first. The request appears in the **Approvals inbox** in the top bar and, when a Telegram bot is connected with you as owner, as a Telegram message with **Approve / Deny** buttons. The same goes for channel pairing requests.

Approving in either place counts; the agent then repeats the exact same call once. Each approval covers only that one call. Only a person can approve, never an agent.

## core.channels.whatsapp | Link WhatsApp with a QR code
kind: howto
keywords: whatsapp link, whatsapp qr, linked devices, whatsapp logout, relink whatsapp
nav: control:channels/whatsapp, control:channels/whatsapp/connect
settings: channels.whatsapp.dmPolicy
appliesTo: desktop, cloud, selfhost

On **Settings › Channels › WhatsApp** press **Connect (Show QR)**. On your phone open WhatsApp › **Linked Devices** › **Link a Device** and scan it; it links by itself. **Relink** starts over with a fresh code, **Wait for scan** keeps watching, **Logout** unlinks.

WhatsApp links as a device of your own number (not a bot token). The link must stay connected, so on InfiniBot Cloud it needs an always-on plan (Pro or higher); Starter and Free refuse it with the reason. On the terminal: `infinibot channels login`.

## core.channels.cloud | Channels on InfiniBot Cloud
kind: deployment
keywords: cloud telegram, cloud discord, cloud whatsapp, cloud channels plan, starter telegram wake
nav: page:channels
appliesTo: cloud

Cloud workspaces connect **your own** bots in onboarding or Settings › Channels; tokens are stored in your workspace only.

- **Telegram**: every paid plan. On Starter a message wakes the sleeping workspace (webhook); always-on plans poll 24/7. Hosted Free has no Telegram or Slack.
- **Discord / Slack**: 24/7 on always-on plans; on Starter only while awake.
- **WhatsApp**: Pro and higher only.

Unknown senders go through pairing like everywhere else, and access requests appear in your Approvals inbox.

## core.channels.one-bot-one-instance | One bot token can only run on one InfiniBot
kind: limitation
keywords: same bot two pcs, bot token conflict, bot stopped after copy, 409 conflict, telegram terminated by other getUpdates, duplicate bot
nav: page:channels
appliesTo: desktop, cloud, selfhost

A Telegram, Discord or Slack bot token can only be connected to **one** running InfiniBot at a time. Two instances on the same token fight over messages and one stops receiving.

That's why **Copy to another PC** brings bots across **switched off**, and **Move to another PC** turns them off on the old PC only after the new PC has them. To switch a bot later, open Backup & Transfer on the instance that should take over. If you run a second instance (a test PC, a Cloud workspace), give it its own bot from @BotFather or the Discord Developer Portal.
