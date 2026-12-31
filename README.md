<p align="center">
  <a href="https://infinibotos.com">
    <img src="./.github/assets/hero-banner.png" alt="InfiniBot — Open-Source Personal AI Operating System" width="100%" />
  </a>
</p>

<h3 align="center">
  Your own personal AI operating system — a team of AI agents running on your computer or private cloud.
</h3>

<p align="center">
  <strong>Research · Write · Code · Talk · Automate · Control Your Browser &amp; Channels</strong><br/>
  Zero token markup. Local-first privacy. Human approval on every risky action.
</p>

<p align="center">
  <a href="https://github.com/MrYungCEO/infinibot-os/stargazers"><img src="https://img.shields.io/github/stars/MrYungCEO/infinibot-os?style=for-the-badge&logo=github&color=D4AF37&labelColor=111318" alt="GitHub Stars" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-3B82F6?style=for-the-badge&logo=apache&logoColor=white&labelColor=111318" alt="License: Apache-2.0" /></a>
  <a href="https://github.com/MrYungCEO/infinibot-desktop-releases/releases/latest"><img src="https://img.shields.io/github/v/release/MrYungCEO/infinibot-desktop-releases?style=for-the-badge&label=Desktop&color=10B981&labelColor=111318" alt="Latest Desktop Release" /></a>
  <img src="https://img.shields.io/badge/Node-22.12%2B-22C55E?style=for-the-badge&logo=node.js&logoColor=white&labelColor=111318" alt="Node 22.12+" />
  <a href="https://cloud.infinibotos.com/pricing"><img src="https://img.shields.io/badge/InfiniBot_Cloud-Launch_Now-F59E0B?style=for-the-badge&logo=icloud&logoColor=white&labelColor=111318" alt="InfiniBot Cloud" /></a>
</p>

<p align="center">
  <a href="#-30-second-quick-start"><strong>Quick Start</strong></a> ·
  <a href="#-desktop-app--developer-setup"><strong>Desktop App</strong></a> ·
  <a href="#-what-infinibot-does"><strong>Features</strong></a> ·
  <a href="#-kingly-open-source-ai-suite"><strong>Suite Ecosystem</strong></a> ·
  <a href="#-open-core-vs-learn-pro--agency"><strong>Pricing &amp; Learn</strong></a> ·
  <a href="https://infinibotos.com/docs/"><strong>Docs</strong></a> ·
  <a href="https://cloud.infinibotos.com/learn"><strong>Learn</strong></a>
</p>

---

<p align="center">
  <img src="./docs/voice-holo-control-center/visible-fix/coder-running.png" alt="InfiniBot Control Terminal & Holographic Voice Center" width="96%" />
  <br/>
  <sub><em>InfiniBot Control Terminal — live multi-agent orchestration, coding terminals, local holographic voice, and system telemetry.</em></sub>
</p>

---

## ⚡ 30-Second Quick Start

### Option 1: Free Desktop App *(Windows & Linux — zero terminal needed)*

Download directly from **[infinibotos.com/download](https://infinibotos.com/download)** or **[GitHub Releases](https://github.com/MrYungCEO/infinibot-desktop-releases/releases/latest)** (`InfiniBot-Setup-x64.exe`, `InfiniBot-x86_64.AppImage`, `infinibot_amd64.deb`).

> **No API key required to start:** sign in with your existing Claude, ChatGPT, Gemini, or Grok subscription via its official CLI, run a **100% free local model** (Ollama / vLLM), or bring your own API key.

### Option 2: CLI / Self-Host *(macOS, Linux, Windows — Node.js 22.12+)*

```bash
npm i -g infinibot
infinibot quickstart
```

Or one-line installer:

```bash
# macOS / Linux
curl -fsSL https://infinibotos.com/install.sh | bash

# Windows PowerShell
iwr https://infinibotos.com/install.ps1 | iex
```

Open **`http://127.0.0.1:18789`** — your AI OS is live locally.

### Option 3: Zero-Setup Hosted Cloud

Launch a private always-on cloud machine in 60 seconds at **[cloud.infinibotos.com/pricing](https://cloud.infinibotos.com/pricing)** (works on Mac, mobile, and any browser).

---

## ✨ What InfiniBot Does

InfiniBot runs a coordinated **team of specialist AI agents** in the background and reports back to one command center. Every risky action (spending money, sending external messages, modifying critical files) waits behind an explicit human approval gate.

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🤖 Multi-Agent &amp; Coding Terminals</h3>
      Run <strong>Claude Code, Codex CLI, Gemini CLI, Grok Build, and OpenCode</strong> side by side with autonomous sub-agents, group chats, scheduled tasks, verified goal runs, and a live 2D/3D agent operations map.
    </td>
    <td width="50%" valign="top">
      <h3>🎙️ Local-First Holographic Voice</h3>
      Talk out loud with sub-second local voice (built-in Kokoro TTS + Whisper/Speaches STT — no Docker required) or link directly to <a href="https://github.com/MrYungCEO/robovoice-os"><strong>RoboVoice</strong></a> via <code>extensions/robovoice-bridge</code>.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔒 Secure Mode &amp; Local Privacy</h3>
      Key-based local-only secure lane: strict tool allowlists, OS keyring encrypted vault, local OCR &amp; video analysis, and approval-gated web research. Self-hosted data stays in <code>~/.infinibot</code>.
    </td>
    <td width="50%" valign="top">
      <h3>🧠 Projects, Kanban &amp; Knowledge Graph</h3>
      Organize work with local Kanban boards, git repo health badges, notes, documents, files, persistent memory, and an automatic Knowledge Graph linking every project, task, and file.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🌐 Agent Browser &amp; Channels</h3>
      Real persistent-profile browser automation plus messaging across Telegram, Discord, Slack, Signal, Matrix, Teams, and optional external WhatsApp plugins — with human-in-the-loop escalations.
    </td>
    <td width="50%" valign="top">
      <h3>🔌 Plugin SDK, MCP &amp; Federation</h3>
      First-class Model Context Protocol (MCP) server &amp; client, extensible Plugin SDK, QR-paired Mobile App, and multi-machine Federation (optionally over Tailscale) with local Ollama/vLLM GPU swapping.
    </td>
  </tr>
</table>

---

## 🧩 Kingly Open-Source AI Suite

InfiniBot is the command center of the **Kingly Open-Source AI Suite** — three standalone **`Apache-2.0`** local-first desktop apps that work great on their own and connect seamlessly over local loopback (`127.0.0.1`):

<table>
  <thead>
    <tr>
      <th>App</th>
      <th>Role</th>
      <th>License</th>
      <th>Stars</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td><img src="./.github/assets/logo-infinibot.png" width="24" align="absmiddle" alt="InfiniBot" />&nbsp; <a href="https://github.com/MrYungCEO/infinibot-os"><strong>InfiniBot</strong></a></td>
      <td>Personal AI OS — multi-agent desktop &amp; CLI, coding agents, browser, kanban, channels &amp; MCP</td>
      <td><code>Apache-2.0</code></td>
      <td><a href="https://github.com/MrYungCEO/infinibot-os/stargazers"><img src="https://img.shields.io/github/stars/MrYungCEO/infinibot-os?style=flat-square&color=D4AF37" alt="InfiniBot Stars" /></a></td>
    </tr>
    <tr>
      <td><img src="./.github/assets/logo-flypic.png" width="24" align="absmiddle" alt="FlyPic" />&nbsp; <a href="https://github.com/MrYungCEO/flypic-os"><strong>FlyPic</strong></a></td>
      <td>Local-first AI Image &amp; Video Studio — local GPU models, BYOK providers &amp; visual workflows</td>
      <td><code>Apache-2.0</code></td>
      <td><a href="https://github.com/MrYungCEO/flypic-os/stargazers"><img src="https://img.shields.io/github/stars/MrYungCEO/flypic-os?style=flat-square&color=8B5CF6" alt="FlyPic Stars" /></a></td>
    </tr>
    <tr>
      <td><img src="./.github/assets/logo-robovoice.png" width="24" align="absmiddle" alt="RoboVoice" />&nbsp; <a href="https://github.com/MrYungCEO/robovoice-os"><strong>RoboVoice</strong></a></td>
      <td>Local-first AI Voice Assistant &amp; Runtime — sub-second local STT/TTS, LiveKit, Ollama &amp; n8n</td>
      <td><code>Apache-2.0</code></td>
      <td><a href="https://github.com/MrYungCEO/robovoice-os/stargazers"><img src="https://img.shields.io/github/stars/MrYungCEO/robovoice-os?style=flat-square&color=10B981" alt="RoboVoice Stars" /></a></td>
    </tr>
  </tbody>
</table>

```mermaid
flowchart LR
  IB["InfiniBot OS\n127.0.0.1:18789\n(Agents · Code · Channels · Kanban)"]
  FP["FlyPic Studio\nLocal GPU + BYOK\n(Image · Video · Workflows)"]
  RV["RoboVoice Runtime\n127.0.0.1:7895\n(STT · TTS · Wake Word · LiveKit)"]

  IB <-->|"MCP / Local Handoff"| FP
  IB <-->|"extensions/robovoice-bridge"| RV
  FP -->|"POST /api/handoff/voiceover"| RV
```

---

## ⚖️ How InfiniBot Compares

| Feature | **InfiniBot OS** | Devin / Manus / Lindy |
| --- | --- | --- |
| **License** | **Apache-2.0 Open Source Core** | Closed Source |
| **Runs Locally & Offline** | **Yes** (Ollama / vLLM / Secure Mode) | Cloud-only |
| **Use Existing Claude / ChatGPT / Gemini Subs** | **Yes** (official CLIs, zero API markup) | Usage credits / ACUs |
| **Coding Agents + CRM + Browser + Voice + Channels** | **All-in-One OS** | Single-focus tools |
| **Hosted Cloud Option** | Flat monthly (**$0 Free → Pro → Agency**) | Per-seat / per-credit |

Detailed comparisons: **[vs Devin](https://cloud.infinibotos.com/compare/vs-devin)** · **[vs Manus](https://cloud.infinibotos.com/compare/vs-manus)** · **[vs Lindy](https://cloud.infinibotos.com/compare/vs-lindy)**

---

## 💎 Open Core vs. Learn, Pro & Agency

| Capability | **Open Core (`Apache-2.0` · Free)** | **Learn + Cloud (`$19/mo`)** | **Suite Pro (`$49/mo`)** | **Agency (`$199/mo+`)** |
| --- | :---: | :---: | :---: | :---: |
| Desktop App, CLI, Local Models &amp; BYOK (`$0` markup) | ✅ | ✅ | ✅ | ✅ |
| Multi-Agent, Coding CLIs, Browser, Kanban, MCP &amp; RoboVoice Bridge | ✅ | ✅ | ✅ | ✅ |
| **InfiniBot Learn** (All AI, FlyPic, RoboVoice &amp; Trading Courses + 7-Day Challenge) | Starter Pack | ✅ | ✅ | ✅ |
| Personal InfiniBot Cloud Machine | — | Wake-on-use | Always-On 24/7 | Always-On 24/7 |
| **Pro Plugins** (Content Studio Pro, FlyPic Pro, **RoboVoice Pro 100% BYOK Multi-Location &amp; Multi-Agent Plugin**) | — | — | ✅ | ✅ |
| 5+ Isolated Client Workspaces, White-Label, Custom Domain &amp; Commercial SLAs | — | — | — | ✅ ([Tiers](./docs/licensing/COMMERCIAL-LICENSE-TIERS.md)) |

> **Start learning &amp; launch in the cloud for `$19/mo`:** **[InfiniBot Learn + Cloud](https://cloud.infinibotos.com/learn)** — every course, runnable workflow &amp; wake-on-use cloud machine included.

---

## 💻 Desktop App & Developer Setup

<details>
<summary><strong>📦 Desktop Installers &amp; 8-Step Onboarding (Windows, Linux, macOS)</strong></summary>

| Platform | Desktop Installer | CLI / Self-Host |
| --- | --- | --- |
| **Windows 10/11 (x64)** | `InfiniBot-Setup-x64.exe` ([download](https://infinibotos.com/download)) | `npm i -g infinibot` (Node 22.12+) |
| **Linux (x86_64)** | `InfiniBot-x86_64.AppImage` / `infinibot_amd64.deb` | `npm i -g infinibot` |
| **macOS** | Signed `.dmg` in progress — use CLI or [Cloud](https://cloud.infinibotos.com/pricing) | `npm i -g infinibot` (Node 22.12+) |

- **Windows SmartScreen note:** Unsigned preview installers may prompt *"Windows protected your PC"* — click **More info → Run anyway**, and verify checksums against [`SHA256SUMS`](https://github.com/MrYungCEO/infinibot-desktop-releases/releases/latest).
- **Linux:** `chmod +x InfiniBot-x86_64.AppImage && ./InfiniBot-x86_64.AppImage` or `sudo apt install ./infinibot_amd64.deb`.

</details>

<details>
<summary><strong>🛠️ Build &amp; Run From Source (TypeScript Monorepo)</strong></summary>

Requires **Node.js 22.12+**, **pnpm** (`corepack enable`), and **git**:

```bash
git clone https://github.com/MrYungCEO/infinibot-os.git
cd infinibot-os
pnpm install
pnpm build:all
pnpm infinibot onboard
pnpm infinibot gateway
# Open http://127.0.0.1:18789
```

> Always run `pnpm build:all` (not just `pnpm build`) so both the gateway and Control UI stay in sync.

</details>

<details>
<summary><strong>🐳 Run With Docker</strong></summary>

```bash
export INFINIBOT_GATEWAY_PASSWORD="your-strong-password"
docker compose build
docker compose up -d infinibot-gateway
# Open http://localhost:18789
```

Approve your first browser pairing:

```bash
docker compose exec infinibot-gateway node dist/index.js devices list
docker compose exec infinibot-gateway node dist/index.js devices approve <request-id>
```

</details>

<details>
<summary><strong>❓ Frequently Asked Questions &amp; Troubleshooting</strong></summary>

- **Does it need an API key?** No — sign in via your existing Claude, ChatGPT, Gemini, or Grok subscription CLI, run local Ollama/vLLM models, or use provider free tiers (Gemini, Groq).
- **Is my data private?** Self-hosted data stays locally in `~/.infinibot`. See [`PRIVACY.md`](./PRIVACY.md).
- **Can I run Claude Code / Codex 24/7?** Yes — locally while your computer is awake, or 24/7 on a private InfiniBot Cloud Pro/Agency machine.
- **Something acting up?** Run `infinibot doctor` to diagnose config, ports, and provider health automatically.
- **Full docs &amp; FAQ:** [infinibotos.com/docs](https://infinibotos.com/docs/) · [infinibotos.com/docs/faq](https://infinibotos.com/docs/faq/)

</details>

---

## ⭐ Star History

<p align="center">
  <a href="https://star-history.com/#MrYungCEO/infinibot-os&Date">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=MrYungCEO/infinibot-os&type=Date&theme=dark" />
      <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=MrYungCEO/infinibot-os&type=Date" />
      <img alt="InfiniBot Star History Chart" src="https://api.star-history.com/svg?repos=MrYungCEO/infinibot-os&type=Date" width="85%" />
    </picture>
  </a>
</p>

<p align="center">
  <strong>If InfiniBot helps you automate your work, please ⭐ star this repository — it helps the open-source AI community discover it!</strong>
</p>

---

## 🤝 Contributing & License

- **License:** Open-source core licensed under **[Apache License, Version 2.0](./LICENSE)** (`© 2026 Kingly Intelligence Systems, LLC`).
- **Governance &amp; Legal:** [`NOTICE`](./NOTICE) · [`LICENSING.md`](./LICENSING.md) · [`COMMERCIAL.md`](./COMMERCIAL.md) · [`TRADEMARKS.md`](./TRADEMARKS.md) · [`SECURITY.md`](./SECURITY.md) · [`CONTRIBUTING.md`](./CONTRIBUTING.md) · [`CLA.md`](./CLA.md)

<sub>Third-party trademarks (Anthropic, Claude, OpenAI, Codex, Google, Gemini, Grok, Ollama, LiveKit, etc.) belong to their respective owners and are used solely to describe compatibility.</sub>
