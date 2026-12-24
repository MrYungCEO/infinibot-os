/**
 * Expert knowledge chunks — the retrieval layer on top of the UI map
 * (../types.ts KnowledgeEntry).
 *
 * The UI map answers "where is it". Chunks also answer what a setting means
 * and what it defaults to, which RPC or tool does it, why something fails,
 * what changed in a version and which update the user needs. Every chunk has
 * a stable id, is small (≈40–220 words) and cites the exact ids an agent can
 * act on (nav target / setting path / RPC / tool).
 *
 * Built at build time by scripts/gen-infinibot-knowledge.ts from the source
 * of truth (config schema + reload rules, gateway method list + handler
 * docs, plugin manifests, tool definitions, changelogs, curated facts in
 * ./facts) into generated/expert-knowledge.generated.ts. Composed at runtime
 * with the UI map and the live plugin registry (./runtime.ts).
 */

export type ExpertChunkKind =
  // From the UI map (pages, sub-tabs, sections, plugin cards, controls, flows…)
  | "page"
  | "plugin"
  | "control"
  | "flow"
  | "check"
  | "doc"
  // Generated from code
  | "setting"
  | "rpc"
  | "tool"
  | "release"
  // Curated facts (./facts/*.md)
  | "troubleshoot"
  | "limitation"
  | "howto"
  | "concept"
  | "deployment"
  | "plan";

/** What the user needs for a behaviour to reach their install. */
export type UpdateKind = "desktop" | "plugin" | "cloud" | "config" | "none";
export type Surface = "desktop" | "cloud" | "selfhost";

export type ExpertChunk = {
  /** Stable id (`setting:agents.defaults.model`, `rpc:transfer`, `fact:core.transfer.firewall`). */
  id: string;
  kind: ExpertChunkKind;
  title: string;
  /** The content an agent reads. Plain text / light markdown, ≤ ~220 words. */
  text: string;
  /** `core` or the owning plugin id (per-plugin expert packs). */
  pack: string;
  keywords: string[];
  /** UI target ids (navigate/highlight; aligned with src/ui-targets). */
  nav?: string[];
  /** Config setting paths. */
  settings?: string[];
  /** Gateway RPC methods. */
  rpc?: string[];
  /** Agent tool names. */
  tools?: string[];
  update?: UpdateKind;
  appliesTo?: Surface[];
  since?: string;
  /** Release chunks: the version. */
  version?: string;
  /** Settings: the riskiest field in the chunk. */
  risk?: "secret" | "high" | "restart" | "normal";
  /** Where it was derived from (repo-relative file or registry). */
  source: string;
};

export type ExpertPackMeta = {
  id: string;
  name: string;
  summary: string;
  version?: string;
  pages: Array<{ title: string; route?: string; nav: string }>;
  tools: string[];
  skills: string[];
  /** Number of chunks in the pack. */
  chunks: number;
};

export type ExpertCoverage = {
  settings: { total: number; described: number; missing: string[] };
  rpcGroups: { total: number; described: number; missing: string[] };
  tools: { total: number; described: number; missing: string[] };
  /** Curated facts left out because this build lacks what they reference. */
  droppedFacts?: Array<{ id: string; missing: string[] }>;
};

export type ExpertSnapshot = {
  version: 1;
  inputsHash: string;
  chunks: ExpertChunk[];
  packs: Record<string, ExpertPackMeta>;
  counts: Record<string, number>;
  coverage: ExpertCoverage;
};
