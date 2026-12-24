/**
 * The instance inventory: every top-level entry of the state dir (~/.infinibot,
 * cloud /data/.infinibot) is classified into exactly one component, so an export
 * is complete by construction — anything not explicitly known lands in the
 * `other-state` component (must-transfer) and is listed in the report.
 *
 * Classes:
 *   must     — the instance's data; always in a full export.
 *   optional — user value but large or regenerable; in a full export, can be unticked.
 *   secret   — credentials. Only exported inside the passphrase-encrypted payload.
 *   machine  — bound to this host (ports, device identity, caches, logs, pids,
 *              runtime spawns). Never exported; listed as skipped.
 *
 * docs/transfer/INSTANCE_TRANSFER.md carries the human-readable table generated
 * from this file (`infinibot export --inventory`).
 */

export type ComponentClass = "must" | "optional" | "secret" | "machine";

export type ComponentDef = {
  id: string;
  label: string;
  class: ComponentClass;
  description: string;
  /** Merge semantics hint for the import planner. */
  merge: "files" | "config" | "db" | "none";
};

export const COMPONENTS: ComponentDef[] = [
  {
    id: "config",
    label: "Settings (infinibot.json)",
    class: "must",
    merge: "config",
    description:
      "Agents, channels, bindings, tool policies, models, cron, plugin enablement. Secrets inside are moved to the encrypted part; machine keys (gateway port/bind/auth, local runtimes, federation identity) are kept from the target.",
  },
  {
    id: "agents",
    label: "Agents & chat history",
    class: "must",
    merge: "files",
    description: "agents/<id>/sessions (*.jsonl chat history), agent persona files, runs.",
  },
  {
    id: "workspace",
    label: "Agent workspaces",
    class: "must",
    merge: "files",
    description:
      "~/infinibot (or per-agent workspace dirs): AGENTS.md, SOUL.md, MEMORY.md, memory/*.md — the source of truth for long-term memory.",
  },
  {
    id: "memory",
    label: "Memory indexes",
    class: "must",
    merge: "db",
    description:
      "memory/*.sqlite vector + FTS indexes. Copied; re-embedded automatically on the target when its embedding provider/model differs.",
  },
  {
    id: "notes",
    label: "Notes, ideas, kanban, projects, documents",
    class: "must",
    merge: "files",
    description:
      "notes/, ideas/, kanban, projects, documents, research, issues, calendar, prompt templates, guides.",
  },
  {
    id: "reports",
    label: "Reports & artifacts",
    class: "must",
    merge: "files",
    description: "reports/, artifacts/, evidence/.",
  },
  {
    id: "files",
    label: "Files & uploads",
    class: "must",
    merge: "files",
    description: "files/ (chat + drive uploads), user-input, file-transfers.",
  },
  {
    id: "workflows",
    label: "Workflows, schedules & loops",
    class: "must",
    merge: "files",
    description:
      "workflows/, cron/ jobs + runs, schedules/, scheduled-tasks, loops, queue, autonomous tasks.",
  },
  {
    id: "skills",
    label: "Custom skills",
    class: "must",
    merge: "files",
    description: "skills/ (user-installed and self-made skills).",
  },
  {
    id: "mcp",
    label: "MCP servers & tools",
    class: "must",
    merge: "files",
    description: "mcp-servers.json (env secrets moved to the encrypted part), tools/.",
  },
  {
    id: "plugins",
    label: "Plugins (list, versions, enablement, licences)",
    class: "must",
    merge: "none",
    description:
      "Which plugins are installed/enabled at which version and where they came from. Marketplace and paid plugins are re-downloaded on the target through the marketplace (licence checks apply); their code is never copied.",
  },
  {
    id: "custom-plugins",
    label: "Custom plugin code",
    class: "must",
    merge: "files",
    description:
      "Self-made / local (non-marketplace, non-paid) plugins under extensions/ and plugins/.",
  },
  {
    id: "plugin-data",
    label: "Plugin data",
    class: "must",
    merge: "files",
    description:
      "plugin-data/<id>/ for every plugin, e.g. Infinitrade copier settings, routes, strategies, modules, journal, indicators, backtests. LIVE trading is always disarmed on the target.",
  },
  {
    id: "voice",
    label: "Voice settings & voice clones",
    class: "must",
    merge: "files",
    description: "voice.json, voice/ (clone references + settings), proactive audio settings.",
  },
  {
    id: "business",
    label: "Studio, canvases, people & business objects",
    class: "must",
    merge: "db",
    description:
      "Business hub, CRM/people network, object relations, canvases, characters, compositions, storyboards, Studio projects, content databases, finance, funnels, Android ops, achievements and the other per-feature databases.",
  },
  {
    id: "channel-state",
    label: "Channel state",
    class: "must",
    merge: "files",
    description:
      "Telegram/Discord/etc. offsets and per-channel stores (bot tokens are secrets; one token can be live on one instance — choose move or copy).",
  },
  {
    id: "users",
    label: "Gateway users & profiles",
    class: "must",
    merge: "db",
    description: "Multi-user subtrees (users/<id>/), users.sqlite, profiles.",
  },
  {
    id: "approvals",
    label: "Approvals history",
    class: "optional",
    merge: "files",
    description: "approvals/, exec approvals, audit log.",
  },
  {
    id: "verification",
    label: "Verification records",
    class: "optional",
    merge: "files",
    description: "verification/ run evidence (can be large).",
  },
  {
    id: "media",
    label: "Generated media",
    class: "optional",
    merge: "files",
    description: "media/ generated images/videos/audio, thumbnails, transcripts, video analysis.",
  },
  {
    id: "other-state",
    label: "Other state",
    class: "must",
    merge: "files",
    description:
      "Anything in the state dir not covered above (listed by name in the report), so nothing is silently left behind.",
  },
  {
    id: "secrets",
    label: "Secrets & connected accounts",
    class: "secret",
    merge: "files",
    description:
      "Vault (secure/, secrets/), .env, auth.json, auth profiles, OAuth/account tokens, channel bot tokens, plugin licence tokens, plugin secret stores (e.g. Infinitrade broker logins). Encrypted with your passphrase; skipped without one.",
  },
  {
    id: "machine",
    label: "Machine-specific (not copied)",
    class: "machine",
    merge: "none",
    description:
      "Logs, caches, pids, sockets, browser profiles, device identity + pairings, federation keys, runtime spawns, local runtimes, rebuildable search indexes, old backups. Re-created on the target.",
  },
];

export const COMPONENT_IDS = COMPONENTS.map((c) => c.id);

export function componentDef(id: string): ComponentDef | undefined {
  return COMPONENTS.find((c) => c.id === id);
}

type Rule = { test: RegExp; component: string };

/**
 * Rules on the FIRST path segment of a state-dir-relative path. First match wins.
 * Order matters: secrets/machine before broad data rules.
 */
const TOP_RULES: Rule[] = [
  // ── machine-specific: never copied ──
  {
    test: /^(logs?|tmp|cache|\.cache|sandbox(es)?|browser|chrome-profile.*|chrome-wall|android-build-tools|local-runtimes|bin|diagnostics|disk-janitor|cleanup|subagents|coders|cli-resume-index|cli-sessions|chat-queue|identity|devices|federation|federation-invites\.json|skills-index|cumulative-skills|work-activity|proactive-audio|content-intel-thumbs|workspace-dev-logs|workspace-dev-servers\.json|backups|transfer|recovery|verification-superseded|ocr|nodes|mobile|mobile\.json|push-devices\.json|push_tokens\.db|watchdog.*|gateway\.(log|pid).*|gateway\.log\..*|update-check\.json|auto-update-state\.json|plugin-packages|plugins-seen\.json|license-telemetry\.jsonl|skill-(create|healing)-queue\.jsonl|agent-bus-log\.jsonl|sessions-search\.sqlite|\.migrated-from-legacy|\.openkernel|restart-backup-.*|quarantine-config-.*|rollback-.*\.md|pruned-branches-.*)$/,
    component: "machine",
  },
  // ── secrets ──
  {
    test: /^(\.env|auth\.json|agent-secrets\.json|secrets|secure|credentials|android-ops-secrets\.json|ebook-render\.token|plugin-entitlements\.json|plugin-owner-grant\.json|email-accounts\.db|access)$/,
    component: "secrets",
  },
  // ── data ──
  { test: /^infinibot\.json$/, component: "config" },
  { test: /^agents$/, component: "agents" },
  { test: /^agents-editor$/, component: "agents" },
  { test: /^memory$/, component: "memory" },
  {
    test: /^(notes|ideas|kanban|kanban\.db|projects|projects\.db|project-summaries\.json|project-repos|documents|research\.db|research-docs|issues\.db|calendar|guides|prompt-templates|notion-conflicts\.json|learn\.sqlite)$/,
    component: "notes",
  },
  { test: /^(reports|artifacts|evidence|kv-dock-evidence)$/, component: "reports" },
  { test: /^(files|user-input|file-transfers\.db)$/, component: "files" },
  {
    test: /^(workflows|workflow-engine\.json|cron|schedules|scheduled-tasks|loops\.db|queue\.db|autonomous-tasks\.db|setup-offers)$/,
    component: "workflows",
  },
  { test: /^skills$/, component: "skills" },
  { test: /^(mcp-servers\.json|tools)$/, component: "mcp" },
  { test: /^(plugin-migrations\.json|license-counters\.json)$/, component: "plugins" },
  { test: /^(extensions|plugins)$/, component: "custom-plugins" },
  { test: /^plugin-data$/, component: "plugin-data" },
  {
    test: /^(voice|voice\.json|talk|proactive-popup-settings\.json|proactive\.json|proactive|proactive-popups\.db)$/,
    component: "voice",
  },
  {
    test: /^(telegram|discord|whatsapp|slack|signal|msteams-polls\.json|comms|notifications)$/,
    component: "channel-state",
  },
  { test: /^(users|users\.sqlite|profiles\.json)$/, component: "users" },
  { test: /^(approvals|exec-approvals\.json|audit\.db)$/, component: "approvals" },
  { test: /^verification$/, component: "verification" },
  {
    test: /^(media|transcripts|video|video-analysis|android-ops-media|android-ops-apk)$/,
    component: "media",
  },
  { test: /\.(db|sqlite|sqlite3)$/, component: "business" },
  {
    test: /^(business|business\.json|finance|funnels|agency-operations|android-ops|android-ops-dashboard\.json|omniclinic|launch-panel|lead-qualifier-forms|kinglyvault-relay|compositions|onboarding|i18n|ui|branding\.json|provider-plans\.json|subscriptions\.json|credits|workspace|scripts|migrations)$/,
    component: "business",
  },
];

/** File-name patterns that are never copied regardless of component. */
const MACHINE_FILE = [
  /-(shm|wal|journal)$/, // SQLite sidecars: DBs are snapshotted consistently instead
  /\.(sock|lock|pid)$/,
  /\.tmp(-[\w-]+)?$/,
  /\.\d+\.[0-9a-f-]{8,}\.tmp$/,
  /\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/,
  /\.tmp-[0-9a-f-]+$/,
  /\.(bak|orig)(\.\d+|-[\w.-]+)?$/,
  /\.bak-[\w.-]+$/,
  /\.(before|pre)-[\w.-]+$/,
  /\.electron-overwrote$/,
  /\.moved-to-plugin-data$/,
  /^infinibot\.json\..+$/, // config rotations/backups
];

/** File names inside data components that are secrets (moved to the encrypted part). */
const SECRET_FILE = [
  /^auth-profiles\.json$/,
  /^\.key$/,
  /\.key$/,
  /\.enc$/,
  /^\.env(\..+)?$/,
  /(^|[-_.])(token|tokens|secret|secrets|credentials?|oauth)([-_.]|\.json$|$)/i,
  /^creds\.json$/,
];

/** Sub-paths that are machine-specific even inside data components. */
const MACHINE_SUBPATH = [
  /^credentials\/http-session\.key$/, // per-host cookie signing key
  /^plugin-data\/[^/]+\/(cache|tmp|logs?)(\/|$)/,
  /^plugin-data\/infinitrade\/omnitrade\/studio-candles\//, // re-fetched from the broker
  /^plugin-data\/infinitrade\/omnitrade\/ai-insights-cache\.json$/,
  // "Moved to another PC" pause marker: only ever true for THIS machine.
  /^plugin-data\/[^/]+\/copier\/handoff\.json$/,
  /^agents\/[^/]+\/runs\//, // transient run scratch
  /^skills\/\.cache\//,
  /(^|\/)(\.?venv|[\w.-]+-venv|__pycache__|node_modules|\.cache)\//, // re-created on the target
  /^voice\/whisper\//, // downloaded STT models
  /^plugin-data\/[^/]+\/models\//,
  /^extensions\/[^/]+\/node_modules\//,
  /^plugins\/[^/]+\/node_modules\//,
];

export type Classification = {
  component: string;
  /** True when the file goes in the encrypted payload. */
  secret: boolean;
  /** True when not exported at all. */
  skip: boolean;
  reason?: string;
};

/**
 * Classify a POSIX path relative to the state root. `users/<id>/…` subtrees are
 * per-user mirrors of the state dir: their inner path is classified recursively
 * and the user's files keep their component (so a selective export of "notes"
 * carries every user's notes).
 */
export function classifyStatePath(rel: string): Classification {
  const parts = rel.split("/");
  if (parts[0] === "users" && parts.length > 2) {
    const inner = classifyStatePath(parts.slice(2).join("/"));
    return inner;
  }
  const top = parts[0] ?? "";
  const base = parts[parts.length - 1] ?? "";
  let component = "other-state";
  for (const r of TOP_RULES) {
    if (r.test.test(top)) {
      component = r.component;
      break;
    }
  }
  if (component === "machine") return { component, secret: false, skip: true, reason: "machine" };
  if (MACHINE_FILE.some((re) => re.test(base))) {
    return { component: "machine", secret: false, skip: true, reason: "transient-file" };
  }
  if (MACHINE_SUBPATH.some((re) => re.test(rel))) {
    return { component: "machine", secret: false, skip: true, reason: "machine-subpath" };
  }
  if (component === "secrets") return { component, secret: true, skip: false };
  // Vault stores (state/vault/vault.db, …/vault/…) are secrets wherever they live.
  if (/(^|\/)vault(\/|\.db$)/.test(rel)) return { component: "secrets", secret: true, skip: false };
  // Plugin secret stores (plugin-data/<id>/secrets/…) and credential-looking files.
  if (/^plugin-data\/[^/]+\/secrets?\//.test(rel)) {
    return { component: "secrets", secret: true, skip: false };
  }
  if (component !== "config" && SECRET_FILE.some((re) => re.test(base))) {
    return { component: "secrets", secret: true, skip: false };
  }
  return { component, secret: false, skip: false };
}

/** Workspace-relative paths that are never copied. */
export function skipWorkspacePath(rel: string): boolean {
  const parts = rel.split("/");
  if (
    parts.some((p) =>
      ["node_modules", ".git", ".cache", ".next", "dist", "build", ".venv", "__pycache__"].includes(
        p,
      ),
    )
  ) {
    return true;
  }
  const base = parts[parts.length - 1] ?? "";
  return MACHINE_FILE.some((re) => re.test(base));
}

/** Presets for the selective export UI. */
export const PRESETS: Record<string, string[]> = {
  full: COMPONENTS.filter((c) => c.class !== "machine").map((c) => c.id),
  essentials: [
    "config",
    "agents",
    "workspace",
    "memory",
    "notes",
    "workflows",
    "skills",
    "mcp",
    "plugins",
    "custom-plugins",
    "plugin-data",
    "voice",
    "business",
    "channel-state",
    "users",
    "secrets",
  ],
  "settings-only": ["config", "plugins", "mcp", "skills", "secrets"],
};
