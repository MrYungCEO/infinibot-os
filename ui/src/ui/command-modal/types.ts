/**
 * Universal command modal — shared types.
 *
 * One modal (<ib-command-modal>) serves every chat composer. Data comes from
 * providers (one per InfiniBot data source, each backed by an existing gateway
 * RPC) grouped into categories. Picking an item inserts a structured token
 * (`[skill:coder]`, `[project:abc]`, `[file:/path]` …) that the gateway's
 * chat.send resolves into real context for the agent; commands insert their
 * slash text and run exactly as before.
 */
import type { icons } from "../icons";

export type IconName = keyof typeof icons;

/** Token kinds understood by the gateway resolver (src/gateway/command-refs.ts). */
export type RefKind =
  | "skill"
  | "project"
  | "task"
  | "file"
  | "report"
  | "doc"
  | "note"
  | "kg"
  | "research"
  | "memory"
  | "mcp"
  | "canvas"
  | "video"
  | "template"
  | "prompt"
  | "agent"
  | "session"
  | "workflow"
  | "plugin";

export type ItemKind = RefKind | "command" | "category";

export type TriggerChar = "/" | "@";

export interface CommandItem {
  /** Unique across all providers: `${providerId}:${rawId}`. */
  key: string;
  kind: ItemKind;
  providerId: string;
  title: string;
  /** Muted meta line under the title. */
  subtitle?: string;
  /** Longer description shown in the preview pane. */
  description?: string;
  /** Extra search terms. */
  keywords?: string[];
  icon?: IconName;
  /** Image/video poster URL (preview pane + row thumb). */
  thumbnail?: string;
  /** Epoch ms — drives "recent" ordering and the meta line. */
  updatedAt?: number;
  /** Short badge (e.g. "9:16", "ready", "MCP"). */
  badge?: string;
  /** Ref kind + value for data items → `[kind:value]`. */
  ref?: { kind: RefKind; value: string };
  /** Commands: literal text inserted instead of a token (e.g. "/model "). */
  insert?: string;
  /** Category rows: the category they open. */
  categoryId?: string;
  /** Opaque provider data (used by the lazy preview). */
  data?: unknown;
}

export interface PreviewData {
  title?: string;
  eyebrow?: string;
  body?: string;
  /** Render body in mono (code/files). */
  mono?: boolean;
  image?: string;
  meta?: Array<[string, string]>;
}

export interface ProviderContext {
  request: <T = unknown>(method: string, params?: unknown) => Promise<T>;
  /** Same-origin fetch for HTTP-only sources (video editor projects). */
  fetchJson?: <T = unknown>(path: string) => Promise<T>;
}

export interface CommandProvider {
  id: string;
  label: string;
  icon: IconName;
  /** Category this provider belongs to. */
  categoryId: string;
  /** Full list (cached). Omit when the source is query-only. */
  load?: (ctx: ProviderContext) => Promise<CommandItem[]>;
  /** Server-side search for sources too big to list (files, KG, memory). */
  search?: (ctx: ProviderContext, query: string) => Promise<CommandItem[]>;
  preview?: (ctx: ProviderContext, item: CommandItem) => Promise<PreviewData | null>;
  /** Cache TTL for load(); default 60 s. */
  ttlMs?: number;
  /** Only shown on these composer surfaces (`data-ib-composer` values). Omit = everywhere. */
  surfaces?: string[];
}

export interface CommandCategory {
  id: string;
  label: string;
  description: string;
  icon: IconName;
  /** "@" mentions hide categories that are not data (Commands). */
  triggers: TriggerChar[];
}

export type ProviderStatus = "idle" | "loading" | "ready" | "error";

export interface ProviderState {
  status: ProviderStatus;
  items: CommandItem[];
  error?: string;
  loadedAt?: number;
}
