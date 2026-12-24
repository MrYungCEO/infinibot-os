# AI-first coverage (generated)

> `node --import tsx scripts/ui-targets/ai-first-coverage.ts` — every page / tab / setting of the areas below: registered in the UI target registry? navigable by agents (`ui_navigate`)? settable by agents (`ui_do` action whose result shows there)? Read-only places have nothing to set.

Rows 82 · registered 82 · navigable 82 · settable 69 · read-only 8 · actions 66

| Area | Places | Registered | Navigable | Settable | Read-only | Gaps |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Community Manager | 16 | 16 | 16 | 16 | 0 | 0 |
| Channels | 4 | 4 | 4 | 3 | 1 | 0 |
| Agents | 2 | 2 | 2 | 2 | 0 | 0 |
| Backup & Transfer | 2 | 2 | 2 | 2 | 0 | 0 |
| Settings | 33 | 33 | 33 | 23 | 7 | 3 |
| Plugins/Marketplace | 13 | 13 | 13 | 13 | 0 | 0 |
| Schedules | 3 | 3 | 3 | 3 | 0 | 0 |
| Studio | 9 | 9 | 9 | 7 | 0 | 2 |

## Community Manager

| Place | Id | Registered | Navigable | Settable | Actions |
| --- | --- | :-: | :-: | :-: | --- |
| Community › Community (Community Manager) | `page:community` | ✓ | ✓ | ✓ | `community-manager.pause` `community-manager.community.select` `community-manager.features` `community-manager.features.golive` `community-manager.lead.update` `community-manager.undo` `community-manager.ticket.update` `community-manager.campaign.create` `community-manager.guide.config` `community-manager.customize` `community-manager.discord.enable` `community-manager.community.create` `community-manager.template.apply` |
| Community Manager › Settings | `plugin:community-manager/section/settings` | ✓ | ✓ | ✓ | `plugins.config` `community-manager.community.create` |
| Community Manager plugin | `plugin:community-manager` | ✓ | ✓ | ✓ | `plugins.enable` `plugins.disable` `plugins.permission` `plugins.config` `community-manager.community.create` `plugins.update` `plugins.uninstall` `community-manager.pause` |
| Community Manager › On/off switch | `plugin:community-manager/enable` | ✓ | ✓ | ✓ | `plugins.enable` `plugins.disable` |
| Community Manager › Community Manager | `plugin:community-manager/settings/overview` | ✓ | ✓ | ✓ | `plugins.config` `community-manager.community.create` |
| Community › Overview | `plugin:community-manager/view/overview` | ✓ | ✓ | ✓ | `community-manager.pause` `community-manager.community.select` |
| Community › Features | `plugin:community-manager/view/features` | ✓ | ✓ | ✓ | `community-manager.features` `community-manager.features.golive` |
| Community › Leads | `plugin:community-manager/view/leads` | ✓ | ✓ | ✓ | `community-manager.lead.update` |
| Community › Moderation | `plugin:community-manager/view/moderation` | ✓ | ✓ | ✓ | `community-manager.undo` |
| Community › Tickets | `plugin:community-manager/view/tickets` | ✓ | ✓ | ✓ | `community-manager.ticket.update` |
| Community › Scheduled posts | `plugin:community-manager/view/campaigns` | ✓ | ✓ | ✓ | `community-manager.campaign.create` |
| Community › 1:1 Guides | `plugin:community-manager/view/guides` | ✓ | ✓ | ✓ | `community-manager.guide.config` |
| Community › Analytics | `plugin:community-manager/view/analytics` | ✓ | ✓ | ✓ | `community-manager.undo` |
| Community › Customize | `plugin:community-manager/view/customize` | ✓ | ✓ | ✓ | `community-manager.customize` |
| Community › Discord bot | `plugin:community-manager/view/bot` | ✓ | ✓ | ✓ | `community-manager.discord.enable` |
| Community › Setup | `plugin:community-manager/view/setup` | ✓ | ✓ | ✓ | `community-manager.community.create` `community-manager.discord.enable` `community-manager.template.apply` |

## Channels

| Place | Id | Registered | Navigable | Settable | Actions |
| --- | --- | :-: | :-: | :-: | --- |
| Channels | `page:channels` | ✓ | ✓ | ✓ | `channels.pairing.approve` `channels.connect` `channels.test` `channels.logout` |
| Channels › Inbox | `page:channels/inbox` | ✓ | ✓ | — |  |
| Channels › Telegram | `control:channels/telegram` | ✓ | ✓ | ✓ | `channels.connect` `channels.test` `channels.logout` |
| Channels › Discord | `control:channels/discord` | ✓ | ✓ | ✓ | `channels.connect` `channels.test` `channels.logout` |

## Agents

| Place | Id | Registered | Navigable | Settable | Actions |
| --- | --- | :-: | :-: | :-: | --- |
| Agents | `page:agents` | ✓ | ✓ | ✓ | `agents.archive` `agents.create` `agents.update` |
| Agents › Edit agent | `page:agents/edit` | ✓ | ✓ | ✓ | `agents.create` `agents.update` |

## Backup & Transfer

| Place | Id | Registered | Navigable | Settable | Actions |
| --- | --- | :-: | :-: | :-: | --- |
| Backup & Transfer | `page:backup-transfer` | ✓ | ✓ | ✓ | `transfer.backup` `transfer.move` |
| Backup & Transfer › Move to another PC | `section:transfer/move` | ✓ | ✓ | ✓ | `transfer.move` |

## Settings

| Place | Id | Registered | Navigable | Settable | Actions |
| --- | --- | :-: | :-: | :-: | --- |
| Setup | `page:setup` | ✓ | ✓ | ✓ | `settings.config.patch` `settings.coders.backend` `settings.kinglyvault.connect` `settings.setup.wizard` `settings.mcp.add` `settings.remote.enable` `settings.voice.pipeline` |
| Setup › Config | `page:setup/config` | ✓ | ✓ | ✓ | `settings.config.patch` |
| API Keys | `page:apikeys` | ✓ | ✓ | ✓ | `settings.apikey.add` |
| Appearance | `page:appearance` | ✓ | ✓ | ✓ | `settings.theme` |
| Team & Access | `page:access` | ✓ | ✓ | ✓ | `settings.users.invite` |
| Setup › Remote access | `section:setup/remote` | ✓ | ✓ | ✓ | `settings.remote.enable` |
| Skills | `page:skills` | ✓ | ✓ | ✓ | `settings.skills.install` |
| Voice | `page:voice` | ✓ | ✓ | ✓ | `settings.voice.pipeline` `settings.voice.tts` |
| API Keys › Usage & plans | `page:apikeys/usage` | ✓ | ✓ | — |  |
| MCP | `page:mcp` | ✓ | ✓ | ✓ | `settings.mcp.add` |
| Setup › Components | `page:setup/components` | ✓ | ✓ | ✓ | `settings.config.patch` |
| Setup › Coders | `page:setup/coders` | ✓ | ✓ | ✓ | `settings.coders.backend` |
| Setup › Connect KinglyVault | `page:setup/kinglyvault` | ✓ | ✓ | ✓ | `settings.kinglyvault.connect` |
| Setup › Connect Vector Games | `page:setup/vectorgames` | ✓ | ✓ | ✗ |  |
| Users | `page:users` | ✓ | ✓ | ✓ | `settings.users.invite` |
| Profiles | `page:profiles` | ✓ | ✓ | ✓ | `settings.users.invite` |
| Mobile | `page:mobile` | ✓ | ✓ | — |  |
| Mobile › Build the app | `page:mobile/build` | ✓ | ✓ | — |  |
| Mobile › Web Preview | `page:mobile/web` | ✓ | ✓ | — |  |
| Setup › Quick Start | `section:setup/quickstart` | ✓ | ✓ | ✓ | `settings.setup.wizard` |
| Setup › Overview | `section:setup/overview` | ✓ | ✓ | — |  |
| Setup › MCP Integration | `section:setup/mcp` | ✓ | ✓ | ✓ | `settings.mcp.add` |
| Setup › Docker | `section:setup/docker` | ✓ | ✓ | — |  |
| Setup › Setup Wizard | `section:setup/wizard` | ✓ | ✓ | ✓ | `settings.setup.wizard` |
| Setup › Advanced wizard | `section:setup/wizard-advanced` | ✓ | ✓ | ✓ | `settings.setup.wizard` |
| Setup › Connect KinglyVault | `section:setup/kinglyvault` | ✓ | ✓ | ✓ | `settings.kinglyvault.connect` |
| Setup › Desktop orb | `section:setup/desktop-orb` | ✓ | ✓ | ✗ |  |
| Setup › Backups | `section:setup/backups` | ✓ | ✓ | ✗ |  |
| Setup › Install & Connect | `section:setup/install` | ✓ | ✓ | — |  |
| Setup › Network | `section:setup/network` | ✓ | ✓ | ✓ | `settings.config.patch` |
| Setup › Instance | `section:setup/instance` | ✓ | ✓ | ✓ | `settings.config.patch` |
| Setup › Coding Backend | `section:setup/coder-backend` | ✓ | ✓ | ✓ | `settings.coders.backend` |
| Setup › Voice | `section:setup/voice` | ✓ | ✓ | ✓ | `settings.voice.pipeline` |

Gaps:
- page:setup/vectorgames: nothing settable by agents
- section:setup/desktop-orb: nothing settable by agents
- section:setup/backups: nothing settable by agents

## Plugins/Marketplace

| Place | Id | Registered | Navigable | Settable | Actions |
| --- | --- | :-: | :-: | :-: | --- |
| Plugins | `page:plugins` | ✓ | ✓ | ✓ | `plugins.updates.check` `plugins.install` `plugins.enable` |
| Business & Agency plugin | `plugin:business-agency` | ✓ | ✓ | ✓ | `plugins.enable` `plugins.disable` `plugins.permission` `plugins.config` `plugins.update` `plugins.uninstall` |
| Business & Agency › Settings | `plugin:business-agency/section/settings` | ✓ | ✓ | ✓ | `plugins.config` |
| HoloCanvas plugin | `plugin:canvas-library` | ✓ | ✓ | ✓ | `plugins.enable` `plugins.disable` `plugins.permission` `plugins.config` `plugins.update` `plugins.uninstall` |
| HoloCanvas › Settings | `plugin:canvas-library/section/settings` | ✓ | ✓ | ✓ | `plugins.config` |
| Discipline plugin | `plugin:discipline` | ✓ | ✓ | ✓ | `plugins.enable` `plugins.disable` `plugins.permission` `plugins.config` `plugins.update` `plugins.uninstall` |
| Discipline › Settings | `plugin:discipline/section/settings` | ✓ | ✓ | ✓ | `plugins.config` |
| Whiteboard plugin | `plugin:whiteboard` | ✓ | ✓ | ✓ | `plugins.enable` `plugins.disable` `plugins.permission` `plugins.config` `plugins.update` `plugins.uninstall` |
| Whiteboard › Settings | `plugin:whiteboard/section/settings` | ✓ | ✓ | ✓ | `plugins.config` |
| Part Scan plugin | `plugin:part-scan` | ✓ | ✓ | ✓ | `plugins.enable` `plugins.disable` `plugins.permission` `plugins.config` `plugins.update` `plugins.uninstall` |
| Part Scan › Settings | `plugin:part-scan/section/settings` | ✓ | ✓ | ✓ | `plugins.config` |
| SolidCraft CAD plugin | `plugin:solidcraft` | ✓ | ✓ | ✓ | `plugins.enable` `plugins.disable` `plugins.permission` `plugins.config` `plugins.update` `plugins.uninstall` |
| SolidCraft CAD › Settings | `plugin:solidcraft/section/settings` | ✓ | ✓ | ✓ | `plugins.config` |

## Schedules

| Place | Id | Registered | Navigable | Settable | Actions |
| --- | --- | :-: | :-: | :-: | --- |
| Schedule | `page:schedule` | ✓ | ✓ | ✓ | `schedules.create` `schedules.pause` `schedules.run` `schedules.delete` |
| Schedule › Cron jobs | `page:schedule/cron` | ✓ | ✓ | ✓ | `schedules.pause` |
| Schedule › Recurring | `page:schedule/recurring` | ✓ | ✓ | ✓ | `schedules.pause` |

## Studio

| Place | Id | Registered | Navigable | Settable | Actions |
| --- | --- | :-: | :-: | :-: | --- |
| Content Studio › Content Studio | `page:content-pages` | ✓ | ✓ | ✗ |  |
| Content Studio › Content intelligence | `page:content-intel` | ✓ | ✓ | ✗ |  |
| Product Studio › Product Studio | `page:product-studio` | ✓ | ✓ | ✓ | `monsoon-studio.project.create` `monsoon-studio.theme.apply` `monsoon-studio.render` |
| Content Studio plugin | `plugin:content-studio` | ✓ | ✓ | ✓ | `plugins.enable` `plugins.disable` `plugins.permission` `plugins.config` `plugins.update` `plugins.uninstall` |
| Content Studio › On/off switch | `plugin:content-studio/enable` | ✓ | ✓ | ✓ | `plugins.enable` `plugins.disable` |
| Content Studio › Settings | `plugin:content-studio/section/settings` | ✓ | ✓ | ✓ | `plugins.config` |
| Product Studio plugin | `plugin:monsoon-studio` | ✓ | ✓ | ✓ | `plugins.enable` `plugins.disable` `plugins.permission` `plugins.config` `plugins.update` `plugins.uninstall` `monsoon-studio.project.create` `monsoon-studio.theme.apply` `monsoon-studio.render` |
| Product Studio › On/off switch | `plugin:monsoon-studio/enable` | ✓ | ✓ | ✓ | `plugins.enable` `plugins.disable` |
| Product Studio › Settings | `plugin:monsoon-studio/section/settings` | ✓ | ✓ | ✓ | `plugins.config` |

Gaps:
- page:content-pages: nothing settable by agents
- page:content-intel: nothing settable by agents
