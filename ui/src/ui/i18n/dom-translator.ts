/**
 * Full-app DOM translator.
 *
 * Why a DOM layer (and not only `t()`): the control UI is ~750k lines of Lit
 * templates plus plugin pages that render their own UI. Wrapping every literal
 * in `t()` would take months and plugins would still be English. Instead the
 * translator watches the rendered DOM — the document AND every open shadow
 * root (Lit components) — and rewrites text nodes and a few attributes
 * (title / placeholder / aria-label / alt) from the catalog.
 *
 * Guarantees:
 *  - No flash: mutation records are processed in the MutationObserver
 *    microtask, i.e. before the browser paints the English text.
 *  - No loops: each node remembers the English source and the text we wrote;
 *    our own writes are recognised (data === applied) and our own mutation
 *    records are dropped with takeRecords().
 *  - Never touches code, terminals, inputs, contenteditable, user content
 *    (chat message bodies, notes) or anything under translate="no" /
 *    .notranslate / [data-i18n-skip].
 *  - Lit-safe: Lit only rewrites a text node when its own value changes; we
 *    then see the new English text and translate it again.
 *  - Switching locale re-renders from the remembered English source; "en"
 *    restores the originals exactly.
 */
import { normalizeText, isTranslatableText, SKIP_SELECTOR, SKIP_TAGS, TRANSLATED_ATTRS } from "./text-rules.js";

export type TranslateFn = (text: string) => string | null;
export type MissFn = (text: string) => void;

type TextRec = { src: string; applied: string | null };

const OBSERVE_OPTS: MutationObserverInit = {
  childList: true,
  subtree: true,
  characterData: true,
  attributes: true,
  attributeFilter: [...TRANSLATED_ATTRS],
};

export class DomTranslator {
  private translate: TranslateFn | null = null;
  private onMiss: MissFn | null = null;
  private textRecs = new WeakMap<Text, TextRec>();
  private attrRecs = new WeakMap<Element, Map<string, TextRec>>();
  private observer: MutationObserver | null = null;
  private roots = new Set<Document | ShadowRoot>();
  private rootRefs: WeakRef<Document | ShadowRoot>[] = [];
  private observed = new WeakSet<Node>();
  private skipCache = new WeakMap<Element, boolean>();
  private active = false;
  /** Called for every root (document + each open shadow root) once. */
  onRoot: ((root: Document | ShadowRoot) => void) | null = null;
  /** Texts handled by the last pass (stats for tests / the audit). */
  stats = { textsTranslated: 0, attrsTranslated: 0, misses: 0, passes: 0 };

  constructor(private readonly win: Window & typeof globalThis = window) {}

  /** Start (or re-point) translation. Pass null to restore English. */
  setTranslator(fn: TranslateFn | null, onMiss: MissFn | null = null): void {
    this.translate = fn;
    this.onMiss = onMiss;
    this.skipCache = new WeakMap();
    if (!this.observer) this.install();
    this.active = Boolean(fn);
    this.refreshAll();
  }

  /** Re-apply to everything (e.g. after runtime translations arrived). */
  refreshAll(): void {
    for (const ref of this.rootRefs) {
      const r = ref.deref();
      if (r) this.walk(r);
    }
    this.observer?.takeRecords();
  }

  /** Register an open shadow root (called from the attachShadow hook). */
  addRoot(root: Document | ShadowRoot): void {
    if (this.observed.has(root)) return;
    this.observed.add(root);
    try {
      this.onRoot?.(root);
    } catch {
      /* never break rendering */
    }
    this.rootRefs.push(new WeakRef(root));
    if (this.rootRefs.length > 4000) this.rootRefs = this.rootRefs.filter((r) => r.deref()?.isConnected ?? false);
    this.observer?.observe(root, OBSERVE_OPTS);
    if (this.translate) this.walk(root);
  }

  private install(): void {
    const doc = this.win.document;
    this.observer = new this.win.MutationObserver((records) => this.onRecords(records));
    this.addRoot(doc);
    // Catch every shadow root at creation time (Lit attaches in connectedCallback).
    const self = this;
    const proto = this.win.Element.prototype as Element & { __ibI18nPatched?: boolean };
    if (!proto.__ibI18nPatched) {
      const orig = proto.attachShadow;
      proto.attachShadow = function (this: Element, init: ShadowRootInit) {
        const root = orig.call(this, init);
        if (init.mode === "open") {
          // defer: the root is empty now; observe it right away so the first render is caught
          try {
            self.addRoot(root);
          } catch {
            /* never break attachShadow */
          }
        }
        return root;
      };
      Object.defineProperty(proto, "__ibI18nPatched", { value: true });
    }
    // Shadow roots that already exist (attached before we started)
    this.collectExistingShadowRoots(doc.documentElement);
  }

  private collectExistingShadowRoots(el: Element | null): void {
    if (!el) return;
    const walker = this.win.document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
    let n: Node | null = walker.currentNode;
    while (n) {
      const sr = (n as Element).shadowRoot;
      if (sr && !this.observed.has(sr)) {
        this.addRoot(sr);
        this.collectExistingShadowRoots(sr as unknown as Element);
      }
      n = walker.nextNode();
    }
  }

  private onRecords(records: MutationRecord[]): void {
    if (!this.translate && !this.hasTracked) return;
    for (const r of records) {
      if (r.type === "characterData") {
        this.handleText(r.target as Text);
      } else if (r.type === "childList") {
        r.addedNodes.forEach((n) => this.walk(n));
      } else if (r.type === "attributes" && r.attributeName) {
        this.handleAttr(r.target as Element, r.attributeName);
      }
    }
    // Drop the records our own writes just produced (no observe loop).
    this.observer?.takeRecords();
  }

  private hasTracked = false;

  /** Is this element (or an ancestor up to its root) excluded? */
  private isSkipped(el: Element | null): boolean {
    let cur: Element | null = el;
    const chain: Element[] = [];
    let result = false;
    while (cur) {
      const cached = this.skipCache.get(cur);
      if (cached !== undefined) {
        result = cached;
        break;
      }
      chain.push(cur);
      if (SKIP_TAGS.has(cur.tagName.toUpperCase())) {
        result = true;
        break;
      }
      try {
        if (cur.matches(SKIP_SELECTOR)) {
          result = true;
          break;
        }
      } catch {
        /* ignore */
      }
      const parent: Element | null = cur.parentElement ?? (((cur.parentNode as ShadowRoot | null)?.host as Element | undefined) ?? null);
      cur = parent;
    }
    for (const c of chain) this.skipCache.set(c, result);
    return result;
  }

  private walk(node: Node): void {
    if (node.nodeType === Node.TEXT_NODE) {
      this.handleText(node as Text);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
    if (node.nodeType === Node.ELEMENT_NODE && this.isSkipped(node as Element)) return;
    this.stats.passes++;
    const doc = this.win.document;
    const walker = doc.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        if (n.nodeType === Node.ELEMENT_NODE) {
          const el = n as Element;
          const tag = el.tagName.toUpperCase();
          if (tag === "INPUT" || tag === "TEXTAREA") {
            for (const a of TRANSLATED_ATTRS) if (el.hasAttribute(a)) this.handleAttr(el, a, true);
            return NodeFilter.FILTER_REJECT;
          }
          if (SKIP_TAGS.has(tag)) return NodeFilter.FILTER_REJECT;
          try {
            if (el.matches(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
          } catch {
            /* ignore */
          }
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n: Node | null = node.nodeType === Node.ELEMENT_NODE ? node : walker.nextNode();
    while (n) {
      if (n.nodeType === Node.TEXT_NODE) this.handleText(n as Text, true);
      else {
        const el = n as Element;
        for (const a of TRANSLATED_ATTRS) if (el.hasAttribute(a)) this.handleAttr(el, a, true);
        // OPTION/BUTTON value text lives in text nodes already; shadow roots:
        if (el.shadowRoot && !this.observed.has(el.shadowRoot)) this.addRoot(el.shadowRoot);
        else if (el.shadowRoot) this.walk(el.shadowRoot);
      }
      n = walker.nextNode();
    }
  }

  /**
   * A text-only element that Lit split into several text nodes by template
   * holes ("Show ", "63", " more"). Translated as ONE sentence so word order
   * and grammar come out right; null when the element has other children.
   */
  private groupOf(node: Text): Text[] | null {
    const parent = node.parentNode;
    if (!parent || parent.nodeType !== Node.ELEMENT_NODE) return null;
    const texts: Text[] = [];
    for (const c of Array.from(parent.childNodes)) {
      if (c.nodeType === Node.TEXT_NODE) texts.push(c as Text);
      else if (c.nodeType === Node.COMMENT_NODE) continue; // Lit part markers
      else return null;
    }
    return texts.length >= 2 ? texts : null;
  }

  /** The English source of a text node (what the app wrote, not our translation). */
  private srcOf(t: Text): string {
    const r = this.textRecs.get(t);
    if (r && r.applied !== null && t.data === r.applied) return r.src;
    return t.data;
  }

  private handleGroup(group: Text[], skipChecked: boolean): void {
    const parentEl = group[0]!.parentElement;
    if (!skipChecked && this.isSkipped(parentEl)) return;
    const tag = parentEl?.tagName;
    if (tag === "STYLE" || tag === "SCRIPT" || tag === "TEXTAREA") return;
    const srcs = group.map((t) => this.srcOf(t));
    group.forEach((t, i) => {
      const r = this.textRecs.get(t) ?? { src: srcs[i]!, applied: null };
      r.src = srcs[i]!;
      this.textRecs.set(t, r);
    });
    this.hasTracked = true;
    const joined = srcs.join("");
    const tr = this.translate && /[A-Za-z]{2}/.test(joined) ? this.translate(joined) : null;
    if (tr != null) {
      group.forEach((t, i) => this.write(t, this.textRecs.get(t)!, i === 0 ? keepSpacing(joined, tr) : ""));
      this.stats.textsTranslated++;
      return;
    }
    // No sentence match: translate the pieces on their own (restores English for "en").
    for (const t of group) {
      const r = this.textRecs.get(t)!;
      const piece = this.translate && /[A-Za-z]{2}/.test(r.src) ? this.translate(r.src) : null;
      this.write(t, r, piece != null ? keepSpacing(r.src, piece) : r.src);
    }
    if (this.translate) {
      const whole = normalizeText(joined);
      if (isTranslatableText(whole)) {
        this.stats.misses++;
        this.onMiss?.(whole);
      }
    }
  }

  private handleText(node: Text, skipChecked = false): void {
    const group = this.groupOf(node);
    if (group) {
      this.handleGroup(group, skipChecked);
      return;
    }
    const data = node.data;
    const rec = this.textRecs.get(node);
    if (rec && rec.applied !== null && data === rec.applied) {
      // Our own text. Re-translate only if the locale changed.
      const want = this.translate ? this.translate(rec.src) : null;
      const next = want != null ? keepSpacing(rec.src, want) : rec.src;
      if (next !== data) this.write(node, rec, next);
      return;
    }
    // New English text (first sight, or the app rewrote it).
    const src = data;
    if (!src || src.length > 4000) return;
    const trimmed = src.trim();
    if (!trimmed || !/[A-Za-z]{2}/.test(trimmed)) {
      if (rec) this.textRecs.delete(node);
      return;
    }
    if (!skipChecked && this.isSkipped(node.parentElement ?? ((node.parentNode as ShadowRoot | null)?.host as Element | null) ?? null)) return;
    const parentTag = node.parentElement?.tagName;
    if (parentTag === "STYLE" || parentTag === "SCRIPT" || parentTag === "TEXTAREA") return;
    const r: TextRec = rec ?? { src, applied: null };
    r.src = src;
    r.applied = null;
    this.textRecs.set(node, r);
    this.hasTracked = true;
    if (!this.translate) return;
    const tr = this.translate(src);
    if (tr != null) {
      this.write(node, r, keepSpacing(src, tr));
      this.stats.textsTranslated++;
    } else if (isTranslatableText(trimmed)) {
      this.stats.misses++;
      this.onMiss?.(normalizeText(trimmed));
    }
  }

  private write(node: Text, rec: TextRec, value: string): void {
    rec.applied = value;
    if (node.data !== value) node.data = value;
  }

  private handleAttr(el: Element, name: string, skipChecked = false): void {
    const value = el.getAttribute(name);
    let map = this.attrRecs.get(el);
    const rec = map?.get(name);
    if (value == null) {
      map?.delete(name);
      return;
    }
    if (rec && rec.applied !== null && value === rec.applied) {
      const want = this.translate ? this.translate(rec.src) : null;
      const next = want ?? rec.src;
      if (next !== value) {
        rec.applied = next;
        el.setAttribute(name, next);
      }
      return;
    }
    if (!/[A-Za-z]{2}/.test(value)) return;
    const tag = el.tagName.toUpperCase();
    const own = tag === "INPUT" || tag === "TEXTAREA" ? el.parentElement : el;
    if (!skipChecked && own && this.isSkipped(own)) return;
    if (name === "value") return;
    // The skip rules for element subtrees do not apply to the element's own
    // placeholder (inputs are skipped for text, not for their placeholder).
    if (!map) {
      map = new Map();
      this.attrRecs.set(el, map);
    }
    const r: TextRec = { src: value, applied: null };
    map.set(name, r);
    this.hasTracked = true;
    if (!this.translate) return;
    const tr = this.translate(value);
    if (tr != null) {
      r.applied = tr;
      el.setAttribute(name, tr);
      this.stats.attrsTranslated++;
    } else if (isTranslatableText(value)) {
      this.stats.misses++;
      this.onMiss?.(normalizeText(value));
    }
  }

  /** Inputs/textareas are skipped for text, but their placeholder is UI. */
  translatePlaceholders(root: ParentNode): void {
    root.querySelectorAll?.("input[placeholder],textarea[placeholder]").forEach((el) => this.handleAttr(el, "placeholder", true));
  }

  disconnect(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.active = false;
  }

  get isActive(): boolean {
    return this.active;
  }
}

/** Keep the source's leading/trailing whitespace around the translation. */
export function keepSpacing(src: string, tr: string): string {
  const lead = /^\s*/.exec(src)?.[0] ?? "";
  const trail = /\s*$/.exec(src)?.[0] ?? "";
  return lead + tr.trim() + trail;
}
