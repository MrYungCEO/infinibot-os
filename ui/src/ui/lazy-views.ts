import { html, type TemplateResult, nothing } from "lit";
import type { AppViewState } from "./app-view-state";
import type { GatewayBrowserClient } from "./gateway";
import { recoverFromChunkFailure } from "./chunk-recovery";

const PLACEHOLDER = (label: string) =>
  html`<div
    class="lazy-loading"
    style="min-height:60vh;display:flex;align-items:center;justify-content:center;padding:2rem;opacity:0.55;"
  >
    Loading ${label}…
  </div>`;

/**
 * Shown instead of an endless "Loading …" when a page's chunk could not be
 * fetched and the automatic recovery (chunk-recovery.ts) is not running.
 */
const LOAD_FAILED = (label: string, retry: () => void) =>
  html`<div
    class="lazy-loading lazy-loading--failed"
    role="alert"
    data-testid="lazy-load-failed"
    style="min-height:60vh;display:flex;flex-direction:column;gap:12px;align-items:center;justify-content:center;padding:2rem;text-align:center;"
  >
    <div style="opacity:0.8;">The ${label} page didn't finish loading. The connection to InfiniBot dropped for a moment.</div>
    <div style="display:flex;gap:8px;">
      <button type="button" class="btn" @click=${retry}>Try again</button>
      <button type="button" class="btn primary" @click=${() => location.reload()}>Reload page</button>
    </div>
  </div>`;

/** After a failed chunk, re-import at most this often while it keeps rendering. */
export const LAZY_RETRY_MS = 5000;

/*
 * Generic route-chunk factory.
 *
 * app-render.ts used to statically import ~150 view modules, so every route
 * downloaded and parsed the entire application in one 7 MB entry chunk. Each
 * view wrapped here becomes its own Rollup chunk that is fetched the first
 * time its tab is opened, and cached for the rest of the session.
 *
 * The placeholder reserves 60vh so the swap from "Loading…" to the real view
 * does not shift the surrounding layout (CLS).
 *
 * A failed load must never be cached: it used to keep the rejected promise
 * forever, so the page said "Loading …" until a browser refresh. Now a failure
 * starts chunk recovery (reload in place once the network is back), shows a
 * Try again / Reload card, and is retried on a later render.
 */
type LazyRender<M> = (render: (mod: M) => unknown, requestUpdate?: () => void) => unknown;

export function createLazyView<M>(loader: () => Promise<M>, label: string): LazyRender<M> {
  let mod: M | null = null;
  let promise: Promise<M | null> | null = null;
  let failedAt = 0;
  let lastUpdate: (() => void) | undefined;
  const retry = () => {
    failedAt = 0;
    lastUpdate?.();
  };
  return (render, requestUpdate) => {
    if (mod) return render(mod);
    if (requestUpdate) lastUpdate = requestUpdate;
    if (!promise && (!failedAt || Date.now() - failedAt >= LAZY_RETRY_MS)) {
      promise = loader().then(
        (m) => {
          mod = m;
          failedAt = 0;
          promise = null;
          lastUpdate?.();
          return m;
        },
        (err: unknown) => {
          promise = null;
          failedAt = Date.now();
          console.error(`[lazy-views] failed to load ${label}`, err);
          void recoverFromChunkFailure(err);
          lastUpdate?.();
          return null;
        },
      );
    }
    return failedAt && !promise ? LOAD_FAILED(label, retry) : PLACEHOLDER(label);
  };
}

/*
 * Side-effect-only modules (custom-element registrations). The tag is already
 * in the template; an undefined custom element renders as an empty inline box
 * and upgrades itself the moment the definition lands, so no placeholder or
 * re-render is needed — we only have to kick the import off once. A failure
 * starts chunk recovery and allows a retry after LAZY_RETRY_MS (not on every
 * render: a poisoned module map rejects instantly).
 */
const sideEffectsLoaded = new Map<string, number>(); // key → 0 loaded/in flight, else failedAt
export function loadOnce(key: string, loader: () => Promise<unknown>): void {
  const failedAt = sideEffectsLoaded.get(key);
  if (failedAt === 0 || (failedAt && Date.now() - failedAt < LAZY_RETRY_MS)) return;
  sideEffectsLoaded.set(key, 0);
  void loader().catch((err) => {
    sideEffectsLoaded.set(key, Date.now());
    console.error(`[lazy-views] failed to load ${key}`, err);
    void recoverFromChunkFailure(err);
  });
}

// ── Tab views (one chunk each) ────────────────────────────────────────────────

export const lazyBusiness = createLazyView(() => import("./views/business"), "business");
export const lazySaasOnboarding = createLazyView(
  () => import("./views/saas-onboarding"),
  "workspace setup",
);
export const lazyBusinessHq = createLazyView(() => import("./views/business-hq"), "business HQ");
export const lazyCommandCeo = createLazyView(() => import("./views/command-ceo"), "executive command center");
export const lazyCommandOps = createLazyView(() => import("./views/command-ops"), "operations command center");
export const lazyAndroidOps = createLazyView(() => import("./views/android-ops"), "Droid Swarm");
export const lazyClients = createLazyView(() => import("./views/clients"), "clients");
export const lazyCommsHub = createLazyView(() => import("./views/comms-hub"), "comms hub");
export const lazyKanban = createLazyView(() => import("./views/kanban"), "projects");
export const lazyAgentsManagement = createLazyView(
  () => import("./views/agents-management"),
  "agents",
);
export const lazyMcp = createLazyView(() => import("./views/mcp"), "MCP");
// Products pages live in the first-party manifest-v2 plugin and are compiled
// as lazy builtin chunks. plugin-host.ts gates both tabs while it is off.
export const lazyProducts = createLazyView(
  () => import("../../../extensions/products/ui/catalog"),
  "products catalog",
);
export const lazyTerminals = createLazyView(() => import("./views/terminals"), "terminals");
export const lazySchedule = createLazyView(() => import("./views/schedule"), "schedule");
export const lazyDatabases = createLazyView(() => import("./views/databases"), "databases");
export const lazyRepos = createLazyView(() => import("./views/repos"), "repos");
export const lazyNotionDatabases = createLazyView(
  () => import("./views/notion-databases"),
  "Notion databases",
);
export const lazyDesign = createLazyView(() => import("./views/design"), "design");
// Research workspace: runs, library, linking, ask-your-knowledge.
export const lazyResearch = createLazyView(() => import("./views/research/index"), "research");
export const lazyWorkspace = createLazyView(() => import("./views/workspace"), "workspace");
export const lazyFunnels = createLazyView(() => import("./views/funnels"), "funnels");
// Business Hub (business-agency plugin): leads, pipeline, contacts, clients,
// campaigns, landing-page tracking, imports and revenue.
export const lazyBusinessHub = createLazyView(() => import("./views/business-hub/index"), "Business Hub");
export const loadWhiteboardPlugin = () => loadOnce("whiteboard", () => import("../../../extensions/mcp-excalidraw/ui/index"));
export const loadMonsoonStudioPlugin = () => loadOnce("monsoon-studio", () => import("../../../extensions/monsoon-studio/ui/index"));
/*
 * Kanban deep-link bridge without eagerly loading the (444 KB) kanban view.
 * We listen for the same event with a stub; the first time one actually fires
 * we pull the real module in, hand it the host callback, and replay the event
 * so no deep-link is dropped.
 */
let kanbanDeepLinkMounted = false;
export function mountLazyKanbanDeepLink(
  host: (projectId?: string, taskId?: string) => void,
): void {
  if (kanbanDeepLinkMounted) return;
  kanbanDeepLinkMounted = true;
  const forward = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    void import("./views/kanban").then((m) => {
      window.removeEventListener("infinibot:kanban-open-task", forward);
      m.mountKanbanDeepLinkListener(host);
      window.dispatchEvent(new CustomEvent("infinibot:kanban-open-task", { detail }));
    });
  };
  window.addEventListener("infinibot:kanban-open-task", forward);
}
export const lazyAgencyOperations = createLazyView(
  () => import("./views/agency-operations"),
  "agency operations",
);
export const lazyAgencyTopology = createLazyView(
  () => import("./views/agency-topology"),
  "agency topology",
);
export const lazyAgencyDaily = createLazyView(() => import("./views/agency-daily"), "agency daily");
export const lazyLeadDashboard = createLazyView(() => import("./views/lead-dashboard"), "leads");
export const lazyInbox = createLazyView(() => import("./views/inbox"), "inbox");
export const lazyKnowledgeGraph = createLazyView(
  () => import("./views/knowledge-graph"),
  "knowledge graph",
);
export const lazyOversight = createLazyView(() => import("./views/oversight/index"), "oversight");
export const lazyReports = createLazyView(() => import("./views/reports/index"), "reports");
export const lazyReviews = createLazyView(() => import("./views/reviews/index"), "reviews");
// HoloCanvas library page lives in its plugin (extensions/canvas-library/ui).
export const lazyCanvasLibrary = createLazyView(
  () => import("../../../extensions/canvas-library/ui/index"),
  "HoloCanvas",
);
export const lazyMemory = createLazyView(() => import("./views/memory"), "memory");
export const lazyNotes = createLazyView(() => import("./views/notes"), "notes");
export const lazyIssues = createLazyView(() => import("./views/issues"), "issues");
export const lazyCdo = createLazyView(() => import("./views/cdo"), "CDO");
// KIS Phase 1 — 10 Core Business Objects
export const lazyOpportunities = createLazyView(() => import("./views/opportunity"), "opportunities");
export const lazyDecisions = createLazyView(() => import("./views/decision"), "decisions");
export const lazyRisks = createLazyView(() => import("./views/risk"), "risks");
export const lazyCommitments = createLazyView(() => import("./views/commitment"), "commitments");
export const lazyPeople = createLazyView(() => import("./views/person"), "people");
export const lazyPeopleNetwork = createLazyView(() => import("./views/people-network"), "my network");
export const lazyProductPortfolio = createLazyView(
  () => import("../../../extensions/products/ui/portfolio"),
  "product portfolio",
);
export const lazyWorkflows = createLazyView(() => import("./views/workflows"), "workflows");
export const lazyLaunchPanel = createLazyView(() => import("./views/launch-panel"), "launch panel");
export const lazyPromptTemplates = createLazyView(
  () => import("./views/prompt-templates"),
  "prompt templates",
);
export const lazySites = createLazyView(() => import("./views/sites"), "sites");
export const lazyLearn = createLazyView(() => import("./views/learn"), "learn");
export const lazyDailyReview = createLazyView(() => import("./views/daily-review/index"), "daily review");
export const lazyApps = createLazyView(() => import("./views/apps"), "apps");
export const lazyUsers = createLazyView(() => import("./views/users"), "users");
export const lazyAccessAdmin = createLazyView(() => import("./views/access-admin"), "team & access");
export const lazyBackupTransfer = createLazyView(() => import("./views/backup-transfer"), "backup & transfer");
export const lazyProfilesManager = createLazyView(
  () => import("./views/profiles-manager"),
  "profiles",
);
export const lazyFiles = createLazyView(() => import("./views/files"), "files");
export const lazyDirectories = createLazyView(() => import("./views/directories"), "directories");
export const lazySetupView = createLazyView(() => import("./views/setup"), "setup");
export const lazyVaultDashboard = createLazyView(() => import("./views/vault-dashboard"), "vault");
export const lazyFocus = createLazyView(() => import("./views/focus"), "focus");

// ── Custom-element registrations (side-effect imports) ───────────────────────

export const loadHardwareAnalysis = () =>
  loadOnce("hardware-analysis", () => import("./views/hardware-analysis"));
/** Content Studio shell (pipeline board, Ideas) — it pulls in the content-pages hub. */
export const loadContentPages = () =>
  loadOnce("content-pages", () => import("./views/content-studio/shell"));
/** Community Manager dashboard + setup wizard: lives in the plugin (extensions/community-manager/ui). */
export const loadCommunity = () => loadOnce("community", () => import("../../../extensions/community-manager/ui/shell"));
export const loadWebchat = () => loadOnce("webchat", () => import("./views/webchat"));
export const loadContentIntel = () =>
  loadOnce("content-intel", () => import("./views/content-intel"));
export const loadContentJournal = () =>
  loadOnce("content-journal", () => import("./views/content-journal"));
export const loadMemoryAgents = () =>
  loadOnce("memory-agents", () => import("./views/memory-agents"));
export const loadInficode = () => loadOnce("inficode", () => import("./views/inficode"));
// The Voice page (voice session + settings).
export const loadVoiceConsole = () =>
  loadOnce("voice-console", () => import("./views/voice-robovoice/voice-console"));
// OmniClinic pages live in the plugin (extensions/omniclinic/ui) and are
// compiled into this bundle as their own lazy chunk (manifest builtin pages).
export const loadOmniclinic = () =>
  loadOnce("omniclinic", () => import("../../../extensions/omniclinic/ui/index"));
export const loadPluginEntryPage = () =>
  loadOnce("plugin-entry-page", () => import("./views/plugin-entry-page"));
// Infinitrade pages live in the plugin (extensions/infinitrade/ui), compiled
// into this bundle as their own lazy chunks (manifest builtin page).
export const loadInfinitrade = () =>
  loadOnce("infinitrade", () => import("../../../extensions/infinitrade/ui/index"));
// Solatrix Intelligence (bubble map, convergence, alerts) — its own element and chunk.
export const loadSolatrixIntel = () =>
  loadOnce("solatrix-intel", () => import("../../../extensions/solatrix/ui/intel/index"));
// Solatrix's nine routed pages share one plugin-owned custom element and
// switch their surface from the host-provided `page` property.
export const loadSolatrix = () =>
  loadOnce("solatrix", () => import("../../../extensions/solatrix/ui/index"));
export const loadPartScan = () =>
  loadOnce("part-scan", () => import("../../../extensions/part-scan/ui/index"));
export const loadSolidcraft = () =>
  loadOnce("solidcraft", () => import("../../../extensions/solidcraft/ui/index"));
export const loadPluginsView = () => loadOnce("plugins", () => import("./views/plugins"));
export const loadAgentMesh = () => loadOnce("mesh", () => import("./views/agent-mesh-page"));
export const loadOllamaMonitor = () =>
  loadOnce("ollama-monitor", () => import("./views/ollama-monitor"));
export const loadLocalModelsHub = () =>
  loadOnce("local-models-hub", () => import("./views/local-models-hub"));


// ── Agent Activity (/activity) ────────────────────────────────────────────────
// Deferring this keeps activity-specific component registrations out of the
// initial parse for routes that never visit /activity.

const agentActivityView = createLazyView(() => import("./views/agent-activity"), "activity");

export function lazyRenderAgentActivity(
  state: AppViewState,
  client: GatewayBrowserClient,
  requestUpdate?: () => void,
): TemplateResult | typeof nothing {
  return agentActivityView((m) => m.renderAgentActivity(state, client), requestUpdate) as TemplateResult | typeof nothing;
}

// ── Dashboard (/dashboard) ───────────────────────────────────────────────────
// Non-dashboard wall windows skip loading dashboard's component subtree.

const dashboardView = createLazyView(() => import("./views/dashboard"), "dashboard");

export function lazyRenderDashboard(
  state: AppViewState,
  client: GatewayBrowserClient,
  requestUpdate?: () => void,
): TemplateResult | typeof nothing {
  return dashboardView((m) => m.renderDashboard(state as any, client), requestUpdate) as TemplateResult | typeof nothing;
}

// ── Discipline (/discipline) ─────────────────────────────────────────────────

const disciplineView = createLazyView(() => import("./views/discipline"), "discipline");

export function lazyRenderDiscipline(
  state: AppViewState,
  client: GatewayBrowserClient,
  requestUpdate?: () => void,
): TemplateResult | typeof nothing {
  return disciplineView((m) => m.renderDiscipline(state, client), requestUpdate) as TemplateResult | typeof nothing;
}

// ── Storyboard ────────────────────────────────────────────────────────────────

const storyboardView = createLazyView(() => import("./views/storyboard"), "storyboard");

export function lazyRenderStoryboard(
  state: AppViewState,
  client: GatewayBrowserClient,
  requestUpdate?: () => void,
): TemplateResult {
  return storyboardView((m) => m.renderStoryboard(state, client), requestUpdate) as TemplateResult;
}
