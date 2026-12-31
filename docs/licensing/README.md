# Licensing: Apache-2.0 Open Core + Private Proprietary Modules

InfiniBot's public core is open source under the **Apache License, Version 2.0**
(`Apache-2.0`) — see [`/LICENSE`](../../LICENSE), [`/LICENSING.md`](../../LICENSING.md),
and [`/NOTICE`](../../NOTICE). Anyone can use, modify, self-host, and build on
the public core under Apache-2.0.

Copyright holder: **Kingly Intelligence Systems, LLC** (Delaware).

## Open-Core Split

| Scope | License |
| --- | --- |
| Public open-source core (`MrYungCEO/infinibot-os`: gateway, agent runtime, Control UI, CLI, MCP, federation, local voice, core extensions, RoboVoice bridge) | `Apache-2.0` — [`/LICENSE`](../../LICENSE) |
| Hosted multi-tenant fleet control plane (`src/fleet/**`, `deploy/fly/orchestrator/**`) | Proprietary — [`src/fleet/LICENSE`](../../src/fleet/LICENSE) |
| Private Pro/Agency/Commercial modules (paid plugins, SaaS billing/entitlements, White-Label Builder, Vertical AI OS kits, private content pipelines) | Proprietary / Commercial — see [`/COMMERCIAL.md`](../../COMMERCIAL.md) and [`PRIVATE-SPLIT.md`](./PRIVATE-SPLIT.md) |

None of the proprietary fleet or commercial modules are required to build or
self-host the Apache-2.0 InfiniBot core.

## Third-Party Notices & Trademarks

- Upstream Clawdbot/Moltbot (MIT) and Excalidraw (MIT) notices are preserved in
  [`/NOTICE`](../../NOTICE).
- Conditional runtime libraries (`@img/sharp-libvips` LGPL-3.0-or-later,
  `lightningcss` MPL-2.0, `caniuse-lite` CC-BY-4.0) are documented in
  [`/NOTICE`](../../NOTICE).
- Trademarks: see [`/TRADEMARKS.md`](../../TRADEMARKS.md) and
  [`BRAND-USAGE.md`](./BRAND-USAGE.md). Third-party names/logos are used only to
  identify compatibility.
