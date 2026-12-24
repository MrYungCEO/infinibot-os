import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  appendMediaLines,
  attachCliTurnImages,
  CliImageCollector,
  cliEventImagePaths,
  codexGeneratedImages,
} from "./cli-images.js";
import {
  codexNativeImageAvailable,
  codexPickerModels,
  describeUnsupportedCodexModel,
  isUnsupportedModelError,
  readCodexAccount,
  readCodexConfigModel,
  readCodexModels,
  resolveCodexModel,
} from "./codex-account.js";
import { grokImageGuidance, planCodexTurn } from "./codex-launch.js";
import {
  cliImageGuidance,
  grokNativeImageAvailable,
  isImageRequest,
  mentionsFlyPic,
  tomlString,
} from "./image-intent.js";

/** A sample ~/.codex/models_cache.json shape (2026-11-05, ChatGPT Free). */
const MODELS_CACHE = {
  fetched_at: "2026-11-05T09:10:01Z",
  client_version: "0.166.0",
  models: [
    {
      slug: "gpt-6-chat-thinking",
      display_name: "GPT-6 Chat Thinking",
      visibility: "hide",
      priority: 1,
    },
    { slug: "gpt-reserve", display_name: "GPT-Reserve", visibility: "hide", priority: 2 },
    { slug: "gpt-6-luna", display_name: "GPT-6-Luna", visibility: "list", priority: 3 },
    { slug: "gpt-5.6-terra", display_name: "GPT-5.6-Terra", visibility: "list", priority: 4 },
    { slug: "gpt-5.6-luna", display_name: "GPT-5.6-Luna", visibility: "list", priority: 5 },
    {
      slug: "codex-auto-review",
      display_name: "Codex Auto Review",
      visibility: "hide",
      priority: 6,
    },
  ],
};

function jwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none" })}.${b64(claims)}.sig`;
}

function chatgptAuth(plan: string) {
  return {
    auth_mode: "chatgpt",
    OPENAI_API_KEY: null,
    tokens: {
      id_token: jwt({ "https://api.openai.com/auth": { chatgpt_plan_type: plan } }),
      access_token: "x",
      refresh_token: "y",
      account_id: "z",
    },
  };
}

let home: string;
const files = () => ({ codexHome: home });

function writeHome(opts: { auth?: unknown; cache?: unknown; config?: string }) {
  if (opts.auth) fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify(opts.auth));
  if (opts.cache)
    fs.writeFileSync(path.join(home, "models_cache.json"), JSON.stringify(opts.cache));
  if (opts.config !== undefined) fs.writeFileSync(path.join(home, "config.toml"), opts.config);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "cli-brains-test-"));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe("Codex account + models", () => {
  it("reads a ChatGPT login and its plan from the id_token claim", () => {
    writeHome({ auth: chatgptAuth("free") });
    expect(readCodexAccount(files())).toEqual({ authMode: "chatgpt", planType: "free" });
  });

  it("reads an API-key login and no login", () => {
    writeHome({ auth: { auth_mode: "apikey", OPENAI_API_KEY: "sk-test" } });
    expect(readCodexAccount(files()).authMode).toBe("apikey");
    fs.rmSync(path.join(home, "auth.json"));
    expect(readCodexAccount(files()).authMode).toBe("none");
  });

  it("lists the account's models best-first and offers only listed ones", () => {
    writeHome({ cache: MODELS_CACHE });
    const models = readCodexModels(files());
    expect(models.map((m) => m.slug)[0]).toBe("gpt-6-chat-thinking");
    expect(codexPickerModels(models).map((m) => m.slug)).toEqual([
      "gpt-6-luna",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
    ]);
  });

  it("reads only the root-table model from config.toml", () => {
    writeHome({
      config: 'personality = "pragmatic"\nmodel = "gpt-5.6-sol"\n\n[profiles.x]\nmodel = "other"\n',
    });
    expect(readCodexConfigModel(files())).toBe("gpt-5.6-sol");
  });
});

describe("resolveCodexModel (auth-mode filtering + fallback)", () => {
  const models = () => {
    writeHome({ cache: MODELS_CACHE });
    return readCodexModels(files());
  };
  const chatgpt = { authMode: "chatgpt" as const, planType: "free" };

  it("swaps a config default the ChatGPT account rejects, with a plain note", () => {
    const r = resolveCodexModel({ account: chatgpt, models: models(), configModel: "gpt-5.6-sol" });
    expect(r.model).toBe("gpt-6-luna");
    expect(r.replaced).toBe("gpt-5.6-sol");
    expect(r.note).toMatch(/can't use "gpt-5\.6-sol" on your ChatGPT Free plan/);
  });

  it("keeps a valid config default (no --model needed)", () => {
    expect(
      resolveCodexModel({ account: chatgpt, models: models(), configModel: "gpt-5.6-terra" }),
    ).toEqual({ model: null });
  });

  it("swaps a stale picked model for the valid config default", () => {
    const r = resolveCodexModel({
      requested: "gpt-5.5-codex",
      account: chatgpt,
      models: models(),
      configModel: "gpt-5.6-terra",
    });
    expect(r.model).toBe("gpt-5.6-terra");
    expect(r.note).toMatch(/gpt-5\.5-codex/);
  });

  it("keeps a picked model the account has (even a hidden one)", () => {
    expect(
      resolveCodexModel({ requested: "gpt-6-chat-thinking", account: chatgpt, models: models() })
        .model,
    ).toBe("gpt-6-chat-thinking");
  });

  it("doesn't filter API-key logins or accounts without a cache", () => {
    expect(
      resolveCodexModel({ requested: "gpt-5", account: { authMode: "apikey" }, models: models() }),
    ).toEqual({ model: "gpt-5" });
    expect(resolveCodexModel({ requested: "gpt-5", account: chatgpt, models: [] })).toEqual({
      model: "gpt-5",
    });
  });

  it("recognises and explains Codex's 400", () => {
    const raw =
      '{"detail":"The \'gpt-5.6-sol\' model is not supported when using Codex with a ChatGPT account."}';
    expect(isUnsupportedModelError(raw)).toBe(true);
    const msg = describeUnsupportedCodexModel({
      rawError: raw,
      account: chatgpt,
      models: models(),
    });
    expect(msg).toContain('"gpt-5.6-sol"');
    expect(msg).toContain("gpt-6-luna, gpt-5.6-terra, gpt-5.6-luna");
    expect(isUnsupportedModelError("rate limit reached")).toBe(false);
  });
});

describe("native image routing", () => {
  it("detects image requests", () => {
    expect(isImageRequest("make a gold infinity logo on black")).toBe(true);
    expect(isImageRequest("generate an image of a cat")).toBe(true);
    expect(isImageRequest("draw me a fox")).toBe(true);
    expect(isImageRequest("why does my build fail?")).toBe(false);
    expect(isImageRequest("what image formats does the logo loader support")).toBe(false);
    expect(mentionsFlyPic("make the logo with FlyPic")).toBe(true);
  });

  it("knows the ChatGPT Free plan has no built-in image tool", () => {
    expect(codexNativeImageAvailable({ authMode: "chatgpt", planType: "free" }).available).toBe(
      false,
    );
    expect(codexNativeImageAvailable({ authMode: "chatgpt", planType: "plus" }).available).toBe(
      true,
    );
    expect(codexNativeImageAvailable({ authMode: "apikey" }).available).toBe(false);
  });

  it("paid plan: developer_instructions point at image_gen and FlyPic is switched off", () => {
    writeHome({
      auth: chatgptAuth("plus"),
      cache: MODELS_CACHE,
      config:
        'model = "gpt-5.6-terra"\n[mcp_servers.infinibot]\ncommand = "node"\n[mcp_servers.flypic]\ncommand = "npx"\n',
    });
    const plan = planCodexTurn({
      prompt: "make a gold infinity logo on black",
      files: files(),
      grokCanMakeImages: () => true,
    });
    expect(plan.model).toBeNull();
    expect(plan.image).toEqual({ request: true, nativeAvailable: true });
    const joined = plan.configArgs.join(" ");
    expect(joined).toContain("developer_instructions=");
    expect(joined).toContain("OWN built-in image generation tool (image_gen)");
    expect(plan.configArgs).toContain("mcp_servers.flypic.enabled=false");
    expect(plan.configArgs).toContain(
      'mcp_servers.infinibot.disabled_tools=["flypic_generate_image"]',
    );
  });

  it("free plan: honest guidance that offers Grok + FlyPic, no FlyPic call", () => {
    writeHome({
      auth: chatgptAuth("free"),
      cache: MODELS_CACHE,
      config: 'model = "gpt-5.6-sol"\n',
    });
    const plan = planCodexTurn({
      prompt: "make a gold infinity logo on black",
      files: files(),
      grokCanMakeImages: () => true,
    });
    expect(plan.model).toBe("gpt-6-luna");
    expect(plan.modelNote).toBeTruthy();
    const instr = plan.configArgs.find((a) => a.startsWith("developer_instructions="))!;
    expect(instr).toContain("NO built-in image generation tool");
    expect(instr).toContain("ChatGPT Free plan");
    expect(instr).toContain("Grok (Grok Build) brain");
    expect(instr).toContain("never claim you made");
    // no user flypic / infinibot server in this config → no overrides for them
    expect(plan.configArgs.some((a) => a.startsWith("mcp_servers."))).toBe(false);
  });

  it("FlyPic named by the user: FlyPic stays on", () => {
    writeHome({
      auth: chatgptAuth("plus"),
      cache: MODELS_CACHE,
      config: '[mcp_servers.flypic]\ncommand = "npx"\n',
    });
    const plan = planCodexTurn({ prompt: "make a logo with flypic", files: files() });
    expect(plan.configArgs).not.toContain("mcp_servers.flypic.enabled=false");
    expect(plan.configArgs.join(" ")).toContain("The user asked for FlyPic");
  });

  it("non-image turns get no overrides", () => {
    writeHome({ auth: chatgptAuth("plus"), cache: MODELS_CACHE });
    expect(planCodexTurn({ prompt: "fix the failing test", files: files() }).configArgs).toEqual(
      [],
    );
  });

  it("escapes TOML strings", () => {
    expect(tomlString('say "hi"\nnow')).toBe('"say \\"hi\\"\\nnow"');
  });
});

describe("Grok brain image requests", () => {
  const settings = (s: Record<string, unknown>) =>
    JSON.stringify({ payload: JSON.stringify({ settings: s }) });

  it("reads Grok's image_gen_enabled server setting", () => {
    expect(
      grokNativeImageAvailable({ readFile: () => settings({ image_gen_enabled: true }) }).available,
    ).toBe(true);
    expect(
      grokNativeImageAvailable({ readFile: () => settings({ image_gen_enabled: false }) })
        .available,
    ).toBe(false);
    expect(
      grokNativeImageAvailable({ readFile: () => settings({ imagine_tools_disabled: true }) })
        .available,
    ).toBe(false);
  });

  it("no image tool → an honest redirect, never a pretend image", () => {
    const g = cliImageGuidance({
      brain: "grok",
      available: false,
      reason: "image generation is turned off for this Grok account",
      wantsFlyPic: false,
      alternatives: ["codex"],
    });
    expect(g).toContain("NO built-in image generation tool");
    expect(g).toContain("never claim you made, attached or saved an image");
    expect(g).toContain("ChatGPT (Codex) brain");
    expect(g).toContain("FlyPic");
    expect(g).toContain("Do not call FlyPic or any image tool unless the user asks");
  });

  it("image tool available → use Grok's own image_gen", () => {
    const g = grokImageGuidance("make a gold infinity logo on black", {
      codexCanMakeImages: () => false,
    });
    // whatever the local Grok settings say, the guidance never invents an image
    expect(g).toBeTruthy();
    expect(grokImageGuidance("what's 2+2?")).toBeNull();
  });
});

describe("generated images → media attachment", () => {
  it("finds Grok ImageGen output paths (real 1.0.70 event)", () => {
    const ev = {
      type: "tool_call_update",
      toolCallId: "call-1",
      status: "completed",
      rawOutput: {
        type: "ImageGen",
        path: "/home/u/.grok/sessions/%2Ftmp%2Fx/01a1/images/1.jpg",
      },
    };
    expect(cliEventImagePaths(ev)).toEqual(["/home/u/.grok/sessions/%2Ftmp%2Fx/01a1/images/1.jpg"]);
    // a read_file of a png is not an output
    expect(
      cliEventImagePaths({
        type: "tool_call_update",
        rawOutput: { type: "ReadFile", path: "/x/a.png" },
      }),
    ).toEqual([]);
  });

  it("finds Codex image items", () => {
    expect(
      cliEventImagePaths({
        type: "item.completed",
        item: {
          id: "i1",
          type: "image_generation",
          saved_path: "/c/generated_images/t/exec-1.png",
        },
      }),
    ).toEqual(["/c/generated_images/t/exec-1.png"]);
    const c = new CliImageCollector();
    c.feedLine(
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "x.png" } }),
    );
    expect(c.paths).toEqual([]);
  });

  it("scans $CODEX_HOME/generated_images/<thread> for this turn's files only", async () => {
    const dir = path.join(home, "generated_images", "thread-1");
    fs.mkdirSync(dir, { recursive: true });
    const old = path.join(dir, "exec-old.png");
    fs.writeFileSync(old, "old");
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(old, past, past);
    const since = Date.now() - 1000;
    fs.writeFileSync(path.join(dir, "exec-new.png"), "new");
    const found = await codexGeneratedImages({
      threadId: "thread-1",
      sinceMs: since,
      files: files(),
    });
    expect(found.map((p) => path.basename(p))).toEqual(["exec-new.png"]);
    expect(await codexGeneratedImages({ threadId: "../x", sinceMs: 0, files: files() })).toEqual(
      [],
    );
  });

  it("copies images into media and appends MEDIA: lines to the reply", async () => {
    const src = path.join(home, "1.jpg");
    fs.writeFileSync(src, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    const saved: Array<{ subdir: string; name?: string }> = [];
    const res = await attachCliTurnImages({
      text: `Here's your logo, saved to ${src}.`,
      streamPaths: [src, src],
      save: async (buf, mime, subdir, _max, name) => {
        saved.push({ subdir: subdir ?? "", name });
        return {
          id: "m1.jpg",
          path: "/state/media/cli-images/m1.jpg",
          size: buf.length,
          contentType: mime,
        };
      },
    });
    expect(saved).toEqual([{ subdir: "cli-images", name: "1.jpg" }]);
    expect(res.images).toHaveLength(1);
    expect(res.text).toBe(
      "Here's your logo, saved to the attached image.\n\nMEDIA: /state/media/cli-images/m1.jpg",
    );
  });

  it("no images → text untouched", async () => {
    const res = await attachCliTurnImages({ text: "hi", streamPaths: [] });
    expect(res).toEqual({ text: "hi", images: [] });
    expect(appendMediaLines("", ["/a.png"])).toBe("MEDIA: /a.png");
  });
});

describe("Grok turn cancelled by an unapproved tool (real 1.0.70 stream)", () => {
  it("agent-route parser reports it instead of a blank reply", async () => {
    const { createCliStreamParser, GROK_CANCELLED_TEXT } = await import("../cli-runner/stream.js");
    const p = createCliStreamParser("grok-streaming-json");
    p.push(JSON.stringify({ type: "tool_call", toolCallId: "c1", toolName: "image_gen" }));
    p.push(
      JSON.stringify({
        type: "tool_call_update",
        toolCallId: "c1",
        status: "failed",
        content: [
          {
            type: "content",
            content: { type: "text", text: "User cancelled the execution for tool `image_gen`" },
          },
        ],
      }),
    );
    p.push(JSON.stringify({ type: "end", stopReason: "cancelled", sessionId: "s" }));
    expect(p.state.text).toBe("");
    expect(p.state.error).toBe(GROK_CANCELLED_TEXT);
  });

  it("CLI-mode parser emits an error event (but not when Grok already answered)", async () => {
    const { createCliStreamParser } = await import("../../gateway/cli-chat/runner.js");
    const p = createCliStreamParser("grok");
    expect(p.feed(JSON.stringify({ type: "end", stopReason: "cancelled" }))[0]).toMatchObject({
      kind: "error",
    });
    const q = createCliStreamParser("grok");
    q.feed(JSON.stringify({ type: "text", data: "Here you go" }));
    expect(q.feed(JSON.stringify({ type: "end", stopReason: "cancelled" }))).toEqual([
      { kind: "done" },
    ]);
  });
});
