/**
 * One-click setting presets for local models, plus the owner's own presets
 * (saved, renamed, exported and imported as JSON).
 */
import { resolveSharedDir } from "../config/paths.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LocalModelSettings } from "../local-runtimes/model-params.js";

export type Preset = {
  id: string;
  label: string;
  /** Plain-words expected effect, shown on the chip. */
  impact: string;
  speed: "fastest" | "fast" | "balanced" | "slower";
  builtin: boolean;
  settings: LocalModelSettings;
};

export const BUILTIN_PRESETS: Preset[] = [
  {
    id: "fast",
    label: "Fast",
    impact: "Quickest replies, no thinking, small memory",
    speed: "fastest",
    builtin: true,
    settings: {
      load: { contextLength: 16384, kvCacheType: "q8_0", draftTokens: 2 },
      inference: { thinkingLevel: "off", temperature: 0.7, topP: 0.8, topK: 20, minP: 0 },
    },
  },
  {
    id: "balanced",
    label: "Balanced",
    impact: "Light thinking, 32K memory",
    speed: "fast",
    builtin: true,
    settings: {
      load: { contextLength: 32768, kvCacheType: "q8_0", draftTokens: 2 },
      inference: { thinkingLevel: "low", temperature: 0.7, topP: 0.8, topK: 20, minP: 0 },
    },
  },
  {
    id: "max-quality",
    label: "Max Quality",
    impact: "Deep thinking, full-precision memory, slower",
    speed: "slower",
    builtin: true,
    settings: {
      load: { contextLength: 65536, kvCacheType: "f16", draftTokens: 2 },
      inference: { thinkingLevel: "high", temperature: 0.6, topP: 0.95, topK: 20, minP: 0 },
    },
  },
  {
    id: "long-context",
    label: "Long Context",
    impact: "128K memory, compressed to fit",
    speed: "balanced",
    builtin: true,
    settings: {
      load: { contextLength: 131072, kvCacheType: "q4_0", draftTokens: 2 },
      inference: { thinkingLevel: "low", temperature: 0.7, topP: 0.8, topK: 20 },
    },
  },
  {
    id: "coding",
    label: "Coding",
    impact: "Precise sampling, medium thinking, 64K",
    speed: "balanced",
    builtin: true,
    settings: {
      load: { contextLength: 65536, kvCacheType: "q8_0", draftTokens: 3 },
      inference: {
        thinkingLevel: "medium",
        temperature: 0.6,
        topP: 0.95,
        topK: 20,
        minP: 0,
        presencePenalty: 0,
      },
    },
  },
  {
    id: "creative",
    label: "Creative",
    impact: "Looser, more varied writing",
    speed: "fast",
    builtin: true,
    settings: {
      load: { contextLength: 32768, kvCacheType: "q8_0" },
      inference: {
        thinkingLevel: "off",
        temperature: 1.0,
        topP: 0.95,
        topK: 40,
        minP: 0,
        presencePenalty: 1.5,
      },
    },
  },
  {
    id: "voice",
    label: "Voice",
    impact: "Lowest latency, short answers",
    speed: "fastest",
    builtin: true,
    settings: {
      load: { contextLength: 8192, kvCacheType: "q8_0", draftTokens: 3 },
      inference: { thinkingLevel: "off", temperature: 0.7, topP: 0.8, topK: 20, maxTokens: 400 },
    },
  },
];

function storePath(): string {
  return path.join(resolveSharedDir(), "local-models", "presets.json");
}

function readUser(): Preset[] {
  try {
    const list = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Preset[];
    return Array.isArray(list)
      ? list.filter((p) => p && typeof p.id === "string" && typeof p.label === "string")
      : [];
  } catch {
    return [];
  }
}

function writeUser(list: Preset[]): void {
  fs.mkdirSync(path.dirname(storePath()), { recursive: true });
  fs.writeFileSync(storePath(), JSON.stringify(list, null, 2));
}

export function listPresets(): Preset[] {
  return [...BUILTIN_PRESETS, ...readUser()];
}

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "preset"
  );
}

/** `sanitize` drops what the engine can't honour; presets keep the clean shape. */
export function savePreset(
  label: string,
  settings: LocalModelSettings,
  impact = "Your preset",
): Preset {
  const clean = label.trim().slice(0, 40);
  if (!clean) throw new Error("preset name is required");
  const list = readUser();
  let id = `user-${slug(clean)}`;
  for (let i = 2; list.some((p) => p.id === id) || BUILTIN_PRESETS.some((p) => p.id === id); i++)
    id = `user-${slug(clean)}-${i}`;
  const p: Preset = {
    id,
    label: clean,
    impact: impact.slice(0, 80),
    speed: "balanced",
    builtin: false,
    settings,
  };
  writeUser([...list, p]);
  return p;
}

export function renamePreset(id: string, label: string): Preset {
  const list = readUser();
  const p = list.find((x) => x.id === id);
  if (!p)
    throw new Error(
      BUILTIN_PRESETS.some((b) => b.id === id)
        ? "built-in presets can't be renamed"
        : "preset not found",
    );
  p.label = label.trim().slice(0, 40) || p.label;
  writeUser(list);
  return p;
}

export function deletePreset(id: string): void {
  writeUser(readUser().filter((p) => p.id !== id));
}

export function exportPresets(): string {
  return JSON.stringify(
    { kind: "infinibot.local-model-presets", version: 1, presets: readUser() },
    null,
    2,
  );
}

export function importPresets(
  json: string,
  sanitize: (s: unknown) => LocalModelSettings,
): Preset[] {
  const doc = JSON.parse(json) as {
    presets?: Array<{ label?: string; impact?: string; settings?: unknown }>;
  };
  const incoming = Array.isArray(doc?.presets) ? doc.presets : [];
  const out: Preset[] = [];
  for (const p of incoming.slice(0, 50)) {
    if (typeof p?.label !== "string") continue;
    out.push(
      savePreset(
        p.label,
        sanitize(p.settings),
        typeof p.impact === "string" ? p.impact : undefined,
      ),
    );
  }
  return out;
}
