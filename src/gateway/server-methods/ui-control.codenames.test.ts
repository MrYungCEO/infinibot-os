import { beforeEach, describe, expect, it } from "vitest";

import type { GatewayWsClient } from "../server/ws-types.js";
import {
  noteUiClientActivity,
  resetUiGuideStateForTests,
  setUiClientMonitor,
} from "../ui-guide.js";
import { matchTabsToWindows } from "../ui-monitors.js";
import {
  findConnIdByCodename,
  listConnectedUIClients,
  natoForConnId,
  nextFreeCodename,
  notifyUIClientConnected,
  notifyUIClientDisconnected,
  sanitizeScreenGeometry,
  setTabLabel,
  setUIControlBroadcaster,
} from "./ui-control.js";

beforeEach(() => resetUiGuideStateForTests());

function ui(connId: string): GatewayWsClient {
  return {
    connId,
    socket: {} as GatewayWsClient["socket"],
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

function attach(clients: Set<GatewayWsClient>, events: unknown[] = []) {
  setUIControlBroadcaster({
    clients,
    broadcaster: { broadcast: (_e: string, p: unknown) => void events.push(p) } as never,
  });
}

/** Two conn ids that hash to the same NATO name, the second sorting BEFORE the first. */
function collidingPair(): [string, string] {
  const seen = new Map<string, string>();
  for (let i = 0; i < 20000; i++) {
    const id = `conn-${(100000 - i).toString(36)}-${i}`;
    const base = natoForConnId(id);
    const prev = seen.get(base);
    if (prev && id < prev) return [prev, id];
    if (!prev) seen.set(base, id);
  }
  throw new Error("no collision found");
}

const codenameOf = (connId: string) =>
  listConnectedUIClients().find((c) => c.connId === connId)?.codename;

describe("ui codenames", () => {
  it("never renames an open window when a colliding tab connects (the two-[Romeo] bug)", () => {
    const [first, later] = collidingPair();
    const base = natoForConnId(first);
    const clients = new Set<GatewayWsClient>([ui(first)]);
    attach(clients);
    expect(codenameOf(first)).toBe(base);

    // A second window whose connId sorts first and hashes to the same name.
    clients.add(ui(later));
    notifyUIClientConnected(ui(later));
    expect(codenameOf(first)).toBe(base); // unchanged → its title stays correct
    expect(codenameOf(later)).toBe(`${base}-2`);

    const names = listConnectedUIClients().map((c) => c.codename);
    expect(new Set(names).size).toBe(names.length);
    expect(findConnIdByCodename(base)).toBe(first);
    expect(findConnIdByCodename(`${base.toLowerCase()}-2`)).toBe(later);
  });

  it("frees a name on disconnect and reuses the lowest free suffix", () => {
    const [a, b] = collidingPair();
    const base = natoForConnId(a);
    const clients = new Set<GatewayWsClient>([ui(a), ui(b)]);
    attach(clients);
    expect(new Set([codenameOf(a), codenameOf(b)])).toEqual(new Set([base, `${base}-2`]));
    const holderOfBase = codenameOf(a) === base ? a : b;
    const other = holderOfBase === a ? b : a;
    clients.delete(ui(holderOfBase));
    notifyUIClientDisconnected(ui(holderOfBase));
    expect(codenameOf(other)).toBe(`${base}-2`); // still stable
    expect(nextFreeCodename(base, [`${base}-2`])).toBe(base);
    expect(nextFreeCodename(base, [base, `${base}-2`])).toBe(`${base}-3`);
  });

  it("broadcasts codenames in ui.tabs.changed so windows can resync their titles", () => {
    const events: unknown[] = [];
    const clients = new Set<GatewayWsClient>([ui("conn-x1")]);
    attach(clients, events);
    notifyUIClientConnected(ui("conn-x1"));
    const last = events.at(-1) as { tabs: Array<{ connId: string; codename: string }> };
    expect(last.tabs[0]).toMatchObject({ connId: "conn-x1", codename: natoForConnId("conn-x1") });
  });

  it("targets a window by monitor (tab:'monitor:DP-2' / '@DP-2') and by unique label", () => {
    const clients = new Set<GatewayWsClient>([ui("conn-m1"), ui("conn-m2")]);
    attach(clients);
    noteUiClientActivity("conn-m1", { focused: false, visible: true });
    noteUiClientActivity("conn-m2", { focused: true, visible: true });
    setUiClientMonitor("conn-m1", "DP-1", { x: 0, y: 0, w: 1920, h: 1080 }, "compositor");
    setUiClientMonitor("conn-m2", "DP-2", { x: 1920, y: 0, w: 2560, h: 1440 }, "compositor");
    expect(findConnIdByCodename("monitor:DP-2")).toBe("conn-m2");
    expect(findConnIdByCodename("@dp-1")).toBe("conn-m1");
    expect(listConnectedUIClients().find((c) => c.connId === "conn-m1")).toMatchObject({
      monitor: "DP-1",
      window: { w: 1920 },
    });
    setTabLabel("conn-m1", "Left screen");
    expect(findConnIdByCodename("left screen")).toBe("conn-m1");
  });

  it("falls back to browser-reported screen geometry when the compositor can't say", () => {
    const clients = new Set<GatewayWsClient>([ui("conn-g1")]);
    attach(clients);
    const screen = sanitizeScreenGeometry({
      x: 10,
      y: 20,
      w: 1400,
      h: 900,
      sx: 2560,
      sy: 0,
      sw: 1920,
      sh: 1080,
      dpr: 1,
    });
    noteUiClientActivity("conn-g1", { visible: true, screen });
    expect(listConnectedUIClients()[0]).toMatchObject({
      monitor: "1920x1080@2560,0",
      window: { x: 10, y: 20, w: 1400, h: 900 },
    });
    expect(sanitizeScreenGeometry({ x: "1" })).toBeUndefined();
  });
});

describe("matchTabsToWindows", () => {
  const monitors = [
    { id: 0, name: "DP-1" },
    { id: 1, name: "HDMI-A-1" },
  ];
  const win = (title: string, monitor: number) => ({
    title,
    monitor,
    at: [5, 6] as [number, number],
    size: [800, 600] as [number, number],
    mapped: true,
    hidden: false,
  });

  it("maps each [Codename] window title to its monitor, never confusing Romeo with Romeo-2", () => {
    const out = matchTabsToWindows(
      [
        { connId: "a", codename: "Romeo" },
        { connId: "b", codename: "Romeo-2" },
      ],
      [
        win("[Romeo-2] InfiniBot — Documents - Google Chrome", 1),
        win("[Romeo] InfiniBot — Chat - Google Chrome", 0),
      ],
      monitors,
    );
    expect(out.get("a")).toMatchObject({ monitor: "DP-1" });
    expect(out.get("b")).toMatchObject({
      monitor: "HDMI-A-1",
      window: { x: 5, y: 6, w: 800, h: 600 },
    });
  });

  it("skips tabs whose title is not the window's active title, and duplicates", () => {
    const out = matchTabsToWindows(
      [
        { connId: "a", codename: "Alpha" },
        { connId: "c", codename: "Charlie" },
      ],
      [win("[Alpha] InfiniBot", 0), win("[Alpha] InfiniBot", 1)],
      monitors,
    );
    expect(out.size).toBe(0);
  });
});
