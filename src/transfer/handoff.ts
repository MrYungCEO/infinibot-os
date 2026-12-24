/**
 * "Stop Infinitrade on the old PC" — the sending side of a MOVE.
 *
 * One Telegram login (MTProto auth key) used by two PCs at once can be killed
 * by Telegram (AUTH_KEY_DUPLICATED), and both copiers would trade every call.
 * So a move pauses the copier here (kill switch) and disconnects its Telegram
 * client WITHOUT logging out, right before the receiver applies the bundle; if
 * the receiver fails, it is resumed here again.
 *
 * Uses the plugin's own RPC (infinitrade.copier.handoff.*, Infinitrade
 * 2026.11.19+) in-process; older plugins get the persisted marker file (honoured
 * from 2026.11.19 on) + the kill switch.
 */
import fs from "node:fs";
import path from "node:path";

type Handler = (opts: {
  req: { id: string; method: string; params: Record<string, unknown> };
  params: Record<string, unknown>;
  respond: (ok: boolean, data?: unknown, err?: { message?: string }) => void;
  client: null;
  isWebchatConnect: () => boolean;
  context: Record<string, unknown>;
}) => unknown;

export type HandoffResult = {
  ok: boolean;
  /** plugin = the plugin's own handoff RPC; fallback = marker + kill switch (older plugin); none = no Infinitrade here. */
  method: "plugin" | "fallback" | "none";
  detail: string;
};

async function call(
  method: string,
  params: Record<string, unknown>,
): Promise<{ ok: boolean; data?: unknown; error?: string } | null> {
  let handlers: Record<string, Handler | undefined> = {};
  try {
    const { getPluginGatewayHandlers } = await import("../plugins/runtime.js");
    handlers = getPluginGatewayHandlers() as unknown as Record<string, Handler | undefined>;
  } catch {
    return null;
  }
  const h = handlers[method];
  if (!h) return null;
  return new Promise((resolve) => {
    let done = false;
    const t = setTimeout(() => {
      if (!done) resolve({ ok: false, error: "timed out" });
      done = true;
    }, 20_000);
    t.unref?.();
    Promise.resolve(
      h({
        req: { id: `transfer-handoff-${Date.now()}`, method, params },
        params,
        client: null,
        isWebchatConnect: () => false,
        context: {},
        respond: (ok, data, err) => {
          if (done) return;
          done = true;
          clearTimeout(t);
          resolve({ ok, data, error: err?.message });
        },
      }),
    ).catch((e: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      resolve({ ok: false, error: String(e) });
    });
  });
}

function markerPath(stateDir: string) {
  return path.join(stateDir, "plugin-data", "infinitrade", "copier", "handoff.json");
}

export function hasInfinitrade(stateDir: string): boolean {
  return fs.existsSync(path.join(stateDir, "plugin-data", "infinitrade", "copier"));
}

export async function stopInfinitradeHere(stateDir: string, to?: string): Promise<HandoffResult> {
  if (!hasInfinitrade(stateDir))
    return { ok: true, method: "none", detail: "Infinitrade isn't set up on this PC" };
  const r = await call("infinitrade.copier.handoff.stop", {
    to,
    reason: `moved to ${to ?? "another PC"}`,
  });
  if (r?.ok)
    return {
      ok: true,
      method: "plugin",
      detail: "copier paused and Telegram disconnected here (still logged in)",
    };
  // Older plugin: the marker keeps Telegram off after the next start; the kill switch pauses copying now.
  try {
    fs.writeFileSync(
      markerPath(stateDir),
      JSON.stringify({ at: new Date().toISOString(), to, killedByHandoff: true }, null, 2),
      { mode: 0o600 },
    );
  } catch (e) {
    return {
      ok: false,
      method: "fallback",
      detail: `couldn't pause Infinitrade here: ${String(e)}`,
    };
  }
  const k = await call("infinitrade.copier.kill.engage", {
    reason: `moved to ${to ?? "another PC"}`,
  });
  return {
    ok: Boolean(k?.ok),
    method: "fallback",
    detail: k?.ok
      ? "copying paused here (kill switch); update Infinitrade on this PC to also disconnect its Telegram"
      : `couldn't pause the copier here (${k?.error ?? "Infinitrade not loaded"}) — pause it by hand`,
  };
}

/** Undo (the receiver failed): copier back on, Telegram reconnected. */
export async function resumeInfinitradeHere(stateDir: string): Promise<HandoffResult> {
  if (!hasInfinitrade(stateDir)) return { ok: true, method: "none", detail: "" };
  // handoff.undo only releases a kill switch the handoff itself engaged.
  const res = await call("infinitrade.copier.handoff.undo", {});
  if (res?.ok) return { ok: true, method: "plugin", detail: "copier back on here" };
  // Older plugin: drop the marker; its kill switch needs a person to release.
  fs.rmSync(markerPath(stateDir), { force: true });
  return {
    ok: false,
    method: "fallback",
    detail:
      "Infinitrade's pause marker was removed; release the kill switch in Signal Copier to copy here again",
  };
}
