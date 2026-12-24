import type { CDPSession, Page } from "playwright-core";

/**
 * Screenshots that work on BACKGROUND tabs of a real Chrome.
 *
 * Playwright's page.screenshot() waits for document.fonts.ready and a
 * requestAnimationFrame in the page. Chrome throttles (or freezes) hidden tabs,
 * so for a tab the person isn't looking at that wait never ends ("waiting for
 * fonts…" until the 30 s timeout). Page.captureScreenshot straight over CDP
 * renders from the compositor surface and needs neither, so it goes first;
 * Playwright's screenshot is the fallback, and bringing the tab to the front —
 * which steals the person's focus — is the very last resort.
 */

export type BackgroundSafeScreenshotOptions = {
  type?: "png" | "jpeg";
  fullPage?: boolean;
  /** Budget per attempt (ms). */
  timeoutMs?: number;
  /** Allow page.bringToFront() as the last attempt (default true). */
  allowBringToFront?: boolean;
  /** Headless managed Chrome: front first, it never paints background tabs. */
  preferFront?: boolean;
};

export type ScreenshotAttempt = "cdp" | "playwright" | "front";

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Invalidate paint once (a throw-away caret-color rule, as Playwright's own
 * screenshot prep does) so the compositor has a fresh frame to hand over;
 * chrome.debugger's capture otherwise waits until something repaints.
 */
const NUDGE_FRAME = `new Promise((resolve) => {
  const style = document.createElement("style");
  style.textContent = "*{caret-color:transparent !important}";
  (document.head || document.documentElement).appendChild(style);
  const done = (painted) => { style.remove(); resolve(painted); };
  requestAnimationFrame(() => done(true));
  setTimeout(() => done(false), 300);
})`;

async function cdpCapture(
  page: Page,
  opts: { type: "png" | "jpeg"; fullPage: boolean },
): Promise<Buffer> {
  const session: CDPSession = await page.context().newCDPSession(page);
  try {
    // Wake a frozen / throttled background tab and pretend it has focus.
    await session.send("Page.setWebLifecycleState", { state: "active" }).catch(() => {});
    await session.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
    // Always pass an explicit clip (like Playwright does): without one Chrome
    // waits for a fresh compositor frame, which a background tab may never
    // produce.
    const metrics = (await session.send("Page.getLayoutMetrics")) as {
      cssContentSize?: { width: number; height: number };
      contentSize?: { width: number; height: number };
      cssVisualViewport?: {
        pageX: number;
        pageY: number;
        clientWidth: number;
        clientHeight: number;
      };
      cssLayoutViewport?: {
        pageX: number;
        pageY: number;
        clientWidth: number;
        clientHeight: number;
      };
    };
    const viewport = metrics.cssVisualViewport ?? metrics.cssLayoutViewport;
    const content = metrics.cssContentSize ?? metrics.contentSize;
    const clip =
      opts.fullPage && content?.width && content?.height
        ? {
            x: 0,
            y: 0,
            width: Math.ceil(content.width),
            height: Math.min(Math.ceil(content.height), 16_384),
            scale: 1,
          }
        : viewport?.clientWidth && viewport?.clientHeight
          ? {
              x: viewport.pageX,
              y: viewport.pageY,
              width: viewport.clientWidth,
              height: viewport.clientHeight,
              scale: 1,
            }
          : undefined;
    // Nudge one compositor frame (capped): chrome.debugger's capture waits
    // for a fresh frame, and an idle tab may not produce one on its own.
    await session
      .send("Runtime.evaluate", {
        expression: NUDGE_FRAME,
        awaitPromise: true,
        returnByValue: true,
      })
      .catch(() => {});
    const result = (await session.send("Page.captureScreenshot", {
      format: opts.type,
      ...(opts.type === "jpeg" ? { quality: 85 } : {}),
      fromSurface: true,
      captureBeyondViewport: Boolean(opts.fullPage && clip),
      ...(clip ? { clip } : {}),
    })) as { data?: string };
    if (!result?.data) throw new Error("Page.captureScreenshot returned no image");
    return Buffer.from(result.data, "base64");
  } finally {
    await session.detach().catch(() => {});
  }
}

/** Start the Playwright capture this long after CDP if CDP hasn't answered. */
const RACE_HEAD_START_MS = 1_200;

export async function captureBackgroundSafeScreenshot(
  page: Page,
  options: BackgroundSafeScreenshotOptions = {},
): Promise<{ buffer: Buffer; via: ScreenshotAttempt }> {
  const type = options.type ?? "png";
  const fullPage = Boolean(options.fullPage);
  const budget = Math.max(1_000, options.timeoutMs ?? 8_000);
  const errors: string[] = [];
  const note = (attempt: ScreenshotAttempt, err: unknown) =>
    errors.push(`${attempt}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
  const front = async () => {
    await withTimeout(page.bringToFront(), 3_000, "bringToFront").catch(() => {});
    const buffer = await page.screenshot({ type, fullPage, timeout: budget });
    return { buffer, via: "front" as const };
  };
  if (options.preferFront) {
    try {
      return await front();
    } catch (err) {
      note("front", err);
    }
  }
  // CDP first; if it hasn't answered after a head start, race Playwright's
  // capture alongside it and take whichever lands first.
  const cdp = withTimeout(cdpCapture(page, { type, fullPage }), budget, "CDP screenshot").then(
    (buffer) => ({ buffer, via: "cdp" as const }),
  );
  const playwright = new Promise<{ buffer: Buffer; via: ScreenshotAttempt }>((resolve, reject) => {
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      page
        .screenshot({ type, fullPage, timeout: budget })
        .then((buffer) => resolve({ buffer, via: "playwright" }), reject);
    };
    const timer = setTimeout(start, RACE_HEAD_START_MS);
    timer.unref?.();
    cdp.then(
      () => clearTimeout(timer),
      () => {
        clearTimeout(timer);
        start();
      },
    );
  });
  try {
    return await Promise.any([cdp, playwright]);
  } catch (err) {
    const reasons = err instanceof AggregateError ? err.errors : [err];
    note("cdp", reasons[0]);
    if (reasons[1]) note("playwright", reasons[1]);
  }
  if (options.allowBringToFront !== false && !options.preferFront) {
    try {
      return await front();
    } catch (err) {
      note("front", err);
    }
  }
  throw new Error(`Screenshot failed (${errors.join("; ")})`);
}
