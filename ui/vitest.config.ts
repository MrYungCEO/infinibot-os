import { defineConfig } from "vitest/config";

// Fast, dependency-free UI logic suite:
//   pnpm -C ui test
// DOM/custom-element coverage stays in the browser suite:
//   pnpm -C ui vitest run --config vitest.browser.config.ts
export default defineConfig({
  test: {
    environment: "node",
    // *.browser.test.ts needs a real DOM — it runs in vitest.browser.config.ts.
    exclude: ["**/node_modules/**", "**/*.browser.test.ts"],
    include: [
      "src/ui/components/live-browser-logic.test.ts",
      // Universal command modal: fuzzy search, tokens, keyboard nav, registry, providers.
      "src/ui/command-modal/command-modal.test.ts",
      "src/ui/controllers/live-sessions.test.ts",
      // Glass materials: tier tokens ↔ AA contrast maths; Appearance background photo; shadow skins.
      "src/ui/glass-materials.test.ts",
      "src/ui/controllers/appearance-background.test.ts",
      "src/ui/glass-skins.test.ts",
      // Channel setup sheet: draft/patch model, guides, Discord invite, schema analyzer.
      "src/ui/views/channels.setup-model.test.ts",
      // Channel DM access: policy copy + "Set it up with my agent" (Discord community).
      "src/ui/components/channel-access-model.test.ts",
      // Every upsell / lock / pricing component renders a real visual.
      "src/ui/upsell-visuals.test.ts",
      "src/ui/cloud/legal-gate.test.ts",
      // Signed-out visitors on /app/learn get the /learn/ landing, never the bare sign-in card.
      "src/ui/cloud/learn-landing-bounce.test.ts",
      // setup.html entry: cloud members never dead-end on the quickstart token notice.
      "src/setup-entry.test.ts",
      "src/learn/guided/learning-path.test.ts",
      // Courses / Resources / lesson player / plan gate / promo (one-product spec, stream B).
      "src/ui/learn-content/*.test.ts",
      "src/ui/learn-paths/*.test.ts",
      // Live lessons: every step checked from real gateway state, prompts run on the page.
      "src/ui/learn-live/*.test.ts",
      // Arcade host bridge: allow-listed paths/origins, catalog <-> manifests, bundle brand check.
      "src/ui/arcade/*.test.ts",
      "src/ui/format.test.ts",
      // Infinitrade mansion: account→agent mapping, TP/SL events, vehicle loop, mesh island.
      "src/ui/views/infinitrade-mansion/*.test.ts",
      // Office 3D agent control: picking maths, tabs/deep link, action→RPC, agent-left-while-open, open API.
      "src/ui/views/office3d/agent-control/__tests__/*.test.ts",
      // One speech-to-text service for every mic: engine chain, model cache, errors.
      "src/ui/lib/stt/*.test.ts",
      // Full-app translation: catalog, locales, skip rules, extraction pass.
      "src/ui/i18n/catalog.test.ts",
      "src/ui/i18n/persistence.test.ts",
      // One speech-to-text service for every mic: engine chain, model cache, errors.
      "src/ui/lib/stt/*.test.ts",
      "src/ui/lib/workspace-voice-store.test.ts",
      // Local brains: Basalt / Strata hub providers count as local in every picker.
      "src/ui/model-filter.basalt.test.ts",
      "src/ui/gateway-http-auth.cloud.test.ts",
      "src/ui/gateway-image.cloud.test.ts",
      "src/ui/saas-clerk-token.cloud.test.ts",
      "src/ui/cloud/fleet-connect.test.ts",
      // Workspace update popup: version compare, snooze, required deadline, reconnect flow.
      "src/ui/cloud/update-model.test.ts",
      "src/ui/cloud/update-reconnect.test.ts",
      "src/ui/cloud/machine-ops-model.test.ts",
      "src/ui/cloud/workspace-loader.test.ts",
      "src/ui/cloud/workspace-repair.test.ts",
      "src/ui/admin/*.test.ts",
      "src/ui/cloud/billing-banner.test.ts",
      "src/ui/cloud/activation-card.test.ts",
      "src/ui/cloud/gateway-sleep.test.ts",
      "src/ui/cloud/marketplace-resume.test.ts",
      "src/ui/cloud/checkout-intent.test.ts",
      // Checkout hand-off to Whop: the new tab works by itself, a mint can never hang.
      "src/ui/cloud/checkout-resume.test.ts",
      "src/ui/cloud/starter-locks.test.ts",
      "src/ui/cloud/checkout-bridge.test.ts",
      "src/ui/cloud/upsell-checkout.test.ts",
      // No upgrade popup during setup / for an owned plan.
      "src/ui/cloud/upsell-guard.test.ts",
      "src/ui/cloud/plan-gate.test.ts",
      // Clickwrap: the accept call carries exactly the shown versions + hashes.
      // Hosted Free daily limit: meter, upsell thresholds, gate (docs/saas/FREE_PLAN.md).
      "src/ui/cloud/daily-limit-model.test.ts",
      "src/ui/cloud/upsell-model.test.ts",
      "src/ui/cloud/upsell-plans.test.ts",
      "src/ui/cloud/daily-limit-model.test.ts", "src/ui/cloud/first-win.test.ts",
      "src/ui/cloud/static-host-paths.test.ts",
      // Workspace setup: render-state logic (never-blank gate) + quickstart steps/resume.
      "src/ui/saas-setup-state.test.ts",
      "src/ui/views/saas-onboarding-steps.test.ts",
      // Cloud setup can't finish without an AI that answers (12-21, saas-brain-check.ts).
      "src/ui/views/saas-brain-check.test.ts",
      // Cloud setup › AI brain: subscription CLIs on the tenant Machine.
      "src/ui/views/saas-onboarding-cli.test.ts",
      // Hosted setup: nothing may depend on an animation to be visible (low-power mode).
      "src/ui/views/saas-onboarding-motion.test.ts",
      // Local quickstart (npm): install mode, satellite path, gates and resume.
      "src/ui/views/local-setup-steps.test.ts",
      "src/ui/gateway-handshake.test.ts",
      "src/ui/uuid.test.ts",
      // Simple / Advanced mode: persistence, nav filtering, banner, discovery.
      "src/ui/controllers/ui-mode.test.ts",
      // Essentials nav: every Tab id / deep link / ui_navigate target still resolves.
      "src/ui/nav-route-coverage.test.ts",
      "src/ui/controllers/nav-modules.test.ts",
      // Top bar / toasts / sidebar chat never overlap: shared insets + z scale.
      "src/ui/lib/page-top-bar.test.ts",
      // Shell layout recovery after a gateway restart (desktop offset bug).
      "src/ui/layout-recovery.test.ts",
      // Lazy page chunks: a failed fetch recovers instead of "Loading…" until refresh.
      "src/ui/chunk-recovery.test.ts",
      "src/ui/ui-update-check.test.ts",
      "src/ui/lazy-views.test.ts",
      "src/ui/views/content-studio/edge-scroll.test.ts",
      // Content Studio video cards: loop sources, portrait detection, play cap.
      "src/ui/views/content-studio/video-media.test.ts",
      // Set times: typed clock times, day rollover, clock changes, one request per time.
      "src/ui/views/content-studio/post-times.test.ts",
      "src/ui/views/content-studio/media-actions.test.ts",
      // Content Studio video editor: chat edits (cut/grade/music) + style-preset look hook.
      "src/ui/views/content-studio/editor/__tests__/*.test.ts",
      // Content › connect flow: step order, Graph error → fix mapping, token health.
      "src/ui/views/content-connect-model.test.ts",
      // Core setup wizard's Discord token key (channels.discord.token, not botToken). The
      // Community Manager UI tests moved with the UI into extensions/community-manager/ui
      // (run by the root vitest config: extensions/**/*.test.ts).
      "src/ui/views/setup-wizard.discord-token.test.ts",
      // Desktop app update widget: release-feed version compare + desktop-mode branch.
      "src/ui/lib/desktop-update.test.ts",
      "src/ui/file-ocr.test.ts",
      "src/ui/files-organize.test.ts",
      "src/ui/files-organize.secure.test.ts",
      "src/ui/video-analysis.test.ts",
      // Agent group chat + conversation workflow builder (pure logic).
      "src/ui/features/group_chat/*.test.ts",
      // Chat transcript width + text zoom prefs (shared 1:1 + group chat).
      "src/ui/chat/chat-view-prefs.test.ts",
      // Inline chat cards: dismiss X / collapse-to-chip state (persisted, alias-aware).
      "src/ui/chat/card-dismiss.test.ts",
      // Secure Mode: lane-key detection + toggle store.
      "src/ui/secure-mode/*.test.ts",
      "src/ui/user-input/*.test.ts",
      "src/ui/schedules/*.test.ts",
      // Setup offer cards in chat ("Let InfiniBot use X") + the first-chat assistant intro.
      "src/ui/setup-offers/*.test.ts",
      "src/ui/controllers/schedules.test.ts",
      "src/ui/controllers/cron-wire.test.ts",
      "src/ui/onboarding/*.test.ts",
      "src/ui/local-runtimes/*.test.ts",
      "src/ui/perf/*.test.ts",
      "src/ui/features/workflow_builder/builder-logic.test.ts",
      // Flow builder (<ib-flow-builder>): canvas geometry, pan/zoom, layout + preview simulation.
      "src/ui/features/flow_builder/*.test.ts",
      // Dashboard / Business HQ embedded Kanban section scoping (pure logic).
      "src/ui/lib/kanban-section-scope.test.ts",
      "src/ui/navigation.test.ts",
      "src/ui/control-bus.test.ts",
      "src/ui/control-bus-whiteboard.test.ts",
      "src/ui/federation-ui-control.test.ts",
      "src/ui/app-base.test.ts",
      "src/ui/navigation-consolidation.test.ts",
      "src/ui/navigation-mesh.test.ts",
      "src/ui/plugin-host.test.ts",
      "src/learn/guided/conditions.test.ts",
      "src/ui/deep-link-route.test.ts",
      "src/ui/components/control-bar.test.ts",
      "src/ui/components/mega-nav-presence.test.ts",
      "src/ui/components/clock-sections.test.ts",
      "src/ui/controllers/nav-sidebar-plugin-sections.test.ts",
      "src/ui/controllers/nav-sidebar-favorites.test.ts",
      "src/ui/views/plugins/model.test.ts",
      "src/ui/views/plugins/packages.test.ts",
      "src/ui/views/plugins/cloud-pricing.test.ts",
      "src/ui/views/plugins/card.test.ts",
      "src/ui/views/plugins/purchases.test.ts",
      "src/ui/views/plugins/zip-folder.test.ts",
      // One product: no "link / connect your account" copy or content-site hrefs anywhere.
      "src/ui/no-account-linking.test.ts",
      "src/ui/components/provider-logo.test.ts",
      "src/ui/plugin-host-discipline.test.ts",
      "src/ui/plugin-host-canvas-library.test.ts",
      "src/ui/plugin-host-converted-surfaces.test.ts",
      "src/ui/plugin-host-business-agency.test.ts",
      "src/ui/plugin-host-solatrix.test.ts",
      "src/ui/solana/watchlist.test.ts",
      "src/ui/views/solana-chart.test.ts",
      "src/ui/plugin-host-infinitrade.test.ts",
      "src/ui/controllers/voice-provider.test.ts",
      "src/ui/views/voice-robovoice/*.test.ts",
      // <infini-face>: geometry parity with the mobile Infini voice page face.
      "src/ui/components/infini-face-math.test.ts",
      // Voice STT/TTS transport: resend dropped requests, readable errors (2026-11-04).
      "src/ui/voice-http.test.ts",
      "src/ui/chat-panels/panel-ref.test.ts",
      "src/ui/chat-panels/plugin-panel.test.ts",
      "src/ui/chat/message-extract.test.ts",
      "src/ui/chat/rich-refs.test.ts",
      "src/ui/chat/compaction-status.test.ts",
      "src/ui/chat/message-normalizer.test.ts",
      "src/ui/chat/tool-helpers.test.ts",
      "src/ui/chat/tool-activity.test.ts",
      "src/ui/model-picker-logic.test.ts",
      "src/ui/popover-placement.test.ts",
      // Chat picker brain cards (local engines incl. llama.cpp) + agent model selects.
      "src/ui/onboarding/brain-choices.test.ts",
      "src/ui/controllers/agents-management.test.ts",
      "src/ui/controllers/agent-editor.test.ts",
      "src/ui/views/agent-editor.test.ts",
      "src/ui/components/agent-chat-state.test.ts",
      "src/ui/chat/chat-sessions.test.ts",
      // Embedded workspace chat (Clothing OS team chat on InfiniBot's webchat): keys, envelope, facts.
      "src/ui/chat/workspace-chat.test.ts",
      "src/ui/chat/agent-contacts-store.test.ts",
      "src/ui/chat/date-buckets.test.ts",
      "src/ui/chat/chat-route.test.ts",
      "src/ui/chat/cli-models.test.ts",
      "src/ui/chat/cli-mcp.test.ts",
      "src/ui/chat/cli-sessions.test.ts",
      // Inline agent mesh under chat replies: spawn extraction, status, store folding.
      "src/ui/chat/agent-mesh-logic.test.ts",
      // Chat follows navigation: which session + sidebar/pill decision (pure logic).
      "src/ui/chat/chat-follow-nav.test.ts",
      "src/ui/components/chat-sidebar-dock.test.ts",
      "src/ui/components/chat-speech-state.test.ts",
      // Hidden sub-agent announce turn → completion queue (marker, filter, persistence).
      "src/ui/chat/subagent-announce-marker.test.ts",
      // In-chat voice-call blob: visibility + phase mapping.
      "src/ui/components/chat-call-blob-state.test.ts",
      "src/ui/components/plan-limit-tiers.test.ts",
      "src/ui/components/upgrade-gate/*.test.ts",
      // Gap 8: one effective-plan check, no upsell for an owned plan.
      "src/ui/lib/effective-plan.test.ts",
      "src/ui/workspace-capability.test.ts",
      "src/ui/components/knowledge-graph-model.test.ts",
      "src/ui/components/knowledge-graph-embed.test.ts",
      "src/ui/components/mesh-embed.test.ts",
      "src/ui/components/embed-host.test.ts",
      "src/ui/components/progress-estimate.test.ts",
      "src/ui/components/agency-world-viz-owner-decision-state.test.ts",
      "src/ui/components/project-sections.test.ts",
      "src/ui/components/doc-editor/*.test.ts",
      "src/ui/lib/grid-geometry.test.ts",
      // Rounded glass panes: one uniform gutter at 1/2/3/4/6/9 panes, resize, dock, maximize.
      "src/ui/lib/grid-geometry.gutter.test.ts",
      "src/ui/lib/terminal-theme.glass.test.ts",
      "src/ui/views/terminals-glass.styles.test.ts",
      // Grid: Knowledge Graph tile fills its cell (flex item, not content-sized).
      "src/ui/views/grid-panels/knowledge-graph-panel.test.ts",
      "src/ui/lib/agents-roster-model.test.ts",
      "src/ui/lib/coder-backend-grok.test.ts",
      "src/ui/lib/constellation-3d-model.test.ts",
      "src/ui/lib/agents-drawer-intent.test.ts",
      "src/ui/views/agents-voice-slot.test.ts",
      "src/ui/views/voice-persona-library-model.test.ts",
      "src/ui/views/documents/model.test.ts",
      "src/ui/views/documents/ideas-model.test.ts",
      "src/ui/views/documents/doc-types.test.ts",
      "src/ui/lib/lru-cache.test.ts",
      "src/ui/lib/tween.test.ts",
      // Visible agent review on the mesh: packet colours, thread store, replay, LOD, gallery.
      "src/ui/lib/review-mesh/*.test.ts",
      "src/ui/views/agent-ops/agent-hover-extras.test.ts",
      "src/ui/lib/license.test.ts",
      "src/ui/controllers/agency-data-bridge.test.ts",
      "src/ui/controllers/owner-decisions.test.ts",
      "src/ui/controllers/agent-mcp-names.test.ts",
      "src/ui/controllers/chat.test.ts",
      "src/ui/controllers/chat-history-paging.test.ts",
      "src/ui/chat/turn-window.test.ts",
      "src/ui/chat/stick-to-bottom.test.ts",
      "src/ui/chat/tail-window.test.ts",
      "src/ui/chat/live-turns.test.ts",
      "src/ui/chat/nav-status-store.test.ts",
      "src/ui/chat/group-photo-store.test.ts",
      "src/ui/chat/brain-issue.test.ts",
      // Message queue: main chat controller + grid panel / group chat helpers.
      "src/ui/controllers/chat-queue.test.ts",
      "src/ui/controllers/panel-chat-queue.test.ts",
      "src/ui/chat-error-format.test.ts",
      "src/ui/controllers/config.test.ts",
      "src/ui/controllers/first-run.test.ts",
      "src/ui/controllers/login-accounts.test.ts",
      "src/ui/controllers/wake-word.optin.test.ts",
      "src/ui/controllers/spec-templates.test.ts",
      "src/ui/controllers/terminals-placeholder.test.ts",
      "src/ui/controllers/workspace-runtime.test.ts",
      // Workspace chat: image upload/paste/screenshot reach chat.send; image turns render.
      "src/ui/controllers/workspace-attachments.test.ts",
      "src/ui/chat/chat-thread.test.ts",
      "src/ui/controllers/workspace-live-logic.test.ts",
      // Workspace Live / Replay: live update deltas, run grouping, screenshot overlay modes.
      "src/ui/controllers/workspace-forge.test.ts",
      "src/ui/controllers/workspace-library.test.ts",
      "src/ui/chat/live-activity.test.ts",
      // One collapsed line per run of tool calls.
      "src/ui/chat/tool-stack.test.ts",
      "src/ui/views/channels.config.test.ts",
      "src/ui/views/oversight/history-merge.test.ts",
      "src/ui/views/memory-agents-model.test.ts",
      "src/ui/controllers/hq-model.test.ts",
      "src/ui/controllers/hq-actions.test.ts",
      "src/ui/controllers/hq-complete-persist.test.ts",
      "src/ui/controllers/kanban-realtime.test.ts",
      "src/ui/kanban-gateway-events.test.ts",
      "src/ui/views/setup-wizard.provider.test.ts",
      "src/ui/views/agent-ops/hud-metrics.test.ts",
      "src/ui/views/agent-ops/agent-hover-card.test.ts",
      "src/ui/views/agent-ops/__tests__/overlay-placement.test.ts",
      // Mesh map customization: merge/normalise/diff, cover-fit, store fallback, FlyPic fallback.
      "src/ui/views/agent-ops/__tests__/mesh-customization.test.ts",
      "src/ui/views/agent-ops/iso/agent-spread.test.ts",
      "src/ui/views/agent-ops/iso/plugin-rooms.test.ts",
      "src/ui/views/agent-ops/iso/plugin-activity.test.ts",
      "src/ui/views/agent-ops/mesh-world-model.test.ts",
      "src/ui/components/mesh-world-3d/*.test.ts",
      // Agent Office 3D: floor plan, furniture registry, layout → scene builder, agent binding.
      "src/ui/views/office3d/**/*.test.ts",
      "src/ui/components/mesh-demo/*.test.ts",
      "src/ui/views/agent-ops/iso/layout-engine.test.ts",
      "src/ui/views/agent-ops/iso/engine/*.test.ts",
      // Research workspace: library model, run parsing, prompts and two-way linking.
      "src/ui/views/research/*.test.ts",
      // Projects ⇄ workspaces: binding lookup, slugging, coder spawn tagging.
      "src/ui/projects/*.test.ts",
      "src/ui/orb/*.test.ts",
      // Hand control: One Euro, pointer mapper, hand features, gesture machine, safety, settings.
      "src/ui/hand-control/*.test.ts",
      "src/ui/holo-hud/*.test.ts",
      "src/ui/jet/*.test.ts",
      // Content Journal model (learn-jet-results-1221).
      "src/ui/views/content-journal.test.ts",
    ],
  },
});
