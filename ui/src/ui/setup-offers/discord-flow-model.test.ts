import { afterEach, describe, expect, it, vi } from "vitest";

import {
  accountPrefix,
  allowlistPatch,
  completedSteps,
  type DiscordFlowStatus,
  isOnline,
  recallStep,
  rememberStep,
  startStep,
  tokenPatch,
} from "./discord-flow-model";

// Node test env: a small in-memory localStorage.
const mem = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
});

function status(over: Partial<DiscordFlowStatus> = {}): DiscordFlowStatus {
  return {
    ok: true,
    status: 200,
    bot: { id: "1", name: "Infini" },
    applicationId: "1100000000000000001",
    intents: { messageContent: "limited", guildMembers: "limited", presence: "limited" },
    guilds: [{ id: "1100000000000000002", name: "KinglyVault", icon: null }],
    problems: [],
    elapsedMs: 120,
    accountId: "ycs",
    tokenSource: "config",
    accounts: ["ycs"],
    runtime: { running: true, connected: true, lastError: null },
    allowlist: {},
    groupPolicy: "allowlist",
    ...over,
  };
}

afterEach(() => localStorage.clear());

describe("discord flow model", () => {
  it("starts at the portal with no working token, skips ahead with one", () => {
    expect(startStep(null, null)).toBe("portal");
    expect(startStep(status({ ok: false, problems: [{ code: "unauthorized", severity: "error", message: "401" }] }), null)).toBe("portal");
    expect(startStep(status({ guilds: [] }), null)).toBe("invite");
    expect(startStep(status(), null)).toBe("done");
    expect(startStep(status(), "channels")).toBe("channels"); // resume where they were
    // Rate-limited server list: unknown is not "not invited".
    expect(startStep(status({ guilds: [], guildsKnown: false }), null)).toBe("done");
  });

  it("completed steps follow real checks only", () => {
    expect([...completedSteps(null)]).toEqual([]);
    expect([...completedSteps(status({ guilds: [], runtime: null }))]).toEqual(["portal", "bot", "token"]);
    expect(completedSteps(status()).has("done")).toBe(true);
  });

  it("online = token works AND the gateway's Discord connection is up without errors", () => {
    expect(isOnline(status())).toBe(true);
    expect(isOnline(status({ runtime: { running: true, connected: null, lastError: null } }))).toBe(true);
    expect(isOnline(status({ runtime: { running: true, connected: false, lastError: null } }))).toBe(false);
    expect(isOnline(status({ runtime: { running: true, connected: true, lastError: "Discord API error 401" } }))).toBe(false);
    expect(isOnline(status({ runtime: null }))).toBe(false);
    expect(isOnline(status({ ok: false }))).toBe(false);
  });

  it("a channel that just restarted is not 'online' until it survives the login window", () => {
    const now = 1_000_000;
    const fresh = status({ runtime: { running: true, connected: null, lastError: null, lastStartAt: now - 2000, lastInboundAt: null } });
    expect(isOnline(fresh, now)).toBe(false);
    expect(isOnline(fresh, now + 9000)).toBe(true);
    // A message received since the start proves it right away (the live ycs shape: no `connected`).
    const heard = status({ runtime: { running: true, connected: null, lastError: null, lastStartAt: now - 2000, lastInboundAt: now - 500 } });
    expect(isOnline(heard, now)).toBe(true);
    // Discord closed the socket (4004 bad token) → never online.
    const bad = status({ runtime: { running: true, connected: null, lastError: "Fatal Gateway error: 4004", lastStartAt: now - 60_000 } });
    expect(isOnline(bad, now)).toBe(false);
  });

  it("writes to the existing named account, never over it at the top level", () => {
    expect(accountPrefix(status())).toBe("accounts.ycs.");
    expect(accountPrefix(status({ accountId: "default", accounts: [] }))).toBe("");
    expect(tokenPatch("accounts.ycs.", "Bot abc.def.ghi")).toEqual({ accounts: { ycs: { token: "abc.def.ghi" } } });
    expect(tokenPatch("", " abc.def.ghi ")).toEqual({ token: "abc.def.ghi" });
  });

  it("allowlist patch keeps exactly the picked channels (unticked ones removed with null)", () => {
    expect(allowlistPatch("accounts.ycs.", "G", "allowlist", ["c1", "c3"], ["c1", "c2"])).toEqual({
      accounts: { ycs: { groupPolicy: "allowlist", guilds: { G: { channels: { c2: null, c1: { allow: true }, c3: { allow: true } } } } } },
    });
    expect(allowlistPatch("", "G", "open", [], [])).toEqual({ groupPolicy: "open" });
  });

  it("remembers the step per offer", () => {
    rememberStep("so_a", "invite");
    expect(recallStep("so_a")).toBe("invite");
    expect(recallStep("so_b")).toBeNull();
  });
});
