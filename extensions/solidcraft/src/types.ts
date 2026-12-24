/** SolidCraft plugin — shared types and config. */

export interface SolidcraftConfig {
  /** Absolute path to solidcraft-cli. Empty = auto-detect. */
  binaryPath: string;
  /** Folder the MCP server may read and write (--allow-path). Empty = <stateDir>/plugin-data/solidcraft/designs. */
  designsDir: string;
  /** Release tag to install ("latest" = the newest non-prerelease). */
  releaseTag: string;
  /** Live preview: export a mesh after every step of a build. */
  liveFrames: boolean;
  /** Mesh quality of live frames. */
  liveQuality: "standard" | "fine";
  /** Kill an idle MCP session after this many seconds. */
  idleSeconds: number;
}

export const DEFAULT_CONFIG: SolidcraftConfig = {
  binaryPath: "",
  designsDir: "",
  releaseTag: "latest",
  liveFrames: true,
  liveQuality: "standard",
  idleSeconds: 600,
};

export function readSolidcraftConfig(raw: unknown): SolidcraftConfig {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const str = (k: keyof SolidcraftConfig) => (typeof r[k] === "string" ? String(r[k]).trim() : (DEFAULT_CONFIG[k] as string));
  const idle = Number(r.idleSeconds);
  return {
    binaryPath: str("binaryPath"),
    designsDir: str("designsDir"),
    releaseTag: str("releaseTag") || "latest",
    liveFrames: typeof r.liveFrames === "boolean" ? r.liveFrames : true,
    liveQuality: r.liveQuality === "fine" ? "fine" : "standard",
    idleSeconds: Number.isFinite(idle) && idle >= 30 ? Math.min(idle, 86_400) : DEFAULT_CONFIG.idleSeconds,
  };
}

export interface BodySummary {
  name: string;
  volume_mm3?: number;
  faces?: number;
  closed?: boolean;
  bbox?: { min: number[]; max: number[] };
}

export interface MeasureSummary {
  bodies: BodySummary[];
  body_count: number;
  total_volume_mm3: number;
}

export interface DesignFile {
  /** File name inside the design folder (e.g. "v2/model.step"). */
  file: string;
  format: string;
  bytes: number;
  sha256?: string;
}

export interface DesignVersion {
  n: number;
  at: string;
  note: string;
  files: DesignFile[];
  measure: MeasureSummary | null;
  /** Kanban attachment ids created for this version. */
  attachmentIds?: string[];
}

export interface Design {
  id: string;
  name: string;
  description: string;
  projectId: string | null;
  projectName: string | null;
  createdAt: string;
  updatedAt: string;
  /** Live frame revision (bumps on every streamed mesh). */
  rev: number;
  /** Current live mesh, relative to the design folder (e.g. "live/r12.glb"). */
  liveFile: string | null;
  steps: number;
  versions: DesignVersion[];
  measure: MeasureSummary | null;
  lastError: string | null;
  /** "idle" | "building" | "error" */
  state: "idle" | "building" | "error";
}

export interface FrameEvent {
  designId: string;
  name: string;
  rev: number;
  url: string;
  /** 1-based step within the current build, and the build's size. */
  step: number;
  total: number;
  label: string;
  measure: MeasureSummary | null;
  done: boolean;
  error?: string;
}

export interface BuildCommand {
  command: string;
  params?: Record<string, unknown>;
}
