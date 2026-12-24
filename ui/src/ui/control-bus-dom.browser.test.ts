import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { responsePayload } from "./control-bus";
import * as dom from "./control-bus-dom";
import { runGenericElementAction } from "./control-bus-page-actions";

const clicks: string[] = [];

class FakePanel extends HTMLElement {
  constructor() {
    super();
    const sr = this.attachShadow({ mode: "open" });
    sr.innerHTML = `
      <style>.row{cursor:pointer;padding:4px} .row span{cursor:pointer}</style>
      <header><h2>Documents</h2></header>
      <button id="new">New document</button>
      <button aria-label="Search documents"><svg width="10" height="10"></svg></button>
      <input placeholder="Search" id="q">
      <div role="tree">
        <div class="row" role="treeitem" data-id="d1"><span>Q4 Plan</span></div>
        <div class="row" role="treeitem" data-id="d2"><span>Romeo onboarding</span></div>
      </div>
      <div class="clicky" style="cursor:pointer">Open settings</div>
      <slot></slot>`;
    sr.querySelector("#new")!.addEventListener("click", () => clicks.push("new"));
    sr.querySelectorAll(".row").forEach((r) => r.addEventListener("click", () => clicks.push(`row:${(r as HTMLElement).dataset.id}`)));
    sr.querySelector(".clicky")!.addEventListener("click", () => clicks.push("settings"));
  }
}
if (!customElements.get("fake-panel")) customElements.define("fake-panel", FakePanel);

function mount(html: string): HTMLElement {
  const host = document.createElement("div");
  host.id = "fixture";
  host.innerHTML = html;
  document.body.appendChild(host);
  host.querySelectorAll("[data-click]").forEach((el) => el.addEventListener("click", () => clicks.push((el as HTMLElement).dataset.click!)));
  return host;
}

beforeEach(() => {
  clicks.length = 0;
});
afterEach(() => {
  document.getElementById("fixture")?.remove();
});

describe("resolver (shadow DOM, accessible name first, visible only)", () => {
  it("clicks a button inside a shadow root by its text", async () => {
    mount(`<fake-panel></fake-panel>`);
    const r = await runGenericElementAction({ type: "click", text: "New document" });
    expect(r.ok).toBe(true);
    expect(clicks).toEqual(["new"]);
    expect((r.result as { element: { role: string; name: string } }).element).toMatchObject({ role: "button", name: "New document" });
  });

  it("clicks a tree row (a document title in the Documents list) and an aria-label icon button", async () => {
    mount(`<fake-panel></fake-panel>`);
    expect((await runGenericElementAction({ type: "click", text: "Q4 Plan" })).ok).toBe(true);
    const icon = dom.resolveTarget({ text: "search documents" });
    expect(icon.ok && icon.info.role).toBe("button");
    expect((await runGenericElementAction({ type: "click", text: "open settings" })).ok).toBe(true);
    expect(clicks).toEqual(["row:d1", "settings"]);
  });

  it("ignores hidden look-alikes instead of calling them ambiguous", async () => {
    mount(`<button data-click="visible">Save</button><button data-click="hidden" style="display:none">Save</button>
           <div hidden><button data-click="hidden2">Save</button></div><div aria-hidden="true"><button data-click="aria">Save</button></div>`);
    const r = await runGenericElementAction({ type: "click", text: "Save" });
    expect(r.ok).toBe(true);
    expect(clicks).toEqual(["visible"]);
  });

  it("returns AMBIGUOUS with candidate refs, then clicks the chosen ref / index / within", async () => {
    mount(`<section aria-label="Alpha card"><h3>Alpha</h3><button data-click="a">Open</button></section>
           <section aria-label="Bravo card"><h3>Bravo</h3><button data-click="b">Open</button></section>`);
    const amb = await runGenericElementAction({ type: "click", text: "Open" });
    expect(amb.ok).toBe(false);
    const payload = responsePayload(amb) as { code: string; candidates: Array<{ ref: string; context?: string }> };
    expect(payload.code).toBe("AMBIGUOUS");
    expect(payload.candidates).toHaveLength(2);
    expect(payload.candidates[1]!.context).toContain("Bravo");
    expect(clicks).toEqual([]); // never guessed
    expect((await runGenericElementAction({ type: "click", ref: payload.candidates[1]!.ref })).ok).toBe(true);
    expect((await runGenericElementAction({ type: "click", text: "Open", index: 0 })).ok).toBe(true);
    expect((await runGenericElementAction({ type: "click", text: "Open", within: "Bravo" })).ok).toBe(true);
    expect(clicks).toEqual(["b", "a", "b"]);
  });

  it("prefers an exact name over a partial one, and the dialog over what it covers", async () => {
    mount(`<button data-click="long">Save draft copy</button><button data-click="exact">Save</button>
           <button data-click="under" style="position:fixed;top:100px;left:100px;width:120px;height:40px">Confirm</button>
           <div role="dialog" aria-label="Rename" style="position:fixed;inset:0;background:#0008;display:flex;align-items:flex-start">
             <button data-click="dialog" style="margin:300px 0 0 300px">Confirm</button></div>`);
    expect((await runGenericElementAction({ type: "click", text: "Save" })).ok).toBe(false); // "Save" button is covered by the dialog too
    const r = await runGenericElementAction({ type: "click", text: "Confirm" });
    expect(r.ok).toBe(true);
    expect(clicks).toEqual(["dialog"]);
    expect(dom.resolveTarget({ name: "save" })).toMatchObject({ ok: true });
  });

  it("NOT_FOUND suggests near controls", async () => {
    mount(`<button>Create project</button>`);
    const r = await runGenericElementAction({ type: "click", text: "create task" });
    expect(r.ok).toBe(false);
    expect(responsePayload(r)).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("human-only guard", () => {
  it.each([
    ["Delete project", "delete"],
    ["Pay now", "payment"],
    ["Place order", "payment"],
    ["Reveal API key", "secret"],
  ])("refuses to click %s", async (label, kind) => {
    mount(`<button data-click="x">${label}</button>`);
    const r = await runGenericElementAction({ type: "click", text: label });
    expect(r.ok).toBe(false);
    expect(responsePayload(r)).toMatchObject({ code: "HUMAN_ONLY", kind });
    expect(clicks).toEqual([]);
  });

  it("refuses live-trade buttons in an order ticket, data-human-only, and password fields", async () => {
    mount(`<div class="order-ticket"><button data-click="buy">Buy</button></div>
           <button data-click="m" data-human-only="Owner approves payouts">Approve payout</button>
           <label>Password <input type="password" id="pw"></label>`);
    expect(responsePayload(await runGenericElementAction({ type: "click", text: "Buy" }))).toMatchObject({ code: "HUMAN_ONLY", kind: "trading" });
    expect(responsePayload(await runGenericElementAction({ type: "click", text: "Approve payout" }))).toMatchObject({ code: "HUMAN_ONLY", kind: "marked" });
    expect(responsePayload(await runGenericElementAction({ type: "type", text: "Password", value: "hunter2" }))).toMatchObject({ code: "HUMAN_ONLY" });
    expect((document.getElementById("pw") as HTMLInputElement).value).toBe("");
    expect(clicks).toEqual([]);
  });

  it("allows ordinary navigation like a Billing link or a Buy-in-copy outside trading", async () => {
    mount(`<a href="#billing" data-click="billing">Billing</a><button data-click="ok" data-agent-ok>Delete filter</button>`);
    expect((await runGenericElementAction({ type: "click", text: "Billing" })).ok).toBe(true);
    expect((await runGenericElementAction({ type: "click", text: "Delete filter" })).ok).toBe(true);
    expect(clicks).toEqual(["billing", "ok"]);
  });
});

describe("type / select / press / read", () => {
  it("types into a shadow-root input by placeholder with real input events", async () => {
    mount(`<fake-panel></fake-panel>`);
    const input = dom.deepQuery("#q") as HTMLInputElement;
    const seen: string[] = [];
    input.addEventListener("input", () => seen.push(input.value));
    const r = await runGenericElementAction({ type: "type", target: "Search", value: "romeo" });
    expect(r.ok).toBe(true);
    expect(input.value).toBe("romeo");
    expect(seen).toEqual(["romeo"]);
  });

  it("selects a native option by label and toggles a checkbox", async () => {
    mount(`<label>Model <select id="m"><option value="a">Alpha 1</option><option value="b">Bravo 2</option></select></label>
           <label><input type="checkbox" id="c"> Enabled</label>`);
    expect((await runGenericElementAction({ type: "select", target: "Model", option: "Bravo 2" })).ok).toBe(true);
    expect((document.getElementById("m") as HTMLSelectElement).value).toBe("b");
    expect((await runGenericElementAction({ type: "select", target: "Enabled", checked: true })).ok).toBe(true);
    expect((document.getElementById("c") as HTMLInputElement).checked).toBe(true);
  });

  it("presses keys on a target", async () => {
    mount(`<input aria-label="Command" id="k">`);
    const keys: string[] = [];
    document.getElementById("k")!.addEventListener("keydown", (e) => keys.push(`${e.ctrlKey ? "C-" : ""}${e.key}`));
    expect((await runGenericElementAction({ type: "press", key: "Escape", target: "Command" })).ok).toBe(true);
    expect((await runGenericElementAction({ type: "press", key: "Ctrl+K", target: "Command" })).ok).toBe(true);
    expect(keys).toEqual(["Escape", "C-k"]);
  });

  it("get_visible_text: compact tree with refs, shadow content included, hidden excluded; find_elements lists refs", async () => {
    mount(`<fake-panel></fake-panel><button style="display:none">Secret hidden</button><input type="password" aria-label="Pw" value="x1">`);
    const r = await runGenericElementAction({ type: "get_visible_text" });
    const text = (r.result as { text: string }).text;
    expect(text).toContain(`heading "Documents"`);
    expect(text).toMatch(/button "New document" \[e\d+\]/);
    expect(text).toMatch(/treeitem "Q4 Plan" \[e\d+\]/);
    expect(text).not.toContain("Secret hidden");
    expect(text).not.toContain("x1");
    const ref = /button "New document" \[(e\d+)\]/.exec(text)![1]!;
    expect((await runGenericElementAction({ type: "click", ref })).ok).toBe(true);
    expect(clicks).toEqual(["new"]);
    const found = await runGenericElementAction({ type: "find_elements", role: "treeitem" });
    expect((found.result as { count: number }).count).toBe(2);
  });
});
