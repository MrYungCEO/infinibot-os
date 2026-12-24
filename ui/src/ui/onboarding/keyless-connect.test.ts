/**
 * Key-less brains connect IN PLACE (owner bug 2026-11-07: clicking Grok on
 * cloud sent the page to /setup?step=model, which reset it).
 *
 *   click → a tab opens during the click (window.open at click time)
 *        → cliRouting.login → the tab is pointed at the provider's auth URL
 *        → the page never navigates; signed in → cliRouting.connect → default
 *   popup blocked → "Open sign-in" + the copyable link + the device code
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CliRoutingModel, type CliRoutingBackendView, type CliRoutingStatus, type LoginSessionView } from "../controllers/cli-routing";
import { CliSetupRunner } from "./cli-setup";
import { stepFromParam } from "./setup-areas";

const GROK_URL = "https://accounts.x.ai/oauth2/device?user_code=WXYZ-1234";

function backend(over: Partial<CliRoutingBackendView> = {}): CliRoutingBackendView {
  return {
    id: "grok-cli",
    label: "Grok Build",
    account: "Grok",
    signInLabel: "Sign in with X",
    installed: true,
    auth: "signed-out",
    ready: false,
    loginMode: "browser",
    coderId: "grok-build",
    free: false,
    recommended: false,
    ...over,
  } as CliRoutingBackendView;
}

function status(b: CliRoutingBackendView[], active: string | null = null): CliRoutingStatus {
  return { available: true, enabled: Boolean(active), active, order: b.map((x) => x.id), backends: b, unsupported: [] } as unknown as CliRoutingStatus;
}

type Tab = { closed: boolean; location: { replace: ReturnType<typeof vi.fn> }; close: ReturnType<typeof vi.fn>; document: unknown };

function fakeTab(): Tab {
  const t: Tab = {
    closed: false,
    location: { replace: vi.fn() },
    close: vi.fn(() => {
      t.closed = true;
    }),
    document: { title: "", body: { style: {}, textContent: "" } },
  };
  return t;
}

/** A gateway that answers cliRouting.* / coders.login.* like a tenant Machine. */
function fakeGateway(opts: { signedIn?: boolean; poll?: LoginSessionView[] } = {}) {
  let b = backend(opts.signedIn ? { auth: "signed-in", ready: true } : {});
  const polls = [...(opts.poll ?? [])];
  const calls: Array<{ method: string; params: unknown }> = [];
  const client = {
    request: vi.fn(async (method: string, params: unknown) => {
      calls.push({ method, params });
      switch (method) {
        case "cliRouting.status":
          return status([b], b.ready ? b.id : null);
        case "cliRouting.login":
          return { mode: "browser", session: { sessionId: "s1", status: "starting", needsCode: false } };
        case "coders.login.poll": {
          const s = polls.shift() ?? { sessionId: "s1", status: "waiting", needsCode: false, url: GROK_URL, userCode: "WXYZ-1234" };
          if (s.status === "succeeded") b = backend({ auth: "signed-in", ready: true });
          return s;
        }
        case "coders.login.cancel":
          return {};
        case "cliRouting.connect":
          // The gateway's applyBrainChoice: routing on with it first, coders follow, onboarding.brain recorded.
          b = backend({ auth: "signed-in", ready: true });
          return { ok: true, reply: "READY", ms: 2100, status: status([b], b.id) };
        default:
          throw new Error(`unexpected ${method}`);
      }
    }),
  };
  return { client, calls };
}

function harness(gw: ReturnType<typeof fakeGateway>, hooks: { onConnected?: (b: CliRoutingBackendView) => void } = {}) {
  const host = { addController: vi.fn(), removeController: vi.fn(), requestUpdate: vi.fn(), updateComplete: Promise.resolve(true) };
  let runner: CliSetupRunner;
  const model = new CliRoutingModel(host as never, () => gw.client as never, { onSignedIn: (id) => runner.onSignedIn(id) });
  model.hostConnected();
  runner = new CliSetupRunner(host as never, model, null, { onConnected: (b) => hooks.onConnected?.(b) });
  return { model, runner };
}

let open: ReturnType<typeof vi.fn>;
let assign: ReturnType<typeof vi.fn>;
let tab: Tab;

beforeEach(() => {
  vi.useFakeTimers();
  tab = fakeTab();
  open = vi.fn(() => tab);
  assign = vi.fn();
  vi.stubGlobal("window", { open, dispatchEvent: vi.fn(), location: { assign, href: "https://cloud.infinibotos.com/app/webchat", search: "" } });
  vi.stubGlobal("document", { querySelector: () => null });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("key-less brain click", () => {
  it("opens the sign-in tab synchronously inside the click, then points it at the provider's auth URL", async () => {
    const gw = fakeGateway();
    const { model, runner } = harness(gw);
    await model.load(true);

    const p = runner.startFromClick("grok-cli");
    // Still inside the click: the tab exists before any gateway round trip.
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("", "_blank");
    await p;
    expect(gw.calls.map((c) => c.method)).toContain("cliRouting.login");
    expect(runner.phase).toBe("signin");

    await vi.advanceTimersByTimeAsync(1600); // first coders.login.poll hands back the URL + code
    expect(tab.location.replace).toHaveBeenCalledWith(GROK_URL);
    expect(open).toHaveBeenCalledTimes(1); // the pre-opened tab was reused, no second (blockable) popup
    const v = runner.view();
    expect(v.login?.opened).toBe(true);
    expect(v.login?.userCode).toBe("WXYZ-1234");
    expect(assign).not.toHaveBeenCalled(); // the page itself never navigates
  });

  it("simulated sign-in success → connect test → connected and the default brain", async () => {
    const gw = fakeGateway({
      poll: [
        { sessionId: "s1", status: "waiting", needsCode: false, url: GROK_URL, userCode: "WXYZ-1234" },
        { sessionId: "s1", status: "succeeded", needsCode: false, url: GROK_URL },
      ],
    });
    const onConnected = vi.fn();
    const { model, runner } = harness(gw, { onConnected });
    await model.load(true);
    await runner.startFromClick("grok-cli");
    await vi.advanceTimersByTimeAsync(1600);
    await vi.advanceTimersByTimeAsync(1600);
    await vi.runOnlyPendingTimersAsync();
    expect(gw.calls.map((c) => c.method)).toContain("cliRouting.connect");
    expect(gw.calls.find((c) => c.method === "cliRouting.connect")?.params).toEqual({ provider: "grok-cli" });
    expect(runner.phase).toBe("done");
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(model.status?.active).toBe("grok-cli");
    expect(model.backend("grok-cli")?.ready).toBe(true);
    expect(assign).not.toHaveBeenCalled();
  });

  it("popup blocked: no tab, so the sheet offers Open sign-in, the copyable link and the device code", async () => {
    open.mockImplementation(() => null);
    const gw = fakeGateway();
    const { model, runner } = harness(gw);
    await model.load(true);
    await runner.startFromClick("grok-cli");
    await vi.advanceTimersByTimeAsync(1600);
    const v = runner.view();
    expect(v.phase).toBe("signin");
    expect(v.login?.opened).toBe(false);
    expect(v.primary).toEqual({ id: "reopen", label: "Open the sign-in window" });
    expect(v.login?.url).toBe(GROK_URL);
    expect(v.login?.userCode).toBe("WXYZ-1234");
    // The explicit button is a fresh click: it opens the link directly.
    open.mockImplementation(() => fakeTab());
    runner.primary("reopen");
    expect(open).toHaveBeenLastCalledWith(GROK_URL, "_blank");
    expect(runner.view().login?.opened).toBe(true);
    expect(assign).not.toHaveBeenCalled();
  });

  it("already signed in: the click-time tab closes and it connects straight away", async () => {
    const gw = fakeGateway({ signedIn: true });
    const { model, runner } = harness(gw);
    await model.load(true);
    // A cold sheet doesn't know yet → it may open a tab; it must close it again.
    (model as unknown as { status: null }).status = null;
    await runner.startFromClick("grok-cli");
    await vi.runOnlyPendingTimersAsync();
    expect(open).toHaveBeenCalledTimes(1);
    expect(tab.close).toHaveBeenCalled();
    expect(gw.calls.map((c) => c.method)).not.toContain("cliRouting.login");
    expect(gw.calls.map((c) => c.method)).toContain("cliRouting.connect");
    expect(runner.phase).toBe("done");
  });

  it("cancel closes the waiting tab and the gateway sign-in session", async () => {
    const gw = fakeGateway();
    const { model, runner } = harness(gw);
    await model.load(true);
    await runner.startFromClick("grok-cli");
    runner.reset();
    await vi.runOnlyPendingTimersAsync();
    expect(tab.close).toHaveBeenCalled();
    expect(gw.calls.map((c) => c.method)).toContain("coders.login.cancel");
    expect(runner.phase).toBe("pick");
  });

  it("a failed sign-in shows a clear error with a retry (no navigation)", async () => {
    const gw = fakeGateway({
      poll: [{ sessionId: "s1", status: "failed", needsCode: false, error: "denied" }],
    });
    const { model, runner } = harness(gw);
    await model.load(true);
    await runner.startFromClick("grok-cli");
    await vi.advanceTimersByTimeAsync(1600);
    await vi.advanceTimersByTimeAsync(1100); // the runner's 1 s tick notices the failed session
    const v = runner.view();
    expect(v.phase).toBe("error");
    expect(v.primary?.id).toBe("relogin");
    expect(v.line).toMatch(/didn't finish/);
    expect(assign).not.toHaveBeenCalled();
  });

  it("desktop app: no pre-opened tab (sign-in pages go to the default browser via the main process)", async () => {
    const openExternal = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("api", { openExternal });
    const gw = fakeGateway();
    const { model, runner } = harness(gw);
    await model.load(true);
    await runner.startFromClick("grok-cli");
    expect(open).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1600);
    expect(openExternal).toHaveBeenCalledWith(GROK_URL);
  });
});

describe("no redirect to /setup?step=model", () => {
  const root = join(__dirname, "..", "..");
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (p.endsWith(".ts") && !p.endsWith(".test.ts")) out.push(p);
    }
    return out;
  }

  it("no UI source does a full-page navigation to the model step", () => {
    const offenders = walk(root).filter((f) => {
      const src = readFileSync(f, "utf8");
      return /location\.(assign|replace)\([^)]*step=model/.test(src) || /location\.href\s*=\s*[^;]*step=model/.test(src);
    });
    expect(offenders).toEqual([]);
  });

  it("the picker and the subscription card connect key-less cards in place", () => {
    const picker = readFileSync(join(root, "ui/components/webchat-model-picker.ts"), "utf8");
    expect(picker).toMatch(/if \(c\.kind === "subscription"\) return this\.connectInPlace\(c\);/);
    expect(picker).toMatch(/startBrainConnect\(c\.id/);
    const card = readFileSync(join(root, "ui/components/chat-subscription-card.ts"), "utf8");
    expect(card).toMatch(/startBrainConnect\(id/);
    // Reading the URL (?session=) is fine; navigating away from the chat is not.
    expect(card).not.toMatch(/location\.(assign|replace)\(|location\.href\s*=(?!=)/);
  });

  it("a direct /setup?step=model visit resolves to the AI brain step (the same in-place cards)", () => {
    expect(stepFromParam("model")).toBe("model");
    const flow = readFileSync(join(root, "ui/views/onboarding-flow.ts"), "utf8");
    expect(flow).toMatch(/onPick: \(\) => void this\.cliSetup\.startFromClick\(card\.id\)/);
  });
});

describe("/setup?step=model opens the setup conversation ON the brain step", () => {
  it("hosted: jumps the quickstart to the AI brain step once its module has loaded", async () => {
    const { requestChatSetupBrain, setSaasChatSetup, brainFocusPending } = await import("./chat-setup");
    let loaded = false;
    const focusBrain = vi.fn(() => loaded);
    setSaasChatSetup({ phase: "loading" });
    requestChatSetupBrain();
    expect(brainFocusPending()).toBe(true);
    setSaasChatSetup({ phase: "required", focusBrain });
    await Promise.resolve();
    expect(focusBrain).toHaveBeenCalledTimes(1); // module still loading → stays pending
    expect(brainFocusPending()).toBe(true);
    loaded = true;
    setSaasChatSetup({ phase: "required", focusBrain }); // the gate re-publishes after the import
    await Promise.resolve();
    expect(focusBrain).toHaveBeenCalledTimes(2);
    expect(brainFocusPending()).toBe(false);
    setSaasChatSetup(null);
  });

  it("hosted gate: a /app/setup?step=model landing asks for the brain step (the setup view never renders mid-setup)", () => {
    const src = readFileSync(join(__dirname, "..", "saas-onboarding-gate.ts"), "utf8");
    expect(src).toMatch(/brainLink = stepFromParam\(urlStep\(\)\) === "model";/);
    expect(src).toMatch(/if \(brainLink\) requestChatSetupBrain\(\);/);
  });

  it("setup.ts routes step=model through requestChatSetupBrain", () => {
    const src = readFileSync(join(__dirname, "..", "views", "setup.ts"), "utf8");
    expect(src).toMatch(/if \(_askedStep === "model"\) requestChatSetupBrain\(\);/);
  });
});

describe("a late quickstart init still honours a just-used brain link", () => {
  it("brainLinkRecent: true for a minute after the link was used, false after clearBrainLink", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      ...(globalThis as any).window,
      sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    });
    const { brainLinkRecent, clearBrainLink, BRAIN_LINK_KEY } = await import("./chat-setup");
    expect(brainLinkRecent()).toBe(false);
    store.set(BRAIN_LINK_KEY, String(Date.now()));
    expect(brainLinkRecent()).toBe(true);
    expect(brainLinkRecent(Date.now() + 61_000)).toBe(false);
    clearBrainLink();
    expect(brainLinkRecent()).toBe(false);
  });
});
