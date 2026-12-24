/**
 * chat.history must answer even when the model catalog never settles. The
 * catalog only refines the default thinking level; a wedged catalog build
 * used to leave every chat.history pending, so chat pages loaded no history.
 */
import { describe, expect, it, vi } from "vitest";

const transcript = [
  { role: "user", content: [{ type: "text", text: "first" }], timestamp: 1 },
  { role: "assistant", content: [{ type: "text", text: "second" }], timestamp: 2 },
  { role: "user", content: [{ type: "text", text: "third" }], timestamp: 3 },
];

vi.mock("../session-utils.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../session-utils.js")>();
  return {
    ...actual,
    loadSessionEntryReadonly: () => ({
      cfg: {},
      storePath: "/tmp/sessions.json",
      entry: { sessionId: "s1", updatedAt: 1 },
    }),
  };
});
vi.mock("../session-utils.fs.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../session-utils.fs.js")>()),
  readSessionMessagesPage: (
    _s: string,
    _p: string,
    _f: unknown,
    o: { limit: number; beforeIndex?: number },
  ) => {
    const end =
      typeof o.beforeIndex === "number"
        ? Math.min(transcript.length, o.beforeIndex)
        : transcript.length;
    const start = Math.max(0, end - o.limit);
    return { messages: transcript.slice(start, end), total: transcript.length, start, end };
  },
}));
vi.mock("./chat-queue.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./chat-queue.js")>()),
  bindChatQueue: () => undefined,
}));

const { chatHandlers, HISTORY_CATALOG_WAIT_MS } = await import("./chat.js");

describe("chat.history with a wedged model catalog", () => {
  it("returns the full transcript in order without waiting on the catalog", async () => {
    const neverSettles = () => new Promise<never>(() => {});
    const params = { sessionKey: "agent:main:main", limit: 10_000 };
    const t0 = Date.now();
    const out = await new Promise<{ ok: boolean; payload?: any }>((resolve) => {
      void chatHandlers["chat.history"]({
        req: { id: "h1", method: "chat.history", params } as never,
        params,
        client: null,
        isWebchatConnect: () => false,
        respond: (ok: boolean, payload?: unknown) => resolve({ ok, payload }),
        context: { loadGatewayModelCatalog: neverSettles } as never,
      });
    });
    expect(Date.now() - t0).toBeLessThan(HISTORY_CATALOG_WAIT_MS + 1000);
    expect(out.ok).toBe(true);
    expect(out.payload.messages.map((m: any) => m.content[0].text)).toEqual([
      "first",
      "second",
      "third",
    ]);
    expect(out.payload).toMatchObject({ total: 3, startIndex: 0, hasMore: false });
    expect(out.payload.thinkingLevel).toBe("off");
  });

  it("chat.history.message returns one full message by absolute index", async () => {
    const call = (params: Record<string, unknown>) =>
      new Promise<{ ok: boolean; payload?: any }>((resolve) => {
        void chatHandlers["chat.history.message"]({
          req: { id: "m1", method: "chat.history.message", params } as never,
          params,
          client: null,
          isWebchatConnect: () => false,
          respond: (ok: boolean, payload?: unknown) => resolve({ ok, payload }),
          context: {} as never,
        });
      });
    const one = await call({ sessionKey: "agent:main:main", index: 1 });
    expect(one.ok).toBe(true);
    expect(one.payload.message.content[0].text).toBe("second");
    const bad = await call({ sessionKey: "agent:main:main" });
    expect(bad.ok).toBe(false);
  });
});
