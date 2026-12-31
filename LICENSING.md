# Licensing FAQ

InfiniBot — the AI OS follows an **open-core** licensing model:

- **Public Open-Source Core (`infinibot-os`):** Licensed under the
  **Apache License, Version 2.0** (SPDX: `Apache-2.0`). The full text is in
  [`LICENSE`](LICENSE).
- **Private Pro, Agency & Commercial Modules:** Maintained in private
  repositories by **Kingly Intelligence Systems, LLC** under proprietary
  commercial terms. See [`COMMERCIAL.md`](COMMERCIAL.md).

**This FAQ is a summary, not legal advice, and it does not change the
license.** If this page and [`LICENSE`](LICENSE) disagree, `LICENSE` wins.

## The short version

- **Public core is OSI open source (`Apache-2.0`).** You can use, copy, modify,
  self-host, and redistribute the public core freely — including for commercial
  products and services — as long as you comply with Apache-2.0 (retain
  [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE), mark modified files, and respect
  trademarks).
- **Private Pro/Agency/Commercial modules are proprietary.** Multi-tenant Fleet
  orchestration (`src/fleet/**`, `deploy/fly/orchestrator/**`), Pro and Agency
  plugins, the White-Label Builder, and Vertical AI OS kits are licensed
  separately through InfiniBot Cloud or a Commercial/Agency/OEM agreement.
- **No trademark grant.** Apache-2.0 grants copyright and patent rights, not
  trademark rights. If you publish a fork or commercial offering built on the
  core, give it your own name and branding. See [`TRADEMARKS.md`](TRADEMARKS.md).

## What is Apache-2.0 vs. proprietary

| Component | License | Where it lives |
| --- | --- | --- |
| InfiniBot public core (gateway, agent runtime, Control UI, CLI, MCP, federation, local voice, core extensions, RoboVoice bridge) | `Apache-2.0` | Public repo (`MrYungCEO/infinibot-os`) |
| Hosted-cloud Multi-Tenant Fleet control plane (`src/fleet/**`, `deploy/fly/orchestrator/**`), billing, metering, admin console | Proprietary (`src/fleet/LICENSE`) | Private repo / InfiniBot Cloud |
| Pro & Agency plugins (e.g., InfiniTrade, Solatrix, OmniClinic, FlyPic, InfiCode, Droid Swarm, Products), White-Label Builder, Vertical AI OS kits | Proprietary / Commercial | Private repos / Paid plans & Commercial tiers |

Nothing in the proprietary modules is required to build, test, or self-host the
Apache-2.0 core.

## What you can do with the Apache-2.0 core

| Use | Allowed? | Notes |
| --- | --- | --- |
| Self-host on your own computer, server, or cloud account | Yes | Free under Apache-2.0 |
| Run inside your company for internal teams or client work | Yes | Free under Apache-2.0 |
| Modify the core, build plugins, skills, and extensions | Yes | Free under Apache-2.0 |
| Redistribute or build commercial products on top of the public core | Yes | Retain `LICENSE` and `NOTICE`, note your changes, and use your own branding (see [`TRADEMARKS.md`](TRADEMARKS.md)) |
| Contribute patches or pull requests | Yes | See [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`CLA.md`](CLA.md) |

## When you need a Pro, Agency, or Commercial license

You need a paid subscription or commercial agreement from Kingly Intelligence
Systems, LLC if you want:

- **InfiniBot Cloud** — managed private cloud hosting with automatic updates,
  backups, and uptime operations.
- **Private Pro & Agency plugins** — proprietary vertical and studio modules
  not included in the Apache-2.0 public core.
- **Multi-Tenant Fleet & White-Label Builder** — hosted multi-tenant
  orchestration, tenant provisioning, metering, and turnkey white-label tooling.
- **Vertical AI OS kits & OEM packages** — pre-built industry OS distributions,
  source access to private commercial modules, and vendor SLAs.

See [`COMMERCIAL.md`](COMMERCIAL.md) and
[`docs/licensing/COMMERCIAL-LICENSE-TIERS.md`](docs/licensing/COMMERCIAL-LICENSE-TIERS.md).

## Upstream code and third-party components

- **Upstream Clawdbot / Moltbot (MIT):** InfiniBot started from the
  MIT-licensed Moltbot source tree (`Copyright (c) 2025 Peter Steinberger`).
  That upstream code remains under the MIT License and its full notice is
  preserved in [`NOTICE`](NOTICE).
- **Excalidraw & vendored libraries:** Keep their original permissive licenses
  as documented in [`NOTICE`](NOTICE).
- **Conditional runtime libraries:** Dynamic/file-level runtime dependencies
  (`@img/sharp-libvips` under LGPL-3.0-or-later, `lightningcss` under MPL-2.0,
  `caniuse-lite` under CC-BY-4.0) are documented in [`NOTICE`](NOTICE) and
  [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md).
- **Optional WhatsApp Web (`@whiskeysockets/baileys`):** Excluded from the
  Apache-2.0 public repository because it depends on GPL-3.0 `libsignal`. The
  public core compiles and runs without it; users who want WhatsApp Web can
  install `@whiskeysockets/baileys` or an external WhatsApp plugin separately.

## Contact

- Licensor: **Kingly Intelligence Systems, LLC** (Delaware)
- Commercial tiers & checkout: <https://cloud.infinibotos.com/licenses/>
- Email: **tharealyoungceo@gmail.com**
