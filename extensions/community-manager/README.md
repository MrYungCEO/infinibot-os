# Community Manager (InfiniBot plugin)

Runs your Discord server: welcome greeting, moderation with approvals, support tickets,
verify + questions + leads, scheduled posts, a risk disclaimer and private 1:1 guide threads.

**Set up:** Plugins → enable **Community Manager** → open **Community** → follow the 8 steps
(create the bot, paste the token, invite it, choose features, channels & roles, fine-tune,
Check my setup, Send a test → Go live). Everything starts in test mode.

Full guide, checks, tests, migration and RPC reference: [`docs/plugins/COMMUNITY-MANAGER.md`](../../docs/plugins/COMMUNITY-MANAGER.md).
Lesson: `learn.json` (Learn → Plugins → Community Manager).

| Folder | What |
|---|---|
| `src/` | engine, store (SQLite under `<stateDir>/plugin-data/community-manager`), RPCs, setup checks, feature tests, migration (`features.ts`) |
| `ui/` | `/community` page: wizard, dashboard, 1:1 guides panel, plugin settings section |
| `assets/` | listing icon + cover, wizard illustrations |
| `agents/` | the `community` roster agent |
