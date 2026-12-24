export const BUNDLE_FORMAT = "ibbundle";
/** v1 = the legacy `infinibot backup` .zip (migrated on import). v2 = .ibbundle. */
export const BUNDLE_FORMAT_VERSION = 2;
export const BUNDLE_EXT = ".ibbundle";
export const HEADER_ENTRY = "ibbundle.json";
export const MANIFEST_ENTRY = "manifest.json";
export const SECRETS_ENTRY = "secrets.enc";

export type RootKind = "state" | "workspace";

export type BundleRoot = {
  key: string; // "state" | "ws-main" | "ws-<agentId>"
  kind: RootKind;
  sourcePath: string;
  agentIds?: string[];
};

export type ManifestFile = {
  /** Bundle path: data/<rootKey>/<rel> */
  p: string;
  /** Component id */
  c: string;
  /** Size in bytes (as stored) */
  s: number;
  /** sha256 hex (as stored) */
  h: string;
  /** "sqlite" snapshot / "config" redacted / plain "file" */
  k?: "sqlite" | "config" | "file";
};

export type PluginRecord = {
  id: string;
  enabled: boolean;
  version: string | null;
  origin: "bundled" | "marketplace" | "local" | "unknown";
  paid: boolean;
  registryUrl?: string | null;
  /** True when the source holds a licence/entitlement token (never the token itself). */
  entitled?: boolean;
  dataFiles: number;
  dataBytes: number;
};

export type ComponentSummary = {
  id: string;
  label: string;
  class: string;
  included: boolean;
  files: number;
  bytes: number;
  note?: string;
};

export type InfinitradeSummary = {
  present: boolean;
  sources: number;
  routes: number;
  armedOnSource: number;
  strategies: number;
  journalEntries: number;
  indicators: number;
  files: number;
};

export type BundleManifest = {
  format: typeof BUNDLE_FORMAT;
  formatVersion: number;
  bundleId: string;
  createdAt: string;
  source: {
    infinibotVersion: string | null;
    platform: string;
    instanceKind: "local" | "desktop" | "cloud";
    tenantId?: string | null;
    stateDir: string;
    homeDir: string;
  };
  schemaVersions: {
    config: string | null;
    inventory: number;
  };
  selection: string[];
  roots: BundleRoot[];
  components: ComponentSummary[];
  files: ManifestFile[];
  secrets: {
    encrypted: boolean;
    kdf?: "scrypt";
    cipher?: "aes-256-gcm";
    files: number;
    bytes: number;
    configSecrets: number;
    /** sha256 of the encrypted entry (integrity without the passphrase). */
    blobSha256?: string;
    skippedReason?: string;
  };
  plugins: PluginRecord[];
  channels: { id: string; enabled: boolean; hasToken: boolean }[];
  memory: { file: string; provider: string | null; model: string | null; dims: number | null }[];
  infinitrade: InfinitradeSummary;
  skipped: { machine: Record<string, { files: number; bytes: number }> };
  uncovered: string[];
  totals: { files: number; bytes: number };
  warnings: string[];
};

/** Inside the encrypted payload. */
export type SecretsManifest = {
  files: ManifestFile[];
  configSecrets: { path: (string | number)[]; value: unknown }[];
  mcpSecrets: { path: (string | number)[]; value: unknown }[];
};

export type ProgressEvent = {
  phase: string;
  done: number;
  total: number;
  bytes?: number;
  totalBytes?: number;
  file?: string;
};
