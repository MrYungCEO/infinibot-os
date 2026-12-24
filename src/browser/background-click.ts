import type { Locator, Page } from "playwright-core";

/**
 * Clicks that work in a BACKGROUND tab of a real Chrome.
 *
 * Chrome produces no frames for a hidden tab, so Playwright's actionability
 * check (IntersectionObserver based) keeps reporting "element is outside of
 * the viewport" and the click retries until it times out. Layout still works
 * in a hidden tab, so: scroll the element to the centre, hit-test its centre
 * with elementFromPoint, then
 *   - hit lands on the element → real mouse click with `force` (skips only
 *     the frame-dependent checks; coordinates are verified above);
 *   - anything else covers it → DOM `el.click()` on the element itself, never
 *     a click on whatever happens to sit at those coordinates.
 */

export type BackgroundClickOptions = {
  timeout: number;
  button?: "left" | "right" | "middle";
  modifiers?: Array<"Alt" | "Control" | "ControlOrMeta" | "Meta" | "Shift">;
  doubleClick?: boolean;
};

export async function isPageHidden(page: Page): Promise<boolean> {
  let evaluate: Promise<boolean>;
  try {
    evaluate = page.evaluate(() => document.visibilityState === "hidden");
  } catch {
    return false;
  }
  const timeout = new Promise<boolean>((resolve) => {
    const t = setTimeout(() => resolve(false), 1_500);
    t.unref?.();
  });
  return await Promise.race([evaluate.catch(() => false), timeout]);
}

export async function clickInBackground(
  locator: Locator,
  opts: BackgroundClickOptions,
): Promise<"mouse" | "dom"> {
  const hit = await locator.evaluate(
    (el) => {
      el.scrollIntoView({ block: "center", inline: "center" });
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return false;
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(top && (top === el || el.contains(top)));
    },
    undefined,
    { timeout: opts.timeout },
  );
  if (hit) {
    const clickOpts = {
      timeout: opts.timeout,
      force: true,
      button: opts.button,
      modifiers: opts.modifiers,
    };
    if (opts.doubleClick) await locator.dblclick(clickOpts);
    else await locator.click(clickOpts);
    return "mouse";
  }
  await locator.evaluate(
    (el, dbl) => {
      if (dbl) {
        el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      } else if (el instanceof HTMLElement) {
        el.click();
      } else {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      }
    },
    Boolean(opts.doubleClick),
    { timeout: opts.timeout },
  );
  return "dom";
}

/** First, normal attempt budget; a hidden tab fails it with a viewport hint. */
const FIRST_ATTEMPT_MS = 3_000;

/**
 * Normal Playwright click (its own errors — strict mode, covered, not
 * visible — pass through unchanged). Only when Playwright reports the
 * hidden-tab signature "element is outside of the viewport" (no frames, so
 * its IntersectionObserver never fires) does it switch to the hit-tested
 * background click. A hidden page skips straight to it.
 */
export async function clickAnyTab(
  page: Page,
  locator: Locator,
  opts: BackgroundClickOptions,
): Promise<void> {
  const normal = async (timeout: number) => {
    const clickOpts = { timeout, button: opts.button, modifiers: opts.modifiers };
    if (opts.doubleClick) await locator.dblclick(clickOpts);
    else await locator.click(clickOpts);
  };
  if (await isPageHidden(page)) {
    await clickInBackground(locator, opts);
    return;
  }
  const first = Math.min(FIRST_ATTEMPT_MS, opts.timeout);
  try {
    await normal(first);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/outside of the viewport/i.test(message)) {
      await clickInBackground(locator, opts);
      return;
    }
    const remaining = opts.timeout - first;
    if (/Timeout \d+ms exceeded/i.test(message) && remaining >= 500) {
      await normal(remaining);
      return;
    }
    throw err;
  }
}
