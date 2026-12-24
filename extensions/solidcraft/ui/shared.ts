/** Shared UI types + helpers for the SolidCraft plugin. */

export interface Client {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  subscribe?(handler: (evt: { event: string; payload?: unknown }) => void): () => void;
}

export interface MeasureSummary {
  bodies: Array<{ name: string; volume_mm3?: number; faces?: number; closed?: boolean; bbox?: { min: number[]; max: number[] } }>;
  body_count: number;
  total_volume_mm3: number;
}

export interface DesignVersion {
  n: number;
  at: string;
  note: string;
  files: Array<{ file: string; format: string; bytes: number }>;
  measure: MeasureSummary | null;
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
  rev: number;
  liveFile: string | null;
  liveUrl: string | null;
  steps: number;
  versions: DesignVersion[];
  measure: MeasureSummary | null;
  lastError: string | null;
  state: "idle" | "building" | "error";
}

export interface Status {
  installed: boolean;
  binary: string | null;
  version: string | null;
  source: string | null;
  outdated: boolean | null;
  error: string | null;
  installRoot: string;
  designsDir: string;
  installing: boolean;
  platform: string;
}

export interface FrameEvent {
  designId: string;
  name: string;
  rev: number;
  url: string;
  step: number;
  total: number;
  label: string;
  measure: MeasureSummary | null;
  done: boolean;
  error?: string;
}

export function withGatewayToken(url: string): string {
  if (typeof location === "undefined") return url;
  const token = new URLSearchParams(location.search).get("token");
  if (!token) return url;
  const out = new URL(url, location.origin);
  out.searchParams.set("token", token);
  return `${out.pathname}${out.search}`;
}

export function fileUrl(id: string, file: string, download = false): string {
  return withGatewayToken(`/plugins/solidcraft/file?id=${encodeURIComponent(id)}&file=${encodeURIComponent(file)}${download ? "&download=1" : ""}`);
}

export function fmtVolume(mm3: number | undefined): string {
  if (typeof mm3 !== "number" || !Number.isFinite(mm3)) return "-";
  if (mm3 >= 1e6) return `${(mm3 / 1e6).toFixed(2)} L`;
  if (mm3 >= 1e3) return `${(mm3 / 1e3).toFixed(2)} cm³`;
  return `${mm3.toFixed(1)} mm³`;
}

export function fmtBox(m: MeasureSummary | null): string {
  if (!m?.bodies.length) return "-";
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const b of m.bodies) {
    if (!b.bbox) continue;
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], b.bbox.min[i]);
      max[i] = Math.max(max[i], b.bbox.max[i]);
    }
  }
  if (!Number.isFinite(min[0])) return "-";
  return max.map((v, i) => (v - min[i]).toFixed(1)).join(" × ") + " mm";
}

export function ago(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
}

export function fmtBytes(n: number): string {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`;
}
