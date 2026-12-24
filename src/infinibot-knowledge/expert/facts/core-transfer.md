---
pack: core
title: InfiniBot — Backup & Transfer, moving to another PC
---

## core.transfer.where | Backup & Transfer: where it is and what it can do
kind: concept
keywords: backup and transfer, backup, restore, move instance, migrate, new computer, export, import, ibbundle
rpc: transfer.inventory, transfer.components
tools: instance_transfer
appliesTo: desktop, cloud, selfhost

Everything lives on one page: **Settings › Backup & Transfer** (address `/backup-transfer`). The top card, **Move my InfiniBot to another PC**, has three choices:

- **Move to another PC**: everything comes along and this PC stops trading so nothing runs twice.
- **Copy to another PC**: the same, but this PC keeps running too.
- **Back up to a file**: one `.ibbundle` file you can import later.

Below it: **What's in this instance** (sizes per part), **Import a file**, **Automatic backups**, **Recent imports** (with **Undo**) and **Send or receive by hand** for advanced per-part choices. It works in any direction: desktop, self-hosted and Cloud workspaces.

## core.transfer.move-wizard | Move to another PC: the steps
kind: howto
keywords: move to another pc, new pc, old pc, transfer code, this is the new pc, this is the old pc, move now, migrate computer
rpc: transfer.pair.create, transfer.send
appliesTo: desktop, selfhost
since: desktop 2026.11.22

Install InfiniBot on the new PC first and keep both PCs on and online.

1. **New PC:** Settings › Backup & Transfer › **Move to another PC** › **This is the NEW PC**. It shows a code (starts with `IBT1.`) and a QR. Click **Copy code**.
2. **Old PC:** Settings › Backup & Transfer › **Move to another PC** › **This is the OLD PC**, paste into **Code from the new PC**, press **Move now**.
3. The bar shows *Packing everything up… · Sending via … · The new PC is putting everything in place and checking it…*
4. The new PC restarts by itself and shows a checklist. Live trading stays off until you turn it on there.

Leave InfiniBot open on the new PC with the code showing until the old PC reports done.

## core.transfer.move-vs-copy | Move vs Copy: which one to pick
kind: concept
keywords: move or copy, copy to another pc, keep old pc running, both pcs, telegram signed out, duplicate bot
appliesTo: desktop, selfhost

**Move** = the new PC takes over. Your chat bots (Telegram, Discord…) switch off on the old PC once the new PC has verified them, and with **Stop Infinitrade on this PC** (recommended, ticked by default) the old PC pauses copying and disconnects its Telegram login without logging out.

**Copy** = both PCs keep working. Bots arrive **switched off** on the new PC, because one bot token can only be connected to one instance at a time. Heads-up from the app: after a copy both PCs have the same Telegram login, and if both run the copier at once Telegram can sign that login out. Pause Infinitrade on one of them, or use Move.

## core.transfer.code-key | The transfer code: one move, built-in encryption key, no passphrase
kind: concept
keywords: transfer code, ibt1, passphrase, encryption key, code expired, end to end, secrets, accounts and keys
rpc: transfer.pair.create, transfer.pair.revoke
appliesTo: desktop, cloud, selfhost

The code shown on the new PC is good for **one move** and expires (the card shows the time; codes last about an hour). It contains the addresses of the new PC and a random key. Your accounts & keys (API keys, Telegram login, broker logins, vault) are locked end-to-end with that key, so the wizard needs **no passphrase**. Nothing in between can read them, the InfiniBot relay included.

Treat the code like a password until the move is done. Expired or used? Press **New code** on the new PC and paste the new one. **Cancel code** revokes it. A code made on the same PC is refused: it must come from the other machine.

## core.transfer.routes | How the old PC reaches the new PC (three routes at once)
kind: concept
keywords: connected via, relay, tailscale, secure tailscale link, direct, different network, no tailscale, how transfer connects
rpc: transfer.probe
appliesTo: desktop, selfhost

The old PC tries every route at the same time and uses the first that works, shown as **Connected via …**:

1. **Direct over Tailscale**: fastest, straight to the new PC's inbox listener (port 18799) on the Tailscale or local network address.
2. **Secure Tailscale link**: `tailscale serve` over HTTPS. Windows Firewall never sees it, so it works even when the firewall blocks the port.
3. **Encrypted InfiniBot relay**: works on any network when both PCs are online, even with no Tailscale. Only scrambled data passes through it, buffered in memory for seconds.

The new PC's receive screen shows each route as ready, off or failed. Tailscale is optional; it just makes big moves faster.

## core.transfer.windows-firewall | Windows Firewall blocks the transfer (port 18799)
kind: troubleshoot
keywords: windows firewall, 18799, allow through firewall, firewall rule did nothing, block rule, transfer timed out, uac
rpc: transfer.firewall.allow
appliesTo: desktop

On Windows the direct route needs an inbound rule for TCP **18799** (rule name **InfiniBot transfer inbox**, limited to Tailscale and local-subnet addresses). Windows treats the Tailscale adapter as a public network, so it's often blocked.

A hand-made 18799 rule can do nothing: if you ever dismissed Windows' "allow access?" prompt, Windows created a **BLOCK** rule for InfiniBot's program, and block rules win over allow rules. The new PC checks this and repairs it, disabling those BLOCK rules too, with one administrator (UAC) prompt. In manual mode use **Firewall › Allow through firewall**.

You don't strictly need it: the **Secure Tailscale link** and the **encrypted relay** don't depend on the firewall.

## core.transfer.cant-reach | "Couldn't reach the new PC by any route"
kind: troubleshoot
keywords: can't reach receiving instance, unknown or revoked transfer code, transfer timeout, connection refused, 127.0.0.1, transfer failed to connect
rpc: transfer.probe
appliesTo: desktop, selfhost

The old PC tried direct, secure Tailscale link and relay, and none answered for this code. Check, in order:

- InfiniBot is **open on the new PC with the code still showing** (closing it or restarting ends the pairing). Expired? **New code**.
- Both PCs are online. The relay works on any network, so a failure there usually means one PC is offline or blocks outgoing HTTPS.
- **Test connection** (manual mode) probes every address without uploading and lists each result: timeout = Tailscale off or firewall; refused = the receiver restarted; expired; wrong instance.
- An error naming only `127.0.0.1` came from a receiver older than 2026.11.17: update the new PC's app and make a new code.

## core.transfer.what-moves | What comes along in a move or full backup
kind: concept
keywords: what transfers, what moves, chat history, memory, copier sources, telegram login, broker logins, plugins data, settings moved
appliesTo: desktop, cloud, selfhost

A full move or backup includes: settings and connections, agents and their **chat history**, workspaces and **memory**, notes, projects, kanban, documents, research, reports, files, workflows, schedules and cron jobs, skills, MCP servers, voice settings, business/CRM databases, approvals history, installed plugins and **every plugin's data** (for Infinitrade: copier sources, routes, strategies, journal, indicators), and channel state.

**Accounts & keys** (API keys, vault, OAuth logins, WhatsApp session, plugin licences, the Telegram login and broker logins) travel encrypted: with the code's key in a move, or only with a passphrase in a file backup. Nothing unknown is silently left behind; it's moved and listed by name.

## core.transfer.what-stays | What does NOT move (re-pair or re-download)
kind: limitation
keywords: not transferred, re-pair phone, browser extension after move, logs not moved, local models after move, devices, what's left behind
appliesTo: desktop, cloud, selfhost

Machine-specific things are never copied and are recreated on the new PC:

- **Paired devices and push tokens**: pair your phone again (Mobile › Connect your phone).
- **The Chrome extension pairing and browser profiles**: reconnect the browser extension.
- **Federation keys and peers**: re-invite nodes.
- Logs, caches, running coder sessions, Python environments, local model runtimes and downloaded speech models (whisper), and the chat search index (rebuilt automatically).
- Paid and marketplace **plugin code** isn't copied; it's re-downloaded on the new PC (see the paid plugins entry).

The new PC keeps its own network settings (port, bind, auth), local runtimes and browser settings.

## core.transfer.paid-plugins | Paid plugins after a move or import
kind: troubleshoot
keywords: paid plugin missing after move, plugin locked after transfer, licence after move, kinglyvault after transfer, plugin not enabled new pc
nav: page:plugins, control:plugins/kinglyvault-link
appliesTo: desktop, cloud, selfhost

Paid and marketplace plugins are **re-downloaded** on the receiving instance at the same version, so licence checks apply there. Their **data is always restored**, even if the plugin can't be installed yet.

If the report says a paid plugin has no licence on the target: open **Home › Plugins**, use **Connect KinglyVault** (or the KinglyVault card) and sign in with the account that owns the plugin or the CEO plan. The plugin then installs and finds its moved data. Plugins you built or loaded yourself travel as files. On Cloud, paid plugins come with your Cloud plan instead.

## core.transfer.checklist | The checklist after a move, and its one-click fixes
kind: howto
keywords: move checklist, fix logins, use the moved copier settings, restart infinibot, moved one thing needs a click, copier sources empty after move
rpc: transfer.import.useIncoming, transfer.import.kept
appliesTo: desktop, selfhost

The new PC shows **Your InfiniBot is here** with a checklist built from its own verification: **Agents**, **Chats**, **Settings & connections**, **Telegram login**, **Copier sources**, **Broker logins**, **Live trading off**. "Moved — one thing needs a click" means an item has a button:

- **Fix logins**: re-seals moved logins so this PC can open them.
- **Use the moved copier settings**: if the new PC already had its own Infinitrade setup, a merge kept that one; this switches to the moved copy (LIVE stays off, undoable).
- **Restart InfiniBot**: some parts finish on restart.

If an item can't be fixed, log in again in that plugin's page.

## core.transfer.report-grace | Old PC waiting for the result after the new PC restarted
kind: concept
keywords: waiting for report, new pc restarted, transfer stuck checking, old pc still waiting, report grace
appliesTo: desktop, selfhost

After importing, the new PC restarts to load everything. The old PC keeps polling for the verification report, and the new PC keeps its inbox (and relay) reachable for **15 minutes** after the import so the report can still be fetched across that restart. Leave both PCs on until the old PC shows the result.

If the import fails, the new PC rolls back to exactly how it was ("The move didn't finish — this PC is unchanged") and, in a Move, the old PC resumes Infinitrade and keeps its bots. A crash or power loss mid-import is recovered at the next start: it resumes or rolls back by itself.

## core.transfer.backup-file | Back up to a file and import it elsewhere
kind: howto
keywords: back up to a file, ibbundle, passphrase, import a file, restore backup, old backup zip, download backup
rpc: transfer.export, transfer.import.inspect, transfer.import.apply
appliesTo: desktop, cloud, selfhost

**Back up to a file**: Settings › Backup & Transfer › **Back up to a file**, add a **passphrase** (at least 8 characters) and press **Back up now**, then **Download**. Without a passphrase your Telegram login, broker logins and API keys are **left out**; they're never written unencrypted. Don't lose the passphrase: it can't be recovered.

**Restore**: on the other instance, **Import a file** › drop the `.ibbundle` (old backup `.zip` files work too), enter the passphrase. It checks first ("Check complete: nothing has been written yet") with a per-part plan. Press **Import**: everything replaced is kept so you can undo, and InfiniBot restarts when done. Live trading arrives switched off.

## core.transfer.undo-and-schedule | Undo an import, and automatic backups
kind: howto
keywords: undo import, rollback import, recent imports, automatic backups, scheduled backup, keep backups
rpc: transfer.rollback, transfer.imports.list, transfer.schedule.set, transfer.schedule.run
appliesTo: desktop, cloud, selfhost

**Undo**: every import keeps the files it replaced. **Settings › Backup & Transfer › Recent imports › Undo** puts this instance back exactly as before (CLI: `infinibot import --rollback <importId>`).

**Automatic backups**: the **Automatic backups** card sets **Every** N hours, **Keep** the newest N files and the **Folder**. A passphrase for accounts & keys is stored sealed with a local key, never in plain text. Optionally **Also send a copy to another instance** (for example your Cloud workspace) using a backup-inbox code from `infinibot transfer receive --backup-inbox`; that instance only stores the files, it never imports them.

## core.transfer.agent | Ask an agent to move or back up InfiniBot
kind: howto
keywords: agent transfer, instance_transfer, ask agent to back up, approval for import, transfer passphrase secret
tools: instance_transfer, request_secret, wait_approval
nav: modal:approvals
appliesTo: desktop, cloud, selfhost

Owner chat agents have the `instance_transfer` tool: guide, inventory, export, inspect a bundle, receive (makes a code and tests it), send, status and undo. Anything that changes an instance needs **your approval**: applying an import, sending to another instance and undoing an import show an approval card (Approvals inbox and Telegram) with the plan, sizes and channel modes. Each approval covers exactly that one call.

A passphrase is never typed into chat: the agent opens a secure secret prompt and only gets a reference. The tool is refused in group chats and public channels.

## core.transfer.cloud | Moving between the desktop app and InfiniBot Cloud
kind: howto
keywords: desktop to cloud, cloud to desktop, upgrade to cloud, move cloud workspace, cloud transfer code
rpc: transfer.pair.create, transfer.send
appliesTo: desktop, cloud

Transfer works both ways with the same page. Make the code on the **receiving** side:

- **Desktop → Cloud**: open Settings › Backup & Transfer in your Cloud workspace, make a code there (only the signed-in owner can), then send from the desktop. The code carries the workspace's public address, so no Tailscale is needed, and a sleeping workspace stays awake during the upload.
- **Cloud → Desktop**: make the code on the desktop and send from Cloud; the relay or Tailscale carries it.

Things Cloud can't run (local models, Chrome extension, Droid Swarm) still keep their data, but stay inactive there.
