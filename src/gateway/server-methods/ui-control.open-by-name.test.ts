import { beforeEach, describe, expect, it } from "vitest";

import type { GatewayWsClient } from "../server/ws-types.js";
import { noteUiClientActivity, resetUiGuideStateForTests } from "../ui-guide.js";
import { windowAddressForCodename } from "../ui-monitors.js";
import {
  invokeUIControlAction,
  listConnectedUIClients,
  openByNamePlan,
  resolveTabTarget,
  setUIControlBroadcaster,
  uiControlHandlers,
} from "./ui-control.js";

beforeEach(() => resetUiGuideStateForTests());

type Sent = { connId: string; view: string; action: string; args: Record<string, unknown> };

/** A fake browser tab: records every ui.request it gets and answers ok. */
function tab(connId: string, sent: Sent[], answer?: (s: Sent) => unknown): GatewayWsClient {
  return {
    connId,
    socket: {
      send: (raw: string) => {
        const frame = JSON.parse(raw) as {
          payload: {
            requestId: string;
            view: string;
            action: string;
            args: Record<string, unknown>;
          };
        };
        const { requestId, view, action, args } = frame.payload;
        const s = { connId, view, action, args };
        sent.push(s);
        queueMicrotask(() => {
          void uiControlHandlers["ui.response"]!({
            req: { params: { requestId, ok: true, payload: answer?.(s) ?? { done: true } } },
            respond: () => {},
          } as never);
        });
      },
    } as unknown as GatewayWsClient["socket"],
    connect: {
      role: "operator",
      client: {
        id: "infinibot-control-ui",
        mode: "webchat",
        version: "t",
        instanceId: `i-${connId}`,
      },
    },
  } as GatewayWsClient;
}

function attach(clients: Set<GatewayWsClient>) {
  setUIControlBroadcaster({
    clients,
    broadcaster: { broadcast: () => {} } as never,
  });
}

const codename = (id: string) => listConnectedUIClients().find((c) => c.connId === id)!.codename;

describe("tab targeting with two windows that show the same name", () => {
  it("tab='Romeo' picks the window the owner is looking at, not a duplicate title", () => {
    const sent: Sent[] = [];
    const clients = new Set([tab("conn-a", sent), tab("conn-b", sent)]);
    attach(clients);
    const nameA = codename("conn-a");
    // conn-b still shows a stale "[<nameA>]" title (e.g. after a reconnect)
    // and it is the window the owner is looking at.
    noteUiClientActivity("conn-a", {
      focused: false,
      visible: false,
      title: `[${nameA}] InfiniBot — Chat`,
    });
    noteUiClientActivity("conn-b", {
      focused: true,
      visible: true,
      interacted: true,
      title: `[${nameA}] InfiniBot — Documents`,
    });
    const r = resolveTabTarget(nameA)!;
    expect(r.connId).toBe("conn-b");
    expect(r.candidates.map((c) => c.connId)).toEqual(["conn-b", "conn-a"]);
    expect(r.how).toMatch(/2 windows answer/);
    expect(r.how).toMatch(/focused/);

    // Owner switches to the other window → it wins.
    noteUiClientActivity("conn-a", { focused: true, visible: true, interacted: true });
    expect(resolveTabTarget(nameA)!.connId).toBe("conn-a");
  });

  it("a unique codename hits exactly that connId; 'Romeo' reaches 'Romeo-2' only when no Romeo exists", () => {
    const sent: Sent[] = [];
    const clients = new Set([tab("conn-c", sent)]);
    attach(clients);
    const n = codename("conn-c");
    noteUiClientActivity("conn-c", { focused: true, title: `[${n}] InfiniBot` });
    expect(resolveTabTarget(n)).toMatchObject({
      connId: "conn-c",
      candidates: [{ connId: "conn-c" }],
    });
    expect(resolveTabTarget(`[${n.toUpperCase()}]`)?.connId).toBe("conn-c");
    expect(resolveTabTarget("NoSuchName")).toBeUndefined();
  });

  it("desktop focus only ever targets ONE compositor window (never a guess between two)", () => {
    const w = (address: string, title: string) => ({ address, title, mapped: true, hidden: false });
    expect(
      windowAddressForCodename("Romeo", [
        w("0x1", "[Romeo] InfiniBot"),
        w("0x2", "[Romeo-2] InfiniBot"),
      ]),
    ).toBe("0x1");
    expect(
      windowAddressForCodename("Romeo", [w("0x1", "[Romeo] A"), w("0x2", "[Romeo] B")]),
    ).toBeUndefined();
  });
});

describe("open_by_name / click_text", () => {
  it("plans the right view op per kind", () => {
    expect(openByNamePlan("document", { name: "Q4" })).toEqual({
      view: "notes",
      op: "open_document",
      args: { query: "Q4" },
    });
    expect(openByNamePlan("project", { name: "Clothing", section: "spec" })).toEqual({
      view: "kanban",
      op: "open_project_page",
      args: { name: "Clothing", tab: "spec" },
    });
    expect(openByNamePlan("workflow", { name: "Daily" })?.op).toBe("open_by_name");
    expect(openByNamePlan("banana", { name: "x" })).toBeUndefined();
  });

  it("open_by_name {query, tab} opens the document in that exact window only", async () => {
    const sent: Sent[] = [];
    const clients = new Set([tab("conn-d1", sent), tab("conn-d2", sent)]);
    attach(clients);
    noteUiClientActivity("conn-d1", { focused: true, visible: true, interacted: true });
    const target = codename("conn-d2");
    const r = (await invokeUIControlAction({
      action: "open_by_name",
      query: "Clothing Brand AI OS: Project Spec",
      tab: target,
      timeoutMs: 2000,
    })) as Record<string, unknown>;
    expect(r.ok).toBe(true);
    const opens = sent.filter((s) => s.view === "notes");
    expect(opens).toEqual([
      {
        connId: "conn-d2",
        view: "notes",
        action: "open_document",
        args: { query: "Clothing Brand AI OS: Project Spec" },
      },
    ]);
    // …then that same window is focused.
    expect(
      sent.some((s) => s.connId === "conn-d2" && s.view === "window" && s.action === "focus"),
    ).toBe(true);
    expect(sent.some((s) => s.connId === "conn-d1")).toBe(false);
    expect(r.focus).toMatchObject({ connId: "conn-d2", codename: target });
    expect(String(r.routingNote)).toContain(`conn-d2 [${target}]`);
  });

  it("click_text {query} clicks by visible label via page.click on the active window", async () => {
    const sent: Sent[] = [];
    const clients = new Set([tab("conn-k1", sent)]);
    attach(clients);
    const r = (await invokeUIControlAction({
      action: "click_text",
      query: "Spec",
      timeoutMs: 2000,
    })) as Record<string, unknown>;
    expect(r.ok).toBe(true);
    expect(sent).toEqual([
      { connId: "conn-k1", view: "page", action: "click", args: { text: "Spec" } },
    ]);
    const bad = await invokeUIControlAction({ action: "click_text", timeoutMs: 2000 });
    expect(bad).toMatchObject({ ok: false, code: "INVALID_REQUEST" });
  });
});
