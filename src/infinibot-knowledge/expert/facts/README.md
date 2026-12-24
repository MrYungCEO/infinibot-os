# InfiniBot expert facts (curated)

What the code can't express on its own: troubleshooting, known limitations,
"which update do I need", deployment differences, plans and entitlements,
and real-world how-tos. Each `## ` section becomes one chunk of the
generated knowledge base (`scripts/gen-infinibot-knowledge.ts` →
`generated/expert-knowledge.generated.ts`). Agents get the chunks via
`infinibot_help`.

This file is NOT ingested; every other `*.md` here is.

## File format

```markdown
---
pack: infinitrade          # plugin id, or "core"
title: Infinitrade — Telegram login
---

## infinitrade.telegram.code-not-arriving | Telegram login code never arrives
kind: troubleshoot
keywords: code not arriving, no sms, resend, login code, sent in app
nav: control:infinitrade/copier/telegram-login
rpc: infinitrade.copier.telegram.qr.start
tools: infinitrade_copier
settings: plugins.entries.infinitrade.config.dataMode
update: plugin
appliesTo: desktop, cloud, selfhost
since: Infinitrade 2026.11.18

Body: 40–160 words of plain facts.
```

### Rules

- **Id** (`## <id> | <Title>`): stable, lowercase, dotted; prefix = the pack
  (`core.` or the plugin id). Never rename an id. Add a new one instead.
- **kind**: one of `troubleshoot`, `limitation`, `howto`, `concept`,
  `deployment`, `plan`, `release`.
- **nav / rpc / tools / settings** (all optional, comma separated) must be REAL:
  - nav = ids from `src/ui-targets/ui-targets.json` (`page:…`, `control:…`,
    `section:…`, `plugin:…`, `nav:…`).
  - rpc = gateway methods (`src/gateway/server-methods-list.ts`) or plugin
    manifest `contributes.rpc[].method`.
  - tools = agent tool names (core or plugin `contributes.tools`).
  - settings = config paths (`src/config/schema.ts` / zod) or
    `plugins.entries.<id>.config.<key>`.
  The knowledge test fails on any unknown reference.
- **update**: what the user needs for this to apply on their install:
  `desktop` (new InfiniBot desktop app, because plugin pages are compiled
  into the app UI), `plugin` (plugin update from Home › Plugins), `cloud`
  (arrives with a Cloud image roll), `config` (a setting change), or `none`.
- **appliesTo**: `desktop` (Windows/macOS/Linux desktop app), `cloud`
  (InfiniBot Cloud hosted tenant), `selfhost` (npm/CLI gateway).
- Body: exact UI labels and breadcrumbs (`Settings › Backup & Transfer`),
  the cause, then what to do. Say clearly when something does NOT exist or
  is not possible. No guessing: every claim must be traceable to code,
  a changelog or docs.
- **No owner-private info**: no personal names, chat ids, emails, phone
  numbers, tenant/machine ids, local paths under /home, internal
  branch names, commit hashes or rollback tags. The test scans for these.
  This knowledge ships to customers.
