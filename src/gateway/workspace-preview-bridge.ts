/**
 * Workspace preview bridge — how the workspace agent's preview_* tools reach
 * the preview iframe the owner is looking at.
 *
 *   agent tool → callWorkspacePreview() → dispatchToUI("workspace_preview", op)
 *   → the open Workspace UI tab → postMessage into the preview iframe
 *   (workspace/preview-control.ts) → result back the same way.
 *
 * With no UI tab open (or on timeout) screenshot / console / dom fall back to a
 * headless Chrome on the same preview URL, so the agent can still check its work.
 */
import fs from "node:fs";

import { resolveGatewayPort, resolveStateDir } from "../config/paths.js";
import { getDirectoryStore } from "../directories/store.js";
import { getWorkspaceDevServerManager } from "../workspace/dev-server-manager.js";
import { dispatchToUI } from "./server-methods/ui-control.js";

const WORKSPACE_SESSION_RE = /^agent:[^:]+:workspace-(.+)$/i;

export const WORKSPACE_PREVIEW_VIEW = "workspace_preview";

export function workspaceDirectoryIdFromSession(
  sessionKey: string | null | undefined,
): string | undefined {
  return WORKSPACE_SESSION_RE.exec((sessionKey ?? "").trim())?.[1];
}

/** Extra system prompt for workspace (app builder) agent turns. */
export const WORKSPACE_AGENT_PROMPT = [
  "You are the App Builder agent: you build and edit the project open in the owner's App Builder page. The owner watches a LIVE preview next to this chat and sees every tool call you make.",
  "Preview tools (they act on the owner's preview pane): preview_reload, preview_navigate(path), preview_highlight(selector,label), preview_click(selector), preview_type(selector,text), preview_scroll(selector|direction), preview_screenshot(), preview_console(), preview_dom(selector).",
  "Workflow: edit files (the preview reloads by itself) -> preview_screenshot to LOOK at the result and fix what is wrong -> preview_console to catch script errors -> preview_highlight the element you changed with a short label so the owner sees it. Keep replies short; the tool cards already show what you did.",
].join("\n");

export type PreviewCallResult = {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: string;
  via?: "ui" | "headless";
};

function localPreviewUrl(directoryId: string, route?: string): string | null {
  const entry = getDirectoryStore(resolveStateDir()).get(directoryId);
  if (!entry) return null;
  const rec = getWorkspaceDevServerManager().get(directoryId) as
    | { status?: string; port?: number }
    | undefined;
  if (rec?.status === "ready" && typeof rec.port === "number") {
    return `http://127.0.0.1:${rec.port}/${(route ?? "").replace(/^\/+/, "")}`;
  }
  const rel = (route ?? "index.html").replace(/^\/+/, "") || "index.html";
  return `http://127.0.0.1:${resolveGatewayPort()}/api/workspace/preview/${encodeURIComponent(directoryId)}/${rel}`;
}

function findChrome(): string | undefined {
  for (const p of [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/brave-browser",
  ]) {
    if (p && fs.existsSync(p)) return p;
  }
  return undefined;
}

async function headless(
  directoryId: string,
  op: string,
  args: Record<string, unknown>,
): Promise<PreviewCallResult> {
  const url = localPreviewUrl(directoryId, typeof args.path === "string" ? args.path : undefined);
  if (!url) return { ok: false, error: "workspace not found" };
  if (op !== "screenshot" && op !== "console" && op !== "dom") {
    return {
      ok: true,
      via: "headless",
      data: {
        note: "No App Builder tab is open, so nothing was shown to the owner. The change is saved on disk.",
      },
    };
  }
  const exe = findChrome();
  if (!exe) return { ok: false, error: "no UI tab is open and no headless Chrome is available" };
  const pptr = (await import("puppeteer-core")).default;
  const browser = await pptr.launch({
    executablePath: exe,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({
      width: Number(args.width) || 1280,
      height: Number(args.height) || 800,
    });
    const logs: Array<{ level: string; text: string }> = [];
    page.on("console", (m) => {
      if (m.type() === "error" || m.type() === "warn")
        logs.push({ level: m.type(), text: m.text().slice(0, 600) });
    });
    page.on("pageerror", (e) =>
      logs.push({ level: "error", text: String((e as Error).message).slice(0, 600) }),
    );
    await page.goto(url, { waitUntil: "networkidle2", timeout: 15_000 }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 400));
    if (op === "console")
      return { ok: true, via: "headless", data: { entries: logs.slice(-30), count: logs.length } };
    if (op === "dom") {
      const sel = typeof args.selector === "string" ? args.selector : "";
      const data = await page.evaluate((s) => {
        const el = s ? document.querySelector(s) : document.body;
        return el
          ? {
              html: el.outerHTML.slice(0, 4000),
              text: ((el as HTMLElement).innerText ?? "").slice(0, 1500),
            }
          : null;
      }, sel);
      return data
        ? { ok: true, via: "headless", data }
        : { ok: false, via: "headless", error: `no element matches ${sel}` };
    }
    const buf = (await page.screenshot({ type: "png" })) as Buffer;
    return {
      ok: true,
      via: "headless",
      data: {
        dataUrl: `data:image/png;base64,${Buffer.from(buf).toString("base64")}`,
        logs: logs.slice(-10),
      },
    };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** Ops the headless render can answer on its own (read-only views of the page). */
const HEADLESS_READ_OPS = new Set(["screenshot", "console", "dom"]);

/**
 * When the UI path fails, may the headless render answer instead? Read ops
 * (screenshot / console / dom) always may: the agent needs to SEE the page
 * whether or not a Workspace tab is open, on the preview page or able to
 * snapshot it (no tab, another tab answered "view not registered", preview off,
 * the in-page snapshot failed). Interactive ops only when no tab could take it.
 */
export function shouldFallBackToHeadless(op: string, uiError: string): boolean {
  if (HEADLESS_READ_OPS.has(op)) return true;
  return (
    !uiError ||
    /no UI client|not connected|not initialized|timed out|timeout|unknown view|view not registered|no workspace/i.test(
      uiError,
    )
  );
}

export async function callWorkspacePreview(
  sessionKey: string | undefined,
  op: string,
  args: Record<string, unknown> = {},
): Promise<PreviewCallResult> {
  const directoryId = workspaceDirectoryIdFromSession(sessionKey);
  if (!directoryId)
    return { ok: false, error: "preview tools only work inside an App Builder agent session" };
  // The owner's tab first: it renders exactly what they see (incl. highlights).
  // Screenshots prefer the headless render when no tab answers.
  const res = await dispatchToUI(
    WORKSPACE_PREVIEW_VIEW,
    op,
    { ...args, directoryId },
    { timeoutMs: op === "screenshot" ? 12_000 : 8_000 },
  ).catch((err: unknown) => ({ ok: false, error: String((err as Error)?.message ?? err) }));
  if (res.ok) {
    const payload = (res as { payload?: unknown }).payload;
    const inner = (payload && typeof payload === "object" ? payload : {}) as Record<
      string,
      unknown
    >;
    return { ok: true, via: "ui", data: inner };
  }
  const err = String(res.error ?? "");
  if (shouldFallBackToHeadless(op, err)) {
    try {
      return await headless(directoryId, op, args);
    } catch (e) {
      return {
        ok: false,
        error: `${err || "no UI tab"}; headless fallback failed: ${(e as Error).message}`,
      };
    }
  }
  return { ok: false, via: "ui", error: err };
}
