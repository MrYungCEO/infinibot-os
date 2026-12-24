# Changelog

All notable user-facing changes to InfiniBot are recorded here. Newest first.
Versions use CalVer (`YYYY.M.PATCH`); see [docs/reference/RELEASING.md](docs/reference/RELEASING.md).

InfiniBot was forked from an upstream MIT-licensed project; see [NOTICE](NOTICE).

## 2026.12.19 — 2026-12-19

This is the open-source build. It brings the public repository up to date with everything since 2026.11.1. Paid plugins, the hosted service, the video studio and the newest Content Studio tools are not part of it: where the app would open one, it says so instead. Content Studio stays free here, with its board, ideas, channels and posting queue.

- **Tool calls fold into one line.** Back-to-back tool calls in any chat collapse into a single line you can open.
- **Watch sites being built.** App Builder shows UI Forge runs live, section by section, with replay, scores and a Library of themes, components, motion and media.
- **New mobile app pages.** Twelve phone-first pages, including Schedule and UI Forge. Every other page opens in the built-in browser.
- **Tools stay connected in chats.** InfiniBot tools no longer drop out of command-line chats, and a single chat can reset its tools.
- **Updates install again.** Everything from 2026.12.18 below is included. If you have 2026.12.13, 2026.12.14 or 2026.12.17, download and run this installer once; after that, updates are automatic.

## 2026.12.18 — 2026-12-18

- **Desktop updates install again.** In 2026.12.13 to 2026.12.17 the app made a good backup of your data, misread it as failed, and cancelled every update. Those versions can't update themselves: download and run this installer once. Your data stays where it is, and updates after this one are automatic again.
- **The backup copes with InfiniBot being busy.** Files that change, vanish or are briefly held by another program no longer stop it. If a file stays locked, InfiniBot pauses itself and tries again. An update still never installs without a verified backup.
- **Try again, inside the app.** A failed update says why in plain words and restarts the step that failed. Interrupted or stuck downloads are retried automatically. The browser download is only a second option, and Simple view shows updates too.
- **First installs no longer crash at random.** On Windows the installer could close without installing anything the first time it ran. Updates over an existing install were not affected.
- **"Later" works.** Choosing Later on the update dialog now installs the update when you quit.

## 2026.12.17 — 2026-12-17

- **New navigation.** The sidebar is built around seven essentials: Chat, Voice, Tasks, Agents, Memory, Files and Apps. A Simple view switch, **Pin to Simple view** for any page, and a Plugins section grouped by kind.
- **Clear glass look.** Frosted glass chrome across the app, the orb and the terminals. Appearance settings take a background photo. Terminal sizes are exact, with no lost columns.
- **Everything from the live line since 2026.12.16.** Paid-plan activation fixes, local model context budgets (long local chats compact before the server's window is hit), Ollama Cloud no longer treated as a local model, and the GPU "clear" card in the Local Models hub.
- **Security.** The app checks your plan licence against KinglyVault's signing key, which is built into the app. A licence that isn't signed is no longer trusted. Paid lesson content isn't included in the app; lessons always load from your account. The app also packages `master-proxy.js`, which the desktop shell needs at start-up.
- Your data stays on this computer: the main window always shows this computer's agents and chats (as in 2026.12.14).

## 2026.12.16 — 2026-12-15

- **Basalt engine.** The Local Models hub adds Basalt as a fifth local engine for NVIDIA Blackwell cards (RTX 50-series, RTX PRO Blackwell, DGX Spark). One click installs the Basalt release for your system (checked against its published checksum), sets up its Python and CUDA 13 runtime, downloads the Qwen4-35B-A3B NVFP4 pack with progress, and runs it as a managed background service with a health check and a Bench button that measures single-request and 8-at-once speed. Basalt models are registered as `basalt-<model>` providers and always count as local, so chats, voice, the video editor and workspaces never fall back to a cloud model when you pick one.
- **Per-card engine pick.** The hub recommends Basalt for Blackwell cards with 24 GB or more and Strata with its Compact pack for 8 GB laptop cards such as the RTX 5060. The recommended engine is marked "For your card".
- **Basalt defaults.** Qwen4 on Basalt starts with a 262,144-token context, int8 KV cache, temperature 0.4, top-k 64, top-p 0.95 and min-p 0.01. The chat thinking level maps to Basalt's reasoning effort (off, low, high, xhigh), and long chats are compacted at about 250,000 tokens.

## 2026.12.15 — 2026-12-14

- **Local Models hub.** Agents › Fleet › Local Models shows the graphics card it finds in this computer (memory, RAM and free disk) and picks the best models for that card: a top pick, the fastest and the smartest. Each model lists published speeds with their sources and dates, or "no published number" where none exists, quality notes, size and whether it fits. One click downloads and sets a model up with a checksum check, picks the engine and context that fit the card, registers it as a provider and offers to set it as default. Normal and uncensored (abliterated) variants are separated by a filter, and the uncensored ones carry a warning.
- **Four local engines.** llama.cpp, Strata, Ollama and LM Studio are detected automatically and can be installed from the hub. Strata can be chosen as a provider for Qwen4-35B-A3B. Uncensored variants stay on llama.cpp.
- **Model settings.** Every local model has a settings panel with one-click presets (Fast, Balanced, Max Quality, Long Context, Coding, Creative, Voice) that show their expected speed and memory impact. Simple view keeps three sliders (Thinking, Context, Creativity); Advanced shows every engine option with plain-language explanations, and options an engine does not support are greyed out with the reason. Advanced users can save, rename, export and import their own presets. Applying settings restarts the model safely with a progress state, and Reset to default is available.
- **Chat thinking level.** The thinking level in the chat model picker is wired to the model's settings.
- Everything from 2026.12.14 stays as released: this computer's agents and chats are always shown, and Pro members keep the Pro and backup fixes.

## 2026.12.14 — 2026-12-14

- **The desktop always shows this computer's agents and chats.** Signing in from the account menu now opens a sign-in-only window. It can no longer open your InfiniBot Cloud workspace, whose agents and group chats looked like this computer's. Updates, sign-in and switching accounts never change which data you see.
- **"This computer / Cloud" switch.** The account menu has a clear switch. The main window always shows this computer. Picking Cloud opens InfiniBot Cloud in its own labelled window, and the app remembers your choice.
- **Your data, found.** If the app opens an empty data folder while another InfiniBot folder on this computer holds your agents and group chats (for example a "Separate desktop profile" or a custom folder), it offers to open that folder with one click. Nothing is copied, merged or deleted.

## 2026.12.13 — 2026-12-13

- **Pro members see Pro.** The Plugins page, plugin locks, Learn and the nudges now read one plan from every way you can sign in (InfiniBot account, KinglyVault plan, desktop sign-in). A Pro or Agency member is no longer shown as Free or asked to upgrade, and every Pro plugin unlocks.
- **Saved accounts.** Add more than one account in the desktop app and switch with one click from the account menu. Your plan is re-checked on launch, when you come back to the window and after checkout.
- **A verified backup before every update.** Desktop updates, `infinibot update` and plugin updates take a checked snapshot first and stop if it fails. Setup › Backups lists snapshots, makes one on demand and restores the previous one in one click.

## 2026.12.12 — 2026-12-12

- **Updates no longer stop with "Failed to uninstall old application files".** If the old version's uninstaller fails (locked files, antivirus, a half-removed install), the installer now closes InfiniBot, removes the old program files itself and finishes the update. Your data, settings and chats are never touched.
- **Fresh satellites open the Funnels page.** A new satellite whose first sync arrived before the agency store opened no longer gets stuck on "Loading…".

## 2026.12.11 — 2026-12-11

- **Satellite sync.** Satellites now mirror the master (agents, pins, plugins, plugin data), in both directions, and it is offline-safe: changes made while a device is offline are kept and merged when it reconnects.
- **Fixes satellite connection.** A satellite now always comes back after its background service stops (crash, update or remote restart). Opening the app again restarts it too; before, the app only focused its window and the satellite stayed offline. When the master refuses the device's pairing, the status window says why and offers **Re-pair**: paste the code from the master (Fleet › Add device). Your settings and data are kept.
- **Simple mode is now the default.** New installs open in Simple mode. If Advanced was only switched on automatically, it moves to Simple once. If you chose Advanced yourself, it stays.
- Includes everything from 2026.11.38 (hand control on Windows, installer over a running app) and the latest self-hosted line.

## 2026.11.38 — 2026-12-06

- **Hand control starts on Windows.** Turning on hand control no longer fails with "ModuleFactory not set." If hand tracking can't run in the background, it now switches to running in the main app window instead of stopping.
- **Windows installer updates over a running app.** Installing over an older InfiniBot no longer stops with "Failed to uninstall old application files ...: 2". The installer now closes the terminal helpers and any other InfiniBot processes that were keeping files locked.

## 2026.11.37 — 2026-12-06

- **Hand control (beta).** Control InfiniBot with your hand through your webcam. Click the hand button at the bottom right (or press Ctrl+Alt+H) and allow the camera. Move your open hand to aim, pinch thumb and index finger to click, hold the pinch to drag, and raise two fingers to scroll. A held fist or Esc turns it off. Hand tracking runs on your computer, and no camera frames leave it. The camera stays off until you turn hand control on. Change gestures and sensitivity with the gear button. This is new: tell us when a gesture misfires.
- **Hotkey orb.** Turn it on in Setup › Desktop orb. The default shortcut is Ctrl+Alt+Space on Windows and Super+Space on Linux. A floating HUD opens over any app with your pinned agents, quick voice, the Hand button and a screen lasso that sends a clipped area to an agent.
- Includes the latest self-hosted line (cron reliability, Learn, alerts, knowledge graph tools) and everything from 2026.11.36.

## 2026.11.36 — 2026-12-04

- **Fix: the Learn chip no longer covers the Agent Mesh and Office.** In 2026.11.35 the "Learn how in 5 min" chip could stretch over the top half of the Agent Mesh (2D, 3D and Office) and push the map down. It no longer shows on full-screen pages (Agent Mesh, Office, maps, Grid, canvas, terminals, workspace, browser, trading charts) and it can't stretch on any other page.
- Includes everything from 2026.11.35.

## 2026.11.35 — 2026-12-02

- **Learn is in the free desktop app.** Open **Learn** in the sidebar to see the full Learn area: Dashboard, Courses, Learning path, Projects, Arcade, Leaderboard and Portfolio. You don't need an account for it.
- **New: the 7-day challenge.** Pick one of 3 paths. Mission 1 shows you a visual lesson, the questions you'll answer and what you'll build. The 7-day track then shows what comes next, one short mission a day. You can also try a mission for free with your own AI in your InfiniBot chat ("Try it in my InfiniBot chat").
- Free lessons stay open. Saving your builds and unlocking all 7 days needs a plan: InfiniBot Cloud ($19/mo, includes Learn) or Learn ($7/mo). Checkout opens in your browser and comes back to the app.
- A coach card ("your next step") shows on every Learn tab, and you only see an offer for a plan you don't own yet.
- Includes everything from 2026.11.34 (silent Windows updates that relaunch, in-app .deb updates, updater log).

## 2026.11.34 — 2026-12-01

- **Desktop updates finish on their own.** On Windows, "Restart now" used to open the full setup wizard (Choose Installation Options → Next → Finish) and the app did not reopen afterwards, so closing the wizard left you on the old version. Updates now install silently and InfiniBot restarts on the new version, including when you update from an older version.
- **Ubuntu/Debian (.deb) installs update in the app.** InfiniBot downloads the new package and asks for your password to install it, instead of sending you to the download page. If that isn't possible, you still get the direct download link.
- Windows updates no longer reset your component choices (local AI, video, browser, image).
- Update problems leave a log at `~/.config/infinibot-desktop/logs/updater.log` (Linux) or `%APPDATA%\infinibot-desktop\logs\updater.log` (Windows) for support.
- The app no longer stops a gateway that is busy but still running when it starts.

## 2026.11.33 — 2026-11-30

- **Indicator Studio: Pine indicators now backtest.** Library Pine scripts (Gold Sniper V5 LTF, Gold Sniper V2–V6, Gold Trend, Gold Scalp, BTC/ETH/SOL Trend and the rest) used to return no trades, because the backtest tried to run their Pine source as a Studio script. Each BUY/SELL the script draws is now backtested on the gateway (next-bar fills, costs, your settings), with the stats strip, equity curve, trade list, verdict and the pair × timeframe matrix. Watch live replays them on the Live Desk too.
- **Backtest months to years of history.** A new History control (Quick 3k, 20k, 50k, 100k or 200k bars) pages the broker's history back. For example, XAUUSD 15m at 50k bars covers about two years. It shows live progress and has a Cancel button. Downloaded history is cached, so re-runs are instant.

## 2026.11.32 — 2026-11-30

- **Indicator Studio: Open draws Pine indicators.** In AI STUDIO › Library, Open on a Pine script (for example Gold Sniper V2) now draws it on the chart, with its signals, TP/SL lines and stats box, on the script's own pair. The toolbar chip reads "pine · drawn on chart". If a script has no signals in the window shown, the chart says why and offers "Show without the volume filter" or "Try 4H". If a script can't be drawn, you get "Convert to Studio" and "Retry" instead of plain candles.
- **Indicator Studio Pro.** Every timeframe (13, including 3m/2H/6H/8H/12H), a searchable broker pair picker, a backtest settings sheet honoured by the backtest, a stats strip, and InfiniBot's own chat in the Studio with saved analyst threads linked to each indicator.
- **Pine price tags never cover each other.** Tags on the same price row slide beside each other, and Pine stats tables move out of the way of floating page controls.

## 2026.11.31 — 2026-11-30

- **Indicator Studio:** opening a library indicator replaces what's on the chart (A then B shows only B). Zone boxes and trade shading stay on their candles when you stretch the time or price axis.

## 2026.11.30 — 2026-11-29

- **Phone link works on the desktop app.** The private Tailscale link no longer fails with "/mobile-web/ unexpected reply (503)". The link counts as working when InfiniBot answers. The phone web app is now packaged in the installer (served at `/mobile-web/`), and if it is ever missing you get a separate warning instead of a broken link.

## 2026.11.29 — 2026-11-27

- **Indicator Studio custom code.** Write your own indicators (or import Pine scripts) and run them on any chart, in a sandbox (QuickJS) that ships inside the app.

## 2026.11.28 — 2026-11-24

- **Finish setting up InfiniBot from KinglyVault.** When this InfiniBot is linked to KinglyVault, KinglyVault's onboarding shows which InfiniBot setup steps are still open and can complete them for you; InfiniBot's setup checklist updates right away. Only the step name is kept in the audit log (never sign-in codes or your business text).
- **KinglyVault Workspace and Flows.** KinglyVault can open your InfiniBot project folders in its Workspace (safe file actions, commands that ask for approval, AI build checkpoints) and build node-based automations with the new flow builder that run on this InfiniBot. The KinglyVault link checks in less often (long-poll), which saves bandwidth.
- **Chief Development Officer agent.** A new Dev Officer (`cdo`) keeps a completion ledger of agent work, watches your services and sites, mirrors issues to the kanban board and sends a daily brief. Open it from the Simple menu or the /cdo page.
- **Cleaner voice transcripts.** Speech-to-text no longer repeats the same words in a loop or invents text during silence, on every voice path.
- **The Infini face.** The Infini agent uses the animated voice-page face across chat surfaces.
- **InfiniBot Cloud sign-in uses your KinglyVault account.** The setup wizard's InfiniBot Cloud window keeps the KinglyVault sign-in (and any sign-in popups it opens) inside the app, so one KinglyVault login opens your Cloud workspace.
- **Lower memory use.** The gateway no longer recompiles plugin settings checks on every config load and shares one local embedding model between agents.

Also in this release (first published here):


## 2026.11.26 — 2026-11-17

- **KinglyVault chat messages show cleanly everywhere.** Messages sent from KinglyVault AI Chat no longer show the "[KinglyVault context] … [Message]" header in your InfiniBot chat or in KinglyVault's history, including older messages saved without line breaks, and their chat titles come from what you typed (no "[KinglyVault context]" title).

## 2026.11.25 — 2026-11-17

- **KinglyVault built in.** If this InfiniBot is linked to KinglyVault, agents and the Claude Code / Codex brains can search and use your Vault (courses, lessons, skills, workflows, prompts, your notes and projects) through the new `kinglyvault` tool. What you can see is still decided by your KinglyVault plan.
- **KinglyVault AI Chat matches InfiniBot chat.** Your message shows up right away, questions and secret requests from the agent appear as cards in KinglyVault (secrets stay end-to-end encrypted), and quick-reply buttons work there too.

## 2026.11.24 — 2026-11-16

- **AI-first InfiniBot.** Ask any agent "where is X" and it opens that page in your InfiniBot window and highlights the spot. Ask it to "set up / change / turn on X" and it does it, using the same action as the button and asking for the same approvals, then shows you the result. This works with every brain: API models, local models and the Claude Code / Codex / OpenCode / Grok CLI brains. Core pages and plugins (Content Studio, Community Manager and more) share one registry of places and actions.
- **InfiniBot expert in every agent.** Agents answer "how do I / why does" questions about InfiniBot, its plugins, settings and errors from a curated, verified knowledge base, and say when a fix needs a plugin update, a new desktop app or a Cloud update.

## 2026.11.23 — 2026-11-16

- **A copied trade never opens without a take profit.** A call that arrives after the price already ran past TP1 is skipped by default on new accounts (or entered with the next TP, re-measured from the fill, or held for your OK — your choice per account).
- Stop steps fire by TP number — when a TP fills *or* the price crosses it — so "0% at TP1, stop to break-even + 5" works, once per trade and across restarts. Trades show a timeline of what the plan did.

## 2026.11.22 — 2026-11-16

- **Move my InfiniBot to another PC — one flow, complete.** Settings › Backup & Transfer opens with *Move to another PC* / *Copy to another PC* / *Back up to a file*. The new PC shows a code (QR), the old PC pastes it, and everything comes along: agents, chats, settings, plugins and their data, and your accounts & keys.
- **No network setup.** The old PC tries Tailscale, a secure Tailscale link (`tailscale serve`, which Windows Firewall doesn't block) and an end-to-end encrypted InfiniBot relay at once, and shows "Connected via …". On Windows the new PC checks its firewall and repairs it with one permission prompt — including the rule Windows creates when its "allow access?" prompt is dismissed, which blocks InfiniBot even after you add an allow rule.
- **No passphrase for a direct move.** Accounts & keys travel locked with a random key inside the code; the relay only ever sees scrambled data. (Backup files still ask for a passphrase.)

## 2026.11.21 — 2026-11-16

- Telegram now sees the real device name ("InfiniBot Desktop", your OS and version) and a retry reuses the same login connection instead of looking like a new device each time. The code step shows *Details for support* when a code does not arrive.

## 2026.11.20 — 2026-11-16

- Nothing from plugins is dropped silently any more: the import report lists any plugin file this computer kept, with a one-click **Use the incoming version**.
- Send and Receive now let you pick, per part, how it is brought in (Auto, Merge, Replace, Skip), the same as importing a file. The receiving side's choice wins.
- Your agent can move or back up InfiniBot for you (instance_transfer), asks your OK before anything is imported or sent, and can switch a kept plugin file to the incoming version.

## 2026.11.18 — 2026-11-15

- Instance transfer into a Windows computer no longer fails with "Import failed and was rolled back: Bad escaped character in JSON". Folder paths rewritten for the receiving computer (`C:\Users\…`) are now escaped properly inside settings and data files.

## 2026.11.17 — 2026-11-15

- Instance transfer between two computers works over Tailscale even when the receiving app only listens on this computer. The receiving InfiniBot finds its Tailscale address from the network itself (no `tailscale` command needed, Windows included), opens a transfer-only port (18799) on it while a code is active, and never puts `127.0.0.1` in a code meant for another computer. The sender tries every address at once, skips itself, and if nothing answers it lists each address with the reason and what to do. New **Test connection** button, the receive card shows which addresses the code contains (add your own), and on Windows **Allow through firewall** adds the rule after one permission prompt. Fixes "can't reach the receiving instance — http://127.0.0.1:18789: unknown or revoked transfer code".
- Importing into a running Windows InfiniBot no longer fails with "EBUSY: resource busy or locked" (for example on `content-intel.db`). A file in use is retried, then its checked copy waits and is put in place when InfiniBot restarts, which the app does by itself. Undo still works.

## 2026.11.16 — 2026-11-15

- Discord and every other channel: DM pairing works without a terminal. A stranger's access request becomes an Approve / Deny card (Telegram, Approvals inbox, chat, Channels page), Channels › Discord has a DM access editor, and `infinibot` is on PATH in the app's terminals.
- Instance transfer: Settings › Backup & Transfer moves a whole InfiniBot (agents, settings, sessions, plugin data, encrypted secrets) to another computer or to Cloud with a pairing code or a `.ibbundle` file. Imports are crash-safe (journal, resume, roll back) and scheduled backups are available. `infinibot transfer receive` adds your Tailscale addresses to the code on its own, so a transfer between two of your machines works over the tailnet.
- Agents: every agent can delegate to other agents and to CLI coders by default, and Agents › Customize is a full editor (15 sections, live tool preview, templates, import/export).
- Mobile app: Expo runner reuses the running dev server, with Restart and Send QR to Telegram. Phone chat scrolls smoothly and the composer sits right above the tab bar.
- Reliability: disk-fill guard and worktree cleanup for coder runs, a bounded verification store (fixes a recurring heap crash), the Discord signal-proof form opens instantly, open tabs pick up a new control UI, and a `workspace.status` RPC.

## 2026.11.14 — 2026-11-13

- Setup cards: every setup card in chat keeps a working Connect button, even after it was skipped, expired or finished, and cards also appear in empty chats.
- Discord: a full 6-step in-chat Discord setup (create the bot, token, invite, server pick, channel, live connection check). It survives Discord's rate limits and explains a failed login (for example 4004, bad token) instead of hanging on "checking".

## 2026.11.13 — 2026-11-12

- Coding agents: when InfiniBot does a coding job itself and the model fails, you now see the model's real error instead of an empty "done".
- KinglyVault: built-in KinglyVault connection and a kinglyvault agent tool (lessons, HoloCanvas, Skills & Workflows Library).
- InfiniBot Cloud: the gateway's own internal calls on hosted workspaces sign in correctly.

## 2026.11.12 — 2026-11-12

- Chat: inline cards (schedules, setup, approvals) have an X and fold into a small chip; schedule cards show the real next run.
- Coding agents: a coding job runs even when Claude Code or Codex isn't signed in. It uses your own provider key when one fits, otherwise InfiniBot does the job itself and shows a "Connect Claude Code / Codex" card.
- Small machines: coding agents start on machines with little memory (they wait for memory instead of being refused).

## 2026.11.11 — 2026-11-11

- Channels: every chat channel (Discord, Telegram, Slack, WhatsApp and 14 more) has a setup sheet on the Channels and Connections pages: a step-by-step guide, masked secrets, Test connection with a plain-English error (a wrong Discord token says "401 Unauthorized" and how to reset it), Save & apply that reconnects only that channel, a Discord invite-link generator and Ask AI.
- Community Manager: any user can make it their own. Create a community from a template, put each server on its own bot if you like, and customize the next steps, welcome message, interest roles, auto-replies and knowledge in Customize. The Community Hub uses the same Discord setup sheet for its bot token and settings.
- Discord: the bot no longer drops after a restart when Discord is slow to answer (the start-up lookup retries).
- Layout: the top bar and notifications never cover the sidebar chat; one bell panel works in Simple mode and on phones.

## 2026.11.9 — 2026-11-10

- Updates: the app updates itself from infinibotos.com/update, which resolves the newest release through the GitHub API. GitHub's direct download links returned 504s and broke self-updates; the version check falls back to GitHub when infinibotos.com can't be reached.
- Browser: watch the agent's browser live in chat and on the Browser page. Take over to click and type yourself, then Give back; the agent's browser actions wait while you drive.
- Translation: the whole app translates (13 languages, Spanish, Arabic and Japanese fully pre-translated) and agents reply in your language.
- Chat: history opens faster (windowed thread, indexed reads); a turn in progress shows on every tab after a switch or reload; provider and sign-in failures show a card that fixes them in place or opens AI Brain setup.
- Chat: the chat list shows typing, working, waiting and error states; group chats get a photo.
- Group chats: members answer in parallel waves, must answer direct requests, sent and replied messages never vanish, and replies show the runs they started.
- Voice: every call lands in the dialled agent's own chat, and switching CLI brains hands the conversation over with its context.
- Speech: on-device speech-to-text for every mic (no key needed) and a text-to-speech setup wizard.
- Plugins: a paid-update refusal never wrongly tells a member their plan doesn't include it. Notion uses one key resolver with a live check and a Reconnect card.
- Faster connections: the paired-devices file is no longer re-read and rewritten on every connection.

## 2026.11.8 — 2026-11-07

- Plugins: turning a plugin on installs the newest version from the plugin registry (checksum-verified) instead of the older copy bundled with the app. Offline, it uses the bundled copy and says so.
- Plugins: updates are at the top. A banner reads "N updates available — Update all", each card shows "2026.9.28 → 2026.11.7" with an Update button next to its name, a plugin's own page has a sticky "Update now" strip, and the Simple sidebar shows a "Plugin updates" count.
- Plugins: one-click updates apply while the plugin runs, with no gateway restart. You see live progress, the new version everywhere without a refresh, and an automatic rollback with the reason and Retry if the new version fails to start.
- Plugins: "Keep all plugins up to date" is on by default for free plugins. Paid plugins ask first, and each plugin has its own switch.
- Plugins: paid plugin updates for KinglyVault members use the install's KinglyVault entitlement. Rebuilt packages are detected by sha256. Plugin versions have a single source of truth, guarded in CI.
- Plugins: updating a stopped plugin no longer lets the gateway bring back an older cached plugin registry.
- Includes the mobile native Files + Secure Files screens, key-less brain connect in chat, and the setup/onboarding fixes from the live line.

## 2026.11.7 — 2026-11-06

- UI: in-app navigation loads pages after a failed lazy chunk fetch, and the app no longer shows a blank or black page when a bundle file fails during boot. Chunk recovery reloads once the network is stable.
- Gateway: hashed Control UI assets are served as immutable.
- Mobile: chat parity with rich media, quick replies, ask_user cards, the mesh card, agent contacts and local models. Files and Secure Files core. The Tailscale-mode Expo dev server is fixed.
- Desktop: gpu-mode.js is packaged (the 2026.11.6 fix, now on the main line).

## 2026.11.6 — 2026-11-06

- Chat: rich media in chat — inline images/video, link cards, a reader view, quick replies and inline ask_user cards; unplayable media falls back to an open/download chip.
- Chat: messages sent while an agent is replying now queue instead of interrupting (web, mobile, voice, grid and group chat).
- Chat: sidebar Agent contacts — pin an agent as a contact with one persistent chat that the daily/idle reset never rotates.
- Chat: history no longer hangs when the model catalog is stuck; no "conversation too long" flash before an overflow retry answers.
- Security: the chat file route refuses private state (key/token stores, device pairing, browser profiles, other users, per-agent model keys, databases).
- Brains: the CLI brain you pick (Codex, Grok, Claude, ChatGPT) answers every turn with no silent Claude fallback; Grok image generation works headless and generated images attach to chat.
- Setup in chat: setup offer cards work with any brain, with one-click Chrome auto-pair; Tailscale dashboard link card in Setup and Settings.
- Local models: llama.cpp engine with shipped Qwen profiles, a bigger fitted context with a slim local prompt, and a spill guard; llama.cpp/custom providers show in model dropdowns; GPU mode (auto/full/low/none) for low-VRAM machines.
- Agents: memory-pressure admission for spawns, finished coder sessions reaped, MCP stdio starts instantly from a tool-list cache.
- Approvals: expiry-safe approvals with actionable push; mobile approvals inbox; mobile chat parity.
- UI: pages scroll again after the shell layout guard (scroll pinned per axis).

## 2026.11.5 — 2026-11-05

- Onboarding: the brain you pick (for example Codex) is now the default for chat, coders and the chat picker; the picker header shows the routed CLI.
- Desktop: the app layout recovers after a gateway restart during setup (no more offset UI).
- Simple mode: collapsible sidebar, global "Back to chat", Simple chat Options toggle; mesh cards get Open panel / Open full map.
- Voice: CPU speech-to-text default keeps the GPU free; STT no longer drops an utterance silently.
- Agents: reliable "what's running" and "what's in progress" answers.

## 2026.11.1

- KinglyVault relay: a stuck connection now recovers on its own (watchdog, bounded calls, `kvconnect.restart`).
- KinglyVault: zero-pairing sign-in, AI features run on your own InfiniBot with a model picker, outputs/tasks/files/approvals shown inside KV, shared lessons + memory, full MCP access (`kv.write`, `kv.admin`), KV side panel UI control.
- Setup: provider brand logos.

## 2026.10.32 — 2026-10-29

Patch release for the desktop app: one KinglyVault connection unlocks your plugins.

- **Connecting KinglyVault now unlocks your paid plugins.** Linking KinglyVault (setup,
  the Plugins card or Settings) also links your plugin licence, with no second sign-in.
  Already linked? InfiniBot picks your plugins up by itself on its next start.
- **CEO plan = every paid plugin.** CEO members see **Included with your CEO plan**
  instead of Buy buttons, and the plugins install and turn on. Other accounts keep Buy
  only for plugins they don't own.
- **Plugin zips from your KinglyVault CEO downloads import and run.** Pasting a
  KinglyVault plan licence also works, and keys inside a JSON file or quotes are
  accepted. Errors now say in plain words why a key was refused.
- **Offline:** if KinglyVault can't be reached, your saved plugin access keeps working
  through the grace period and the panel says KinglyVault is unreachable.

## 2026.10.31 — 2026-10-29

Patch release for the desktop app and npm: KinglyVault Connect built in.

- **Connect KinglyVault in one click.** A new optional KinglyVault step in setup, a
  KinglyVault card at the top of Plugins, and Setup › Connect KinglyVault all use the
  same flow: click **Connect KinglyVault**, approve on kinglyvault.com, and InfiniBot
  shows **Connected ✓** by itself. Prefer a code? Paste the 8-character code from
  KinglyVault instead. Skip is always there.
- **On by default, idle until you link.** KinglyVault Connect ships turned on, makes no
  network calls until you pair, and no longer logs `kvconnect.status: unknown method`
  on every page.
- **What linking gives you:** your agents can use your KinglyVault courses and library,
  and the KV agent on kinglyvault.com can chat with your agents, start coders in folders
  you allow and open pages in InfiniBot. Every action is scoped and logged.
- **Reliable link.** It reconnects by itself, survives restarts (it runs with the
  InfiniBot gateway on desktop and npm), shows the last sync and plain-English errors.
  **Disconnect** revokes the link on both sides; if KinglyVault can't be reached at that
  moment, InfiniBot finishes the revoke as soon as it can. Revoking on kinglyvault.com
  removes the link here within seconds.
- **Terminal:** `infinibot kv-connect` (no code) opens kinglyvault.com to approve.

## 2026.10.30 — 2026-10-29

Patch release for the desktop app (Windows fix).

- **Grok and Claude work as the AI brain on Windows.** Choosing Grok Build or Claude
  Code as the brain no longer fails with `spawn ENAMETOOLONG`. Windows limits a whole
  command line to 32,767 characters (8,191 through `cmd.exe`), and InfiniBot's
  instructions were being passed inline. Long instructions and messages now go through
  a file (`--prompt-file`, `--append-system-prompt-file`) or stdin on every CLI (Claude
  Code, Codex, Gemini CLI, OpenCode, Grok Build): brain route, chat CLI mode, connection
  test and coder runs.
- **Long messages are never refused.** Chat CLI mode no longer rejects messages over
  100 KB for OpenCode, Gemini CLI or Grok Build.
- **Plain-English error.** If a command line is ever too long, the error explains it in
  plain words instead of showing a raw `ENAMETOOLONG` / `E2BIG`.

## 2026.10.29 — 2026-10-29

One release for the npm package and the desktop app.

- **Setup: connect your browser.** A new setup step walks you through loading the
  InfiniBot Browser Relay extension (v0.3.2) in Chrome and shows when it is connected.
  The extension now lives in a visible folder (`~/InfiniBot/browser-extension`), with an
  "Open folder" button and tips for Chrome's hidden-folder picker.
- **Setup: connect your AI apps (MCP).** A new setup step connects InfiniBot to MCP
  clients such as Claude Desktop, Cursor and Claude Code.
- **Grok Build everywhere.** Grok is a choice in every CLI, coder and brain picker, in
  chat CLI mode, and in CLI routing.
- **Reliable coding CLIs on Windows.** Codex, OpenCode and Grok no longer fail with
  `spawn EINVAL` on Windows (`.cmd` shims are resolved and run directly).
- **Plain-English CLI errors.** Sign-in, plan-limit and credit failures from a coding CLI
  are explained in plain words, and the turn falls back to the built-in model.
- **Gemini CLI.** Labels say when Gemini CLI needs an API key or a paid Google plan, and
  the "free account no longer supported" error is explained with an option to add a
  Gemini API key.
- **Import skills and workflows.** Import buttons and drag-and-drop on the Skills and
  Workflows pages (`skills.import` / `workflows.import`), with a dialog when a name is
  already taken.

## 2026.10.28 — 2026-10-28

One release for the npm package and the desktop app.

- **Agent | CLI switcher in chat.** Switch a chat between the InfiniBot agent
  and a signed-in coding CLI (Claude Code, Codex, Gemini, OpenCode) from
  the composer, on web and mobile.
- **KinglyVault Connect.** `infinibot kv-connect` links this computer to your
  KinglyVault account over an outbound relay (no open ports), with persistent
  CLI sessions you can drive from KinglyVault.
- **Daily review.** A /daily-review page, `daily_review` tool and RPC that sum
  up what your agents did today.
- **Product Studio (Monsoon)** plugin, and a **launch test panel** tool that
  runs a page past a panel of test personas.
- **Cloud first.** The setup wizard, docs and README point to InfiniBot Cloud
  first; running it yourself stays free.
- **Commercial licenses.** InfiniBot Cloud sells commercial licenses for
  hosted, resale, white-label and OEM use (cloud.infinibotos.com/licenses),
  with signed license keys, an `infinibot license` CLI check and an owner
  admin page. Use under FSL-1.1-ALv2 stays free.

## 2026.10.27 — 2026-10-27

Desktop app:

- Fixed: the Browser page said "Extension source not found in the repo" in the installed app. The
  extension was always in the installer; the app now finds it, copies it to a folder that stays put
  across updates, and shows the Chrome "Load unpacked" steps with screenshots.
- The Browser Relay extension now uses the InfiniBot icon (v0.3.1) and also ships as a zip.
- Branding: installer sidebar/header art and icons, InfiniBot icon on Linux and in the tray, an
  About InfiniBot dialog, and Windows file properties that read "InfiniBot".
- Includes the setup-guide video in the setup wizard and the daily-review fixes.

## 2026.10.22 — 2026-10-19

Desktop release, built from the live line (a607696f) with the 2026.10.21
desktop line merged in.

### Added

- **3D Agent Mesh.** The agent map has a 3D world view next to the 2D map,
  with a 2D/3D toggle. Quality steps down by itself on slow GPUs, and devices
  without WebGL stay on 2D.
- **Connect to another InfiniBot.** Joining another InfiniBot now makes this
  computer a real satellite node of that master. The pairing survives
  restarts on both sides.

### Fixed

- **Satellite window.** A joined desktop keeps showing its own InfiniBot, not
  the master's page, and it no longer relaunches after joining a plain-http
  master.
- **Crashed gateway.** The app notices when its gateway exits and restarts it.
- **Reports worker.** The report render worker exits with its gateway instead
  of lingering after you quit.

## 2026.10.21 — 2026-10-19

Desktop release, built from the live line (7c5afc9e) with the 2026.10.20
desktop line merged in.

### Fixed

- **Plugin import.** Importing a plugin that already ships with InfiniBot, at
  the same or an older version, no longer shows an error. It says the plugin
  is already included and offers Enable. A newer version upgrades it.
- **Purchase prompts.** Each plugin card shows exactly one of Free, Included,
  Owned or Buy. Owned, included and free plugins never show Buy. After you buy,
  the plugin unlocks by itself within a few minutes.
- **Checkout and licence sign-in open in your browser.** The KinglyVault
  licence sign-in and the upgrade checkout now open in your default browser
  like every other link, instead of in a window inside the app.

### Added

- **Easier plugin import.** Import a plugin from a folder (including drag and
  drop), from a URL, or from a GitHub repo, branch or release.
- **Voice brain picker.** The voice settings brain picker lists every API
  provider, local model and subscription CLI (Claude, ChatGPT/Codex, Gemini,
  Grok). It fits every screen size.
- **Connect KinglyVault (coming soon).** The Plugins page has a Connect
  KinglyVault button that will link your purchases with a device code. Until
  KinglyVault turns it on, the button is shown as unavailable.

## 2026.10.20 — 2026-10-18

Desktop release, built from the live line (38142685) with the 2026.10.19
desktop line merged in.

### Fixed

- **Speech-to-text on Windows.** The built-in voice engine no longer returns
  garbage transcripts on Windows graphics cards. Whisper's encoder still uses
  the graphics card (DirectML), and its decoder now runs on the processor. On
  the test corpus, word errors drop from 808% to 3.4%. At startup the engine
  checks its own transcription and falls back to the processor if the result
  is wrong, and voice setup only passes when that test is accurate.
- **Setup modal navigation.** Every navigation button in the setup modal now
  closes the modal before it opens the page.

### Added

- **Edit one setting from Setup.** Setup › Your setup lists each area (AI
  brain, channels, voice, phone and so on) with an Edit button. You can change
  a single setting without rerunning the quickstart.

## 2026.10.19 — 2026-10-17

Desktop release, built from the live line (1e3b237c) with the desktop
packaging line (2026.10.18) merged in.

### Fixed

- **Windows voice.** The built-in voice engine now runs on Windows PCs with an
  old (14.29) or missing Visual C++ runtime: the runtime DLLs ship next to the
  onnxruntime binding. Voice readiness no longer depends on the process id the
  engine reports.
- **AI brain quick options.** Claude, ChatGPT, Google (Gemini) and Grok
  install on clean desktop machines (no Node.js needed). Google sign-in works
  with Gemini CLI 0.6x. Sign-in pages and every external link open in your
  default browser, not inside the app.
- **Ollama Cloud is back** in onboarding, with every API-key provider. Model
  pickers list the provider's live models (with Free badges) and run a real
  test turn.
- **Update widget.** The sidebar update widget follows the desktop release
  feed, and Help › Check for Updates… / the tray menu check for new versions.

### Added

- **Phone and remote access.** The onboarding Phone step covers Android and
  iPhone, and Setup › Remote access gives you a Tailscale (MagicDNS) link to
  reach InfiniBot from anywhere.

### Note for Windows users on 2026.10.17 or earlier

Those versions can't install updates on their own. Download 2026.10.19 once
from https://infinibotos.com/download/windows; auto-update works from
2026.10.19 onward.

## 2026.10.18 — 2026-10-16

Desktop release, built from the live line (39f91b5b). InfiniBot Cloud is
still on 2026.10.16, so these features are coming to Cloud.

### Added

- **Built-in voice engine.** Local voice runs on your computer with no Docker.
  "Set up voice for me" downloads the voice models and turns local voice on
  in one click. The Docker GPU voice engine is still there under Advanced.
- **Local voice by default, free cloud voice.** Local voice is the default
  everywhere (onboarding, Voice settings, voice chat, Telegram voice notes
  and the mobile app). Cloud voice (Robovoice) is an optional choice you pick
  yourself, and it's now free: the Robovoice plugin moved to the free list.
  If cloud voice is busy, one click switches back to local voice.
- **Use your existing AI subscription.** Agents can chat through your Claude,
  ChatGPT, Google (Gemini) or Grok plan via the provider's official CLI
  (Claude Code, Codex CLI, Gemini CLI, Grok Build; also OpenCode), with no
  API key. Set it up in onboarding ("Which of these do you already have?")
  or in Settings › Setup › Coders › Use my subscription. If a plan hits its
  usage limit, the next CLI takes over.
- **Personal learning path.** After onboarding, InfiniBot walks you through
  the app step by step, based on the goals you picked.
- **Repos & deploy page.** Attach repos to projects, set a deploy branch,
  see branch health (including work merged on the remote's deploy branch but
  not pulled), and clean up safely with restore manifests. Attaching a repo
  is instant.
- **Project knowledge graphs.** A Knowledge Graph button on each project page
  opens the graph scoped to that project, with a depth control and "Show
  all" (web and mobile).

### Fixed

- The first chat greets you with the account your agent actually runs on.
- Subscription settings rows fit phones.

### Updating on Windows

Windows installs of 2026.10.17 and earlier download this update but can't
install it on their own. Run the new installer from
<https://infinibotos.com/download> once; your data folder is kept. From
2026.10.18 on, Windows updates install automatically. Linux AppImage installs
update automatically.

## 2026.10.17 — 2026-10-16

Desktop fix release on top of 2026.10.16 (same gateway and control UI).

- **First launch opens the new onboarding.** A brand-new desktop install goes
  straight into Settings › Setup › Get started (goals, AI brain, channels,
  voice, phone, privacy and plan). The only extra step on the desktop is choosing
  the data folder. Restoring a backup, connecting to another InfiniBot
  (satellite) and InfiniBot Cloud are one click away on the same screen.
- Existing installs open as before and are not sent back through onboarding.
- Setup copy no longer says every feature is unlocked: free plugins are
  included, and paid plugins unlock with a purchase on the Plugins page.

Downloads: Windows 10/11 x64 (`InfiniBot-Setup-x64.exe`), Linux x86_64
(`InfiniBot-x86_64.AppImage`, `infinibot_amd64.deb`). macOS is coming soon.
The installers are not code-signed yet; check them against `SHA256SUMS` on
the [release page](https://github.com/MrYungCEO/infinibot-desktop-releases/releases/tag/v2026.10.17).

## 2026.10.16 — 2026-10-16

Desktop and InfiniBot Cloud release. (The npm package for this version is
built but not published yet.)

### Added

- **Use-case onboarding.** An 8-step guided setup: your goals, AI brain (a
  local model via Ollama/vLLM, or a provider key), channels (this app,
  Telegram, WhatsApp, Discord), voice, phone pairing, privacy (Secure Mode)
  and a plan of recommended plugins and courses.
- **Plugins page.** Plugins is its own page under Home: browse, buy, restore
  and turn plugins on. Free plugins are included; paid plugins are a one-time
  purchase through KinglyVault. Plugins are no longer limited to the desktop
  app.
- **Secure Mode** gains a per-agent Secure Mode toggle, sealed secure files
  with encrypted collections, tags and notes, and **secure research**:
  sanitized, owner-approved web research through a local SearXNG and local
  models.
- **Local OCR and video analysis.** Files you add are OCR'd automatically on
  your machine (RapidOCR plus a local vision model). Local video analysis
  with specialist analysts, a findings timeline and "look again". Results
  feed file context and the knowledge graph.
- **Local runtime manager.** Swaps the GPU between vLLM and Ollama on demand,
  with a GPU widget and a chat status line.
- **Files.** Grouping, grid/gallery/list views and a rich file viewer with an
  analysis panel.
- **Multi-user workspaces** (optional, off by default): invite people,
  deny-by-default permissions with a per-user editor, and an Access page.
- **Project repos.** Attach a local git repo to a project; repo badges on
  projects, kanban and pickers, "Projects with repos", and a Repos mode in
  the 3D knowledge graph.
- **Browser agent.** A more reliable agent browser and named browser profiles
  that keep saved logins per site.
- **Chat.** Response actions, document uploads, video attachments, and chat
  follows navigation (agent-driven page changes open the chat dock on the
  same session).
- **Mesh.** Owner decision cards on agents.
- **Telegram.** Verification screenshots are attached to run completion
  messages.

### Fixed

- The notifications panel opens reliably; the open chat dock no longer covers
  pages; the Knowledge Graph panel fills its grid cell.

## 2026.10.9 and earlier

InfiniBot is a self-hosted personal AI assistant: one long-running **gateway**
process that connects your chat channels, model providers and devices to a
fleet of agents, plus a browser **Control UI** to run it all.

### Highlights

- **Gateway + Control UI.** A single Node 22+ process (`infinibot gateway`)
  that owns channel connections, sessions and a WebSocket control plane, with a
  browser dashboard at `http://127.0.0.1:18789/`.
- **Channels.** WhatsApp (WhatsApp Web), Telegram, Discord, Slack, Signal,
  iMessage (macOS) and the in-app chat, with more available as plugins.
- **Models.** Anthropic, OpenAI, OpenRouter, Groq, local Ollama and other
  providers, with per-agent model selection and fallbacks.
- **Agents and sub-agents.** A configurable agent roster, sub-agent spawning,
  and coding-agent backends (Claude Code, Codex, OpenCode) run in persistent
  tmux-backed terminals.
- **Autonomy.** Cron jobs, verified goal runs, an agent work queue with gate
  criteria, and approval gates.
- **Voice.** Wake word, push-to-talk and voice chat with cloud or local
  speech-to-text and text-to-speech.
- **Projects and business data.** Local-first kanban, projects, notes and
  Notion-style databases (SQLite), with optional Notion sync.
- **Federation.** Master/satellite pairing across machines (optionally over
  Tailscale), with cross-device sessions and agent spawning.
- **Skills, workflows and MCP.** Bundled skills, saved workflows, and an MCP
  server that exposes the gateway's tools to external coding agents.
- **Content tools.** Storyboard (script to video), video studio and reports.
- **Clients.** CLI and TUI, plus Electron desktop, mobile (Expo) and native
  node apps.

### Changed

- Fresh changelog; pre-release history moved to
  `docs/history/CHANGELOG-upstream.md`.
- Community files (contributing guide, code of conduct, security policy,
  privacy notice, issue and PR templates) rewritten for InfiniBot.
- Documented the release process in `docs/reference/RELEASING.md` and every
  environment variable in `docs/environment.md`.
