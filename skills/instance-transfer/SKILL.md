---
name: instance-transfer
description: Move, back up or restore the user's whole InfiniBot (new PC, Windows, Mac, Linux, Cloud workspace) with the instance_transfer tool. Use when the user says move / transfer / migrate / copy / back up / restore my InfiniBot.
metadata: {"infinibot":{"emoji":"📦"}}
---

# Move or back up InfiniBot (instance_transfer)

Do it FOR the user with the `instance_transfer` tool. Don't send them to the docs.
It only works in a private chat with the user (it refuses in group chats and
public channels).

## Two machines (the usual case)

1. `instance_transfer {action:"guide", scenario:"<what they said>"}`. It tells you which side does what.
2. On the **NEW** instance (where InfiniBot should end up): `{action:"receive"}`.
   Show the code, the addresses inside it and the Test connection result.
   If no remote address works, explain the fix: same Tailscale network or LAN,
   allow the firewall prompt on Windows, or pass `manualAddresses`.
3. On the **OLD** instance (where the data is now):
   - `{action:"inventory"}`: explain what moves and how big it is.
   - Ask for a passphrase with `request_secret {name:"transfer-passphrase"}` so
     keys and connected accounts come along encrypted. Pass `passphraseRef`.
     Never ask for it in chat and never repeat it.
   - `{action:"send", code, dryRun:true, passphraseRef}`: approve it, then read the
     receiver's plan back to the user.
   - `{action:"send", code, passphraseRef, channels:{...}}`: approval card, `wait_approval`,
     then repeat the same call.

## One file (backup / restore)

- Backup: `{action:"export", preset:"full", passphraseRef}` gives the file and a download link.
  `dryRun:true` only reports.
- Restore: `{action:"import_inspect", path|file}` shows the plan with nothing changed.
  Then `{action:"import_apply", ...}` brings up an approval card. Repeat the call after approval.

## Explain in plain words

- **Preset**: `essentials` is the default (everything except approvals,
  verification, media and reports). `full` is everything. `settings-only` is
  config, plugins, MCP, skills and secrets. Use `exclude:[...]` to drop parts.
- **Channels**: `copy` is the default. The bot arrives turned OFF on the new side.
  `move` switches the bot over and turns it off here. `skip` leaves it behind.
  Never leave one bot token live on two instances.
- **Modes per part**: `auto` replaces when the target has nothing for that part,
  otherwise it merges. `merge` keeps what is there. `replace` swaps it. `skip`
  leaves it.
- **LIVE trading** always arrives DISARMED. Re-arm on the new side with the typed phrase.
- Paid plugins download again on the new side with the same account.
- Every import keeps a backup of what it overwrites. `{action:"undo", importId}`
  needs an approval and puts it back. A failed import rolls itself back.

## When it fails

Read `advice` in the result and propose it:
- Infinitrade check failed: retry with `exclude:["plugin-data"]` (or
  `modes:{"plugin-data":"skip"}`), or update the receiving InfiniBot first.
- Wrong passphrase: ask again with `request_secret`.
- Checksum mismatch: make a fresh export or send it again.
- Not enough disk space: free some, or exclude media, verification or reports.
- Bundle is newer than this InfiniBot: update this instance, then retry.
- Follow long jobs with `{action:"status", jobId}`, or with `pairingId` on the receiving side.
