import type { Locator, Page } from "playwright-core";
import { describe, expect, it, vi } from "vitest";

import { clickAnyTab } from "./background-click.js";

function fakes(opts: { hidden?: boolean; clickError?: Error; hitTest?: boolean }) {
  const page = {
    evaluate: vi.fn(async () => Boolean(opts.hidden)),
  } as unknown as Page;
  const click = vi.fn(async (o?: { force?: boolean }) => {
    if (!o?.force && opts.clickError) throw opts.clickError;
  });
  const evaluate = vi.fn(async (_fn: unknown, arg?: unknown) =>
    arg === undefined ? (opts.hitTest ?? true) : undefined,
  );
  const locator = { click, dblclick: vi.fn(), evaluate } as unknown as Locator;
  return { page, locator, click, evaluate };
}

const viewportError = new Error(
  "locator.click: Timeout 3000ms exceeded.\nCall log:\n  - element is outside of the viewport",
);

describe("clickAnyTab", () => {
  it("clicks normally (once) in a rendering tab", async () => {
    const { page, locator, click, evaluate } = fakes({});
    await clickAnyTab(page, locator, { timeout: 8000 });
    expect(click).toHaveBeenCalledTimes(1);
    expect(click.mock.calls[0]?.[0]).toMatchObject({ timeout: 3000 });
    expect(evaluate).not.toHaveBeenCalled();
  });

  it("background tab: hit-tests, then a forced real click on the verified element", async () => {
    const { page, locator, click } = fakes({ clickError: viewportError, hitTest: true });
    await clickAnyTab(page, locator, { timeout: 8000 });
    expect(click).toHaveBeenCalledTimes(2);
    expect(click.mock.calls[1]?.[0]).toMatchObject({ force: true });
  });

  it("background tab, element covered: DOM click on the element, never at the coordinates", async () => {
    const { page, locator, click, evaluate } = fakes({ clickError: viewportError, hitTest: false });
    await clickAnyTab(page, locator, { timeout: 8000 });
    expect(click).toHaveBeenCalledTimes(1); // only the failed normal attempt
    expect(evaluate).toHaveBeenCalledTimes(2); // hit test + el.click()
  });

  it("hidden page goes straight to the background click", async () => {
    const { page, locator, click } = fakes({ hidden: true });
    await clickAnyTab(page, locator, { timeout: 8000 });
    expect(click).toHaveBeenCalledTimes(1);
    expect(click.mock.calls[0]?.[0]).toMatchObject({ force: true });
  });

  it("passes Playwright's other errors through unchanged", async () => {
    const strict = new Error("strict mode violation: resolved to 2 elements");
    const { page, locator, evaluate } = fakes({ clickError: strict });
    await expect(clickAnyTab(page, locator, { timeout: 8000 })).rejects.toBe(strict);
    expect(evaluate).not.toHaveBeenCalled();
  });
});
