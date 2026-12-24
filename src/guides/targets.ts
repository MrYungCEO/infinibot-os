/**
 * Extra UI targets that guided walkthroughs spotlight (merged into the
 * registry with the curated targets — see src/ui-targets/curated.ts).
 *
 * Only places that had no stable id yet:
 * Business hub › Revenue connect, Clients › Add, the KinglyVault link card and
 * the phone pairing card. Selectors are structural (the views have no
 * data-ib-target yet) and pierce shadow roots.
 *
 * Dependency-free (imported by the UI-target registry).
 */

import type { UiTarget } from "../ui-targets/types.js";

/** Guide targets; `requires` = only when that target exists, `extends` = enrich a derived one. */
export type GuideTarget =
  | (UiTarget & { requires?: string })
  | (Partial<UiTarget> & { id: string; extends: true; requires?: string });

export const GUIDE_TARGETS: GuideTarget[] = [
  // ── Business & Agency connections ─────────────────────────────────────
  {
    id: "page:hub/revenue",
    kind: "page",
    title: "Business Hub › Revenue",
    description:
      "Connect Whop companies and Stripe accounts; the hub imports every payment, refund and subscription (read-only).",
    keywords: ["revenue", "connect stripe", "connect whop", "payments", "mrr"],
    route: "/hub?view=revenue",
    tab: "hub",
    parent: "page:hub",
    pluginId: "business-agency",
    availability: { plugin: "business-agency" },
    source: "curated",
  },
  {
    id: "control:hub/revenue/connect",
    kind: "control",
    title: "Revenue › Connect Whop or Stripe",
    route: "/hub?view=revenue",
    // Inside business-hub-app's shadow root (selectors can't cross the host).
    selectors: ["section.glass.card.empty .row .btn.primary"],
    parent: "page:hub/revenue",
    pluginId: "business-agency",
    availability: { plugin: "business-agency" },
    source: "curated",
  },
  {
    id: "control:hub/revenue/connect-key",
    kind: "control",
    title: "Connect revenue › API key",
    description:
      "Whop company API key (apik_…) or a Stripe RESTRICTED read-only key (rk_live_…). Stored encrypted; InfiniBot only reads.",
    route: "/hub?view=revenue",
    selectors: [
      '.modal[aria-label="Connect revenue"] input[name="secret"]',
      '.modal[aria-label="Connect revenue"] input[name="secretRef"]',
    ],
    parent: "page:hub/revenue",
    pluginId: "business-agency",
    availability: { plugin: "business-agency" },
    source: "curated",
  },
  {
    id: "control:hub/revenue/connect-submit",
    kind: "control",
    title: "Connect revenue › Connect & import history",
    route: "/hub?view=revenue",
    selectors: ['.modal[aria-label="Connect revenue"] .modal-actions .btn.primary'],
    parent: "page:hub/revenue",
    pluginId: "business-agency",
    availability: { plugin: "business-agency" },
    source: "curated",
  },
  {
    id: "control:clients/add",
    kind: "control",
    title: "Clients › + Add",
    description: "Add a client to the CRM (name, company, email, status, value).",
    route: "/clients",
    selectors: [".crm-topbar-right > button.crm-btn:first-of-type"],
    parent: "page:clients",
    pluginId: "business-agency",
    availability: { plugin: "business-agency" },
    source: "curated",
  },
  {
    id: "modal:clients/new",
    kind: "modal",
    title: "Clients › New Client dialog",
    route: "/clients",
    selectors: ['.crm-nc[role="dialog"]'],
    parent: "page:clients",
    pluginId: "business-agency",
    availability: { plugin: "business-agency" },
    source: "curated",
  },

  // ── Knowledge graph ───────────────────────────────────────────────────
  {
    id: "control:knowledge-graph/project-scope",
    kind: "control",
    title: "Knowledge graph › Project scope bar",
    description:
      "Shown when the graph is opened for one project: the project chip, how many nodes are in scope and the hop depth (how many links away from the project to include).",
    keywords: [
      "project graph",
      "project scope",
      "hop depth",
      "graph depth",
      "project knowledge graph",
    ],
    route: "/memory?view=graph",
    selectors: ['[data-ib-target="control:knowledge-graph/project-scope"]', "[data-kg-scope]"],
    parent: "page:memory/graph",
    source: "curated",
  },

  {
    id: "control:knowledge-graph/show-all",
    kind: "control",
    title: "Knowledge graph › Show all",
    description: "Clears the project filter and shows the whole graph again.",
    keywords: ["show whole graph", "clear project filter", "full graph"],
    route: "/memory?view=graph",
    selectors: ['[data-ib-target="control:knowledge-graph/show-all"]', "[data-kg-scope-clear]"],
    parent: "control:knowledge-graph/project-scope",
    source: "curated",
  },

  {
    id: "control:projects/knowledge-graph",
    kind: "control",
    title: "Project board › Knowledge Graph",
    description: "Opens the knowledge graph scoped to this project (only what's connected to it).",
    keywords: ["project knowledge graph", "project graph"],
    selectors: ['[data-ib-target="control:projects/knowledge-graph"]', ".board-kg-btn"],
    parent: "page:projects",
    source: "curated",
  },
  {
    id: "control:coders/cli-routing",
    kind: "control",
    title: "Setup › Coders › Chat CLI routing",
    description:
      "Which signed-in subscription CLI (Claude, Codex, Gemini, Grok) answers chat turns, and installing the ones you're missing.",
    keywords: ["cli routing", "subscription cli", "chat cli", "use my claude subscription"],
    route: "/setup?view=coders",
    selectors: [
      '[data-ib-target="control:coders/cli-routing"]',
      '[data-testid="cli-routing-settings"]',
    ],
    parent: "page:setup/coders",
    source: "curated",
  },

  // ── KinglyVault link + phone / remote access ──────────────────────────
  {
    id: "control:plugins/kinglyvault-link",
    kind: "control",
    title: "Plugins › KinglyVault account link",
    description:
      "Links this InfiniBot to your KinglyVault account so paid plugins and member perks unlock here (one sign-in, no keys to paste).",
    keywords: ["kinglyvault", "kv", "link account", "connect kinglyvault", "purchases"],
    route: "/plugins",
    selectors: ['[data-learn-id="plugins-kinglyvault"]', "kv-connect-card"],
    parent: "page:plugins",
    source: "curated",
  },
  {
    id: "control:mobile/connect-phone",
    kind: "control",
    title: "Phone › Connect your phone (QR)",
    description:
      "Scan the QR with the InfiniBot app to pair your phone with this gateway. The QR holds the gateway URL and sign-in, so it stays hidden until you reveal it.",
    keywords: ["remote access", "connect phone", "pair phone", "qr", "tailscale"],
    route: "/mobile",
    selectors: ['[data-learn-id="mobile-connect-phone"]'],
    parent: "page:mobile",
    source: "curated",
  },
];
