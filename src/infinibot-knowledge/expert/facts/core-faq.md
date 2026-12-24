---
pack: core
title: InfiniBot — frequent questions (verified against code and docs)
---

## core.transfer.not-copied | What does NOT come along when you move or copy to another PC
kind: limitation
keywords: what doesn't transfer, not copied, left behind, machine bound, re-pair devices, browser extension pair again, not moved
nav: page:transfer
appliesTo: desktop, cloud, selfhost

Anything tied to the machine is re-created on the new PC instead of copied: logs and caches, browser and Chrome profiles, **paired devices and push tokens**, **federation peers**, the **browser extension pairing** (pair the extension and your devices again), running coder/CLI sessions, Python venvs, whisper voice models, local runtimes and old backups. Paid and marketplace plugins are not copied as code: the new PC downloads them again through the marketplace, so your licence applies there. LIVE trading arrives switched off until you re-arm it on the new PC. Everything else (agents, chats, memory, notes, settings, plugin data, logins) comes along.

## core.transfer.what-to-include | Choosing what goes: Everything, Essentials, Settings only or single components
kind: howto
keywords: move one agent, only some, partial transfer, choose components, essentials, settings only, single agent, merge replace skip
nav: page:transfer
rpc: transfer.components, transfer.export, transfer.import.apply
appliesTo: desktop, cloud, selfhost

A transfer works on components, not on single agents: there is **no per-agent selector**, and the Agents component carries all agents (with their chats). You choose **Everything**, **Essentials**, **Settings only**, or pick individual components (for example notes, memory, plugin data). On import each component can be **merged**, **replaced** or **skipped**, so you can bring settings over without overwriting what the new PC already has.

## core.channels.pairing-not-supported | "Channel discord does not support pairing" when approving a code
kind: troubleshoot
keywords: does not support pairing, approve discord code error, pairing cli error, channel discord pairing
nav: page:channels
tools: channel_access
update: desktop
appliesTo: desktop, cloud, selfhost
since: InfiniBot 2026-11-15 update

That message came from a bug in the pairing command, fixed in the 2026-11-15 update. **Update InfiniBot** (Cloud workspaces got the fix with their update). After updating, approve without any command line: **Settings › Channels › Pending access requests**, or the Approve card in the Approvals inbox / Telegram. Pairing codes expire after 1 hour — if it expired, ask the person to DM the bot again for a fresh code.

## core.plans.cloud-starter-plugins | Cloud Starter only allows a basic plugin set
kind: plan
keywords: starter plan, can't enable infinitrade on cloud, plugin not allowed on plan, upgrade plan, plugin blocked starter, cloud plan plugins
appliesTo: cloud

InfiniBot Cloud workspaces are gated by their plan. **Starter** allows only a basic set of plugins: **Business & Agency, Discipline, Products, HoloCanvas and Whiteboard**. Paid plugins such as **Infinitrade** need a higher Cloud plan or an entitlement (for example the KinglyVault CEO plan, which includes every paid plugin). Upgrade under **Usage & plans** in the Cloud app. Self-hosted and desktop installs aren't plan-gated this way.

## core.plans.free-vs-paid-plugins | Which first-party plugins are free and which are paid
kind: plan
keywords: is it free, paid plugin, free plugin, community manager price, plugin price, which plugins cost
nav: page:plugins

Free first-party plugins: **Community Manager, Business & Agency, Content Studio, HoloCanvas, Discipline, Whiteboard**. Paid (one-time purchase, or included with an entitlement such as the KinglyVault CEO plan): **Infinitrade, Solatrix, OmniClinic, Droid Swarm, InfiniCode, Products and FlyPic**. A paid plugin's card in Home › Plugins shows **Buy · $X**, or **Included with your CEO plan** when you're entitled.

## core.plans.payments-whop | Paying for plans and plugins (Whop, not Stripe)
kind: plan
keywords: stripe, pay, credit card, billing, checkout, whop, payment method, invoice
appliesTo: cloud, desktop

InfiniBot plans and plugin purchases go through **Whop checkout**, not Stripe, and there is no card form inside the app's settings. Choose or upgrade a plan under **Usage & plans** (it sends you to Whop); paid plugins use their **Buy** button in Home › Plugins.

## core.update.plugin-updates | How plugin updates work (chip, Versions, auto-update, schedule)
kind: howto
keywords: update a plugin, plugin update, check for updates, update automatically, roll back plugin, update chip, how often updates checked
nav: page:plugins
settings: plugins.updates.intervalHours
update: plugin

Open **Home › Plugins**. An available update shows as a green **Update x.y.z** chip on the plugin's card and as a count on the **Installed** tab. In the plugin's **Versions** section you see the changelog and **Update to x.y.z** / **Roll back to x.y.z** / **Check now**, plus an **Update automatically** switch (`plugins.entries.<id>.autoUpdate`). InfiniBot checks about **90 seconds after start and then every 12 hours** (`plugins.updates.intervalHours`); **Check for updates** checks now. Enabling a plugin always resolves to the latest version first. Plugin screens that are new in an update can also need a newer desktop app.

## core.update.which-version | Which version am I running?
kind: howto
keywords: what version, my version, version number, about infinibot, plugin version, check version
nav: page:plugins
tools: infinibot_state

Desktop app: **About InfiniBot** in the app/tray menu shows the InfiniBot version. A plugin's version is in its **Versions** section in Home › Plugins (installed version and where it came from). An assistant should read these from the live install (infinibot_state / the plugin page), not assume.

## core.deploy.no-desktop-only-plugins | Are there desktop-only plugins?
kind: deployment
keywords: desktop only plugin, works only on desktop, plugin cloud support, self host only features
appliesTo: desktop, cloud, selfhost

There are **no desktop-only plugins**: every plugin runs wherever InfiniBot runs. What differs is features that need your own machine: on Cloud, things that need local programs, a GPU, a local folder or LAN hardware are self-host only (for example Droid Swarm needs phones on your own LAN/tailnet), and paid plugins depend on the Cloud plan. Separately, new plugin *screens* reach the desktop app with a desktop update.

## core.voice.call-transcripts | Where voice-call transcripts go
kind: concept
keywords: voice call transcript, where did my call go, call history, call log, voice session
nav: page:voice

A call that's bound to a chat goes into that chat. A local call to an agent that isn't bound to a chat lands in that agent's **contact chat**, so the transcript appears in its normal chat history. If the Voice page's CLI session routing is turned on, unbound calls can go to the CLI session instead.

## core.agents.agent-cli-switcher | Switching one chat between the agent and a coding CLI
kind: howto
keywords: switch chat to claude code, agent cli switcher, use codex in chat, cli brain in chat, composer switch
nav: page:webchat

Use the **Agent | CLI** switcher in the chat composer (web and mobile). It switches that chat between the InfiniBot agent and a signed-in coding CLI (Claude Code, Codex, Gemini, OpenCode, Grok). The CLI must be installed and signed in (Settings › Setup › Coders).

## core.browser.install-extension | Let InfiniBot control your Chrome (Browser Relay extension)
kind: howto
keywords: control my chrome, browser extension, load unpacked, chrome extensions, browser relay, connect browser
nav: page:browser
tools: browser_connect
appliesTo: desktop, selfhost

Load the **InfiniBot Browser Relay** extension in your Chrome: the setup step (or the Browser page) shows the extension folder with an **Open folder** button and the steps — open **chrome://extensions**, turn on Developer mode, **Load unpacked**, pick that folder. It shows when it's connected and pairs automatically; then agents can drive your tabs. Ask your agent "control my browser" and it offers a one-click connect card.

## core.trouble.windows-spawn-einval | Codex/OpenCode won't start on Windows: "spawn EINVAL"
kind: troubleshoot
keywords: spawn einval, codex windows, opencode windows, cmd shim, coder won't start windows
update: desktop
appliesTo: desktop, selfhost
since: InfiniBot 2026.10.29

Fixed in **InfiniBot 2026.10.29**: the `.cmd` shims these CLIs install on Windows are now resolved and run directly. Update InfiniBot to 2026.10.29 or newer.

## core.trouble.what-to-check-first | Something's broken — what to check first
kind: troubleshoot
keywords: something broken, first check, nothing works, health, logs, restart gateway
nav: page:logs

1) Settings › Logs (the gateway log) for the actual error. 2) Home › Plugins › the plugin's **Health & Logs** if it's plugin-related. 3) The setup glow / banner — a "needs setup" check tells you what's missing. 4) If a change needs it, **restart the gateway** (desktop: restart the app). 5) Make sure you're on the latest app and plugin versions. Ask your agent: it can read the live state and logs for you.

## core.plugins.old-version-on-enable | Turned a plugin on but it loaded an old version
kind: troubleshoot
keywords: old version loaded, plugin outdated after enable, enable loads old version
nav: page:plugins
update: plugin
since: 2026-11-07

Since the 2026-11-07 fix, enabling a plugin resolves to the **latest** version before it loads, and available updates show at the top of Plugins. If you still see an old version: open the plugin's **Versions** section, press **Check now**, then **Update**. Some plugin parts (channels, model providers) need one gateway restart to switch over.

## core.trick.no-such-feature | When a requested setting or feature doesn't exist
kind: concept
keywords: does it exist, is there a setting, is there a mode, unlock, hidden setting

If infinibot_help returns nothing that matches a named setting, button or mode, treat it as not existing in InfiniBot: say so plainly ("there's no such setting") and offer the closest real option from the knowledge you did get. Never describe a control you can't find in the knowledge.

## core.voice.no-cloud-voice-service | No InfiniBot cloud voice service (Robovoice was removed)
kind: limitation
keywords: robovoice, voice credits, buy voice credits, clone my voice, cloud voice service, voice sign in, voice subscription
nav: section:setup/voice
appliesTo: desktop, cloud, selfhost

There is **no InfiniBot cloud voice service**, sign-in, device linking or credit balance: the Robovoice plugin was **removed in November 2026**. Voice runs either **locally** (private, free: Setup › Voice › Local voice) or with **a cloud provider you hold a key for** (OpenAI, ElevenLabs, Cartesia, Groq, Deepgram — keys in InfiniBot's API keys). Voice cloning, if you want it, comes from your own provider account (for example ElevenLabs), not from InfiniBot.

## core.voice.gpu-busy | Voice stopped: "CUDA out of memory" / gpu_busy
kind: troubleshoot
keywords: cuda out of memory, gpu_busy, voice stopped working, speech to text fails, vram full, graphics card full
nav: section:setup/voice
appliesTo: desktop, selfhost

Your graphics card is full: speech-to-text answers **503 gpu_busy** and the message says which processes hold the GPU. **Setup › Voice** shows the ways out as buttons: **Use the processor instead** (built-in engine on the CPU), **Use a smaller speech model** (about 0.5 GB instead of 1.6 GB), or **Try again** once the other job has freed the GPU. You can also free VRAM by stopping a local model or another GPU app, or switch speech-to-text to a cloud provider key.

## core.plugins.update-keeps-data | Updating a plugin keeps its data and settings
kind: concept
keywords: will updating wipe my settings, update lose data, plugin update keeps settings, rollback plugin, previous version kept
nav: page:plugins
update: plugin

No — an update swaps the plugin's code only. Kept: the plugin's data (`plugin-data/<id>/`, e.g. copier sources, routes, journal), whether it's on, its settings (`plugins.entries.<id>.config`), the permissions you granted or revoked, and contribution switches/appearance. The previous version is kept for rollback (**Roll back to x.y.z** in the plugin's Versions section).

## core.content.instagram-analysis | Analysing your Instagram posts (Content intelligence)
kind: howto
keywords: analyse instagram posts, what's working, instagram csv, reel stats, score posts, transcribe reels
nav: page:content-intel, learn:content-intel-import

Use **Content Studio › Content intelligence**. Start by importing an **Instagram CSV**: export your reels as CSV from Meta Business Suite, then import it (by file path on the gateway machine, optionally for one account). It then scores and transcribes the posts; connected accounts and YouTube in the header add more sources. The CMO agent can use the results in chat.
