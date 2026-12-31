# InfiniBot: your own personal AI operating system

<p align="center">
  <a href="https://cloud.infinibotos.com/pricing"><img src="https://img.shields.io/badge/Start_on-InfiniBot_Cloud-gold?style=for-the-badge" alt="Start on InfiniBot Cloud"></a>
  <a href="https://github.com/MrYungCEO/infinibot-desktop-releases/releases/latest"><img src="https://img.shields.io/github/v/release/MrYungCEO/infinibot-desktop-releases?style=for-the-badge&label=Desktop" alt="Latest InfiniBot Desktop release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-blue.svg?style=for-the-badge" alt="License: Apache-2.0 (Open Source Core)"></a>
  <img src="https://img.shields.io/badge/Node-22.12%2B-brightgreen?style=for-the-badge" alt="Requires Node.js 22.12 or newer">
</p>

## What is InfiniBot?

**InfiniBot is your own personal AI operating system: a team of AI agents that runs on your computer or in InfiniBot Cloud and does real work across your apps.**
Its agents research, write, code and answer your messages, and anything risky waits for your approval.

**Start here: [InfiniBot Cloud](https://cloud.infinibotos.com/pricing)** gives your AI team its own private cloud machine, with nothing to
install. See [plans and pricing](https://cloud.infinibotos.com/pricing).

Prefer to run it yourself? The [desktop app](https://infinibotos.com/download) (Windows, Linux) and the [npm package](#how-do-i-install-it)
are free.

| | |
| --- | --- |
| Website | <https://infinibotos.com> |
| InfiniBot Cloud | <https://cloud.infinibotos.com/pricing> |
| Docs | <https://infinibotos.com/docs/> |
| Download (desktop app) | <https://infinibotos.com/download> |
| Learn (courses) | <https://cloud.infinibotos.com/learn> |
| Compare with other agents | <https://cloud.infinibotos.com/compare> |

---

## What can InfiniBot do?

InfiniBot runs a team of agents that work in the background and report back to one chat. A main agent hands parts of a
job to specialist agents (for example a researcher, a writer and a coder). Typical jobs:

- **Find leads and research.** Research a niche, compare suppliers or competitors, and write a short summary with sources.
- **Make content.** Draft posts, captions and video scripts for you to review and schedule.
- **Answer messages.** Reply on Telegram, WhatsApp, Discord, Slack, Signal and more from your own business info, and pass the tricky ones to you.
- **Write and fix code.** Run coding agents (Claude Code, Codex, OpenCode, Gemini CLI) on your projects and repos.
- **Run on a schedule.** Scheduled tasks, verified goal runs, a work queue, and approval gates (for example on Telegram).
- **Keep your work organized.** Projects with a kanban board, files, notes, memory and a knowledge graph that links them.

| Area | What it does |
| --- | --- |
| **Chat, Grid and Voice** | Chat with any agent, run many sessions side by side, and talk out loud. Local voice is the default, with a built-in engine (no Docker); cloud voices run on your own provider key |
| **Use your subscription** | Run your agents on the Claude, ChatGPT, Google (Gemini) or Grok plan you already have, through the provider's official CLI (Claude Code, Codex CLI, Gemini CLI, Grok Build; also OpenCode). No API key. Desktop app and self-host |
| **Group chat** | Several agents in one conversation with shared context |
| **Agents** | Your agent roster, sub-agents and coding agents (Claude Code, Codex, OpenCode), with a live agent map |
| **Secure Mode** | A key-based secure lane (desktop and self-host): local models only, an allowlist of tools, an encrypted vault in your OS keyring, sealed secure files, and secure local web research with an approval card |
| **Files** | Grid, gallery and list views with a rich viewer. Files you add are OCR'd on your machine (self-host), and local video analysis feeds the same file context |
| **Knowledge graph** | Projects, tasks, files, CRM records and memory linked in one graph, plus a graph for each project |
| **Projects** | Local kanban with agent-runnable tasks. Attach a git repo to a project to see repo badges |
| **Repos & deploy** | Attach repos to projects, set a deploy branch, check branch health, and clean up safely with a restore option |
| **Browser agent** | An agent browser with named profiles that keep saved logins per site |
| **Local runtime manager** | Swaps the GPU between vLLM and Ollama, with a GPU widget (self-host) |
| **Plugins** | A Plugins page to browse, buy and turn plugins on (see [Plugins](#plugins)) |
| **Multi-user workspaces** | Optional, off by default: invite people, deny-by-default permissions, an Access page |
| **Mobile app** | Pair your phone with a QR code: chat, sessions, kanban, notes and voice |
| **Federation** | Link several machines into one InfiniBot (optionally over Tailscale) |
| **Skills and MCP** | Bundled skills, saved workflows, and an MCP server that gives coding agents InfiniBot's tools |
| **Learn** | Interactive courses for each area, plus a certificate ([cloud.infinibotos.com/learn](https://cloud.infinibotos.com/learn)) |

### Plugins

Open-core plugins are included under Apache-2.0: Business & Agency, Canvas Library, Content Studio, Discipline, Whiteboard, and RoboVoice Bridge (`extensions/robovoice-bridge`).
Proprietary Pro, Agency & Commercial plugins (InfiniTrade, Solatrix, OmniClinic, Droid Swarm, InfiCode, Products, FlyPic), Multi-Tenant Fleet, White-Label Builder, and Vertical AI OS kits are available through [InfiniBot Cloud](https://cloud.infinibotos.com/pricing) and [Commercial Licenses](https://cloud.infinibotos.com/licenses/) (see [`COMMERCIAL.md`](./COMMERCIAL.md)).

---

## How do I install it?

**Fastest: [InfiniBot Cloud](https://cloud.infinibotos.com/pricing).** Pick a plan, sign in with an email code, and your private
cloud machine is set up for you. It works in any modern browser, including on a phone or a Mac.

**Run it yourself (free):**

### 1. Download

Go to **<https://infinibotos.com/download>** and pick your system:

| System | File |
| --- | --- |
| Windows 10/11 (64-bit) | `InfiniBot-Setup-x64.exe` |
| Linux (x86_64) | `InfiniBot-x86_64.AppImage`, or `infinibot_amd64.deb` for Debian/Ubuntu |
| macOS | Coming soon. Use [InfiniBot Cloud](https://cloud.infinibotos.com/pricing) or the [npm install](#install-with-npm-windows-macos-linux) for now |

Installers and `SHA256SUMS` are also on the
[desktop releases page](https://github.com/MrYungCEO/infinibot-desktop-releases/releases/latest). Installed apps update
themselves. On Windows, 2026.10.17 and earlier download the update but can't install it on their own: run the new
installer from the download page once (your data is kept).

### 2. Install

- **Windows:** run `InfiniBot-Setup-x64.exe`.

  Windows may show a blue **"Windows protected your PC"** screen. Click
  **More info**, then **Run anyway**. This happens because InfiniBot is a new
  app that isn't code-signed yet, not because anything is wrong. Want to
  double-check? Compare the file's SHA-256 with the checksum on the download
  page or in
  [`SHA256SUMS`](https://github.com/MrYungCEO/infinibot-desktop-releases/releases/latest)
  (PowerShell: `Get-FileHash .\InfiniBot-Setup-x64.exe`).

- **Linux:** make the AppImage executable (`chmod +x InfiniBot-x86_64.AppImage`)
  and run it, or install the package with `sudo apt install ./infinibot_amd64.deb`.

### 3. Set it up (8 short steps)

On first launch the desktop app asks where to keep your data, then opens
**Get started**:

1. **Your goals.** Pick what you want InfiniBot for.
2. **AI brain.** Sign in with the Claude, ChatGPT, Google or Grok plan you
   already have (InfiniBot uses that provider's official CLI, so no API key),
   use a free local model on your computer (Ollama or vLLM), or paste a
   provider key. Google Gemini and Groq have free tiers, and OpenRouter is one
   key for hundreds of models.
3. **Channels.** Just this app, or Telegram, WhatsApp or Discord.
4. **Voice.** Talk out loud. Local voice is the default: **Set up voice for
   me** installs the built-in voice engine in one click (no Docker needed).
5. **Phone.** Pair the InfiniBot mobile app.
6. **Privacy.** Turn on Secure Mode if you want chats that only use local models.
7. **Your plan.** Recommended plugins and courses for your goals.
8. **Finish.** Review and go.

You can **Skip** a step, and **Save and exit** keeps your progress. Come back
any time from **Settings › Setup › Get started**.

### 4. Send your first message

Open **Chat & Voice › Chat**, type "Hi, what can you do?" and press Enter.
After onboarding, your **personal learning path** walks you through the app; open **Home › Learn** any time for the
short, interactive courses.

### Install with npm (Windows, macOS, Linux)

If you're comfortable with a terminal, you can install the gateway from npm.
You need [Node.js 22.12 or newer](https://nodejs.org/).

```bash
npm i -g infinibot
infinibot quickstart
```

The same thing as a one-liner: `curl -fsSL https://infinibotos.com/install.sh | bash`
(macOS/Linux) or `iwr https://infinibotos.com/install.ps1 | iex` (Windows
PowerShell). Then open the dashboard at <http://127.0.0.1:18789>. The npm
package can lag behind the desktop app by a release. More options:
<https://infinibotos.com/docs/install/>.

---

## Does it need an API key?

**No.** In the desktop app you can sign in with the Claude, ChatGPT, Google or Grok plan you already have (InfiniBot drives
the provider's official CLI), run a free local model with Ollama or vLLM, or use a provider's free tier (Google Gemini,
Groq). You can also bring your own key for Anthropic, OpenAI, OpenRouter, DeepSeek and others. Model usage is billed by
your own provider; InfiniBot does not resell or mark up tokens.

## Can I run Claude Code / Codex agents 24/7?

**Yes.** InfiniBot runs Claude Code, Codex, OpenCode and Gemini CLI as coding agents next to its own agents, and hands them
tasks from projects, schedules and chat. On your own computer they run as long as the computer is on. On
[InfiniBot Cloud](https://cloud.infinibotos.com/pricing), the Pro and Agency plans keep your private cloud machine
always on, so agents keep working while your computer is off; the Cloud plan sleeps when idle and wakes when you message
it or a schedule runs. Each plan has a limit on how many coding agents run at once (see the
[pricing page](https://cloud.infinibotos.com/pricing)).

## How is it different from Manus, Devin, Lindy?

- **Scope.** Devin focuses on autonomous coding, Manus is a general-purpose agent, and Lindy focuses on business
  automation. InfiniBot is one system for coding terminals, CRM, projects and memory, a real browser, Telegram and
  WhatsApp, and voice.
- **Billing.** Devin and Manus bill by usage (ACUs or credits). InfiniBot Cloud is a flat monthly plan and you bring your
  own AI keys or subscription, or use a local model.
- **Where it runs.** InfiniBot runs on your own computer for free, or on a private cloud machine. The others are hosted
  services.
- **Source.** InfiniBot's public core is OSI open source under **Apache-2.0**; Devin, Manus and Lindy are closed source.
- **Where others go deeper.** Devin has a much bigger brand and goes deeper on fully autonomous software engineering.

Sourced, side-by-side comparisons: <https://cloud.infinibotos.com/compare> (also
[vs Devin](https://cloud.infinibotos.com/compare/vs-devin), [vs Manus](https://cloud.infinibotos.com/compare/vs-manus),
[vs Lindy](https://cloud.infinibotos.com/compare/vs-lindy)).

## Is it open source?

**Yes — InfiniBot Core (`infinibot-os`) is OSI open source under the Apache License, Version 2.0 (`Apache-2.0`).**
See [`LICENSE`](./LICENSE) and [`LICENSING.md`](./LICENSING.md). You can read, use, modify, self-host, and build commercial
products on top of the Apache-2.0 core for free. Proprietary Pro/Agency/Commercial modules (Multi-Tenant Fleet, Pro &
Agency plugins, White-Label Builder, and Vertical AI OS kits) live in private repositories and are licensed separately —
see [`COMMERCIAL.md`](./COMMERCIAL.md).

---

## FAQ

**What is InfiniBot, in one sentence?**
InfiniBot is your own personal AI operating system: a team of AI agents that runs on your computer or in InfiniBot Cloud and does real work across your apps.

**Who makes InfiniBot?**
Kingly Intelligence Systems, LLC.

**What does it cost?**
The desktop app and self-hosting are free. InfiniBot Cloud plans and Pro plugins are listed on the
[pricing page](https://cloud.infinibotos.com/pricing). Your AI provider bills model usage separately, and a local model
costs nothing.

**Is it safe?**
Anything that spends money or sends a message waits for your approval, and agents can't approve themselves. Each Cloud
workspace runs on its own isolated machine behind sign-in. The Windows installer isn't code-signed yet (see the
SmartScreen note above), and you can check its SHA-256 checksum before you run it.

**Is my data private?**
Self-hosted data stays on your machine (in `~/.infinibot` by default). Secure Mode keeps sensitive chats and files on
local models, with an encrypted vault. See [`PRIVACY.md`](./PRIVACY.md) for every outbound call.

**Is there a Mac app?**
Coming soon. On a Mac, use [InfiniBot Cloud](https://cloud.infinibotos.com/pricing) in your browser, or
`npm i -g infinibot` (Node 22.12+).

**Can I use it from my phone?**
Yes. InfiniBot Cloud works in a phone browser, the mobile app pairs with your InfiniBot by QR code, and you can message
your agents on Telegram.

**Which AI models does it work with?**
Claude, ChatGPT/OpenAI, Google Gemini, Grok, OpenRouter, Groq, DeepSeek and local models through Ollama or vLLM.

**Does it support MCP?**
Yes. InfiniBot ships an MCP server that gives coding agents such as Claude Code its tools, and it can connect MCP servers.

**Where can I learn to use it?**
Short interactive courses at <https://cloud.infinibotos.com/learn> and in the app under **Home › Learn**.

More answers: <https://infinibotos.com/docs/faq/>

---

## Operating systems

| System | Desktop app | npm / self-host |
| --- | --- | --- |
| Windows 10/11 x64 | Yes | Yes (Node 22.12+) |
| Linux x86_64 | Yes (AppImage, .deb) | Yes |
| macOS | Coming soon | Yes (Node 22.12+). iMessage needs a Mac |

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Windows says "Windows protected your PC" | Click **More info**, then **Run anyway** (the installer isn't code-signed yet) |
| The dashboard login rejects your password | Run `infinibot onboard` again to set a new gateway password |
| Chat says no model is configured | Add a provider key in **Settings › Keys & Usage**, or pick a local model in **Settings › Setup › Get started** |
| Anything else | Run `infinibot doctor`. It checks your install and prints what's wrong |

More: <https://infinibotos.com/docs/troubleshooting/>

---

## For developers

### Run from source

You need access to the source repository, [Node.js 22.12+](https://nodejs.org/),
[pnpm](https://pnpm.io/) (`corepack enable`) and git.

```bash
pnpm install          # installs exactly what pnpm-lock.yaml pins
pnpm build:all        # backend + control UI (same as: pnpm build && pnpm ui:build)
pnpm infinibot onboard
pnpm infinibot gateway
# Dashboard → http://127.0.0.1:18789  (log in with your gateway password)
```

`pnpm build` wipes `dist/`, including the control UI, so always rebuild the UI
after it. `pnpm build:all` does both in the right order. On Windows, keep the
checkout outside OneDrive (OneDrive sync corrupts `node_modules`).

`bash scripts/satellite-setup.sh` (macOS/Linux) or
`powershell -ExecutionPolicy Bypass -File scripts/satellite-setup.ps1`
(Windows) checks your Node/pnpm versions and runs the same install and build.

Useful gateway flags: `--port 47913`; `--bind lan` for LAN access (needs a
password); `--auth password --password "…"` to override the configured auth.

### Docker (from source)

```bash
export INFINIBOT_GATEWAY_PASSWORD="your-strong-password"   # required
docker compose build
docker compose up -d infinibot-gateway
# Dashboard → http://localhost:18789
```

The first browser login asks to pair that browser. Approve it once:

```bash
docker compose exec infinibot-gateway node dist/index.js devices list
docker compose exec infinibot-gateway node dist/index.js devices approve <request-id>
```

State lives in the `infinibot-state` volume. Pass provider keys as env vars
(`ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, …) or add them in the dashboard.

### Federation spawns from Claude Code

If you drive InfiniBot from Claude Code, allow its sub-agent spawns once per
device so cross-node spawns don't prompt every time. Add
`mcp__infinibot__infinibot_sessions_spawn` and `mcp__infinibot__sessions_spawn`
to `permissions.allow` in `~/.claude/settings.json`, or run
`python3 scripts/allow-federation-spawns.py` from a source checkout (it merges,
never clobbers, and keeps a `.bak`).

### Contributing

The project is a TypeScript monorepo (gateway in `src/`, dashboard UI in
`ui/src/`). Run `pnpm test` before sending changes. See
[`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`CLA.md`](./CLA.md).

---

## License

InfiniBot's public open-source core (`infinibot-os`) is licensed under the
[**Apache License, Version 2.0**](https://www.apache.org/licenses/LICENSE-2.0)
(`Apache-2.0`); the full text is in [`LICENSE`](./LICENSE). You can use,
modify, self-host, and build on the public core freely in accordance with
Apache-2.0.

© 2026 Kingly Intelligence Systems, LLC

- Open-core licensing FAQ: [`LICENSING.md`](./LICENSING.md)
- **Pro, Agency & Commercial options:** Private Pro/Agency plugins, Multi-Tenant Fleet, White-Label Builder, Vertical AI OS kits, and managed InfiniBot Cloud hosting are available separately: **[Commercial licenses](https://cloud.infinibotos.com/licenses/)** · [`COMMERCIAL.md`](./COMMERCIAL.md)
- Commercial tiers and schedule: [`docs/licensing/COMMERCIAL-LICENSE-TIERS.md`](./docs/licensing/COMMERCIAL-LICENSE-TIERS.md)
- Name and logo use: [`TRADEMARKS.md`](./TRADEMARKS.md)
- Upstream MIT & third-party credits (including conditional runtime libraries): [`NOTICE`](./NOTICE)

Claude, Anthropic, OpenAI, Codex, Gemini, Google, OpenCode, Manus, Devin, Lindy and other
third-party names and logos are trademarks of their respective owners, used
only to identify compatibility or for comparison. They are not covered by InfiniBot's license
and do not imply endorsement, sponsorship or affiliation.
