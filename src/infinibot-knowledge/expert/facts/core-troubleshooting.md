---
pack: core
title: InfiniBot — common problems and fixes
---

## core.trouble.first-steps | Something is broken: the first checks
kind: troubleshoot
keywords: not working, broken, gateway down, diagnose, doctor, status, logs, where to start
nav: page:logs, page:logs/debug
rpc: status, health
appliesTo: desktop, cloud, selfhost

Start with **Settings › Logs**: errors there usually name the cause. From a terminal (desktop and self-host) run, in order:

`infinibot status` · `infinibot status --all` · `infinibot gateway probe` · `infinibot logs --follow` · `infinibot doctor`

`infinibot status --all` prints a report that is safe to share (no keys). For chat apps add `infinibot channels status --probe`, which spots common channel mistakes (intents, permissions, privacy mode). You can also just ask your agent: it can read InfiniBot's own status and knowledge and walk you to the fix.

## core.trouble.chat-stuck | Chat is stuck or my message sits in the queue
kind: troubleshoot
keywords: chat stuck, message queued, n queued, agent not answering, still answering, send now, resume queue, stop agent
nav: page:webchat
rpc: chat.queue.list, chat.queue.sendNow, chat.queue.resume, chat.queue.clear, chat.abort
appliesTo: desktop, cloud, selfhost

Messages you send while the agent is mid-turn are **queued**, not lost: a tray above the composer shows **N queued**. From there you can edit, reorder, **Steer** (slip it into the running turn), **Send now** (interrupt and run it next) or remove each one.

If the agent is stuck, press **Stop** (or send `stop`). Stopping also **pauses** the queue; press **Resume** to carry on. Queued messages survive a restart and run once a client reconnects. Still stuck after Stop? Start a new chat; if the gateway itself is wedged, restart InfiniBot. Long tool calls (coders, builds) can legitimately take minutes; check **Activity** first.

## core.trouble.needs-setup-glow | A sidebar entry glows ("needs setup")
kind: troubleshoot
keywords: glowing sidebar, gold ring, needs setup, red ring, setup banner, highlight pages that need setup, dashed outline
nav: page:setup, page:appearance, setup-check:models, setup-check:channels, setup-check:voice, setup-check:coders, setup-check:mobile
rpc: setup.status
appliesTo: desktop, cloud, selfhost

A glowing border means that page can't do its job yet. The page shows a slim banner saying what's missing, with a link to the fix.

- **Breathing gold ring** = needs setup (for example no model provider key, no messaging channel, no voice, no coding agent, no phone paired).
- **Warm red ring** = configured but broken (for example every stored model key was rejected).
- **Dashed hairline** = optional; dismiss it for good or snooze it for a week.

It disappears by itself about a second after you finish the setup. To hide all glows: **Appearance › Sidebar › Highlight pages that need setup**.

## core.trouble.models-missing | Model picker doesn't show my model, or "model not allowed"
kind: troubleshoot
keywords: model missing, model not in picker, model not allowed, no models, provider models missing, new model not listed
nav: control:chat/model-picker, page:apikeys, page:setup/coders
rpc: models.list, models.allowlist.add
settings: agents.defaults.models
appliesTo: desktop, cloud, selfhost

- **No key for that provider**: models appear once the provider has a working key on **Settings › API Keys**. A rejected key turns the API Keys entry red.
- **An allowlist is set**: when `agents.defaults.models` is not empty, only those provider/model ids can be picked; "model not allowed" means it's missing there. Add it or clear the list.
- **Subscription CLI**: the CLI must be installed and signed in on **Setup › Coders**; each account has its own model list.
- **Local model**: the runtime (Ollama, llama.cpp, vLLM) must be reachable and have the model downloaded.
- **Brand-new model**: an older InfiniBot may not list it yet; update the app.

## core.trouble.model-errors | 401, 402, 429 or "all models failed"
kind: troubleshoot
keywords: 401, 402, 429, invalid api key, insufficient credits, rate limit, all models failed, billing error
nav: page:apikeys, page:apikeys/usage
appliesTo: desktop, cloud, selfhost

These come from your model provider, not InfiniBot:

- **401 / invalid key**: the key was revoked or mistyped. Replace it on **Settings › API Keys**.
- **402 / billing / insufficient credits**: add credit or a payment method at the provider.
- **429 / rate limit**: too many requests or a quota window; wait, or pick another model.
- **All models failed**: the primary and every fallback errored. Check each key, or switch brain in the model picker.

**API Keys › Usage & plans** shows token use per agent, your provider plans and quota. Subscription brains (Claude, ChatGPT, Grok) hit plan usage windows instead; see the CLI brain entry.

## core.trouble.plugin-wont-enable | A plugin won't turn on or its page is missing
kind: troubleshoot
keywords: plugin won't enable, plugin locked, plugin page missing, plugin sidebar missing, plugin turned off, plugin not showing
nav: page:plugins, control:plugins/installed, control:plugins/kinglyvault-link
update: desktop
appliesTo: desktop, cloud, selfhost

- **Paid plugin with Buy · $N**: it can't be turned on without an entitlement. Connect KinglyVault (or paste a licence key) on Home › Plugins.
- **Turned off**: a disabled plugin has no sidebar entry, tools or pages. Flip its on/off switch on its plugin page; channel and provider plugins need one restart.
- **Turned on but no page**: the page renderer is compiled into the app; your desktop app is older than the plugin. Update the desktop app.
- **Health & Logs**: the plugin's page has a **Health & Logs** section that shows load errors.
- **On Cloud**: some plugins or parts are self-host only and say so.

## core.trouble.voice-silent | Voice says nothing or doesn't hear me
kind: troubleshoot
keywords: voice silent, no audio, voice not working, can't hear agent, microphone not working, stt failed, gpu busy, out of memory voice
nav: page:voice, section:setup/voice
rpc: voice.local.status, voice.local.selfTest, voice.local.restart, voice.local.gpuFix, voice.keys.status
appliesTo: desktop, cloud, selfhost

Open **Setup › Voice** and press the **self-test**; it checks listening and speaking separately.

- **A part isn't Ready**: press **Start** / **Restart** on it. Local parts show *Downloading · Starting · Warming up model · Ready · Needs attention*.
- **Graphics card full** (`gpu_busy`, CUDA out of memory): the page names what holds the GPU and offers **use the processor instead**, a **smaller speech model**, or try again later.
- **Cloud voice**: the key must pass **Test & save**; status shows only the last 4 characters and where the key came from.
- **Browser**: allow the microphone for InfiniBot's address.
- **Hey InfiniBot never triggers**: turn on **Listen for wake word**; it needs the browser's on-device recognizer.

## core.trouble.disk-guard | "Waiting for disk space" and low-disk alerts
kind: troubleshoot
keywords: disk full, low disk space, waiting for disk space, coder won't start, disk janitor, free space
settings: agents.defaults.subagents.diskGuard
update: config
appliesTo: desktop, selfhost

InfiniBot watches free disk space every 10 minutes and before each coder run:

- Below **50 GB** free it sends you one alert (repeated every 6 hours while it stays low) listing the biggest space users.
- Below **15 GB** it runs its disk janitor at once (old finished worktrees, temporary build folders) and new coder runs **wait** ("Waiting for disk space, position N…"). They start by themselves when space is back, or are refused after 30 minutes with the reason.

Free space yourself (old project folders, Docker images, downloads), or change the floors with `agents.defaults.subagents.diskGuard` (`alertFreeGb`, `pauseFreeGb`; 0 turns the pause off).

## core.trouble.memory-guard | "Waiting for memory": agents and coders queue
kind: troubleshoot
keywords: waiting for memory, coder queued, out of memory, ram full, spawn waiting, memory guard
settings: agents.defaults.subagents.maxConcurrent
appliesTo: desktop, cloud, selfhost

Each coding CLI uses a few hundred MB of RAM. When free memory drops under a safety floor, new agents and coders don't start and crash the machine; they **wait** in line ("Waiting for memory, position N: … starts by itself as soon as memory frees up") and run as soon as memory frees up.

Fix by letting running work finish, stopping runs you don't need on **Activity**, closing heavy apps, or running fewer at once (`agents.defaults.subagents.maxConcurrent`). On InfiniBot Cloud the plan's Machine size sets the limits; a bigger plan runs more coders at once.

## core.trouble.gateway-wont-start | InfiniBot won't start, port 18789 busy, or "unauthorized"
kind: troubleshoot
keywords: gateway not running, port 18789 in use, address in use, unauthorized, can't connect, keeps reconnecting, control ui won't load
nav: page:logs
appliesTo: desktop, selfhost

- **Port 18789 already in use**: another InfiniBot (or an old copy still shutting down) holds the port. Quit every InfiniBot window and the tray icon, wait a few seconds, start again. On self-host check for a second `infinibot gateway` process.
- **"unauthorized" in the control panel**: the page is using an old or wrong token or password. Open InfiniBot from the app or the link `infinibot dashboard` prints.
- **Keeps reconnecting**: the gateway is restarting (after a config change, plugin toggle or update this is normal for a few seconds). If it never settles, read **Logs**.
- **Old Node / command not found** (npm installs): install a current Node.js, or use the desktop app, which needs no Node.

## core.trouble.remote-access | Reach InfiniBot from my phone or another computer
kind: troubleshoot
keywords: remote access, phone can't connect, tailscale, magicdns, https link, access from anywhere, turn on https link
nav: section:setup/remote, control:setup/tailscale-dashboard-link, control:access/tailscale-dashboard-link, page:mobile
rpc: network.tailscale.status, network.tailscale.dashboardLink
appliesTo: desktop, selfhost

InfiniBot listens only on this computer by default. To use it from your phone or another PC, use **Setup › Remote access** (also **Team & Access**): install Tailscale on both devices, sign in to the same account, then turn on the **HTTPS link** (`tailscale serve`). You get a private `https://<machine>.<tailnet>.ts.net` address with a copy button and a QR for phones. Nothing is opened to the internet.

Phone shows "can't connect": check Tailscale is on on the phone, use the ts.net link (not `127.0.0.1`), and pair with **Mobile › Connect your phone**. Cloud workspaces don't need this: they have a public address.

## core.trouble.update-missing | An update or fix doesn't show up on my install
kind: troubleshoot
keywords: update not showing, fix not live, still old version, feature missing after update, plugin update no change
nav: page:plugins
update: desktop
appliesTo: desktop, cloud, selfhost

Work out which kind of update the change needs (see "Which update do I need?"):

- **Reload the page** first; open tabs keep old code until they reload (look for the **New version · Reload** chip).
- **Desktop**: the app updates itself every 4 hours; menu **Check for Updates…** checks now. The `.deb` build can't self-update; download the new version.
- **Plugin**: Home › Plugins › **Update** / **Update all**, then accept the restart if asked. New plugin **screens** still need the new desktop version.
- **Cloud**: changes arrive when your workspace gets the new image; accept the update notice.
- **Self-host**: update the `infinibot` npm package and restart.

## core.trouble.agent-refuses | The agent says it doesn't have access or can't do something
kind: troubleshoot
keywords: agent says no access, not allowed, tool not available, agent refuses, approval required, missing tool
nav: page:agents, modal:approvals
tools: request_approval, suggest_setup, offer_setup
appliesTo: desktop, cloud, selfhost

Usually one of these:

- **It's waiting for your approval.** Risky actions become an approval card in the **Approvals inbox** (shield in the top bar) and on Telegram. Approve and it runs.
- **The tool isn't on that agent's allowlist.** On **Agents** › the agent › **Tools**, add it, or give your main agent the owner profile.
- **It's a group chat or public channel.** Full access and orchestration are off there on purpose.
- **A plugin or connection is missing.** The agent can offer a one-click setup card in chat for the plugin, sign-in or key it needs.
- **CLI brain on its first turn after an update**: it may not see brand-new tools until the next message.
