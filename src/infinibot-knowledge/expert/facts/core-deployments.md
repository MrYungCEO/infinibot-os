---
pack: core
title: InfiniBot — deployments and updates
---

## core.deploy.three-ways | Desktop app, InfiniBot Cloud and self-host: which is which
kind: deployment
keywords: desktop app, cloud, hosted, self host, npm, cli, which version, difference, install
nav: page:setup, page:plugins
appliesTo: desktop, cloud, selfhost

InfiniBot runs three ways, all on the same gateway code:

- **Desktop app** (Windows, Linux, macOS): an installer that bundles the gateway and the control UI. No Node.js or npm needed. It updates itself (see the desktop update entry).
- **InfiniBot Cloud**: a hosted workspace. Each member gets their own Machine; you sign in on the website and never install anything. Updates arrive when the platform rolls a new image.
- **Self-host (npm / CLI)**: `npm install --global infinibot`, then `infinibot quickstart`. You run the gateway yourself and update it with npm.

Paid plugins are gated the same way on desktop and npm (KinglyVault entitlement). On Cloud they are gated by your Cloud plan instead.

## core.deploy.cloud-limits | What InfiniBot Cloud can't do that the desktop app can
kind: limitation
keywords: cloud limits, cloud can't, self-host only, droid swarm cloud, browser extension cloud, local model cloud, gpu cloud
nav: page:plugins
appliesTo: cloud

A Cloud workspace is a small server in a data centre, not your PC. So:

- **No Chrome extension relay.** The browser is a headless Chromium on the Machine with one managed profile. Your own logged-in Chrome can't be driven from Cloud.
- **No local GPU models.** llama.cpp / Ollama / vLLM on your graphics card need the desktop app or a self-hosted gateway.
- **Droid Swarm is self-host only** (it drives Android phones over your LAN or tailnet).
- Some plugin parts are self-host only: the Content Studio reel pipeline, Part Scan 3D reconstruction, InfiniCode's CLI WebSocket link, and imports from other desktop apps. They answer "self-host only" on Cloud.
- Coding CLIs run, but each plan caps how many run at once.

## core.deploy.starter-sleep | Cloud Starter sleeps when idle — what wakes it
kind: concept
keywords: sleeping, wake, starter idle, workspace asleep, click or type to wake, cloud sleep
appliesTo: cloud

Starter (and Free) Machines suspend when nothing is happening, to keep the price down. After 15 idle minutes on Starter the app shows **Sleeping — click or type to wake**.

What wakes it: opening or typing in the app, a Telegram message (Starter uses a webhook, so a message starts the Machine), and scheduled jobs (the platform starts the Machine just before a job is due, at most once every 15 minutes).

What does **not** wake it: Discord and Slack. Their connections are outgoing sockets, so on Starter they only answer while the Machine is awake. WhatsApp needs an always-on plan (Pro or higher). Starter also has a fair-use allowance of about 150 active hours a month.

## core.update.which-update | Which update do I need? Desktop vs plugin vs Cloud vs setting
kind: howto
keywords: which update, update not showing, new feature missing, plugin update vs app update, need new desktop, what to update
nav: page:plugins, control:plugins/installed
update: desktop
appliesTo: desktop, cloud, selfhost

Match the change to the update:

- **New or changed plugin screens** (a new page, tab, button or panel in a first-party plugin): needs a **new desktop app version**. Those screens are compiled into the app's control UI.
- **Plugin logic only** (tools, RPCs, data handling, fixes in the plugin's backend): a **plugin update** from Home › Plugins (**Update** or **Update all**).
- **Core features** (chat, transfer, channels, setup): a new desktop version, or `npm` update on self-host.
- **InfiniBot Cloud**: nothing to install. Core, UI and plugins all arrive together when the platform rolls a new image.
- **Behaviour you can switch** (a model, a policy, a limit): a **config change**, no update.

When in doubt on desktop: update the app first, then the plugin.

## core.update.plugin-ui-needs-desktop | Plugin updated but the new screens don't appear
kind: troubleshoot
keywords: plugin updated no new ui, new plugin page missing, plugin screen not showing, updated plugin looks the same, compiled into the app
nav: page:plugins, control:plugins/installed
update: desktop
appliesTo: desktop, selfhost

First-party plugin pages are not loaded from the plugin package. Each page is a renderer **compiled into the control UI** (the manifest's `builtin` page key), so the screens you see come from the InfiniBot app build you're running.

That's why a plugin update from Home › Plugins can bring new tools, RPCs and fixes but **no new screens**. A page whose renderer isn't in your build gets no sidebar entry and no route.

Fix: install the newest **desktop app** (it updates itself, or use the download page), then make sure the plugin is up to date too. On self-host, update the `infinibot` npm package. On Cloud this never happens: UI and plugins ship together in one image.

## core.update.plugin-update | Update a plugin (Update, Update all, Versions)
kind: howto
keywords: update plugin, update all, plugin update chip, check for updates, new plugin version, versions tab
nav: page:plugins, nav:sidebar/plugins, control:plugins/installed
settings: plugins.updates.check, plugins.updates.intervalHours
update: plugin
appliesTo: desktop, selfhost

Open **Home › Plugins**. A plugin with a newer version shows a green **Update x.y.z** chip on its card, and the **Installed** tab shows a count. **Update all (N)** runs every update one after another, shows one summary and asks for at most **one** restart. **Check for updates** checks right now.

On the plugin's page, the **Versions** section shows the installed version, the new one, its changelog, **Update to x.y.z**, **Roll back to x.y.z** and the **Update automatically** switch.

The gateway checks about 90 seconds after start, then every `plugins.updates.intervalHours` (default 12). An update verifies the published SHA-256 and keeps your data, on/off state, settings and permissions. Most plugins hot-reload without a restart; channels and model providers ask for one.

## core.update.plugin-update-refused | Plugin update refused or stuck waiting
kind: troubleshoot
keywords: plugin update refused, needs newer infinibot, new permissions, update waiting, paid plugin update 402, update failed
nav: page:plugins
update: desktop
appliesTo: desktop, selfhost

The plugin's **Versions** section says why an update didn't install:

- **Every newer version needs a newer InfiniBot.** The message names the version. Update the desktop app (or npm package) first, then the plugin.
- **The new version asks for new permissions.** You're asked to review only the new ones. Until you accept, the current version keeps running. A version with new permissions is never installed automatically.
- **Paid plugin.** The download needs a valid entitlement (KinglyVault link or CEO plan). Reconnect KinglyVault on the Plugins page, then retry.
- **Publisher mismatch / not first-party.** The registry entry doesn't match the installed plugin, so it's refused for safety.

If a new version fails to load, it rolls back to the old one automatically.

## core.update.plugin-auto-and-rollback | Automatic plugin updates and rolling back
kind: howto
keywords: auto update plugins, update automatically, keep all plugins up to date, roll back plugin, previous version
nav: page:plugins
settings: plugins.updates.autoAll, plugins.updates.check
update: config
appliesTo: desktop, selfhost

**Automatic updates** are off by default, per plugin: the **Update automatically** switch in the plugin's Versions section, or **Keep All Plugins Up To Date** (`plugins.updates.autoAll`) for every plugin. An automatic update installs only when the checksum verifies and no new permissions are requested. The background check never restarts the gateway; a running plugin is hot-reloaded or picks up the new version at the next restart.

**Roll back**: Versions › **Roll back to x.y.z**, or `infinibot plugins rollback <id>`. One previous version is kept. Data, settings and permissions are untouched, but data formats are not migrated backwards, so read the changelog first.

## core.update.desktop-auto-update | How the desktop app updates itself
kind: howto
keywords: desktop update, auto update desktop, update ready, restart now, later, check for updates, new desktop version, installer
update: desktop
appliesTo: desktop

The Windows installer and the Linux AppImage update themselves. The app checks 30 seconds after launch and then every 4 hours, downloads a new version in the background (notification **Update available**: "InfiniBot x is downloading in the background."), then asks: **InfiniBot x is ready to install** with **Restart now** or **Later**. **Later** installs it the next time you quit InfiniBot.

To check by hand use the menu or tray **Check for Updates…**. If it says it couldn't check, use **Open downloads** and run the new installer; your data stays.

The Linux **.deb** can't replace itself without root: it only tells you a newer version exists and links the download.

## core.update.cloud | How InfiniBot Cloud gets updates
kind: deployment
keywords: cloud update, cloud new version, update popup, cloud image, cloud plugin update, workspace update
update: cloud
appliesTo: cloud

On Cloud you never install updates. The platform builds one image with core, control UI and every plugin, and rolls it to workspaces:

- A workspace **in use** gets an update notice instead of a forced restart, so nothing is cut off mid-task.
- A **sleeping** workspace simply starts on the new image the next time it wakes.

Plugin update checks are switched off on Cloud Machines: plugins arrive with the image, so there is no **Update** chip to press there. If a fix "is live" but your Cloud workspace doesn't show it, the image may not have reached your workspace yet; accept the update notice or wait for the roll.

## core.update.selfhost-npm | Updating a self-hosted (npm) InfiniBot
kind: howto
keywords: npm update, self host update, update channel, beta, auto update gateway, quiet hours
rpc: update.check, update.run
settings: update.channel, update.checkOnStart, update.auto.enabled, update.auto.autoApply, update.auto.quietHours.enabled
update: config
appliesTo: selfhost

A self-hosted gateway updates through npm. `update.channel` picks `stable`, `beta` or `dev`. `update.checkOnStart` (default on) checks when the gateway starts.

For hands-off updates turn on `update.auto.enabled` (checks every `update.auto.intervalMinutes`, default 360) and `update.auto.autoApply`. Quiet hours (`update.auto.quietHours.*`, default 02:00–06:00) stop updates from applying at night, and notifications can tell you when an update is available, applied or failed.

Plugins update separately from Home › Plugins. This setting doesn't touch the desktop app, which has its own updater.

## core.update.stale-tab | "I don't see the change": open tabs and the New version chip
kind: troubleshoot
keywords: don't see changes, old version still showing, refresh, new version reload, stale tab, phone shows old ui
appliesTo: desktop, cloud, selfhost

An open browser tab keeps running the interface it loaded. InfiniBot re-checks when the tab comes back to the foreground and every few minutes. If a new interface is out, it reloads by itself when nothing would be lost; if you're typing, it shows a small **New version · Reload** chip instead.

Still old? Reload the page. On iPhone Safari use the ↻ button in the address bar; pulling down in the phone layout doesn't reload. If it's still old after a reload, the update hasn't reached your install: the desktop app needs its update, or (Cloud) the workspace hasn't received the new image yet.
