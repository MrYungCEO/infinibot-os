/**
 * Sidebar modules ("Add to sidebar" under Apps) — a per-user, server-side
 * preference stored next to ui-mode.json, so the user's pinned modules follow
 * them across browsers, the desktop app and the phone.
 *
 *   ui.modules.get                 → { pinned, goal, source, updatedAt }
 *   ui.modules.set { pinned }      → same (the user's own choice)
 *   ui.modules.pin { id, pinned }  → same (toggle one module, or one page
 *                                    as "page:<tab>" — "Pin to Simple view")
 *
 * First read with nothing stored: the onboarding goal picks the starting
 * modules (money → Business + Content Studio, automate → Automations + Inbox
 * & Channels, basics → none) — src/shared/nav-model.ts. Not persisted until
 * the user changes something, so a later onboarding answer still applies.
 *
 * Deliberately NOT in infinibot.json: a config write restarts the gateway.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  defaultModulesForGoal,
  goalForUseCases,
  isPinId,
  sanitizePinIds,
  type PinId,
  type NavGoal,
} from "../../shared/nav-model.js";
import { readProfile } from "./onboarding-profile.js";
import { userScope } from "./nav-sidebar.js";
import type { GatewayClient, GatewayRequestHandlers, RespondFn } from "./types.js";
import { resolveStateDir } from "../../config/paths.js";

export interface UiModulesRecord {
  pinned: PinId[];
  goal: NavGoal;
  /** "user": the user picked; "goal": derived from the onboarding goal. */
  source: "user" | "goal";
  updatedAt: number;
}

function stateDir(): string {
  return resolveStateDir();
}

export function uiModulesPath(client: GatewayClient | null): string {
  const scope = userScope(client);
  return scope
    ? resolve(stateDir(), "ui", "users", scope, "ui-modules.json")
    : resolve(stateDir(), "ui", "ui-modules.json");
}

/** Onboarding goal for this install (the profile is per gateway). */
export function currentGoal(
  readUseCases: () => readonly string[] | null = defaultUseCases,
): NavGoal {
  try {
    return goalForUseCases(readUseCases());
  } catch {
    return "basics";
  }
}

function defaultUseCases(): readonly string[] | null {
  return readProfile()?.useCases ?? null;
}

async function readStored(path: string): Promise<{ pinned: PinId[]; updatedAt: number } | null> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf-8")) as {
      pinned?: unknown;
      updatedAt?: unknown;
    };
    if (!Array.isArray(parsed?.pinned)) return null;
    return {
      pinned: sanitizePinIds(parsed.pinned),
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

let writeChain: Promise<void> = Promise.resolve();

async function writeStored(path: string, pinned: PinId[], updatedAt: number): Promise<void> {
  const run = writeChain.then(async () => {
    await mkdir(resolve(path, ".."), { recursive: true });
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, JSON.stringify({ pinned, updatedAt }, null, 2), "utf-8");
    await rename(tmp, path);
  });
  writeChain = run.catch(() => undefined);
  await run;
}

export async function resolveUiModules(client: GatewayClient | null): Promise<UiModulesRecord> {
  const goal = currentGoal();
  const stored = await readStored(uiModulesPath(client));
  if (stored) return { pinned: stored.pinned, goal, source: "user", updatedAt: stored.updatedAt };
  return { pinned: defaultModulesForGoal(goal), goal, source: "goal", updatedAt: 0 };
}

async function save(client: GatewayClient | null, pinned: PinId[]): Promise<UiModulesRecord> {
  const updatedAt = Date.now();
  await writeStored(uiModulesPath(client), pinned, updatedAt);
  return { pinned, goal: currentGoal(), source: "user", updatedAt };
}

function fail(respond: RespondFn, message: string): void {
  respond(false, undefined, { code: "-1", message });
}

export const uiModulesHandlers: GatewayRequestHandlers = {
  "ui.modules.get": async ({ respond, client }) => {
    try {
      respond(true, await resolveUiModules(client));
    } catch (e) {
      fail(respond, String(e));
    }
  },

  "ui.modules.set": async ({ params, respond, client }) => {
    const raw = (params as { pinned?: unknown } | undefined)?.pinned;
    if (!Array.isArray(raw)) return fail(respond, "pinned must be an array of module ids");
    try {
      respond(true, await save(client, sanitizePinIds(raw)));
    } catch (e) {
      fail(respond, String(e));
    }
  },

  "ui.modules.pin": async ({ params, respond, client }) => {
    const p = (params ?? {}) as { id?: unknown; pinned?: unknown };
    if (!isPinId(p.id)) return fail(respond, "unknown module or page id");
    try {
      const cur = await resolveUiModules(client);
      const want = p.pinned !== false;
      const next = want ? [...cur.pinned, p.id] : cur.pinned.filter((m) => m !== p.id);
      respond(true, await save(client, sanitizePinIds(next)));
    } catch (e) {
      fail(respond, String(e));
    }
  },
};
