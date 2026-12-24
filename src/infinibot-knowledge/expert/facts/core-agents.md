---
pack: core
title: InfiniBot — agents, brains, voice, mobile and built-in features
---

## core.agents.brains | AI brains: API models, your subscription CLI, or local models
kind: concept
keywords: ai brain, which model, api key, subscription, claude code brain, chatgpt brain, grok brain, local model, ollama, llama.cpp
nav: page:apikeys, page:setup/coders, control:coders/cli-routing, control:chat/model-picker
appliesTo: desktop, cloud, selfhost

An agent's "brain" is the model that answers. Three kinds:

- **API models**: add a key on **Settings › API Keys** (OpenAI, Anthropic, xAI, OpenRouter…). Usage bills your provider account.
- **Your subscription through its CLI** ("Use my subscription"): Claude (Claude Code), ChatGPT (Codex CLI), Grok (Grok Build), a Google account (Gemini CLI) or OpenCode. No API key; your plan pays.
- **Local models** on your own GPU: Ollama, llama.cpp, vLLM, LM Studio. Desktop or self-host only.

Pick per chat with the model picker in the chat sidebar, per agent on the Agents page (**Model** tab), or globally in onboarding's **AI brain** step.

## core.agents.cli-routing | Use my subscription (Claude, ChatGPT, Grok, Gemini) instead of an API key
kind: howto
keywords: use my subscription, cli routing, claude pro, chatgpt plus, supergrok, gemini cli, no api key, signed out, usage limit
nav: page:setup/coders, control:coders/cli-routing
rpc: cliRouting.status, cliRouting.set, cliRouting.login
settings: cliRouting.providers, cliRouting.models, cliRouting.fallbackToApi, cliRouting.failover, cliRouting.tools, cliRouting.allTraffic
update: config
appliesTo: desktop, cloud, selfhost

In onboarding **AI brain** ("Which of these do you already have?") pick a card: InfiniBot installs the CLI if needed (no admin rights), opens the sign-in, sends one test message and switches on. Later: **Setup › Coders › Use my subscription** sets the order, per-account model, per-agent overrides, **Fall back to my API model** and **let it use InfiniBot tools**. **Use it for everything** routes every turn (channels, voice, sub-agents, cron) through the CLIs.

The picked CLI answers alone by default; if it fails you see its error. **Fail over to the next CLI** is opt-in. Changes apply on the next turn, no restart. Google Antigravity isn't supported; use the Google account card.

## core.agents.cli-signed-out | CLI brain says signed out or usage limit reached
kind: troubleshoot
keywords: claude signed out, codex login, usage limit, plan limit reached, cli not installed, grok login, reconnect cli
nav: page:setup/coders, control:coders/claude-code, control:coders/codex, control:coders/grok-build
rpc: cliRouting.status, cliRouting.login
appliesTo: desktop, cloud, selfhost

Subscription brains depend on the CLI staying signed in and your plan's quota.

- **Signed out / auth error**: open **Setup › Coders**, find the CLI's card and sign in again (Grok Build uses a device code shown in the sign-in box).
- **Usage limit reached**: your Claude / ChatGPT / Grok plan hit its window. Wait for it to reset, switch the chat to another brain in the model picker, or turn on **Fall back to my API model** (needs an API key) or **Fail over to the next CLI**.
- **Not installed / outdated**: **Setup › Coders** shows outdated or broken CLIs at the top with **Update all**.

## core.agents.local-models | Local models on your GPU (Ollama, llama.cpp, vLLM)
kind: howto
keywords: local model, ollama, llama.cpp, vllm, gpu, vram, offline model, private model, model swap
nav: page:federation/ollama, control:chat/model-picker
rpc: localRuntimes.status, localRuntimes.start, localRuntimes.stop, localRuntimes.models
appliesTo: desktop, selfhost

Local models run on your own graphics card, so nothing leaves the machine. Ollama is found automatically at its usual address; other servers (llama.cpp, vLLM, LM Studio) are added as providers with their own address.

With one GPU and several model servers, InfiniBot's **local runtime manager** starts and stops them on demand: picking a model on a stopped runtime swaps the GPU instead of failing. It refuses up front, with a clear error, when other programs leave too little VRAM; it never stops processes it doesn't manage. **Federation › Ollama** shows server status, GPU/VRAM gauges and per-model load / unload. Not available on InfiniBot Cloud.

## core.agents.model-picker | Choosing a model per chat and per agent
kind: howto
keywords: model picker, change model, switch brain, thinking level, pin model, agent model, default model
nav: control:chat/model-picker, page:agents
rpc: models.list
appliesTo: desktop, cloud, selfhost

- **This chat only**: the **model picker** in the chat sidebar (model and thinking level). A model picked in a chat wins for that chat, even with subscription routing on.
- **One agent**: **Agents** › pick the agent › **Model** tab. "Default" inherits the global model; changes save straight away.
- **Everyone**: the default model in Setup (onboarding's AI brain step).

Sub-agents, cron jobs and voice can each pin their own model. If a model is missing from the picker, see the troubleshooting entry for missing models.

## core.agents.subagents | Agents that start other agents and coders (orchestration)
kind: concept
keywords: sub-agents, spawn agents, orchestration, coders, claude_coder, parallel agents, fan out, spawn depth, agent mesh
nav: page:agents, page:activity, page:mesh, control:topbar/coder
tools: sessions_spawn, claude_coder, codex_coder, grok_coder, opencode_coder
settings: agents.defaults.subagents.maxDepth, agents.defaults.subagents.maxChildrenPerSession, agents.list[].tools.orchestration.enabled, agents.list[].tools.orchestration.sharedRooms
appliesTo: desktop, cloud, selfhost

Every agent can hand work to other agents and to coding CLIs (Claude Code, Codex, OpenCode, Grok Build…), and sub-agents may spawn their own. Defaults: up to **3 levels deep** and **12 children** per session (`agents.defaults.subagents.maxDepth` / `maxChildrenPerSession`). Orchestration is off in shared rooms (group chats, public channels) unless that agent's `agents.list[].tools.orchestration.sharedRooms` is on.

Watch them on **Activity** (a live card per run, pause / stop) and **Agent Mesh**. **Reviews › Oversight** shows each finished run with a verified, unverified or failed verdict: only trust verified. The top-bar **Coding backend** picks which CLI sub-agents use by default. Cloud plans cap how many run at once.

## core.agents.owner-access | Owner full access and why an agent asks for approval
kind: concept
keywords: owner access, tools profile owner, agent says no access, approval required, risky action, allowlist, agent can't use tool
nav: page:agents, modal:approvals, control:topbar/approvals
tools: request_approval, wait_approval
settings: tools.profile, agents.list[].tools.profile
appliesTo: desktop, cloud, selfhost

Your main agent uses the tool profile **owner**: every registered tool, including plugin tools added later, so its allowlist can't go stale. An explicit deny still wins. Owner access applies only to your own direct sessions (web chat, voice, your DMs, sub-agents it spawns); in group chats and public channels the agent falls back to its normal allowlist.

Instead of refusing risky work (gateway restart, config changes, deleting things, messaging many people, Tailscale on/off), the agent asks: an approval card appears in the **Approvals inbox** and on Telegram. Once you approve, the same call runs once. Other agents use their **Tools** allowlist on the Agents page.

## core.agents.approvals-inbox | The Approvals inbox
kind: howto
keywords: approvals inbox, approve, deny, pending approval, shield icon, exec approval, agent waiting for approval
nav: modal:approvals, control:topbar/approvals
rpc: approvals.list, approvals.resolve, approvals.get
appliesTo: desktop, cloud, selfhost

When something is waiting for you, a **shield with a count** appears in the top bar; it stays hidden while nothing needs you. Click it to open the inbox: commands, trades, messages, imports, channel access requests and plugin actions, each with **Approve**, **Deny** or redirect.

The same requests reach Telegram (buttons) and your phone. An approval covers exactly the call shown, once. A waiting agent continues by itself after you decide; if you deny, it gets the reason. Agents can never approve their own requests.

## core.agents.memory | Memory: what agents remember and how to search it
kind: concept
keywords: memory, remember, forget, memory search, knowledge graph, agent memory, recall
nav: page:memory, page:memory/graph, control:memory/search
tools: memory_search, memory_get
settings: agents.defaults.memorySearch.enabled, agents.defaults.memorySearch.provider
appliesTo: desktop, cloud, selfhost

Agents keep memory as plain files in their workspace (MEMORY.md and dated notes), indexed for search by meaning and by keyword. Every agent can search it with `memory_search`, so facts from earlier chats come back when relevant.

**Memory** in the sidebar shows it: **Memory › Semantic search** searches everything agents remember, and **Memory › Knowledge graph** shows people, projects and how they connect. Memory moves with Backup & Transfer; if the new machine uses a different embedding model, it re-indexes by itself on first start.

## core.agents.skills | Skills: active, discover, drafts and healing
kind: concept
keywords: skills, skill drafts, self-generated skills, skill healing, install skill, write a skill
nav: page:skills, nav:sidebar/skills
rpc: skills.status, skills.drafts.list, skills.drafts.accept, skills.healing.list
appliesTo: desktop, cloud, selfhost

Skills are instruction packs agents follow for a kind of task. **Settings › Skills** has tabs:

- **Active Skills**: what agents can use now.
- **Discover**: find and install more; **Write your own** creates one.
- **Drafts**: candidates InfiniBot generated from completed runs. Accept to install, or reject.
- **Healing**: when a task failed because a skill was wrong, InfiniBot proposes a fix; compare and apply or reject.
- **Settings**: when the system drafts and proposes skills.

Skills move with Backup & Transfer.

## core.agents.voice | Voice: speech-to-text, voices, local or cloud
kind: howto
keywords: voice setup, speech to text, text to speech, stt, tts, kokoro, whisper, speaches, elevenlabs, deepgram, local voice
nav: page:voice, section:setup/voice, setup-check:voice
rpc: voice.local.status, voice.local.start, voice.local.selfTest, voice.pipeline.get, voice.tts.test
tools: tts
appliesTo: desktop, cloud, selfhost

Voice is speech-to-text → your agent → text-to-speech, set on **Setup › Voice**. Each half is **Local** (private, free: Whisper via Speaches, and Kokoro or Piper) or a **cloud provider you hold a key for**: OpenAI, Groq, Deepgram for listening; OpenAI, ElevenLabs, Cartesia for speaking. Mixing is fine. There is no InfiniBot voice service or credit balance.

**Start** brings local voice up with live status per part (Downloading · Starting · Warming up · Ready…), a GPU/memory check and a self-test. Cloud keys: paste, **Test & save**. Local voice starts with InfiniBot by default.

## core.agents.wake-word | "Hey InfiniBot" wake word and Live Action
kind: howto
keywords: wake word, hey infinibot, live action, listen for wake word, voice hands free, microphone
nav: page:voice
appliesTo: desktop, selfhost

"**hey infinibot**" and "**live action**" are fixed phrases that open Live Action from anywhere, with no tab or agent name needed; you can add your own phrases. The microphone is only opened once you turn on **Listen for wake word**; the badge shows LISTENING, IDLE or OFF.

The wake word uses your browser's **on-device** speech recognizer, so audio never leaves the machine. If the browser has no on-device recognizer (or its language pack isn't installed), the listener says so and stays off; it never falls back to cloud recognition. Install the browser's on-device speech language pack, or use voice calls from the Voice page instead.

## core.agents.ui-click | Agents clicking and opening things in the InfiniBot window
kind: howto
keywords: click, open document on screen, agent can't click, open this doc, click the button, press, ui control, codename, which window, monitor, romeo, alpha
tools: ui_control
appliesTo: desktop, cloud, selfhost

An agent can click or open anything visible in your InfiniBot window with `ui_control`: the **page** view's `click` takes the label you see ("New document", a document title in the Documents list, a tab name), and `get_visible_text` lists every control on screen with a reference to click. Documents open in one step with the **notes** view's `open_document` (by title, id or folder path), including documents created seconds earlier; project pages open with the **kanban** view's `open_project_page` (spec, notes, tasks, files). Links like `/notes?doc=<id>` and `/projects?project=<id>&tab=spec` open the item directly.

Payments, deletes, secrets and password fields, and live-trade confirmations are never clicked by an agent: it tells you which button to press instead. Each window has its own codename in the title bar (for example **[Romeo]**, and **[Romeo-2]** for a second window). Agents can also pick a window by its monitor.

## core.agents.browser | Let agents use your Chrome (browser extension)
kind: howto
keywords: browser extension, chrome extension, browser relay, control my browser, grant current tab, logged in sites
nav: page:browser
rpc: browser.extension.status, browser.extension.pairing.create, browser.connect.status
tools: browser_connect, browser
appliesTo: desktop, selfhost

The **InfiniBot Browser Relay** extension lets agents work visibly in your own logged-in Chrome. Ask any agent "can you control my browser?" (it uses `browser_connect`) for a one-click setup card; the extension pairs automatically. Chrome itself performs the actions, so cookies and passwords are never handed to an agent.

Your existing tabs are off-limits until you share one with **Grant current tab** in the extension popup; tabs agents open are grouped and labelled. Page text is treated as data, never as instructions. After moving to a new PC, reconnect the extension. On Cloud there is no extension: agents use the workspace's own headless browser.

## core.agents.mobile | The InfiniBot phone app
kind: howto
keywords: mobile app, phone app, android apk, iphone, expo, connect your phone, qr pair phone, metro, dev client
nav: page:mobile, page:mobile/build, page:mobile/web, control:mobile/connect-phone, setup-check:mobile
rpc: mobile.expo.start, mobile.expo.status, mobile.config.get
appliesTo: desktop, cloud, selfhost

Everything for the phone is on **Settings › Mobile**:

- **Connect your phone (QR)**: scan with the InfiniBot app to pair with this gateway. The QR holds the address and sign-in, so it stays hidden until you reveal it.
- **Android app (APK)**: when an APK is published on this gateway, **Download APK** and a QR appear.
- **Dev client (Metro)**: runs the app's code from this machine; pick Tunnel, LAN, Localhost or Tailscale and **Start Expo dev server**. Expo Go from the stores won't load it.
- **Build the app**: Android with Gradle or EAS; iOS via EAS with your Apple account.
- **Web Preview**: the phone app in your browser.

From another network use a Tailscale or public address.

## core.agents.community-manager | Community Manager: run a Discord server
kind: howto
keywords: community manager, discord server, welcome message, moderation, tickets, go live, test mode, check my setup
nav: page:community, plugin:community-manager, plugin:community-manager/enable
rpc: community-manager.setup.check, community-manager.features.test, community-manager.features.goLive
tools: community
appliesTo: desktop, cloud, selfhost

Free plugin. Turn it on in **Home › Plugins**, open **Community** and follow the 8-step wizard (about 10 minutes): create the bot (turn on **Server Members** and **Message Content**, **Public Bot** off), paste the token (**Check & save**, or **Save & turn on Discord**: one ~20 s restart), invite and pick your server, choose features (greeting, moderation, tickets on by default), map channels and roles (**Create #name** for missing ones), fine-tune, **Check my setup** + **Start test mode** (the bot only notes what it would do), then per feature **Send a test** and **Go live**. Every red check has a one-click fix. The invite never asks for Administrator.

## core.agents.content-studio | Content Studio: content pipeline and posting
kind: concept
keywords: content studio, content pipeline, scripts, viral, instagram, growth, cmo agent, content pages
nav: page:content-pages, page:content-intel, plugin:content-studio
tools: content_pipeline, content_pages, content_intel, content_posting, script, viral_watch
appliesTo: desktop, cloud, selfhost

Free plugin. **Content Studio** in the sidebar is a drag-and-drop production pipeline: each item opens a rich page with script, media and ideas. **Content intelligence** tracks trends and viral examples. Turning it on also adds content agents (CMO, content director, scriptwriter, brand designer, video editor) and their tools.

When the plugin is off there's no sidebar entry and its pages say "Content Studio is turned off — open Plugins". On Cloud the reel pipeline (download, transcription, scoring) is self-host only; the rest works.

## core.agents.learn | Learn: guided tours of every page
kind: howto
keywords: learn, tutorial, guided tour, walkthrough, how do i, show me, take the tour, learn this
nav: page:learn, nav:sidebar/learn, modal:learn
rpc: guides.list, guides.start
tools: infinibot_help, guide_start
appliesTo: desktop, cloud, selfhost

**Home › Learn** has courses with short walkthroughs that run as overlay tours over the real app (spotlight, callout, Back / Skip / Next), a quick check and a badge. Plugins add their own tracks while they're turned on, shown as **Take the tour** on the Plugins page and the **Learn this** chip on their pages.

You can also just ask any agent "how do I…" or "where is…": it looks up InfiniBot's own knowledge (`infinibot_help`) and can start the matching tour in your window (`guide_start`).

## core.agents.app-builder | App Builder: build and preview apps with an AI coder
kind: howto
keywords: app builder, workspace, build an app, per project ide, live preview, dev server, code editor, coder agent, add app, workspace renamed
nav: page:workspace
appliesTo: desktop, cloud, selfhost

**App Builder** (formerly called Workspace) is in the sidebar right after **Agents**, also at `/app-builder` (the old `/workspace` link still works). Pick or add an app (a project folder), chat with the App Builder agent on the left and watch the live preview on the right while it edits files and runs the dev server. It also has a file tree, code and diff views and version checkpoints.

- Open it: sidebar › **App Builder**, or ask the assistant to open it.
- On InfiniBot Cloud it runs on your private machine; folders on your own computer need the desktop app.
- Not to be confused with a Cloud "workspace" (your hosted account) or an agent's workspace folder (SOUL.md, MEMORY.md): those keep their names.
