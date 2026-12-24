import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { uiModulesHandlers, uiModulesPath } from "./ui-modules.js";

const prevState = process.env.INFINIBOT_STATE_DIR;
let dir = "";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-ui-modules-"));
  process.env.INFINIBOT_STATE_DIR = dir;
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  if (prevState === undefined) delete process.env.INFINIBOT_STATE_DIR;
  else process.env.INFINIBOT_STATE_DIR = prevState;
});

const user = (authUser: string) => ({ authUser, connId: `c-${authUser}`, connect: {} }) as never;

function call(method: string, params: Record<string, unknown> = {}, client: unknown = null) {
  return new Promise<{ ok: boolean; payload: any; error?: any }>((resolve) => {
    void uiModulesHandlers[method]!({
      req: { type: "req", id: "1", method },
      params,
      client,
      isWebchatConnect: () => false,
      respond: (ok: boolean, payload: unknown, error?: unknown) => resolve({ ok, payload, error }),
      context: {} as never,
    } as never);
  });
}

function writeProfile(useCases: string[]) {
  const p = path.join(dir, "onboarding", "profile.json");
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(
    p,
    JSON.stringify({ useCases, courses: [], plugins: [], agents: [], updatedAt: 1 }),
  );
}

describe("ui.modules", () => {
  it("no onboarding answer → basics, nothing pinned", async () => {
    const r = await call("ui.modules.get");
    expect(r.ok).toBe(true);
    expect(r.payload).toMatchObject({ pinned: [], goal: "basics", source: "goal" });
  });

  it("goal money → Business + Content Studio", async () => {
    writeProfile(["money"]);
    expect((await call("ui.modules.get")).payload).toMatchObject({
      pinned: ["business", "content"],
      goal: "money",
    });
  });

  it("goal automate (from use cases) → Automations + Inbox & Channels", async () => {
    writeProfile(["assistant"]);
    expect((await call("ui.modules.get")).payload).toMatchObject({
      pinned: ["automations", "inbox"],
      goal: "automate",
    });
  });

  it("a user's own pick sticks and beats the goal default", async () => {
    writeProfile(["money"]);
    const set = await call("ui.modules.set", { pinned: ["coding", "nope", "coding"] });
    expect(set.ok).toBe(true);
    expect(set.payload.pinned).toEqual(["coding"]);
    expect((await call("ui.modules.get")).payload).toMatchObject({
      pinned: ["coding"],
      source: "user",
    });
  });

  it("pin / unpin one module", async () => {
    await call("ui.modules.pin", { id: "research" });
    await call("ui.modules.pin", { id: "automations", pinned: true });
    expect((await call("ui.modules.get")).payload.pinned).toEqual(["automations", "research"]);
    await call("ui.modules.pin", { id: "research", pinned: false });
    expect((await call("ui.modules.get")).payload.pinned).toEqual(["automations"]);
    expect((await call("ui.modules.pin", { id: "bogus" })).ok).toBe(false);
  });

  it("is per user", async () => {
    await call("ui.modules.set", { pinned: ["business"] }, user("alice"));
    expect((await call("ui.modules.get", {}, user("bob"))).payload.pinned).toEqual([]);
    expect((await call("ui.modules.get", {}, user("alice"))).payload.pinned).toEqual(["business"]);
    expect(uiModulesPath(user("alice"))).not.toBe(uiModulesPath(user("bob")));
  });

  it("page pins (Pin to Simple view) share the store: persisted, ordered, unpinnable", async () => {
    const u = user("ana");
    await call("ui.modules.pin", { id: "coding", pinned: true }, u);
    await call("ui.modules.pin", { id: "page:workflows", pinned: true }, u);
    const r = await call("ui.modules.pin", { id: "page:infinitrade", pinned: true }, u);
    expect(r.ok).toBe(true);
    expect(r.payload.pinned).toEqual(["coding", "page:workflows", "page:infinitrade"]);
    // reorder through ui.modules.set; junk ids dropped
    const re = await call(
      "ui.modules.set",
      { pinned: ["page:infinitrade", "coding", "page:workflows", "page:../x", 7] },
      u,
    );
    expect(re.payload.pinned).toEqual(["coding", "page:infinitrade", "page:workflows"]);
    expect(JSON.parse(fs.readFileSync(uiModulesPath(u), "utf-8")).pinned).toEqual([
      "coding",
      "page:infinitrade",
      "page:workflows",
    ]);
    const un = await call("ui.modules.pin", { id: "page:infinitrade", pinned: false }, u);
    expect(un.payload.pinned).toEqual(["coding", "page:workflows"]);
    expect((await call("ui.modules.pin", { id: "page:Bad Id" }, u)).ok).toBe(false);
  });
});
