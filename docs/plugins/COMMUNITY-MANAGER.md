# Community Manager (Discord)

First-party plugin `community-manager` (`extensions/community-manager`). It runs any Discord server day to day: a welcome greeting, moderation with approvals, support tickets, verify + questions + lead routing, scheduled posts, a risk disclaimer for trading channels and private 1:1 guide threads.

- **Page:** `/community` (dashboard), setup wizard at `/community?step=1..8`.
- **Everything lives in the plugin:** engine, store and RPCs (`src/`), the UI (`ui/`, compiled into the control UI as a lazy chunk, like other first-party plugins), manifest, `learn.json`, listing icon and cover (`assets/`), roster agent (`agents/`). Core keeps only generic seams: the Discord event bus (`src/discord/community-events.ts`), the Discord REST helpers (`src/vault/discord.ts`) and the `discordCommunity` seam in `infinibot/plugin-sdk`.
- **Agent:** roster agent `community` (no exec or coder tools), bound to the picked server through `bindings[]`.
- **Tool:** `community` (status, leads, moderate, schedule_post, dm_members, activity, guide_member).
- **Lesson:** Learn → Plugins → Community Manager (three tours: setup, check and go live, day to day).

## Set it up (any user, about 10 minutes)

Install or enable **Community Manager** on the Plugins page, open **Community** in the sidebar and follow the wizard. Every step saves as you go.

| Step | What you do | What happens |
|---|---|---|
| 1 Create your bot | Four illustrated cards with a direct link to the [Developer Portal](https://discord.com/developers/applications): New Application → **Bot** → turn on **Server Members** and **Message Content** (Presence stays off) → **Public Bot** off → **Reset Token** → Copy | Nothing is saved yet |
| 2 Paste the token | Paste it into the password field → **Check & save** | `setup.saveToken` checks it with Discord (identity, intents, Public Bot) and stores it at `channels.discord.accounts.<id>.token` (InfiniBot's channel credential store, redacted everywhere, never returned). If InfiniBot's Discord connection is off, **Save & turn on Discord** writes the token and `plugins.entries.discord.enabled: true` in **one** write: one restart of about 20 s, and the page carries on by itself |
| 3 Invite & pick server | **Copy link** / **Open invite**, pick your server, Authorize. The server appears by itself (polled every 3 s); pick it | The invite link (`setup.inviteUrl`) asks for exactly what the chosen features need, never Administrator. Picking binds the server to the `community` agent |
| 4 Choose features | One switch per feature, each with a one-line explanation | `features.save`. Defaults for a new install: greeting, moderation, tickets on |
| 5 Channels & roles | Check the pre-filled picks (marked **auto**); anything **needed** but empty has **Create #name** / **Create @Role** | `setup.suggestMapping` matches by name; `setup.createChannel` / `createRole` make what's missing. Staff channels (mod log, staff, onboarding desk, bot test) are created private: @everyone denied, bot and staff roles allowed |
| 6 Fine-tune (optional) | Greeting wording + link buttons, moderation strictness, questions / welcome DM / next-step links, your team, disclaimer text | Only sections for features that are on are shown |
| 7 Check my setup | **Check my setup**, fix anything red, then **Start test mode** | See below. Test mode = the old Shadow: the bot watches and notes what it would do, and touches nothing |
| 8 Test & go live | Per feature: **Send a test**, look at it in Discord, flip **Go live** | See below |

### Check my setup (`setup.check`)

A green / red checklist. Every red item has a fix: a link to the exact page, a one-click button or a wizard step. Read-only: only GET calls reach Discord.

| Group | Checks | Fix for a red item |
|---|---|---|
| Your bot | token accepted · Server Members intent · Message Content intent · Public Bot off (warn) · Discord connection on in InfiniBot · events arriving (warn) | Developer Portal `…/applications/<app id>/bot` · **Turn on the Discord connection** (one restart) |
| Your server | server picked · bot is in it · server permissions for the chosen features | **Invite the bot again** (the invite link with the missing permissions) |
| What your features need | each feature's channels mapped · trading channel tagged for the disclaimer · somewhere safe for tests | **Create #name for me** |
| Channels | each mapped channel exists and the bot can do what it needs there, from its **effective** permissions (`@everyone` role + bot roles → Administrator → `@everyone` overwrite → role overwrites → member overwrite) | link to the channel + the exact permissions to allow |
| Roles | each mapped role exists, isn't owned by another bot, and (for roles the bot hands out) sits below the bot's role | **Create @Role for me** · "drag the bot's role above @X" |

The last result is saved (`Settings.lastCheck`) and shown on the dashboard's Health panel.

### Send a test, then Go live (`features.test`, `features.goLive`)

Each feature has three states: **Off** (the engine skips it entirely: no deletes, no approval requests, no tickets, no logs), **Test mode** (logs what it would do) and **Live**. A feature can only go live after its own test passed and its channels are mapped. Tests post for real, but only where staff look, and never ping, DM, time out or give a role to anyone:

| Feature | Send a test does |
|---|---|
| Welcome greeting | posts the real greeting (embed + link buttons) for the bot itself in the bot test channel |
| Verify, questions & leads | posts the Verify panel in the bot test channel; checks the Unverified / Verified roles sit below the bot |
| Moderation | checks the scam detector catches a fake Nitro link, posts and deletes a sample message, posts a mod-log entry |
| Risk disclaimer | posts a sample bot message with the disclaimer footer in the bot test channel |
| Support tickets | opens a private "🧪 Test ticket" thread under the support channel and writes in it |
| Scheduled posts | checks the @everyone approval rule and posts a sample in the bot test channel |
| 1:1 guide threads | opens a private "🧪 Guide test" thread under the guide channel; mentioning the **Tester** role adds the testers, nobody else. Going live sets `guide.mode` to `on`; switching back sets `test` |

The bot test channel is the **Bot test** purpose, falling back to **Staff**, then **Mod log**. Everything a test creates goes in the undo log.

### Manage

- **Overview:** what's on (Off / Test mode / Live per feature), Health (last check + **Check my setup**), **Recent actions** with **Undo** (test posts are deleted, test threads closed, timeouts lifted, bans lifted), KPIs, live activity, lead and mod queues.
- **Features tab:** every feature with a plain explanation, an On switch, Send a test, Go live / back to test mode and a link to its settings.
- **Pause everything** (header): one kill switch, any state.
- Tabs for Leads, Moderation, Tickets, Scheduled posts and 1:1 Guides only show while that feature is on.
- **Setup › Plugins › Community Manager** shows the same status with Pause / Open Community.

### Upgrading an existing install (migration)

Rows saved before the plugin went standalone (no `setupVersion`) are upgraded in memory on read and persisted on the next save (`src/features.ts` `migrateStoredSettings`):

- account id, server, channel and role ids, questions, welcome DM, offer links: unchanged (they are that install's saved config; rows without an account id get the old default `ycs`)
- features: every module **on**; **live** = what was acting (`mode: "live"` → all; Shadow → the `liveModules`), and those count as tested. The 1:1 guide follows its own `guide.mode`
- greeting copy: `greetingIntro` / `greetingLinks` = `null` → the original InfiniBot / KinglyVault line and buttons
- wizard position: the old 10-step `setupStep` maps onto the 8 steps (a finished setup lands on step 8)

Existing installs keep behaving exactly as before. New installs get account `community`, a generic welcome DM (`{server}`), a generic greeting line and no link buttons until the owner adds some. Older callers keep working: `control.liveModules` and `setup.goLive` map onto features.

## How it works

The plugin does not open its own Discord connection. Core's Discord monitor publishes four kinds of event on a small bus (`src/discord/community-events.ts`): member joins and leaves (these need `intents.guildMembers` on the account), guild messages, and presses of `cm:` buttons and `cmsel:` select menus. REST calls go through KinglyVault's Discord helpers (`src/vault/discord.ts`). The plugin reaches both through the `discordCommunity` seam in `infinibot/plugin-sdk`.

The engine is deterministic: there's no LLM in the fast path.

| Event | What happens |
|---|---|
| Join | Unverified role, one welcome DM ever, risk score from account age, raid counter (owner alert) |
| Verify button | Accounts younger than the preset's minimum age go to manual review. Otherwise the member gets Verified and the intake questions (select menus) start |
| Intake done | Weighted score 0–100 (hot ≥ 60, warm 30–59, nurture < 30), a **primary + secondary offer and a next step** (see Offer routing), interest roles, a lead assigned to the least-busy onboarder who covers that offer. Hot leads also get a private `#onboarding-desk` thread and a Telegram ping to the owner |
| Message | Scam links and phrases, banned financial claims and invite links are deleted. Scams also get a 1 h timeout plus a ban **queued for approval**. Trading channels get the disclaimer re-posted every N messages |
| Get help button | A ticket opens as a private thread under `#support` |
| Campaigns | Due posts go out. Anything that pings `@everyone` or `@here` waits for approval |

The approval gate covers bans, kicks, timeouts longer than 1 h, DMs to more than 25 people, and `@everyone`. Each one becomes a request in core's approval registry, so it shows up in the dashboard Mod queue, on Telegram and on mobile. Requests expire after 24 h, and an expired request counts as a deny.

### Offer routing (no dead ends)

Owner rule: everyone is directed somewhere, and there is never "no offer". `src/routing.ts` turns the intake answers into a primary offer, a secondary offer and a CTA. It does this for every input, including no answers at all:

| Who | Primary | Secondary |
|---|---|---|
| AI / automation / business with AI | InfiniBot | KinglyVault · Plugins |
| Learning / skills / digital products | KinglyVault · Learn | InfiniBot |
| Plugins / tools | KinglyVault · Plugins | InfiniBot |
| Trading, qualified (18+, allowed region, funded account) | Your trading group | KinglyVault · Learn |
| Trading, under 18 / age unknown / region blocked / not funded | KinglyVault · Learn (free trading education) | InfiniBot |
| **Fallback:** unknown, low score, networking, incomplete | InfiniBot (free) | KinglyVault · Learn (free) |

- **Hard age gate:** a member is never routed to the trading group, and never gets the trading interest role, unless an 18+ answer is confirmed. Under 18 or no age answer means KinglyVault free trading education.
- **Gate questions:** these are marked with `gate: "age" | "region" | "capital"` and per-option `pass`. When those tags are missing, the gate is inferred from the question id or label (`age`, `trading`, `region`…), and an unclear answer fails. If no region question is configured, the onboarder confirms the region in the the trading group checklist.
- **CTAs:** they point at the mapped `offer-infinibot` / `offer-kinglyvault` / `offer-golddesk` channels, or at `#infinibot-start-here` / `#vault-start-here` / `#gold-desk-start-here` when nothing is mapped. Owner links (`offerLinks`, https only) are appended. Prices and links are never invented.
- **Welcome DM:** `{offers}` places the default route in the DM. A template without `{offers}` gets it appended, so even a member who never finishes intake gets a next step.
- **Store guard and KPI:** the store refuses a lead without a primary offer, a secondary offer and a CTA. Legacy rows routed to `none` read as the default route. The dashboard KPI "Offer assigned" is the share of intake-done members with a routed lead, and the target is 100%.

**Modes:**

- **Setup:** events are ignored.
- **Shadow:** everything is logged and nothing is done on Discord.
- **Live:** the engine acts on Discord.
- **Pause:** a separate kill switch that stops every autonomous action, in any mode.

### Features, test mode and live modules

Since the standalone release every module is a **feature** (`Settings.features`, see "Send a test, then Go live" above). `mode` and `liveModules` are derived from it: `mode: "live"` when every feature that is on is live, otherwise `"shadow"`; `liveModules` = the live features. The older calls below still work and map onto features.

#### Live modules + the welcome greeting (older API)

`Settings.liveModules` lets single modules act **LIVE while the plugin stays in Shadow**.
Modules: `greeting`, `onboarding` (Unverified/Verified roles, intake, lead threads, owner pings),
`moderation`, `disclaimer`, `tickets`, `campaigns`, `guide` (1:1 guide threads, below). Mode `live` runs all of them, `paused` stops
all of them, and an empty or missing list keeps the plain global mode.

`greeting` = on every new member: one public post in the `welcome` channel (an embed with three
steps: read `start-here`, say hi in `introductions`, questions → `support` / `faq` (falls back to
`help`), lives in `lives`; link buttons to InfiniBot + KinglyVault from `offerLinks`, defaulting to
https://infinibotos.com and https://kinglyvault.com) plus the one welcome DM. The post mentions only
the new member (`allowedMentions: { parse: [], users: [id] }`). Above 5 greetings a minute, joins
are collected for 60 s and greeted in one combined post (≤ 20 mentions + "and N more"). With only
the greeting live, the DM is the built-in three steps + "Reply here or open a ticket" (your
`welcomeDm` template is used in full Live only). Closed DMs (403 / 50007) are skipped silently and
never retried.

Turning it on is **hot** (no restart): settings live in the plugin's SQLite store and the engine
re-reads them on every event.

```bash
# `channels` is merged into the existing channel map (only the purposes you pass change)
infinibot gateway call community-manager.control.liveModules --params '{"modules":["greeting"],
  "channels":{"introductions":"<channel id>","faq":"<channel id>","lives":"<channel id>"}}'
infinibot gateway call community-manager.status --json   # liveModules ["greeting"]; health "mode" = "shadow · live: Welcome greeting"
# off again: --params '{"modules":[]}'
```

The /community wizard step 8 and the Features tab show the same thing per feature (Send a test → Go live).

### 1:1 guide threads

Under clear criteria the guide opens a **private thread** for one member under the `guide` channel
(falls back to `help`, then `start-here`; members must be able to *see* that channel). The thread is
invite-only (`type 12`, `invitable: false`): the member + the bot. Staff with **Manage Threads** on
that channel can see every guide thread. The code lives in `src/guide.ts` (pure criteria, guards and
copy) and `src/guide-runner.ts` (the Discord side).

**Criteria** (each can be switched off): finished the onboarding questions (optional min score),
help / how-to in public, buying intent (price / plan / buy / download + a product), trading /
funding interest, stuck (the same member asks twice inside `stuckWindowMinutes` and nobody else
speaks in that channel), qualified signals (a "got funded" / "bought the plan" message, or
`community-manager.guide.signal` from KinglyVault / Whop / an agent), and manual (staff or the
`community` agent tool `guide_member`).

**Guards** (first failing one wins; `manual` skips only the channel rules, cooldown and caps):
mode off / staff test mode, trigger off, no guide channel, bots, staff (active team members, the
guide's `staffRoleIds` and the mapped staff / onboarder / moderator roles), role deny / allow lists
(unknown roles fail closed), channel deny / allow lists (staff, mod-log, support, onboarding-desk
and trading channels never trigger), opt-out, an open ticket or an onboarder-claimed lead (a human
thread already exists), a guide already open, `maxThreadsPerMember` (lifetime), `cooldownHours`,
`maxThreadsPerDay` (rolling 24 h).

**In the thread:** a short welcome, then the qualifying select menus (the interest question, plus
the trading gates only for trading interest; answers are saved as intake answers), then the route
from `routing.ts` with direct links (everyone gets an offer; the trading group only for 18+, an allowed
region and funded account; minors and unfunded members get KinglyVault's free trading education). The
interest roles the member is entitled to are granted (no trading role without 18+ confirmed), and a
lead is created if they had none. Free text is answered by the owner's default model (`host.runLLM`,
compliance-checked, mass and role mentions stripped) or a fixed reply when `aiReplies` is off.
Hand-off to staff (staff roles pinged, the lead's onboarder added, owner alerted) happens on
**Talk to a human**, "human / staff" in a message, two "still stuck" messages, `maxAiTurns`, an
AI reply blocked by the compliance filter, or the model's `[HANDOFF]`. Once a staff member writes
in the thread, the AI stays quiet. **I'm sorted** / **Stop guiding me** close the thread (stop also
opts the member out). Idle threads close after `idleCloseHours`. Every close archives the thread
and posts a transcript summary (no mentions) to `summaryChannelId` → `staff` → `mod-log`.

**Defaults: OFF.** Three switches must all allow it before anything reaches a member:
`guide.mode` (`off` → `test` → `on`), the engine gate (mode `live`, or `guide` in `liveModules`
while in Shadow; anything else logs only) and the guards. Settings are hot (no restart). Use
/community → **1:1 Guides**, or:

```bash
infinibot gateway call community-manager.guide.saveConfig --params '{"guide":{"mode":"test","testRoleId":"<guide-tester role id>"}}'
infinibot gateway call community-manager.control.liveModules --params '{"modules":["greeting","guide"],"channels":{"guide":"<channel id>"}}'
infinibot gateway call community-manager.guide.config --json      # resolved channel, staff roles, engine "acts" / "logs only"
infinibot gateway call community-manager.guide.sessions --params '{"open":true}' --json
infinibot gateway call community-manager.guide.signal --params '{"userId":"<id>","signal":"funded-proof","detail":"KV funding proof approved"}'
infinibot gateway call community-manager.guide.saveConfig --params '{"guide":{"mode":"off"}}'   # kill switch for guides only
```

Bot permissions in the guide channel: View Channel, Create Private Threads, Send Messages in
Threads, Manage Threads (archive) and Manage Roles (interest roles, already needed by onboarding).

## Secrets

The bot token is stored only at `channels.discord.accounts.<accountId>.token` (account `community` on a new install), together with `intents.guildMembers: true`. That is InfiniBot's channel credential store: `config.get` redacts every `*token*` key. The token is:

- sent by the wizard to `community-manager.setup.validateToken` / `saveToken`
- never returned, logged or stored in the plugin DB
- redacted from any Discord error text before it reaches a response
- never present in the UI bundle

`saveToken` refuses to write while the Discord channel plugin is off, because in that state `channels.discord.*` has no hot-reload rule and the write restarts the whole gateway. The wizard then offers **Save & turn on Discord** (`allowRestart: true`): the token and `plugins.entries.discord.enabled: true` go in one write, so there is exactly one restart. `setup.enableDiscord` does the same switch alone (it asks for `confirm: true`).

## Tests

Targeted :

```bash
npx vitest run extensions/community-manager src/discord/community-events.test.ts
```

- `extensions/community-manager/standalone.test.ts`: migration of an older row (behaviour, account, copy, wizard step), new-install defaults, invite-URL permissions per feature, effective channel permissions, **Check my setup** against a mocked Discord REST (all green, no / rejected token, intents off, Discord connection off, bot not in server, missing permissions, channel overwrites, deleted channels, roles above the bot), feature gating (off is inert, test mode logs, live acts), Send a test per feature, Go live gating, undo, auto-detect, create channel / role, the one-write token + Discord switch.
- `extensions/community-manager/community-manager.test.ts`: scoring and routing, compliance, the approval gate, modes, token handling, the wizard RPCs and the manifest.
- `extensions/community-manager/guide.test.ts`: the 1:1 guide criteria, guards, routing copy and thread flow against a mocked Discord REST.
- `extensions/community-manager/ui/logic.test.ts`: wizard steps, feature stages, status label, checklist grouping and dashboard helpers.
- `src/discord/community-events.test.ts`: the event bus, the listeners and components, and the Vault REST changes.
- `ui/src/ui/views/setup-wizard.discord-token.test.ts`: the core wizard's `token` key fix.
