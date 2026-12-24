/**
 * AI-first action registry — shared schema (gateway, control UI, agents, plugin
 * manifests). Dependency-free: the UI bundle imports it by relative path.
 *
 * The UI target registry (src/ui-targets) answers "where is X" (pages, tabs,
 * sections, controls). This registry answers "do X": every setting and primary
 * button gets an addressable action id that names the backing RPC (or plugin
 * tool), its parameter schema, the risk and the place that shows the result.
 *
 *   ui_find("skip past tp1")          → targets + actions, ranked
 *   ui_navigate("plugin:infinitrade/copier/strategy")
 *   ui_do("infinitrade.copier.setting", {source:"Alex", path:"skipPastTp1", value:true})
 *   ui_state("plugin:infinitrade/copier/accounts")
 *
 * The button in the UI and the agent's ui_do call the SAME RPC with the same
 * scope, and the same approval rules apply (see src/ui-actions/run.ts).
 */

/** A tiny JSON-schema subset (enough for compact agent-facing parameter docs). */
export type UiParamSchema = {
  type?: "string" | "number" | "integer" | "boolean" | "object" | "array";
  description?: string;
  enum?: Array<string | number | boolean>;
  properties?: Record<string, UiParamSchema>;
  required?: string[];
  items?: UiParamSchema;
  default?: unknown;
  /** Free-form value (any JSON). */
  any?: boolean;
};

/**
 * How a parameter that the user names in words ("Alex", "both groups",
 * "my VIP channel") is turned into ids: list the entities through a read RPC
 * (or tool action) and match labels. `"*"` / "all" / "both" expands to every
 * match.
 */
export type UiEntitySpec = {
  /** Read RPC that lists the entities. */
  rpc?: string;
  /** Or an agent tool + args that lists them. */
  tool?: string;
  args?: Record<string, unknown>;
  params?: Record<string, unknown>;
  /** Dotted path to the array in the response (default: first array found). */
  list?: string;
  /** Field holding the id (default "id"). */
  id?: string;
  /** Fields that hold human names (default ["name","label","title"]). */
  label?: string[];
  /** What these are, for messages ("copier source", "agent"). */
  noun?: string;
};

export type UiActionRisk =
  /** Applies at once (reads, harmless toggles, anything the UI applies without a confirm). */
  | "safe"
  /** The UI asks "are you sure?": the agent states what it will do, then runs it. */
  | "confirm"
  /** Needs the owner's approval card (Approvals inbox / Telegram) before it runs. */
  | "approval";

export type UiActionSpec = {
  /** Stable id, dotted: `<area>.<thing>.<verb>` (e.g. `plugins.enable`, `infinitrade.copier.setting`). */
  id: string;
  title: string;
  description?: string;
  /** Natural-language phrases ("turn on", "switch off", "kill switch"). */
  keywords?: string[];
  /** UI target the control lives on — opened after the action to show the result. */
  target?: string;
  /** Other places this action changes (coverage + ui_find hints). May use `{param}` patterns. */
  covers?: string[];
  /** Backing gateway RPC (the same one the UI's button calls). */
  rpc?: string;
  /** Or a registered agent tool (when the UI path and the agent path share a gated tool). */
  tool?: string;
  /** Or a browser-side UIControlBus action in the user's window (theme, local UI prefs). */
  ui?: { view: string; action: string };
  /**
   * Build a nested patch from `{path, value}` params into this backing param
   * (`"patch"` → `{patch: {management: {breakevenAfterTp: 1}}}`).
   */
  pathValueInto?: string;
  /** Constant params merged under the caller's params (e.g. `{action:"settings_set"}` for a tool). */
  fixed?: Record<string, unknown>;
  /** Rename caller params → backing params (`{source:"sourceId"}`). */
  map?: Record<string, string>;
  params?: UiParamSchema;
  /** Params resolved from user words to ids (see UiEntitySpec). */
  entities?: Record<string, UiEntitySpec>;
  /** Params that may hold several ids at once ("both groups") — the action runs once per id. */
  fanOut?: string;
  risk?: UiActionRisk;
  /** RPC scope the backing method needs (read / write / admin). */
  scope?: "read" | "write" | "admin";
  /** Read-only action (a "state" read). */
  read?: boolean;
  /** Owner-only actions are refused in shared rooms (group chats, channels). */
  ownerOnly?: boolean;
  /** Owning plugin (filled for plugin-declared actions). */
  pluginId?: string;
  availability?: { plugin?: string; cloud?: boolean; local?: boolean; note?: string };
  /** One line the agent can say when it's done ("Turned on {path} for {source}."). */
  doneText?: string;
  source?: "core" | "plugin-manifest";
};

/**
 * Plugin manifest block: `contributes.ui`. Targets use the UiTarget shape
 * (src/ui-targets/types.ts) minus `source`; actions use UiActionSpec minus
 * `pluginId` / `source` (filled by the host).
 */
export type PluginUiContribution = {
  targets?: Array<Record<string, unknown>>;
  actions?: Array<Record<string, unknown>>;
};

/** What a UI tab reports about its screen (ui.client.activity `context`). */
export type UiScreenContext = {
  route?: string;
  title?: string;
  /** Page heading (h1/h2 text). */
  heading?: string;
  /** Selected tab labels (role=tab aria-selected=true), outermost first. */
  tabs?: string[];
  /** Explicit page state from `[data-ib-context]` elements: key → value. */
  state?: Record<string, string>;
  /** Visible `data-ib-target` ids (max ~16). */
  targets?: string[];
  /** Open dialog / modal title. */
  dialog?: string;
  /** Last control the user clicked (`data-ib-target` id or its label). */
  lastClicked?: string;
  /** Text the user has selected (trimmed). */
  selection?: string;
  /** Viewport class. */
  viewport?: "phone" | "tablet" | "desktop";
  /** Surface: web / desktop (Electron) / mobile-web / cloud. */
  surface?: string;
};

export const UI_SYNC_EVENT = "ui.sync";

/** Payload of the `ui.sync` gateway event (agent changed something → open UIs refresh). */
export type UiSyncPayload = {
  actionId: string;
  rpc?: string;
  tool?: string;
  pluginId?: string;
  /** Target to refresh / show. */
  target?: string;
  /** Tab id of the target page (UIs on that tab reload their data). */
  tab?: string;
  at: number;
  by?: string;
};
