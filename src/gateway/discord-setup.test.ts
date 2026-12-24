import { describe, expect, it } from "vitest";

import {
  _resetDiscordGuildCacheForTest,
  discordGuildChannels,
  discordSetupStatus,
} from "./discord-setup.js";
import { beforeEach } from "vitest";

beforeEach(() => _resetDiscordGuildCacheForTest());

// A syntactically valid (fake) bot token: three dot-separated parts.
const TOKEN = [btoa("100000000000000001").replace(/=+$/, ""), "x".repeat(6), "x".repeat(32)].join(
  ".",
);

/** Fake Discord REST API: path → [status, json]. Records the auth header. */
function fakeDiscord(routes: Record<string, [number, unknown]>) {
  const seen: Array<{ path: string; auth: string | null }> = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api\/v\d+/, "");
    const auth = new Headers(init?.headers).get("authorization");
    seen.push({ path, auth });
    const [status, json] = routes[path] ?? [404, { message: "404: Not Found" }];
    return new Response(JSON.stringify(json), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetcher, seen };
}

const ME: [number, unknown] = [200, { id: "1100000000000000001", username: "Infini" }];
// Message Content (1<<18) + Server Members limited (1<<15) on.
const APP_OK: [number, unknown] = [
  200,
  { id: "1100000000000000001", flags: (1 << 18) | (1 << 15) },
];

describe("discordSetupStatus (mock Discord API)", () => {
  it("401 → a specific 'token rejected' error with the fix, no other calls", async () => {
    const d = fakeDiscord({ "/users/@me": [401, { message: "401: Unauthorized", code: 0 }] });
    const s = await discordSetupStatus({ token: TOKEN, fetcher: d.fetcher });
    expect(s.ok).toBe(false);
    expect(s.status).toBe(401);
    expect(s.problems[0]).toMatchObject({ code: "unauthorized", severity: "error" });
    expect(s.problems[0]!.message).toMatch(/401 Unauthorized/);
    expect(s.problems[0]!.fix).toMatch(/Reset Token/);
    expect(d.seen.map((x) => x.path)).toEqual(["/users/@me"]);
    expect(d.seen[0]!.auth).toBe(`Bot ${TOKEN}`);
  });

  it("strips a pasted 'Bot ' prefix and rejects things that aren't tokens before calling Discord", async () => {
    const d = fakeDiscord({
      "/users/@me": ME,
      "/oauth2/applications/@me": APP_OK,
      "/users/@me/guilds": [200, []],
    });
    const ok = await discordSetupStatus({ token: `Bot ${TOKEN}`, fetcher: d.fetcher });
    expect(ok.ok).toBe(true);
    expect(d.seen[0]!.auth).toBe(`Bot ${TOKEN}`);

    const shape = await discordSetupStatus({
      token: "client-secret-not-a-token",
      fetcher: d.fetcher,
    });
    expect(shape.problems[0]?.code).toBe("bad-token-shape");
    const none = await discordSetupStatus({ token: "", fetcher: d.fetcher });
    expect(none.problems[0]?.code).toBe("missing-token");
  });

  it("valid token: bot, application id, intents and the servers it is in", async () => {
    const d = fakeDiscord({
      "/users/@me": ME,
      "/oauth2/applications/@me": APP_OK,
      "/users/@me/guilds": [200, [{ id: "1100000000000000002", name: "KinglyVault", icon: null }]],
    });
    const s = await discordSetupStatus({ token: TOKEN, fetcher: d.fetcher });
    expect(s.ok).toBe(true);
    expect(s.bot).toEqual({ id: "1100000000000000001", name: "Infini" });
    expect(s.applicationId).toBe("1100000000000000001");
    expect(s.intents).toEqual({
      messageContent: "enabled",
      guildMembers: "limited",
      presence: "disabled",
    });
    expect(s.guilds).toEqual([{ id: "1100000000000000002", name: "KinglyVault", icon: null }]);
    expect(s.problems).toEqual([]);
  });

  it("missing intents and no server come back as warnings that say how to fix them", async () => {
    const d = fakeDiscord({
      "/users/@me": ME,
      "/oauth2/applications/@me": [200, { id: "1", flags: 0 }],
      "/users/@me/guilds": [200, []],
    });
    const s = await discordSetupStatus({ token: TOKEN, fetcher: d.fetcher });
    expect(s.ok).toBe(true);
    const codes = s.problems.map((p) => p.code);
    expect(codes).toEqual(["message-content-off", "members-intent-off", "no-guilds"]);
    expect(s.problems.every((p) => p.severity === "warn" && p.fix)).toBe(true);
    expect(s.problems[0]!.fix).toMatch(/Message Content Intent/);
  });

  it("429 and network failures are explained, not thrown", async () => {
    const limited = await discordSetupStatus({
      token: TOKEN,
      fetcher: fakeDiscord({ "/users/@me": [429, { retry_after: 3 }] }).fetcher,
    });
    expect(limited.problems[0]?.code).toBe("rate-limited");
    const down = await discordSetupStatus({
      token: TOKEN,
      fetcher: (async () => {
        throw new Error("getaddrinfo ENOTFOUND discord.com");
      }) as typeof fetch,
    });
    expect(down.ok).toBe(false);
    expect(down.problems[0]?.code).toBe("network");
    expect(down.problems[0]?.message).toMatch(/ENOTFOUND/);
  });

  it("never echoes the token in results", async () => {
    const s = await discordSetupStatus({
      token: TOKEN,
      fetcher: fakeDiscord({ "/users/@me": [401, {}] }).fetcher,
    });
    expect(JSON.stringify(s)).not.toContain(TOKEN.split(".")[2]);
  });
});

describe("discordGuildChannels", () => {
  it("lists text / announcement / forum channels with their category, skips voice + categories", async () => {
    const d = fakeDiscord({
      "/guilds/1100000000000000002/channels": [
        200,
        [
          { id: "10", name: "Info", type: 4, position: 0 },
          { id: "11", name: "welcome", type: 0, parent_id: "10", position: 0 },
          { id: "12", name: "announcements", type: 5, parent_id: "10", position: 1 },
          { id: "13", name: "Lounge", type: 2, position: 2 },
          { id: "14", name: "signals", type: 0, position: 3 },
        ],
      ],
    });
    const r = await discordGuildChannels({
      token: TOKEN,
      guildId: "1100000000000000002",
      fetcher: d.fetcher,
    });
    expect(r.ok).toBe(true);
    expect(r.channels.map((c) => [c.name, c.type, c.parent])).toEqual([
      ["signals", "text", null],
      ["welcome", "text", "Info"],
      ["announcements", "announcement", "Info"],
    ]);
  });

  it("403 (bot can't see the server) and bad ids are explained", async () => {
    const r = await discordGuildChannels({
      token: TOKEN,
      guildId: "1100000000000000002",
      fetcher: fakeDiscord({
        "/guilds/1100000000000000002/channels": [403, { message: "Missing Access" }],
      }).fetcher,
    });
    expect(r.ok).toBe(false);
    expect(r.problem?.code).toBe("forbidden");
    const bad = await discordGuildChannels({ token: TOKEN, guildId: "../../users/@me" });
    expect(bad.ok).toBe(false);
  });
});

describe("server list under Discord's rate limit", () => {
  it("retries a 429 once after retry_after, then reports the servers", async () => {
    let n = 0;
    const d = fakeDiscord({ "/users/@me": ME, "/oauth2/applications/@me": APP_OK });
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/users/@me/guilds")) {
        n++;
        return n === 1
          ? new Response(
              JSON.stringify({
                message: "You are being rate limited.",
                retry_after: 0.1,
                global: false,
              }),
              { status: 429 },
            )
          : new Response(
              JSON.stringify([{ id: "1100000000000000002", name: "KinglyVault", icon: null }]),
              { status: 200 },
            );
      }
      return d.fetcher(input, init);
    }) as typeof fetch;
    const s = await discordSetupStatus({ token: TOKEN, fetcher });
    expect(n).toBe(2);
    expect(s.guildsKnown).toBe(true);
    expect(s.guilds.map((g) => g.name)).toEqual(["KinglyVault"]);
    expect(s.problems.map((p) => p.code)).not.toContain("no-guilds");
  });

  it("a later 429 falls back to the last good list instead of 'not in any server'", async () => {
    const ok = fakeDiscord({
      "/users/@me": ME,
      "/oauth2/applications/@me": APP_OK,
      "/users/@me/guilds": [200, [{ id: "1100000000000000002", name: "KinglyVault", icon: null }]],
    });
    await discordSetupStatus({ token: TOKEN, fetcher: ok.fetcher });
    const limited = fakeDiscord({
      "/users/@me": ME,
      "/oauth2/applications/@me": APP_OK,
      "/users/@me/guilds": [429, { retry_after: 30 }],
    });
    const s = await discordSetupStatus({ token: TOKEN, fetcher: limited.fetcher });
    expect(s.guildsKnown).toBe(true);
    expect(s.guilds.map((g) => g.name)).toEqual(["KinglyVault"]);
    expect(s.problems.map((p) => p.code)).not.toContain("no-guilds");
  });

  it("unknown list (429, nothing cached) is reported as unknown, not as 'no servers'", async () => {
    const s = await discordSetupStatus({
      token: TOKEN,
      fetcher: fakeDiscord({
        "/users/@me": ME,
        "/oauth2/applications/@me": APP_OK,
        "/users/@me/guilds": [429, { retry_after: 30 }],
      }).fetcher,
    });
    expect(s.guildsKnown).toBe(false);
    expect(s.guilds).toEqual([]);
    expect(s.problems.map((p) => p.code)).not.toContain("no-guilds");
  });
});
