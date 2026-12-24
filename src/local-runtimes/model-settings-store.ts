import fs from "node:fs";
import path from "node:path";
import { resolveStateDir } from "../config/paths.js";
import {
  sanitizeSettings,
  toOllamaLoadOptions,
  type LocalEngine,
  type LocalModelSettings,
  type OllamaLoadOptions,
} from "./model-params.js";
import { mergeOverProfile, shippedProfile } from "./model-profiles.js";

/**
 * Per engine+model settings and last measured speed. Kept in the state dir, not
 * infinibot.json: editing a slider must never go through a config write.
 */

export type ModelSpeed = {
  at: number;
  runtimeId: string;
  model: string;
  engine: LocalEngine;
  /** engine = reported by the engine; measured = timed by InfiniBot from the stream. */
  source: "engine" | "measured";
  tokensPerSec?: number;
  promptTokensPerSec?: number;
  outputTokens?: number;
  promptTokens?: number;
  ttftMs?: number;
  loadMs?: number;
};

type Files = {
  settings: Record<string, LocalModelSettings>;
  speeds: Record<string, ModelSpeed>;
};

const cache: { dir?: string; mtimes: Record<string, number>; data: Files } = {
  mtimes: {},
  data: { settings: {}, speeds: {} },
};

function baseDir(): string {
  return path.join(resolveStateDir(), "local-runtimes");
}

function fileOf(name: keyof Files): string {
  return path.join(baseDir(), name === "settings" ? "model-settings.json" : "model-speeds.json");
}

function read<K extends keyof Files>(name: K): Files[K] {
  const dir = baseDir();
  if (cache.dir !== dir) {
    cache.dir = dir;
    cache.mtimes = {};
    cache.data = { settings: {}, speeds: {} };
  }
  const file = fileOf(name);
  let mtime = 0;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    cache.data[name] = {} as Files[K];
    cache.mtimes[name] = 0;
    return cache.data[name];
  }
  if (cache.mtimes[name] !== mtime) {
    try {
      cache.data[name] = JSON.parse(fs.readFileSync(file, "utf8")) as Files[K];
    } catch {
      cache.data[name] = {} as Files[K]; // a torn file must not stop a chat
    }
    cache.mtimes[name] = mtime;
  }
  return cache.data[name];
}

function write<K extends keyof Files>(name: K, value: Files[K]): void {
  const file = fileOf(name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
  cache.data[name] = value;
  cache.mtimes[name] = fs.statSync(file).mtimeMs;
}

/** "name" and "name:latest" are one Ollama model. */
export function modelKey(runtimeId: string, model: string): string {
  return `${runtimeId}::${model.replace(/:latest$/, "")}`;
}

/** What the owner saved, without shipped values. The settings panel edits this. */
export function getSavedModelSettings(runtimeId: string, model: string): LocalModelSettings {
  return read("settings")[modelKey(runtimeId, model)] ?? {};
}

function engineOfRuntimeId(runtimeId: string): LocalEngine {
  if (runtimeId === "ollama") return "ollama";
  if (runtimeId.startsWith("llamacpp")) return "llamacpp";
  if (runtimeId.startsWith("basalt")) return "basalt";
  if (runtimeId.startsWith("strata")) return "strata";
  return runtimeId.startsWith("vllm") ? "vllm" : "openai";
}

/** What a run uses: saved values over the shipped profile for this engine + model. */
export function getModelSettings(
  runtimeId: string,
  model: string,
  engine: LocalEngine = engineOfRuntimeId(runtimeId),
): LocalModelSettings {
  return mergeOverProfile(shippedProfile(engine, model), getSavedModelSettings(runtimeId, model));
}

export function setModelSettings(
  runtimeId: string,
  model: string,
  engine: LocalEngine,
  raw: unknown,
): LocalModelSettings {
  const clean = sanitizeSettings(raw, engine);
  const all = { ...read("settings") };
  if (Object.keys(clean).length) all[modelKey(runtimeId, model)] = clean;
  else delete all[modelKey(runtimeId, model)];
  write("settings", all);
  return clean;
}

export function resetModelSettings(runtimeId: string, model: string): void {
  const all = { ...read("settings") };
  delete all[modelKey(runtimeId, model)];
  write("settings", all);
}

/**
 * The one load profile for a model. Ollama reloads when any of these differ,
 * so chat, secure chat, agents, OCR, preload, restore and the /ollama Load
 * button all send exactly this: saved values over the shipped profile.
 */
export function ollamaLoadProfile(runtimeId: string, model: string): OllamaLoadOptions {
  return toOllamaLoadOptions(getModelSettings(runtimeId, model));
}

export function recordModelSpeed(speed: ModelSpeed): void {
  const all = { ...read("speeds") };
  all[modelKey(speed.runtimeId, speed.model)] = speed;
  write("speeds", all);
}

export function listModelSpeeds(): Record<string, ModelSpeed> {
  return read("speeds");
}
