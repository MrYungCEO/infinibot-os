/**
 * Guided walkthroughs — shared schema.
 *
 * A **guide** is a step-by-step tour an agent drives in the user's own UI:
 * every step navigates to a UI target (src/ui-targets), spotlights it with a
 * callout (what it is, what to enter, why), waits until the step is done
 * (client check: clicked / field filled / element visible / route; server
 * check: plugin enabled, key stored, channel connected, any RPC), then moves
 * on. Each step carries the roadblocks that commonly stop it and their fixes.
 *
 * Imported by the gateway, the agent tools AND the control-UI bundle (the
 * client checks): keep this file dependency-free and side-effect-free.
 */

/** Checks the BROWSER evaluates (it can see the DOM). */
export type ClientCheck =
  /** The user clicked the highlighted element (or something inside it). */
  | { kind: "click" }
  /** An input/textarea/select under `selector` (default: the step's element) has a value. */
  | { kind: "filled"; selector?: string; minLength?: number }
  /** An element matching `selector` is visible (a dialog opened, a "Connected" chip shows). */
  | { kind: "visible"; selector: string }
  /** No element matching `selector` is visible any more (the dialog closed after Save). */
  | { kind: "gone"; selector: string }
  /** The tab is on this route (path + required query params). */
  | { kind: "route"; route: string }
  /** Text appears inside the step's element (or `selector`), e.g. "connected". */
  | { kind: "text"; match: string; selector?: string };

/** Live facts the GATEWAY evaluates. */
export type StateProbe =
  /** Plugin installed AND enabled AND loaded. */
  | { kind: "plugin-enabled"; plugin: string }
  /** A model provider key / auth profile works (setup check `models` ready). */
  | { kind: "model-ready" }
  /** A setup-status check is ready (`models`, `channels`, `voice`, plugin checks…). */
  | { kind: "setup-ready"; check: string }
  /** A messaging channel is configured. */
  | { kind: "channel-configured"; channel: string }
  /** A config path is set / truthy (dotted path in infinibot.json, never a secret value). */
  | { kind: "config"; path: string; equals?: string | number | boolean }
  /** Any gateway RPC; `path` into the result must be truthy (or equal `equals`). */
  | {
      kind: "rpc";
      method: string;
      params?: Record<string, unknown>;
      path: string;
      equals?: string | number | boolean;
    };

export type StepCheck =
  | (ClientCheck & { side?: "client" })
  | { kind: "state"; probe: StateProbe; side?: "server" }
  /** The user says it's done (Next / Done button). */
  | { kind: "manual" };

/** Why a step can't go on, and how to fix it. */
export type RoadblockCode =
  | "missing-key"
  | "invalid-key"
  | "oauth-error"
  | "broker-login"
  | "permission"
  | "plan-gate"
  | "plugin-disabled"
  | "plugin-missing"
  | "not-connected"
  | "network"
  | "rate-limit"
  | "cloud-only"
  | "local-only"
  | "element-missing"
  | "page-access"
  | "unknown";

/** Something the agent (or the user, via a callout button) can do to clear a roadblock. */
export type RoadblockActionKind =
  /** Secure key/secret modal (request_secret). Never ask for keys in chat. */
  | "request_secret"
  /** Turn a plugin on (spotlight its On/off switch). */
  | "enable_plugin"
  /** Spotlight a UI target that fixes it. */
  | "open_target"
  /** Open plans / billing. */
  | "open_plans"
  /** Re-run the step's check / retry the connection. */
  | "retry"
  /** Ask the person a question (ask_user). */
  | "ask_user"
  /** Open an external page (provider console, my.telegram.org). */
  | "open_url";

export type RoadblockAction = {
  id: string;
  kind: RoadblockActionKind;
  label: string;
  /** UI target for open_target / enable_plugin. */
  target?: string;
  /** request_secret: provider id or secret name. */
  provider?: string;
  secretName?: string;
  envVar?: string;
  url?: string;
  /** The exact agent tool call that performs it. */
  tool?: { name: string; args: Record<string, unknown> };
};

export type Roadblock = {
  code: RoadblockCode;
  /** Regexes (case-insensitive) tested against an error message / status text. */
  match?: string[];
  /** One-line headline ("Your broker login was rejected"). */
  title: string;
  /** The exact fix, in plain words, imperative. */
  fix: string;
  actions?: RoadblockAction[];
};

export type GuideStep = {
  /** Stable within the guide (`connect`, `paste-key`). */
  id: string;
  title: string;
  /** UI target id (src/ui-targets) to spotlight. One of target / route required. */
  target?: string;
  /** Route-only step (no element), e.g. a page intro. */
  route?: string;
  /** Extra CSS selector tried first (pierces shadow DOM). */
  selector?: string;
  /** What this is (callout body, markdown-lite). */
  text: string;
  /** What to enter / choose. */
  enter?: string;
  /** Why it matters. */
  why?: string;
  /** How the step completes. Default: click on controls, manual otherwise. */
  check?: StepCheck;
  /** Optional steps can be skipped without a warning. */
  optional?: boolean;
  /** Never type into/submit this field for the user (secrets, money, logins). */
  sensitive?: boolean;
  /** Roadblocks specific to this step (merged with the guide's). */
  roadblocks?: Roadblock[];
  style?: "pulse" | "spotlight" | "outline" | "arrow";
};

export type GuidePrerequisite = {
  id: string;
  title: string;
  probe: StateProbe;
  /** What to do when it isn't met (becomes a roadblock). */
  roadblock: Roadblock;
};

export type GuideSource = "curated" | "generated" | "learn";

export type GuideDef = {
  /** `ai-brain`, `plugin:flypic/setup`, `channel:telegram`. */
  id: string;
  title: string;
  summary: string;
  /** Owning plugin (availability + coverage). */
  pluginId?: string;
  /** Other plugin/extension ids this guide covers (channel/provider plugins). */
  covers?: string[];
  /** Words people use ("trade copier", "connect broker", "copy telegram signals"). */
  keywords?: string[];
  prerequisites?: GuidePrerequisite[];
  steps: GuideStep[];
  /** Done when this holds (checked at the end and by guide_status). */
  completion?: StateProbe;
  roadblocks?: Roadblock[];
  /**
   * UI target ids that must exist for this guide to be offered (the feature
   * ships with the installed plugin version), e.g. `page:infinitrade/copier`.
   */
  requires?: string[];
  /** Not on hosted cloud / not on self-hosted. */
  availability?: { cloud?: boolean; local?: boolean; note?: string };
  source: GuideSource;
  /** Lower = earlier in lists. */
  order?: number;
};

export type GuideSessionStatus = "running" | "blocked" | "done" | "exited";

export type GuideEventKind =
  | "start"
  | "next"
  | "back"
  | "skip"
  | "exit"
  | "complete"
  | "goto"
  | "retry"
  | "roadblock"
  | "action"
  | "resume";

export type GuideHistoryEntry = {
  at: number;
  event: GuideEventKind;
  step: number;
  by: "agent" | "user" | "system";
  note?: string;
};

export type GuideSession = {
  id: string;
  guideId: string;
  /** Agent session that drives it (tool calls). */
  sessionKey?: string;
  agentName?: string;
  /** Cloud tenant namespace (never cross tenants). */
  ns?: string;
  /** Browser tab it's shown in (connId) — re-picked when it's gone. */
  connId?: string;
  index: number;
  status: GuideSessionStatus;
  /** Steps completed / skipped (by step id). */
  completed: string[];
  skipped: string[];
  roadblock?: Roadblock & { step: number; detail?: string };
  history: GuideHistoryEntry[];
  startedAt: number;
  updatedAt: number;
  /** Monotonic revision (long-poll change detection). */
  rev: number;
};

/** What the browser renders for one step (sent with the reveal plan). */
export type GuideStepView = {
  sessionId: string;
  guideId: string;
  guideTitle: string;
  index: number;
  total: number;
  stepId: string;
  title: string;
  text: string;
  enter?: string;
  why?: string;
  check: StepCheck;
  optional: boolean;
  sensitive: boolean;
  style: "pulse" | "spotlight" | "outline" | "arrow";
  status: GuideSessionStatus;
  /** The callout steps aside (a secure form / modal is open for this step). */
  parked?: string;
  roadblock?: { code: RoadblockCode; title: string; fix: string; actions: RoadblockAction[] };
  /** Target / route / selector the gateway resolves into a RevealPlan. */
  target?: string;
  route?: string;
  selector?: string;
};

/** Default check for a step when none is given. */
export function defaultCheck(step: Pick<GuideStep, "check" | "target" | "route">): StepCheck {
  const c = step.check ?? { kind: "manual" };
  // A route check on a step that opens that page itself would pass the moment
  // the guide navigates — the user still needs a beat to read it: Next.
  if (c.kind === "route" && (step.route || /^(page|section|plugin):/.test(step.target ?? "")))
    return { kind: "manual" };
  return c;
}

/** Client-evaluable? (the browser reports completion). */
export function isClientCheck(c: StepCheck): c is ClientCheck {
  return c.kind !== "state" && c.kind !== "manual";
}
