import { expect, test, vi } from "vitest";
import { runToolCallOnce } from "./tool-call-replay.js";

const invoke = (h: ReturnType<typeof runToolCallOnce>, params: object) => {
  const respond = vi.fn();
  return { respond, done: h({ params, respond } as never) };
};

test("a call id runs once; a replay gets the running call's result", async () => {
  let finish!: () => void;
  const run = vi.fn(async ({ respond }: any) => {
    await new Promise<void>((r) => (finish = r));
    respond(true, { sent: 1 });
  });
  const h = runToolCallOnce("t1", run);
  const a = invoke(h, { callId: "x" });
  const b = invoke(h, { callId: "x", replay: true });
  finish();
  await Promise.all([a.done, b.done]);
  expect(run).toHaveBeenCalledTimes(1);
  expect(b.respond).toHaveBeenCalledWith(true, { sent: 1 });
});

test("an unknown replay is refused, not run", async () => {
  const run = vi.fn();
  const c = invoke(runToolCallOnce("t2", run), { callId: "y", replay: true });
  await c.done;
  expect(run).not.toHaveBeenCalled();
  expect(c.respond.mock.calls[0]![2].code).toBe("REPLAY_UNKNOWN");
});

test("calls without an id are untouched; a throwing run still answers replays", async () => {
  const run = vi.fn(({ respond }: any) => respond(true));
  const h = runToolCallOnce("t3", run);
  await invoke(h, {}).done;
  await invoke(h, {}).done;
  expect(run).toHaveBeenCalledTimes(2);
  const bad = runToolCallOnce("t4", () => {
    throw new Error("boom");
  });
  await expect(invoke(bad, { callId: "z" }).done).rejects.toThrow("boom");
  const again = invoke(bad, { callId: "z", replay: true });
  await again.done;
  expect(again.respond.mock.calls[0]![0]).toBe(false);
});
