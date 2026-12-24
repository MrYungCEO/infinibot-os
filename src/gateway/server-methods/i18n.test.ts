import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildLanguageSection,
  readUiLanguagePreference,
  writeUiLanguagePreference,
} from "../../i18n/ui-language.js";
import {
  __test,
  i18nHandlers,
  i18nRpcDeps,
  translateTexts,
  type TranslateComplete,
} from "./i18n.js";

let dir = "";
const origComplete = i18nRpcDeps.complete;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-i18n-"));
  process.env.INFINIBOT_STATE_DIR = dir;
  __test.reset();
});
afterEach(() => {
  i18nRpcDeps.complete = origComplete;
  delete process.env.INFINIBOT_STATE_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const fakeEs: TranslateComplete = async (_system, user) => {
  const input = JSON.parse(user) as Record<string, string>;
  const dict: Record<string, string> = {
    "Open settings": "Abrir ajustes",
    "{0} agents running": "{0} agentes en ejecución",
    "Hello there, how are you?": "Hola, ¿cómo estás?",
  };
  return JSON.stringify(
    Object.fromEntries(Object.entries(input).map(([k, v]) => [k, dict[v] ?? `${v} (es)`])),
  );
};

function call(
  method: string,
  params: unknown,
): Promise<{ ok: boolean; payload?: any; error?: any }> {
  return new Promise((resolve) => {
    void i18nHandlers[method]!({
      params,
      respond: (ok: boolean, payload?: unknown, error?: unknown) => resolve({ ok, payload, error }),
    } as any);
  });
}

describe("i18n.translate", () => {
  it("translates ui strings with the user's model and caches them per locale on disk", async () => {
    let calls = 0;
    i18nRpcDeps.complete = async () => async (s, u, sig) => {
      calls++;
      return fakeEs(s, u, sig);
    };
    const r = await call("i18n.translate", {
      locale: "es",
      texts: ["Open settings", "{0} agents running"],
    });
    expect(r.ok).toBe(true);
    expect(r.payload.translations).toEqual({
      "Open settings": "Abrir ajustes",
      "{0} agents running": "{0} agentes en ejecución",
    });
    const again = await call("i18n.translate", { locale: "es", texts: ["Open settings"] });
    expect(again.payload.cached).toBe(1);
    expect(calls).toBe(1);
    await new Promise((r2) => setTimeout(r2, 1700));
    const file = path.join(dir, "i18n", "runtime-es.json");
    expect(JSON.parse(fs.readFileSync(file, "utf8")).entries["Open settings"]).toBe(
      "Abrir ajustes",
    );
  });

  it("rejects translations that drop placeholders", async () => {
    const r = await translateTexts("es", ["{0} files"], "ui", async () =>
      JSON.stringify({ "1": "archivos" }),
    );
    expect(r.translations).toEqual({});
  });

  it("content kind translates a message and never persists it", async () => {
    i18nRpcDeps.complete = async () => fakeEs;
    const r = await call("i18n.translate", {
      locale: "es",
      texts: ["Hello there, how are you?"],
      kind: "content",
    });
    expect(r.payload.translations["Hello there, how are you?"]).toBe("Hola, ¿cómo estás?");
    expect(fs.existsSync(path.join(dir, "i18n", "runtime-es.json"))).toBe(false);
  });

  it("validates input and works without a model (empty result, not an error)", async () => {
    expect((await call("i18n.translate", { texts: ["x"] })).ok).toBe(false);
    i18nRpcDeps.complete = async () => null;
    const r = await call("i18n.translate", { locale: "ja", texts: ["Open settings"] });
    expect(r.ok).toBe(true);
    expect(r.payload.translations).toEqual({});
  });
});

describe("language preference + agent reply hint", () => {
  it("the rule is appended last, also for agents with a custom persona prompt", async () => {
    writeUiLanguagePreference({ setting: "es", locale: "es" }, dir);
    const { buildAgentSystemPrompt } = await import("../../agents/system-prompt.js");
    const full = buildAgentSystemPrompt({ workspaceDir: dir, toolNames: ["read"] });
    expect(full.trimEnd().split("\n## ").pop()).toContain("Always reply in Spanish");
    const persona = buildAgentSystemPrompt({
      workspaceDir: dir,
      toolNames: ["read"],
      customSystemPrompt: "You are the CEO.",
    });
    expect(persona).toContain("Always reply in Spanish");
    const personaFiles = buildAgentSystemPrompt({
      workspaceDir: dir,
      toolNames: ["read"],
      customSystemPrompt: "You are the CEO.",
      contextFiles: [{ path: "AGENTS.md", content: "x" }],
    });
    expect(
      personaFiles.trimEnd().endsWith("(InfiniBot, KinglyVault, FlyPic, InfiniTrade) unchanged."),
    ).toBe(true);
  });

  it("persists per state dir and builds the system-prompt section", async () => {
    expect(readUiLanguagePreference(dir)).toBe(null);
    const set = await call("i18n.preference.set", { setting: "auto", locale: "es-MX" });
    expect(set.ok).toBe(true);
    expect(set.payload.preference.locale).toBe("es");
    const pref = readUiLanguagePreference(dir);
    expect(pref?.locale).toBe("es");
    const section = buildLanguageSection(pref).join("\n");
    expect(section).toContain("Always reply in Spanish");
    expect(buildLanguageSection({ setting: "en", locale: "en", updatedAt: 0 })).toEqual([]);
    writeUiLanguagePreference({ setting: "ja", locale: "ja" }, dir);
    expect(buildLanguageSection(readUiLanguagePreference(dir)).join("\n")).toContain("Japanese");
  });
});
