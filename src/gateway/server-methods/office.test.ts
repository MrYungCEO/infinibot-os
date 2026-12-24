import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OfficeStore } from "../../office/store.js";
import { createOfficeHandlers, decodeBase64Payload } from "./office.js";

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("pngdata"),
]);

let dir: string;
let store: OfficeStore;
let events: Array<{ event: string; payload: unknown }>;
let runTool: ReturnType<typeof vi.fn>;
let handlers: ReturnType<typeof createOfficeHandlers>;

async function rpc(method: string, params: unknown = {}) {
  return await new Promise<{ ok: boolean; payload?: any; error?: any }>((resolve) => {
    void handlers[method]!({
      params,
      respond: (ok: boolean, payload?: unknown, error?: unknown) => resolve({ ok, payload, error }),
      context: { broadcast: (event: string, payload: unknown) => events.push({ event, payload }) },
    } as never);
  });
}

const layout = (id: string) => ({
  version: 1,
  id,
  name: id,
  preset: "classic-agency",
  lighting: "night",
  exterior: "city",
  rooms: [],
  agents: [],
  updatedAt: 0,
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "office-rpc-"));
  store = new OfficeStore(dir);
  events = [];
  runTool = vi.fn();
  handlers = createOfficeHandlers({
    store: () => store,
    runTool: runTool as never,
    fetcher: (async () => new Response(PNG, { headers: { "content-type": "image/png" } })) as never,
  });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("office RPCs", () => {
  it("save → get → list → activate → delete with events", async () => {
    const saved = await rpc("office.layout.save", { layout: layout("a") });
    expect(saved.ok).toBe(true);
    expect(saved.payload.updatedBy).toBe("user");
    await rpc("office.layout.save", { layout: layout("b"), activate: false });
    expect((await rpc("office.layout.get", {})).payload.id).toBe("a");
    expect((await rpc("office.layout.get", { id: "b" })).payload.id).toBe("b");
    const list = await rpc("office.layout.list");
    expect(list.payload.activeId).toBe("a");
    expect(list.payload.layouts).toHaveLength(2);
    expect((await rpc("office.layout.activate", { id: "b" })).payload.id).toBe("b");
    expect((await rpc("office.layout.delete", { id: "b" })).payload.activeId).toBe("a");
    expect(events.map((e) => e.event)).toEqual([
      "office.layout.changed",
      "office.layout.changed",
      "office.layout.changed",
      "office.layout.changed",
    ]);
    expect(events[0]!.payload).toEqual({ id: "a" });
  });

  it("validation errors come back as INVALID_REQUEST; missing as NOT_FOUND", async () => {
    const bad = await rpc("office.layout.save", { layout: { id: "x" } });
    expect(bad.ok).toBe(false);
    expect(bad.error.code).toBe("INVALID_REQUEST");
    expect((await rpc("office.layout.get", { id: "nope" })).error.code).toBe("NOT_FOUND");
    expect((await rpc("office.layout.activate", { id: "../x" })).error.code).toBe(
      "INVALID_REQUEST",
    );
    expect(events).toEqual([]);
  });

  it("presets list has the five presets", async () => {
    const r = await rpc("office.presets.list");
    expect(r.payload.presets.map((p: { id: string }) => p.id)).toEqual([
      "classic-agency",
      "wolf-wallstreet",
      "mansion-villa",
      "highrise-penthouse",
      "thailand-villa",
    ]);
  });

  it("upload: accepts png (raw or data: URL), rejects svg / traversal / bad base64", async () => {
    const ok = await rpc("office.asset.upload", {
      kind: "agent-image",
      agentId: "main",
      filename: "me.png",
      mime: "image/png",
      dataBase64: PNG.toString("base64"),
    });
    expect(ok.ok).toBe(true);
    expect(ok.payload.url).toMatch(/^\/office-assets\/agent-image-[0-9a-f]{32}\.png$/);
    const dataUrl = await rpc("office.asset.upload", {
      kind: "background",
      filename: "b.png",
      mime: "image/png",
      dataBase64: `data:image/png;base64,${PNG.toString("base64")}`,
    });
    expect(dataUrl.ok).toBe(true);
    const svg = await rpc("office.asset.upload", {
      kind: "decoration",
      filename: "x.svg",
      mime: "image/svg+xml",
      dataBase64: Buffer.from("<svg/>").toString("base64"),
    });
    expect(svg.ok).toBe(false);
    const trav = await rpc("office.asset.upload", {
      kind: "decoration",
      filename: "../../x.png",
      mime: "image/png",
      dataBase64: PNG.toString("base64"),
    });
    expect(trav.error.message).toMatch(/invalid filename/);
    expect(() => decodeBase64Payload("not base64 !!")).toThrow(/base64/);
    const badKind = await rpc("office.asset.upload", {
      kind: "script",
      filename: "x.png",
      mime: "image/png",
      dataBase64: "AA==",
    });
    expect(badKind.error.code).toBe("INVALID_REQUEST");
  });

  it("generate: runs flypic_generate_image, waits a queued job, downloads into assets", async () => {
    runTool.mockImplementation(async (name: string) =>
      name === "flypic_generate_image"
        ? { details: { ok: true, jobId: "job-1", status: "queued", urls: [] } }
        : {
            details: {
              ok: true,
              jobId: "job-1",
              status: "succeeded",
              urls: ["https://cdn.flypic.ai/x.png"],
              model: "m1",
            },
          },
    );
    const r = await rpc("office.asset.generate", {
      kind: "background",
      prompt: "luxury penthouse office at night",
      style: "background-scene",
    });
    expect(r.ok).toBe(true);
    expect(r.payload.flypicJobId).toBe("job-1");
    expect(r.payload.url).toMatch(/^\/office-assets\/background-[0-9a-f]{32}\.png$/);
    const [name, args] = runTool.mock.calls[0]!;
    expect(name).toBe("flypic_generate_image");
    expect(args.aspectRatio).toBe("16:9");
    expect(args.prompt).toMatch(/^luxury penthouse office at night\. wide cinematic/);
    expect(runTool.mock.calls[1]![0]).toBe("flypic_wait_job");
    const file = path.join(store.assetsDir, path.basename(r.payload.url));
    expect(fs.readFileSync(file)).toEqual(PNG);
  });

  it("generate: surfaces FlyPic refusals (e.g. BYOK setup)", async () => {
    runTool.mockResolvedValue({
      details: {
        ok: false,
        code: "provider_setup_required",
        error: "Connect your OpenAI key",
        setupUrl: "https://flypic.ai/app/settings/keys",
      },
    });
    const r = await rpc("office.asset.generate", { kind: "agent-image", prompt: "a robot" });
    expect(r.ok).toBe(false);
    expect(r.error.message).toMatch(/Connect your OpenAI key.*settings\/keys/);
  });

  it("generate: an out-of-credit provider (402) becomes one clear message", async () => {
    runTool.mockRejectedValueOnce(
      new Error(
        "FlyPic generate_image failed: Higgsfield couldn't generate this (request 01a2): Your credit balance is too low to complete this request. Please top up your balance and try again.",
      ),
    );
    const thrown = await rpc("office.asset.generate", { kind: "background", prompt: "penthouse" });
    expect(thrown.ok).toBe(false);
    expect(thrown.error.message).toMatch(/^FlyPic is out of credit/);
    expect(thrown.error.message).toMatch(/upload an image instead/);

    runTool.mockResolvedValueOnce({
      details: { ok: false, status: 402, error: "Payment Required" },
    });
    const refused = await rpc("office.asset.generate", { kind: "agent-image", prompt: "a robot" });
    expect(refused.error.message).toMatch(/^FlyPic is out of credit/);

    runTool.mockResolvedValueOnce({
      details: { ok: false, error: "Higgsfield API error: 403 - not_enough_credits" },
    });
    const hf = await rpc("office.asset.generate", { kind: "agent-image", prompt: "a robot" });
    expect(hf.error.message).toMatch(/^FlyPic is out of credit/);
  });

  it("mesh get/save merges and broadcasts", async () => {
    expect((await rpc("mesh.customization.get")).payload.agentImages).toEqual({});
    await rpc("mesh.customization.save", {
      patch: { agentImages: { main: "https://x/a.png" }, themeId: "gold" },
    });
    const r = await rpc("mesh.customization.save", {
      patch: {
        agentImages: { coder: "/office-assets/agent-image-ab.png" },
        version: 1,
        updatedAt: 5,
      },
    });
    expect(r.payload.agentImages).toEqual({
      main: "https://x/a.png",
      coder: "/office-assets/agent-image-ab.png",
    });
    expect(r.payload.themeId).toBe("gold");
    expect(events.filter((e) => e.event === "mesh.customization.changed")).toHaveLength(2);
    expect(
      (await rpc("mesh.customization.save", { patch: { backgroundUrl: "file:///etc/passwd" } })).ok,
    ).toBe(false);
  });
});
