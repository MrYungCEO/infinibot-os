import { afterEach, describe, expect, it } from "vitest";
import { Catalog } from "./catalog.js";
import { DomTranslator } from "./dom-translator.js";
import { __test, getUiLocale, seedCatalog, setUiLocale } from "./runtime.js";

const tick = () => new Promise((r) => setTimeout(r, 0));
const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

function esCatalog(): Catalog {
  const c = new Catalog("es");
  c.addAll({
    Save: "Guardar",
    "Open settings": "Abrir ajustes",
    "Search files": "Buscar archivos",
    "Close dialog": "Cerrar diálogo",
    "Inside shadow": "Dentro de la sombra",
    "Late text": "Texto tardío",
    "{0} agents running": "{0} agentes en ejecución",
  });
  return c;
}

let tr: DomTranslator | null = null;
afterEach(() => {
  tr?.disconnect();
  tr = null;
  document.body.innerHTML = "";
});

describe("DomTranslator", () => {
  it("translates text + attributes, restores English exactly", async () => {
    document.body.innerHTML = `<div id="a"><button title="Open settings"> Save </button><input placeholder="Search files"><span aria-label="Close dialog">x</span></div>`;
    const cat = esCatalog();
    tr = new DomTranslator(window);
    tr.setTranslator((s) => cat.lookup(s));
    const btn = document.querySelector("button")!;
    expect(btn.textContent).toBe(" Guardar ");
    expect(btn.title).toBe("Abrir ajustes");
    expect(document.querySelector("input")!.placeholder).toBe("Buscar archivos");
    expect(document.querySelector("span")!.getAttribute("aria-label")).toBe("Cerrar diálogo");
    tr.setTranslator(null);
    expect(btn.textContent).toBe(" Save ");
    expect(btn.title).toBe("Open settings");
  });

  it("walks open shadow roots, including ones attached later", async () => {
    const cat = esCatalog();
    tr = new DomTranslator(window);
    tr.setTranslator((s) => cat.lookup(s));
    class X extends HTMLElement {
      connectedCallback() {
        const root = this.attachShadow({ mode: "open" });
        root.innerHTML = `<p>Inside shadow</p>`;
        setTimeout(() => {
          const late = document.createElement("b");
          late.textContent = "Late text";
          root.appendChild(late);
        }, 5);
      }
    }
    customElements.define("x-i18n-shadow", X);
    document.body.appendChild(document.createElement("x-i18n-shadow"));
    await tick();
    const host = document.querySelector("x-i18n-shadow")!;
    expect(host.shadowRoot!.querySelector("p")!.textContent).toBe("Dentro de la sombra");
    await new Promise((r) => setTimeout(r, 30));
    expect(host.shadowRoot!.querySelector("b")!.textContent).toBe("Texto tardío");
  });

  it("re-translates when the app rewrites a node, without observe loops", async () => {
    document.body.innerHTML = `<p id="p">Save</p>`;
    const cat = esCatalog();
    tr = new DomTranslator(window);
    let calls = 0;
    tr.setTranslator((s) => {
      calls++;
      return cat.lookup(s);
    });
    const p = document.getElementById("p")!;
    expect(p.textContent).toBe("Guardar");
    (p.firstChild as Text).data = "3 agents running"; // app (Lit) commits a new value
    await tick();
    expect(p.textContent).toBe("3 agentes en ejecución");
    const before = calls;
    // let several frames pass: our own write must not trigger more work
    await frame();
    await frame();
    await tick();
    expect(calls).toBe(before);
  });

  it("translates a sentence that template holes split into several text nodes", async () => {
    const c = new Catalog("es");
    c.addAll({ "Show {0} more": "Mostrar {0} más", Show: "Mostrar" });
    document.body.innerHTML = `<p id="g"></p>`;
    const p = document.getElementById("g")!;
    const hole = document.createTextNode("63");
    p.append(document.createTextNode("Show "), document.createComment("lit"), hole, document.createComment("lit"), document.createTextNode(" more"));
    tr = new DomTranslator(window);
    tr.setTranslator((s) => c.lookup(s));
    expect(p.textContent).toBe("Mostrar 63 más");
    hole.data = "64"; // Lit commits a new value into the hole
    await tick();
    expect(p.textContent).toBe("Mostrar 64 más");
    tr.setTranslator(null);
    expect(p.textContent).toBe("Show 64 more");
  });

  it("skips code, inputs' values, contenteditable, user content and translate=no", async () => {
    document.body.innerHTML = `
      <pre>Save</pre><code>Save</code>
      <div contenteditable="true">Save</div>
      <div class="chat-text">Save</div>
      <div translate="no">Save</div>
      <span class="notranslate">Save</span>
      <textarea>Save</textarea>
      <p id="ok">Save</p>`;
    const cat = esCatalog();
    tr = new DomTranslator(window);
    tr.setTranslator((s) => cat.lookup(s));
    expect(document.querySelector("pre")!.textContent).toBe("Save");
    expect(document.querySelector("code")!.textContent).toBe("Save");
    expect(document.querySelector("[contenteditable]")!.textContent).toBe("Save");
    expect(document.querySelector(".chat-text")!.textContent).toBe("Save");
    expect(document.querySelector("[translate=no]")!.textContent).toBe("Save");
    expect(document.querySelector(".notranslate")!.textContent).toBe("Save");
    expect(document.querySelector("textarea")!.value).toBe("Save");
    expect(document.getElementById("ok")!.textContent).toBe("Guardar");
  });

  it("reports misses for unknown UI text only (not code/brands)", async () => {
    const misses: string[] = [];
    tr = new DomTranslator(window);
    const cat = esCatalog();
    tr.setTranslator((s) => cat.lookup(s), (s) => misses.push(s));
    const d = document.createElement("div");
    d.innerHTML = `<p>Brand new sentence here</p><p>InfiniBot</p><p>~/x/y.json</p><p>42</p>`;
    document.body.appendChild(d);
    await tick();
    expect(misses).toEqual(["Brand new sentence here"]);
  });
});

describe("runtime: locale switch, RTL, persistence of html attrs", () => {
  afterEach(() => __test.reset());
  it("switches instantly, sets lang/dir, and Arabic is RTL", async () => {
    seedCatalog("es", { Save: "Guardar" });
    seedCatalog("ar", { Save: "حفظ" });
    document.body.innerHTML = `<button id="b">Save</button>`;
    await setUiLocale("es");
    expect(document.getElementById("b")!.textContent).toBe("Guardar");
    expect(document.documentElement.lang).toBe("es");
    expect(document.documentElement.dir).toBe("ltr");
    await setUiLocale("ar");
    expect(document.getElementById("b")!.textContent).toBe("حفظ");
    expect(document.documentElement.dir).toBe("rtl");
    expect(getUiLocale()).toBe("ar");
    await setUiLocale("en");
    expect(document.getElementById("b")!.textContent).toBe("Save");
    expect(document.documentElement.dir).toBe("ltr");
  });
  it("Arabic/CJK drop letter-spacing, also inside Lit-style shadow roots", async () => {
    seedCatalog("ar", { Save: "حفظ" });
    await setUiLocale("ar");
    class Y extends HTMLElement {
      connectedCallback() {
        const root = this.attachShadow({ mode: "open" });
        const own = new CSSStyleSheet();
        own.replaceSync("b { letter-spacing: 0.3em; }");
        root.adoptedStyleSheets = [own]; // what Lit's adoptStyles does
        root.innerHTML = "<b>Save</b>";
      }
    }
    customElements.define("y-i18n-track", Y);
    const el = document.createElement("y-i18n-track");
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 20));
    const b = el.shadowRoot!.querySelector("b")!;
    expect(b.textContent).toBe("حفظ");
    expect(getComputedStyle(b).letterSpacing).toBe("normal");
    await setUiLocale("en");
    expect(getComputedStyle(b).letterSpacing).not.toBe("normal");
  });

  it("Intl defaults follow the UI locale", async () => {
    seedCatalog("de", {});
    await setUiLocale("de");
    expect((1234.5).toLocaleString()).toBe("1.234,5");
    await setUiLocale("en");
  });
});
