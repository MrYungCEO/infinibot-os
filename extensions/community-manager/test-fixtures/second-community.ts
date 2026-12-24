/**
 * Shared fixture for the "second community" end-to-end test and the UI harness: two unrelated
 * Discord servers (each answering only its own fake bot token), a fake plugin host with the
 * methods index.ts calls, and a redactor. Nothing here talks to Discord.
 */

import { P } from "../src/features.js";
import { sandboxRest } from "../src/setup.js";

// Fake tokens (shape-valid, never real).
export const TOKEN_ACME = [btoa("1400000000000000000").replace(/=+$/, ""), "x".repeat(6), "x".repeat(38)].join(".");
export const TOKEN_RIVER = [btoa("1500000000000000000").replace(/=+$/, ""), "x".repeat(6), "x".repeat(38)].join(".");

export type Guild = {
  id: string;
  name: string;
  botId: string;
  botRole: string;
  channels: Array<{ id: string; name: string }>;
  roles: Array<{ id: string; name: string; position: number; permissions?: string; managed?: boolean }>;
};

const everyone = (P.view | P.send | P.embed | P.history).toString();
const botPerms = (
  P.manageRoles | P.manageMessages | P.moderate | P.kick | P.ban | P.createPrivateThreads | P.sendInThreads | P.manageThreads | P.manageChannels | P.mentionEveryone | P.view | P.send | P.embed | P.history
).toString();

export const ACME: Guild = {
  id: "900000000000000001",
  name: "Acme Community",
  botId: "1400000000000000000",
  botRole: "2999",
  channels: [
    { id: "1001", name: "start-here" },
    { id: "1002", name: "support" },
    { id: "1003", name: "onboarding-desk" },
    { id: "1004", name: "mod-log" },
    { id: "1005", name: "announcements" },
  ],
  roles: [
    { id: "900000000000000001", name: "@everyone", position: 0, permissions: everyone },
    { id: "2001", name: "Unverified", position: 1 },
    { id: "2002", name: "Verified", position: 2 },
    { id: "2999", name: "Acme Bot", position: 9, permissions: botPerms, managed: true },
  ],
};

// Deliberately different names than any template default, so nothing can be "assumed".
export const RIVER: Guild = {
  id: "950000000000000001",
  name: "Riverbend Book Club",
  botId: "1500000000000000000",
  botRole: "6999",
  channels: [
    { id: "5101", name: "club-rules" },
    { id: "5102", name: "say-hello" },
    { id: "5103", name: "club-news" },
    { id: "5104", name: "ask-a-librarian" },
    { id: "5105", name: "help-desk" },
    { id: "5106", name: "volunteer-room" },
    { id: "5107", name: "mod-notes" },
    { id: "5108", name: "bot-sandbox" },
    { id: "5109", name: "monthly-pick" },
  ],
  roles: [
    { id: "950000000000000001", name: "@everyone", position: 0, permissions: everyone },
    { id: "6001", name: "Newcomer", position: 1 },
    { id: "6002", name: "Reader", position: 2 },
    { id: "6003", name: "Librarian", position: 3 },
    { id: "6004", name: "Shelf Keeper", position: 4 },
    { id: "6005", name: "Book Picker", position: 5 },
    { id: "6999", name: "Riverbend Helper", position: 9, permissions: botPerms, managed: true },
  ],
};

const BY_TOKEN: Record<string, Guild> = { [TOKEN_ACME]: ACME, [TOKEN_RIVER]: RIVER };

export type Call = { guild: string; fn: string; args: unknown[] };

/** One fake Discord that answers per bot token (each bot only sees its own server). */
export function fakeDiscord() {
  const calls: Call[] = [];
  const { rest: sandbox } = sandboxRest();
  const guildOf = (o: unknown): Guild => {
    const t = typeof o === "string" ? o : (o as { botToken?: string })?.botToken ?? "";
    const g = BY_TOKEN[t];
    if (!g) throw new Error("Discord API error 401: Unauthorized");
    return g;
  };
  let n = 0;
  const own: Record<string, (...a: any[]) => Promise<unknown>> = {
    getCurrentUser: async (t: unknown) => {
      const g = guildOf(t);
      return { id: g.botId, username: `${g.name} Helper`, globalName: null, avatar: null, bot: true };
    },
    getCurrentApplication: async (t: unknown) => {
      const g = guildOf(t);
      return { id: g.botId, name: `${g.name} Helper`, flags: (1 << 14) | (1 << 18), botPublic: false, botRequireCodeGrant: false, approximateGuildCount: 1 };
    },
    listBotGuilds: async (t: unknown) => {
      const g = guildOf(t);
      return [{ id: g.id, name: g.name, icon: null, owner: false, permissions: (BigInt(everyone) | BigInt(botPerms)).toString(), memberCount: g === RIVER ? 214 : 13639 }];
    },
    listChannels: async (o: unknown) => guildOf(o).channels.map((c) => ({ ...c, type: 0, position: 0, parentId: null, overwrites: [] })),
    listRoles: async (o: unknown) => guildOf(o).roles.map((r) => ({ color: 0, mentionable: false, managed: false, permissions: "0", ...r })),
    getMember: async (o: unknown, id: string) => {
      const g = guildOf(o);
      return id === g.botId
        ? { id, username: "bot", discriminator: "0", nick: null, roles: [g.botRole], joinedAt: "", avatar: null }
        : { id, username: "member", discriminator: "0", nick: null, roles: [], joinedAt: "", avatar: null };
    },
    createChannel: async (o: unknown, input: { name: string }) => {
      calls.push({ guild: guildOf(o).id, fn: "createChannel", args: [input] });
      return { id: `77${++n}`, name: input.name, type: 0, parentId: null };
    },
    createRole: async (o: unknown, input: { name: string }) => {
      calls.push({ guild: guildOf(o).id, fn: "createRole", args: [input] });
      return { id: `88${++n}`, name: input.name, position: 1 };
    },
  };
  const rest = new Proxy(own, {
    get: (t, p: string) =>
      p in t
        ? t[p]
        : async (...args: unknown[]) => {
            calls.push({ guild: guildOf(args[0]).id, fn: p, args: args.slice(1) });
            return (sandbox as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[p]!(...args);
          },
  });
  return { rest, calls };
}

/** A fake plugin host: the methods index.ts calls, nothing more. */
export function fakeHost(stateDir: string) {
  let cfg: Record<string, any> = { plugins: { entries: { discord: { enabled: true } } } };
  const methods = new Map<string, (opts: any) => unknown>();
  const services: Array<{ start: () => void; stop: () => void }> = [];
  const alerts: Array<{ title: string; body: string }> = [];
  const api = {
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    runtime: {
      state: { resolveStateDir: () => stateDir },
      config: {
        loadConfig: () => structuredClone(cfg),
        writeConfigFile: async (next: Record<string, any>) => {
          cfg = structuredClone(next);
        },
      },
      host: {
        approvals: { create: () => ({ id: "ap-1" }), list: () => [], onEvent: () => () => {} },
        alertOwner: async (a: { title: string; body: string }) => {
          alerts.push(a);
        },
      },
    },
    registerGatewayMethod: (m: string, fn: (opts: any) => unknown) => methods.set(m, fn),
    registerTool: () => {},
    registerSetupCheck: () => {},
    registerService: (s: { start: () => void; stop: () => void }) => services.push(s),
  };
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const fn = methods.get(method);
    if (!fn) throw new Error(`not registered: ${method}`);
    let out: { ok: boolean; payload: any; error: any } = { ok: false, payload: undefined, error: "no response" };
    await fn({ params, respond: (ok: boolean, payload?: unknown, error?: unknown) => (out = { ok, payload, error }), client: null, req: {}, context: {} });
    return out;
  };
  return { api, call, services, alerts, config: () => cfg };
}

/** Deep copy with every token / secret-looking value replaced. */
export function redact<T>(v: T): T {
  return JSON.parse(
    JSON.stringify(v, (k, x) => {
      if (typeof x === "string" && /token|secret|password|apikey/i.test(k)) return x ? "[redacted]" : x;
      if (typeof x === "string" && (x === TOKEN_ACME || x === TOKEN_RIVER)) return "[redacted]";
      return x;
    }),
  );
}

export const RIVER_QUESTIONS = [
  {
    id: "reader",
    label: "What brings you to the club?",
    type: "single",
    weight: 70,
    options: [
      { value: "read", label: "Reading along each month", points: 60, offer: "monthly-pick" },
      { value: "help", label: "Helping run the club", points: 90, offer: "volunteer" },
      { value: "lurk", label: "Just looking around", points: 20, offer: "monthly-pick" },
    ],
  },
  {
    id: "found",
    label: "How did you find us?",
    type: "single",
    weight: 30,
    options: [
      { value: "library", label: "The public library", points: 60 },
      { value: "friend", label: "A friend", points: 50 },
      { value: "other", label: "Somewhere else", points: 20 },
    ],
  },
];

export const RIVER_WELCOME_DM =
  "Hi {name}, welcome to {server}! We read one book a month and meet on the last Sunday. Start with {offers}. Questions? Ask in #ask-a-librarian.";
export const RIVER_GREETING = "New here? Read #club-rules, then tell us the last book you loved in #say-hello.";

