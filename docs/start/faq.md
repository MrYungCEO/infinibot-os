---
summary: "Plain answers for new InfiniBot users: safety, API keys, cost, privacy, Mac, the Windows warning, voice and plugins."
read_when:
  - You are deciding whether to try InfiniBot
  - You hit the Windows "Windows protected your PC" screen
---

# FAQ

Plain answers to the questions new users ask most. New here? Start with [Getting started](/docs/start/getting-started).

## Setup video

New to InfiniBot? The [6-minute setup guide](/docs/start/getting-started/#setup-guide) answers most first-day questions. Jump to [API keys](/docs/faq/?t=159#setup-guide), the [cloud route](/docs/faq/?t=259#setup-guide), the [npm route](/docs/faq/?t=286#setup-guide) or [common issues](/docs/faq/?t=310#setup-guide).

<!--setup-guide:player compact-->

## Questions and answers

### Is it safe?

The installer is unsigned for now, so Windows may show a blue "Windows protected your PC" screen: click **More info**, then **Run anyway**. You can verify the file's checksum on the [download page](/download#verify). InfiniBot runs on your computer, and Secure Mode keeps chats on local models only. InfiniBot's public core is OSI open source under Apache-2.0.

### Why does Windows say "Windows protected your PC"?

Windows may show a blue **"Windows protected your PC"** screen. Click **More info**, then **Run anyway**. This happens because InfiniBot is a new app that isn't code-signed yet, not because anything is wrong. Want to double-check? Compare the file's SHA-256 with the checksum on the [download page](/download#verify) (PowerShell: `Get-FileHash .\InfiniBot-Setup-x64.exe`). Step-by-step pictures: [Windows guide](/docs/windows).

### Do I need an API key?

No. On the desktop app you can sign in with the Claude, ChatGPT, Google or Grok plan you already have, run a free local model (Ollama) on your computer, or use a provider's free tier (Google Gemini, Groq). The plan sign-in uses that provider's official CLI (Claude Code, Codex CLI, Gemini CLI, Grok Build; OpenCode works too).

### What does it cost?

InfiniBot Cloud runs from a Free plan ($0, 30 active minutes a day) to $199 a month; Pro ($49) is always on. Self-hosting with the desktop app is free. Some plugins are a one-time purchase ($19 to $49). Your own AI provider bills you separately, or a local model is $0.

### Is my data private?

Self-hosted data stays on your machine. Secure Mode keeps sensitive chats and files on local models, with an encrypted vault.

### Is there a Mac app?

Coming soon. For now, use [InfiniBot Cloud](https://cloud.infinibotos.com) in your browser, or `npm i -g infinibot` (Node.js 22.12+) on a Mac.

### Can I try it without installing anything?

Yes. [InfiniBot Cloud](https://cloud.infinibotos.com) runs in your browser. The Free plan gives you 30 active minutes a day and needs no card.

### Does InfiniBot have voice?

Yes. Voice runs locally by default. On the desktop app, **Set up voice for me** installs the built-in voice engine in one click, no Docker needed. Prefer cloud voices? Paste your own OpenAI, Groq, Deepgram, ElevenLabs or Cartesia key in **Setup › Voice**; keys are tested before they're saved, and you can mix local and cloud (for example local listening with an ElevenLabs voice).

### How do plugins work?

Open the **Plugins** page in the app. Free plugins (Business & Agency, Canvas Library (HoloCanvas), Content Studio, Discipline, Whiteboard) are included. Paid plugins are a one-time purchase that unlocks on the Plugins page: Infinitrade, Solatrix, OmniClinic and Droid Swarm are $49; InfiniCode and Products are $29; FlyPic is $19.

### Can my team use it too?

Yes, optionally. Multi-user workspaces are off by default. When the owner turns them on, they invite people, and each person starts with no access until the owner grants it on the Access page.

### What licence is InfiniBot under?

InfiniBot follows an **open-core** model. The public core (`infinibot-os`) is OSI open source under the **Apache License, Version 2.0 (`Apache-2.0`)** — free to use, modify, self-host, and build on. Private Pro, Agency, and Commercial modules (Multi-Tenant Fleet, Pro & Agency plugins, White-Label Builder, Vertical AI OS kits) are licensed separately under a [commercial license](https://cloud.infinibotos.com/licenses/).

### Can I use InfiniBot commercially?

Yes. Using, modifying, self-hosting, and building commercial products on top of the public InfiniBot core is free under **Apache-2.0** (retain `LICENSE` and `NOTICE` and use your own branding). You only need a [commercial license](https://cloud.infinibotos.com/licenses/) if you want licensed access to private Pro/Agency/Commercial modules (Multi-Tenant Fleet, Pro & Agency plugins, White-Label Builder, Vertical AI OS kits) or commercial support and SLAs.

Commercial tiers: Indie Commercial $299 a year, Team / Business $1,499 a year, Agency / Reseller $2,499 every 6 months, and Enterprise / OEM $2,499 every 60 days. Perpetual rights for a fixed major version of the private commercial modules start at $49,999 by written quote. See [commercial licenses](https://cloud.infinibotos.com/licenses/) for the full terms.

### Does the desktop app update itself?

Yes. Installed desktop apps update automatically when a new release is published. One exception on Windows: if you have 2026.10.17 or earlier, run the new installer from the [download page](/download) once. Your data is kept, and from 2026.10.18 on, updates install automatically.
