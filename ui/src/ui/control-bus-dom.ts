/**
 * Generic element control for the agent ("page" view of the UIControlBus).
 *
 * The control UI is a tree of Lit components, most of them rendering into
 * their own shadow root, so `document.querySelector` / `innerText` only see a
 * fraction of what is on screen. Everything here walks the *composed* tree
 * (open shadow roots included), considers only elements the user can actually
 * see, and resolves targets accessible-name first — the same words the user
 * reads on the screen ("click New document", "open the Spec tab").
 *
 *   resolveTarget(spec)        → one element, or candidates when ambiguous
 *   findElements(spec)         → ranked matches with stable refs
 *   visibleTextTree()          → compact accessible tree of the page (+ refs)
 *   performClick / performType / performSelect / performPress / performHover
 *
 * Human-only guard: payments, deletes, secrets/password fields and live
 * trading confirmations are never clicked or typed by an agent. The element
 * (or an ancestor) can also opt in explicitly with `data-human-only`.
 * Elements can opt out of a false positive with `data-agent-ok`.
 */

/* ─── composed-tree traversal ──────────────────────────────────────────── */

type Root = Document | ShadowRoot | Element;

/** Every element under `root`, descending into open shadow roots (document order). */
export function allElements(root: Root = document): Element[] {
    const out: Element[] = [];
    const visit = (node: Element | Document | ShadowRoot) => {
        const kids = node instanceof Element || node instanceof ShadowRoot || node instanceof Document
            ? node.children
            : [];
        for (const child of Array.from(kids)) {
            out.push(child);
            const sr = (child as HTMLElement).shadowRoot;
            if (sr) visit(sr);
            visit(child);
        }
    };
    if (root instanceof Element) {
        const sr = (root as HTMLElement).shadowRoot;
        if (sr) visit(sr);
    }
    visit(root as Element);
    return out;
}

/** querySelectorAll across the document and every open shadow root. */
export function deepQueryAll(selector: string, root: Root = document): Element[] {
    const out: Element[] = [];
    const seen = new Set<Element>();
    const roots: Array<Document | ShadowRoot | Element> = [root];
    for (const el of allElements(root)) {
        const sr = (el as HTMLElement).shadowRoot;
        if (sr) roots.push(sr);
    }
    for (const r of roots) {
        for (const el of Array.from(r.querySelectorAll(selector))) {
            if (!seen.has(el)) {
                seen.add(el);
                out.push(el);
            }
        }
    }
    return out;
}

export function deepQuery(selector: string, root: Root = document): Element | null {
    return deepQueryAll(selector, root)[0] ?? null;
}

/** Parent across shadow boundaries (shadow root → its host). */
export function composedParent(el: Element): Element | null {
    if (el.assignedSlot) return el.assignedSlot;
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
}

export function composedContains(ancestor: Element, el: Element): boolean {
    let cur: Element | null = el;
    while (cur) {
        if (cur === ancestor) return true;
        cur = composedParent(cur);
    }
    return false;
}

function composedClosest(el: Element, test: (e: Element) => boolean): Element | null {
    let cur: Element | null = el;
    while (cur) {
        if (test(cur)) return cur;
        cur = composedParent(cur);
    }
    return null;
}

/** The focused element, descending through shadow roots. */
export function deepActiveElement(): Element | null {
    let a: Element | null = document.activeElement;
    while (a && (a as HTMLElement).shadowRoot?.activeElement) {
        a = (a as HTMLElement).shadowRoot!.activeElement;
    }
    return a;
}

/* ─── visibility ───────────────────────────────────────────────────────── */

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "META", "LINK"]);

/** Rendered, non-zero-size, not display:none/visibility:hidden, not aria-hidden/inert. */
export function isVisible(el: Element): boolean {
    if (SKIP_TAGS.has(el.tagName)) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
        // display:contents hosts have no box of their own; judge by children.
        const cs = getComputedStyle(el);
        if (cs.display !== "contents") return false;
    }
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.visibility === "collapse") return false;
    // checkVisibility walks ancestors for display:none / content-visibility.
    const cv = (el as Element & { checkVisibility?: (o?: unknown) => boolean }).checkVisibility;
    if (typeof cv === "function" && cs.display !== "contents" && !cv.call(el, { checkOpacity: false })) return false;
    const hidden = composedClosest(el, (e) =>
        e.getAttribute("aria-hidden") === "true" || e.hasAttribute("inert") || (e as HTMLElement).hidden === true);
    return !hidden;
}

function inViewport(rect: DOMRect): boolean {
    return rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth;
}

/** Element actually under (x,y), descending through shadow roots. */
function deepElementFromPoint(x: number, y: number): Element | null {
    let el = document.elementFromPoint(x, y);
    let guard = 0;
    while (el && (el as HTMLElement).shadowRoot && guard++ < 32) {
        const inner = (el as HTMLElement).shadowRoot!.elementFromPoint(x, y);
        if (!inner || inner === el) break;
        el = inner;
    }
    return el;
}

/** Something else (a modal, a popover) paints over the element's centre. */
export function isObscured(el: Element): boolean {
    const r = el.getBoundingClientRect();
    if (!inViewport(r)) return false; // off-screen: we scroll before acting
    const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
    const y = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
    const hit = deepElementFromPoint(x, y);
    if (!hit) return false;
    return !(composedContains(el, hit) || composedContains(hit, el));
}

/* ─── roles + accessible names ─────────────────────────────────────────── */

const INTERACTIVE_ROLES = new Set([
    "button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox",
    "menuitemradio", "option", "textbox", "searchbox", "combobox", "listbox", "slider",
    "spinbutton", "treeitem",
]);

export function roleOf(el: Element): string {
    const explicit = el.getAttribute("role")?.trim().split(/\s+/)[0];
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    switch (tag) {
        case "button": case "summary": return "button";
        case "a": return el.hasAttribute("href") ? "link" : "generic";
        case "select": return (el as HTMLSelectElement).multiple ? "listbox" : "combobox";
        case "textarea": return "textbox";
        case "option": return "option";
        case "img": return "img";
        case "dialog": return "dialog";
        case "nav": return "navigation";
        case "main": return "main";
        case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": return "heading";
        case "input": {
            const t = ((el as HTMLInputElement).type || "text").toLowerCase();
            if (t === "checkbox") return "checkbox";
            if (t === "radio") return "radio";
            if (t === "range") return "slider";
            if (t === "number") return "spinbutton";
            if (t === "search") return "searchbox";
            if (["button", "submit", "reset", "image"].includes(t)) return "button";
            if (t === "hidden") return "none";
            return "textbox";
        }
    }
    if ((el as HTMLElement).isContentEditable && !composedParent(el)?.closest?.("[contenteditable]")) return "textbox";
    return "generic";
}

function textOf(el: Element): string {
    // Light DOM text + shadow text (innerText misses shadow content).
    const parts: string[] = [];
    const walk = (n: Node) => {
        if (n.nodeType === Node.TEXT_NODE) {
            parts.push(n.nodeValue ?? "");
            return;
        }
        if (!(n instanceof Element)) {
            for (const c of Array.from(n.childNodes)) walk(c);
            return;
        }
        if (SKIP_TAGS.has(n.tagName)) return;
        if (n.getAttribute("aria-hidden") === "true") return;
        if (n.tagName === "SLOT") {
            const assigned = (n as HTMLSlotElement).assignedNodes({ flatten: true });
            const list = assigned.length ? assigned : Array.from(n.childNodes);
            for (const c of list) walk(c);
            return;
        }
        if (n.tagName === "svg" || n.tagName === "SVG") {
            const t = n.querySelector("title")?.textContent;
            if (t) parts.push(` ${t} `);
            return;
        }
        if (n.tagName === "IMG") {
            const alt = n.getAttribute("alt");
            if (alt) parts.push(` ${alt} `);
            return;
        }
        const sr = (n as HTMLElement).shadowRoot;
        if (sr) {
            for (const c of Array.from(sr.childNodes)) walk(c);
            return; // light children reach the screen through <slot>
        }
        const block = getComputedStyleSafe(n)?.display;
        const isBlock = block && block !== "inline" && block !== "contents";
        if (isBlock) parts.push(" ");
        for (const c of Array.from(n.childNodes)) walk(c);
        if (isBlock) parts.push(" ");
    };
    walk(el);
    return collapse(parts.join(""));
}

function getComputedStyleSafe(el: Element): CSSStyleDeclaration | null {
    try { return getComputedStyle(el); } catch { return null; }
}

function collapse(s: string): string {
    return s.replace(/\s+/g, " ").trim();
}

function byIdInRoot(el: Element, id: string): Element | null {
    const root = el.getRootNode() as Document | ShadowRoot;
    try { return root.getElementById ? root.getElementById(id) : (root as ShadowRoot).querySelector(`#${CSS.escape(id)}`); } catch { return null; }
}

/** Accessible name, approximating the accname algorithm closely enough for targeting. */
export function accessibleName(el: Element): string {
    const labelledby = el.getAttribute("aria-labelledby");
    if (labelledby) {
        const t = labelledby.split(/\s+/).map((id) => byIdInRoot(el, id)).filter(Boolean).map((e) => textOf(e!)).join(" ");
        if (collapse(t)) return collapse(t);
    }
    const aria = el.getAttribute("aria-label");
    if (aria && collapse(aria)) return collapse(aria);
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        const input = el as HTMLInputElement;
        const t = (input.type || "").toLowerCase();
        if (["button", "submit", "reset"].includes(t) && input.value) return collapse(input.value);
        const labels = (input as HTMLInputElement).labels;
        if (labels && labels.length) {
            const t2 = Array.from(labels).map((l) => textOf(l)).join(" ");
            if (collapse(t2)) return collapse(t2);
        }
        const wrap = el.closest("label");
        if (wrap && collapse(textOf(wrap))) return collapse(textOf(wrap));
        const ph = el.getAttribute("placeholder");
        if (ph) return collapse(ph);
    }
    if (tag === "IMG") {
        const alt = el.getAttribute("alt");
        if (alt) return collapse(alt);
    }
    const text = textOf(el);
    if (text) return text.slice(0, 200);
    const title = el.getAttribute("title") || el.getAttribute("data-tooltip") || el.getAttribute("data-tip");
    if (title) return collapse(title);
    // Icon-only custom element: try its shadow root's labelled control.
    return "";
}

function isNativelyInteractive(el: Element): boolean {
    const tag = el.tagName;
    if (tag === "BUTTON" || tag === "SELECT" || tag === "TEXTAREA" || tag === "SUMMARY") return !(el as HTMLButtonElement).disabled;
    if (tag === "INPUT") return (el as HTMLInputElement).type !== "hidden" && !(el as HTMLInputElement).disabled;
    if (tag === "A") return el.hasAttribute("href");
    if ((el as HTMLElement).isContentEditable) return true;
    return false;
}

/** True when an agent click/type on this element can do something. */
export function isInteractive(el: Element): boolean {
    if (isNativelyInteractive(el)) return true;
    const role = roleOf(el);
    if (INTERACTIVE_ROLES.has(role)) return true;
    const ti = el.getAttribute("tabindex");
    if (ti !== null && Number(ti) >= 0) return true;
    if ((el as HTMLElement).onclick) return true;
    // Lit @click handlers are invisible to the DOM; a pointer cursor that the
    // element sets itself (not inherited from a clickable parent) is the tell.
    const cs = getComputedStyleSafe(el);
    if (cs?.cursor === "pointer") {
        const parent = composedParent(el);
        const pcs = parent ? getComputedStyleSafe(parent) : null;
        if (!pcs || pcs.cursor !== "pointer") return true;
    }
    return false;
}

function isDisabled(el: Element): boolean {
    if ((el as HTMLButtonElement).disabled === true) return true;
    return el.getAttribute("aria-disabled") === "true";
}

/* ─── refs ─────────────────────────────────────────────────────────────── */

type RefEntry = { el: WeakRef<Element>; role: string; name: string; cx: number; cy: number };
const refs = new Map<string, RefEntry>();
const refOfEl = new WeakMap<Element, string>();
let refSeq = 0;

/** Stable ref for an element (same element → same ref for the page lifetime). */
export function refFor(el: Element, role = roleOf(el), name = accessibleName(el)): string {
    const existing = refOfEl.get(el);
    if (existing && refs.get(existing)?.el.deref() === el) return existing;
    const id = `e${++refSeq}`;
    const r = el.getBoundingClientRect();
    refs.set(id, { el: new WeakRef(el), role, name, cx: r.left + r.width / 2 + window.scrollX, cy: r.top + r.height / 2 + window.scrollY });
    refOfEl.set(el, id);
    if (refs.size > 4000) {
        // Drop the oldest quarter (Map keeps insertion order).
        let n = 0;
        for (const k of refs.keys()) { if (n++ > 1000) break; refs.delete(k); }
    }
    return id;
}

/** Element behind a ref; re-resolves by role+name (nearest position) when Lit replaced the node. */
export function elementForRef(ref: string): Element | null {
    const entry = refs.get(ref);
    if (!entry) return null;
    const el = entry.el.deref();
    if (el && el.isConnected && isVisible(el)) return el;
    let best: { el: Element; d: number } | null = null;
    for (const e of allElements()) {
        if (roleOf(e) !== entry.role || !isVisible(e) || accessibleName(e) !== entry.name) continue;
        const r = e.getBoundingClientRect();
        const d = Math.hypot(r.left + r.width / 2 + window.scrollX - entry.cx, r.top + r.height / 2 + window.scrollY - entry.cy);
        if (!best || d < best.d) best = { el: e, d };
    }
    if (best) {
        entry.el = new WeakRef(best.el);
        refOfEl.set(best.el, ref);
    }
    return best?.el ?? null;
}

/* ─── target resolution ───────────────────────────────────────────────── */

export interface TargetSpec {
    /** Fuzzy visible text / accessible name ("New document", "spec"). */
    text?: string;
    /** Exact accessible name (case-insensitive). */
    name?: string;
    /** data-testid / data-test-id / data-ui-target / id. */
    testid?: string;
    /** CSS selector, matched inside every open shadow root. */
    selector?: string;
    /** ARIA role filter (button, link, tab, textbox, checkbox, menuitem, option, ...). */
    role?: string;
    /** Ref returned by find_elements / get_visible_text. */
    ref?: string;
    /** Pick the n-th candidate (0-based) instead of failing on ambiguity. */
    index?: number;
    /** Restrict to the subtree of a container whose name/heading contains this text (e.g. a dialog title or panel name). */
    within?: string;
}

export interface ElementInfo {
    ref: string;
    role: string;
    name: string;
    tag: string;
    /** Nearest dialog / landmark / heading context, for telling look-alikes apart. */
    context?: string;
    inViewport: boolean;
    obscured?: boolean;
    disabled?: boolean;
    value?: string;
    checked?: boolean;
    rect: { x: number; y: number; w: number; h: number };
}

export type ResolveResult =
    | { ok: true; element: Element; info: ElementInfo; matchedOn: string }
    | { ok: false; code: "NOT_FOUND" | "AMBIGUOUS" | "INVALID"; error: string; candidates?: ElementInfo[] };

const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();

/** Role aliases agents use loosely. */
function roleMatches(want: string, el: Element): boolean {
    const w = want.toLowerCase().trim();
    const r = roleOf(el);
    if (w === r) return true;
    if (w === "input" || w === "field" || w === "textbox") return r === "textbox" || r === "searchbox" || r === "combobox" || r === "spinbutton";
    if (w === "button") return r === "button" || r === "menuitem";
    if (w === "item" || w === "menuitem") return r.startsWith("menuitem") || r === "option" || r === "treeitem";
    if (w === "select" || w === "dropdown") return r === "combobox" || r === "listbox";
    if (w === "toggle") return r === "switch" || r === "checkbox";
    // A CSS-ish tag filter ("a", "button") still works.
    return el.tagName.toLowerCase() === w;
}

function contextOf(el: Element): string | undefined {
    const box = composedClosest(el, (e) => {
        const r = roleOf(e);
        return r === "dialog" || r === "alertdialog" || r === "navigation" || r === "region" || r === "tabpanel"
            || e.tagName === "DIALOG" || e.tagName === "ASIDE" || e.tagName === "SECTION" || e.tagName === "HEADER" || e.tagName === "NAV";
    });
    if (!box) return undefined;
    const label = box.getAttribute("aria-label")
        || (box.getAttribute("aria-labelledby") ? accessibleName(box) : "")
        || box.querySelector?.("h1,h2,h3,h4,[role=heading],.title,header")?.textContent
        || "";
    const kind = roleOf(box) !== "generic" ? roleOf(box) : box.tagName.toLowerCase();
    const l = collapse(label).slice(0, 60);
    return l ? `${kind} "${l}"` : kind;
}

export function describe(el: Element, name = accessibleName(el)): ElementInfo {
    const r = el.getBoundingClientRect();
    const role = roleOf(el);
    const info: ElementInfo = {
        ref: refFor(el, role, name),
        role,
        name: name.slice(0, 120),
        tag: el.tagName.toLowerCase(),
        inViewport: inViewport(r),
        rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
    };
    const ctx = contextOf(el);
    if (ctx) info.context = ctx;
    if (isDisabled(el)) info.disabled = true;
    if (info.inViewport && isObscured(el)) info.obscured = true;
    if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) info.checked = el.checked;
    else if (el.getAttribute("aria-checked")) info.checked = el.getAttribute("aria-checked") === "true";
    else if (el.getAttribute("aria-selected")) info.checked = el.getAttribute("aria-selected") === "true";
    if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) {
        info.value = isSecretField(el) ? "••••" : String(el.value ?? "").slice(0, 120);
    }
    return info;
}

function scoreText(q: string, name: string): number {
    const n = norm(name);
    if (!n) return 0;
    if (n === q) return 100;
    if (n.startsWith(q) && /\W|^$/.test(n.charAt(q.length) || "")) return 85;
    // whole-word containment
    const re = new RegExp(`(^|[^a-z0-9])${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`);
    if (re.test(n)) return Math.max(50, 75 - Math.min(25, Math.floor((n.length - q.length) / 4)));
    if (n.includes(q)) return 40;
    const words = q.split(" ").filter(Boolean);
    if (words.length > 1 && words.every((w) => n.includes(w))) return 30;
    return 0;
}

function scopeRoots(within: string): Element[] {
    const q = norm(within);
    const out: Element[] = [];
    for (const el of allElements()) {
        if (!isVisible(el)) continue;
        const role = roleOf(el);
        const isContainer = role === "dialog" || role === "alertdialog" || role === "region" || role === "tabpanel"
            || role === "navigation" || role === "main" || role === "list" || role === "grid" || role === "tree"
            || ["DIALOG", "SECTION", "ASIDE", "NAV", "FORM", "ARTICLE", "MAIN"].includes(el.tagName)
            || el.tagName.includes("-");
        if (!isContainer) continue;
        const label = el.getAttribute("aria-label") || (el.getAttribute("aria-labelledby") ? accessibleName(el) : "");
        const heading = (el.tagName.includes("-") ? null : el.querySelector?.("h1,h2,h3,h4,[role=heading]"))?.textContent ?? "";
        const tagName = el.tagName.toLowerCase();
        if ((label && norm(label).includes(q)) || (heading && norm(heading).includes(q)) || tagName.includes(q.replace(/\s+/g, "-"))) {
            out.push(el);
        }
    }
    // Innermost containers win (drop ones that contain another match).
    return out.filter((a) => !out.some((b) => b !== a && composedContains(a, b)));
}

/**
 * Score every visible candidate against the spec. Exported for find_elements.
 * Higher score = better; ties are what makes a request ambiguous.
 */
export function rankCandidates(spec: TargetSpec, limit = 200): Array<{ el: Element; name: string; score: number; matchedOn: string }> {
    let pool: Element[];
    let matchedOn = "text";
    if (spec.selector) {
        try { pool = deepQueryAll(spec.selector); } catch (e) { throw new Error(`invalid selector: ${(e as Error).message}`); }
        matchedOn = "selector";
    } else if (spec.testid) {
        const t = CSS.escape(spec.testid);
        pool = deepQueryAll(`[data-testid="${t}"],[data-test-id="${t}"],[data-ui-target="${t}"],[data-target-id="${t}"],[data-target="${t}"],#${t}`);
        matchedOn = "testid";
    } else {
        pool = allElements();
    }
    if (spec.within) {
        const roots = scopeRoots(spec.within);
        pool = pool.filter((el) => roots.some((r) => composedContains(r, el)));
    }
    const q = norm(spec.text ?? spec.name ?? "");
    const exact = spec.name !== undefined && spec.text === undefined;
    const scored: Array<{ el: Element; name: string; score: number; matchedOn: string }> = [];
    for (const el of pool) {
        if (!isVisible(el)) continue;
        if (spec.role && !roleMatches(spec.role, el)) continue;
        const usingQuery = !!q;
        // With a text query, only interactive elements are click targets; a
        // plain-text match is promoted to its nearest interactive ancestor.
        if (!usingQuery) {
            if (!spec.selector && !spec.testid && !spec.role) continue;
            scored.push({ el, name: accessibleName(el), score: 50, matchedOn });
            continue;
        }
        if (!isInteractive(el) && !(spec.selector || spec.testid)) continue;
        const name = accessibleName(el);
        let s = exact ? (norm(name) === q ? 100 : 0) : scoreText(q, name);
        if (!s && !exact) {
            // title/tooltip often carries the label of icon buttons
            const alt = el.getAttribute("title") || el.getAttribute("data-tooltip") || "";
            if (alt) s = Math.max(0, scoreText(q, alt) - 5);
        }
        if (!s) continue;
        scored.push({ el, name, score: s, matchedOn: exact ? "name" : matchedOn });
    }
    // Plain text that isn't itself clickable (a heading, a list row label):
    // fall back to the closest interactive ancestor of the matching text.
    if (q && !scored.length && !spec.selector && !spec.testid) {
        for (const el of pool) {
            if (!isVisible(el) || isInteractive(el)) continue;
            const own = ownText(el);
            if (!own) continue;
            const s = exact ? (norm(own) === q ? 90 : 0) : scoreText(q, own);
            if (!s) continue;
            const target = composedClosest(el, (e) => e !== el && isInteractive(e) && isVisible(e)) ?? el;
            if (spec.role && !roleMatches(spec.role, target)) continue;
            scored.push({ el: target, name: accessibleName(target) || own, score: s - 10, matchedOn: "text (container)" });
        }
    }
    // Same element reached twice → keep the best score.
    const best = new Map<Element, (typeof scored)[number]>();
    for (const c of scored) {
        const prev = best.get(c.el);
        if (!prev || c.score > prev.score) best.set(c.el, c);
    }
    let list = [...best.values()];
    // Nested matches (a clickable card wrapping a matching button): keep the
    // innermost — that is the control the user means.
    list = list.filter((a) => !list.some((b) => b !== a && b.score >= a.score && composedContains(a.el, b.el)));
    for (const c of list) {
        if (isDisabled(c.el)) c.score -= 20;
        const r = c.el.getBoundingClientRect();
        if (inViewport(r)) {
            c.score += 3;
            if (isObscured(c.el)) c.score -= 30; // behind a modal / popover
        }
    }
    list.sort((a, b) => b.score - a.score);
    return list.slice(0, limit);
}

function ownText(el: Element): string {
    let t = "";
    for (const n of Array.from(el.childNodes)) if (n.nodeType === Node.TEXT_NODE) t += n.nodeValue ?? "";
    return collapse(t);
}

export function resolveTarget(spec: TargetSpec): ResolveResult {
    if (spec.ref) {
        const el = elementForRef(spec.ref);
        if (!el) return { ok: false, code: "NOT_FOUND", error: `ref ${spec.ref} is gone (the page changed). Call find_elements / get_visible_text again.` };
        return { ok: true, element: el, info: describe(el), matchedOn: "ref" };
    }
    if (!spec.text && !spec.name && !spec.testid && !spec.selector && !spec.role) {
        return { ok: false, code: "INVALID", error: "pass one of text | name | testid | selector | role | ref" };
    }
    let ranked: ReturnType<typeof rankCandidates>;
    try { ranked = rankCandidates(spec); } catch (e) {
        return { ok: false, code: "INVALID", error: (e as Error).message };
    }
    const what = spec.text ?? spec.name ?? spec.testid ?? spec.selector ?? spec.role;
    if (!ranked.length) {
        const near = spec.text || spec.name ? suggestionsFor(spec) : [];
        return {
            ok: false,
            code: "NOT_FOUND",
            error: `no visible element matches ${JSON.stringify(what)}${spec.role ? ` with role ${spec.role}` : ""}${spec.within ? ` within ${JSON.stringify(spec.within)}` : ""}. Call find_elements or get_visible_text to see what is on screen.`,
            ...(near.length ? { candidates: near } : {}),
        };
    }
    if (typeof spec.index === "number") {
        const pick = ranked[Math.max(0, Math.trunc(spec.index))];
        if (!pick) return { ok: false, code: "NOT_FOUND", error: `index ${spec.index} out of range (${ranked.length} matches)`, candidates: ranked.slice(0, 8).map((c) => describe(c.el, c.name)) };
        return { ok: true, element: pick.el, info: describe(pick.el, pick.name), matchedOn: pick.matchedOn };
    }
    const top = ranked[0]!;
    const ties = ranked.filter((c) => c.score === top.score);
    // A selector/testid that names one specific thing may still match a list:
    // that is ambiguous too, unless all hits are the very same control.
    if (ties.length > 1) {
        return {
            ok: false,
            code: "AMBIGUOUS",
            error: `${ties.length} visible elements match ${JSON.stringify(what)} equally well. Retry with ref (or index / role / within) — never guess with coordinates.`,
            candidates: ties.slice(0, 10).map((c) => describe(c.el, c.name)),
        };
    }
    return { ok: true, element: top.el, info: describe(top.el, top.name), matchedOn: top.matchedOn };
}

function suggestionsFor(spec: TargetSpec): ElementInfo[] {
    const words = norm(spec.text ?? spec.name ?? "").split(" ").filter((w) => w.length > 2);
    if (!words.length) return [];
    const out: ElementInfo[] = [];
    for (const el of allElements()) {
        if (out.length >= 6) break;
        if (!isInteractive(el) || !isVisible(el)) continue;
        const n = norm(accessibleName(el));
        if (n && words.some((w) => n.includes(w))) out.push(describe(el));
    }
    return out;
}

export function findElements(spec: TargetSpec & { limit?: number }): ElementInfo[] {
    const limit = Math.max(1, Math.min(60, spec.limit ?? 20));
    if (!spec.text && !spec.name && !spec.testid && !spec.selector && !spec.role) {
        // No filter: every visible interactive element (viewport first).
        const all = allElements().filter((el) => isInteractive(el) && isVisible(el));
        const inView = all.filter((el) => inViewport(el.getBoundingClientRect()));
        const rest = all.filter((el) => !inView.includes(el));
        return dedupeNested([...inView, ...rest]).slice(0, limit).map((el) => describe(el));
    }
    return rankCandidates(spec, limit).map((c) => describe(c.el, c.name));
}

function dedupeNested(list: Element[]): Element[] {
    const set = new Set(list);
    return list.filter((a) => {
        // drop a wrapper whose only role is "clickable" when it contains other listed controls
        if (roleOf(a) !== "generic") return true;
        for (const b of set) if (b !== a && composedContains(a, b)) return false;
        return true;
    });
}

/* ─── human-only guard ─────────────────────────────────────────────────── */

const PAYMENT_RE = /\b(pay|pay now|purchase|buy now|checkout|check out|place order|confirm (payment|purchase|order)|subscribe now|upgrade now|add payment method|withdraw|transfer funds|send money)\b/i;
const DELETE_RE = /\b(delete|deleted forever|permanently|erase|wipe|destroy|purge|empty trash|remove account|cancel subscription)\b/i;
const SECRET_RE = /\b(reveal|show|copy|view) (the )?(api )?(key|secret|token|password|seed|private key|recovery phrase)\b|\b(api key|secret key|private key|seed phrase|recovery phrase)\b.*\b(reveal|show|copy)\b/i;
const TRADE_RE = /\b(buy|sell|long|short)\b.*\b(market|limit|now|lots?|order|confirm)\b|\b(place|submit|confirm) (live )?(trade|order)\b|\bclose (all )?positions?\b|\bflatten( all)?\b|\bgo live\b|\b(enable|start) live trading\b|\bconfirm (buy|sell)\b/i;

export function isSecretField(el: Element): boolean {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
    if (el instanceof HTMLInputElement && el.type === "password") return true;
    const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
    if (ac.includes("password") || ac.startsWith("cc-") || ac.includes(" cc-")) return true;
    const hint = `${el.name} ${el.id} ${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("placeholder") ?? ""} ${el.getAttribute("data-secret") !== null ? "secret" : ""}`.toLowerCase();
    return /\b(password|passcode|api[ _-]?key|secret|token|private[ _-]?key|seed|card number|cvv|cvc)\b/.test(hint);
}

export interface GuardVerdict { blocked: boolean; reason?: string; kind?: "payment" | "delete" | "secret" | "trading" | "marked" }

/**
 * Human-only actions are refused for agents: the user has to do them by hand
 * (or the agent uses the feature's own tool, which carries its approval flow).
 */
export function guardAction(el: Element, verb: "click" | "type" | "select" | "press"): GuardVerdict {
    if (composedClosest(el, (e) => e.hasAttribute("data-agent-ok"))) return { blocked: false };
    const marked = composedClosest(el, (e) => e.hasAttribute("data-human-only"));
    if (marked) {
        return { blocked: true, kind: "marked", reason: marked.getAttribute("data-human-only") || "this control is marked human-only" };
    }
    if ((verb === "type" || verb === "press" || verb === "click") && isSecretField(el)) {
        return { blocked: true, kind: "secret", reason: "password / secret / card fields are typed by the user only (use request_secret for keys)" };
    }
    if (verb === "type" || verb === "press") return { blocked: false };
    const name = `${accessibleName(el)} ${el.getAttribute("title") ?? ""}`.trim();
    // Payment links/buttons and checkout frames.
    const href = el instanceof HTMLAnchorElement ? el.href : "";
    if (PAYMENT_RE.test(name) || /\b(checkout|whop\.com\/checkout|stripe\.com|paypal\.com)\b/i.test(href)) {
        return { blocked: true, kind: "payment", reason: `"${name.slice(0, 60)}" spends money — the user confirms payments themselves` };
    }
    if (DELETE_RE.test(name)) {
        return { blocked: true, kind: "delete", reason: `"${name.slice(0, 60)}" deletes data — ask the user, or use the feature's own tool (it asks for approval)` };
    }
    if (SECRET_RE.test(name)) {
        return { blocked: true, kind: "secret", reason: `"${name.slice(0, 60)}" exposes a secret` };
    }
    const tradeCtx = composedClosest(el, (e) => /trade|order-ticket|ticket|position|terminal/i.test(`${e.tagName} ${(e as HTMLElement).className ?? ""}`));
    if ((TRADE_RE.test(name) && (tradeCtx || /\b(live|market|lots?)\b/i.test(name))) || (tradeCtx && /^(buy|sell)\b/i.test(name.trim()))) {
        return { blocked: true, kind: "trading", reason: `"${name.slice(0, 60)}" is a live-trading action — the user confirms trades themselves` };
    }
    return { blocked: false };
}

/* ─── actions ──────────────────────────────────────────────────────────── */

function centre(el: Element): { clientX: number; clientY: number } {
    const r = el.getBoundingClientRect();
    return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
}

function bringIntoView(el: Element): void {
    const r = el.getBoundingClientRect();
    if (!inViewport(r) || r.top < 0 || r.bottom > window.innerHeight) {
        try { el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" as ScrollBehavior }); } catch { el.scrollIntoView(); }
    }
}

function pointer(el: Element, type: string, extra: MouseEventInit = {}): void {
    const init: MouseEventInit & PointerEventInit = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, ...centre(el), ...extra };
    const ev = type.startsWith("pointer") && typeof PointerEvent === "function"
        ? new PointerEvent(type, { pointerId: 1, pointerType: "mouse", isPrimary: true, ...init })
        : new MouseEvent(type, init);
    el.dispatchEvent(ev);
}

export function performHover(el: Element): void {
    bringIntoView(el);
    for (const t of ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"]) pointer(el, t);
}

export function performClick(el: Element, opts: { double?: boolean } = {}): void {
    bringIntoView(el);
    performHover(el);
    const once = (detail: number) => {
        pointer(el, "pointerdown", { buttons: 1, detail });
        pointer(el, "mousedown", { buttons: 1, detail });
        if ((el as HTMLElement).focus && isInteractive(el)) {
            try { (el as HTMLElement).focus({ preventScroll: true }); } catch { /* not focusable */ }
        }
        pointer(el, "pointerup", { detail });
        pointer(el, "mouseup", { detail });
        // HTMLElement.click() runs default actions (links, checkboxes, labels, submit).
        if (typeof (el as HTMLElement).click === "function") (el as HTMLElement).click();
        else pointer(el, "click", { detail });
    };
    once(1);
    if (opts.double) {
        once(2);
        pointer(el, "dblclick", { detail: 2 });
    }
}

function editableWithin(el: Element): HTMLInputElement | HTMLTextAreaElement | HTMLElement | null {
    const isEditable = (e: Element) =>
        (e instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "reset", "hidden", "file", "image"].includes(e.type))
        || e instanceof HTMLTextAreaElement
        || (e as HTMLElement).isContentEditable;
    if (isEditable(el)) return el as HTMLElement;
    for (const e of allElements(el)) if (isEditable(e) && isVisible(e)) return e as HTMLElement;
    return null;
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
}

/** Type into an input / textarea / contenteditable (React- and Lit-safe events). */
export function performType(el: Element, value: string, opts: { clear?: boolean; submit?: boolean } = {}): { ok: boolean; error?: string; value?: string; target?: Element } {
    const target = editableWithin(el);
    if (!target) return { ok: false, error: "target is not a text field (and has none inside)" };
    bringIntoView(target);
    try { target.focus({ preventScroll: true }); } catch { /* ignore */ }
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        const next = opts.clear === false ? `${target.value ?? ""}${value}` : value;
        setNativeValue(target, next);
        target.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: value, inputType: "insertText" }));
        target.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    } else {
        if (opts.clear !== false) {
            const range = document.createRange();
            range.selectNodeContents(target);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
        }
        let inserted = false;
        try { inserted = document.execCommand("insertText", false, value); } catch { inserted = false; }
        if (!inserted) {
            if (opts.clear !== false) target.textContent = value;
            else target.textContent = `${target.textContent ?? ""}${value}`;
            target.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: value, inputType: "insertText" }));
        }
    }
    if (opts.submit) performPress(target, "Enter");
    const v = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target.value : target.textContent ?? "";
    return { ok: true, value: isSecretField(target) ? "••••" : v.slice(0, 200), target };
}

const KEY_CODES: Record<string, string> = {
    Enter: "Enter", Escape: "Escape", Esc: "Escape", Tab: "Tab", Backspace: "Backspace", Delete: "Delete",
    ArrowUp: "ArrowUp", ArrowDown: "ArrowDown", ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight",
    Up: "ArrowUp", Down: "ArrowDown", Left: "ArrowLeft", Right: "ArrowRight", Space: " ", " ": " ",
    Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
};

/** Press a key (optionally with modifiers: "Ctrl+K", "Shift+Tab", "Meta+Enter"). */
export function performPress(target: Element | null, combo: string): { key: string; target: string } {
    const parts = combo.split("+").map((p) => p.trim()).filter(Boolean);
    const rawKey = parts.pop() ?? "";
    const mods = new Set(parts.map((p) => p.toLowerCase()));
    const key = KEY_CODES[rawKey] ?? (rawKey.length === 1 ? rawKey : rawKey);
    const el = (target ?? deepActiveElement() ?? document.body) as HTMLElement;
    const code = key === " " ? "Space" : key.length === 1 ? (/[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key) : key;
    const init: KeyboardEventInit = {
        key, code, bubbles: true, cancelable: true, composed: true,
        ctrlKey: mods.has("ctrl") || mods.has("control"),
        shiftKey: mods.has("shift"),
        altKey: mods.has("alt") || mods.has("option"),
        metaKey: mods.has("meta") || mods.has("cmd") || mods.has("command"),
    };
    const down = new KeyboardEvent("keydown", init);
    const proceed = el.dispatchEvent(down);
    if (proceed && key.length === 1 && !init.ctrlKey && !init.metaKey) el.dispatchEvent(new KeyboardEvent("keypress", init));
    el.dispatchEvent(new KeyboardEvent("keyup", init));
    // Enter / Space default actions that synthetic events don't trigger.
    if (proceed && (key === "Enter" || key === " ")) {
        const role = roleOf(el);
        if (role === "button" || role === "link" || role === "menuitem" || role === "tab" || role === "option") {
            if (key === "Enter" || role !== "link") (el as HTMLElement).click?.();
        } else if (key === "Enter" && el instanceof HTMLInputElement && el.form) {
            el.form.requestSubmit?.();
        }
    }
    return { key: combo, target: `${el.tagName.toLowerCase()}${accessibleName(el) ? ` "${accessibleName(el).slice(0, 40)}"` : ""}` };
}

/**
 * Pick an option: native <select> (by label or value), checkbox / radio /
 * switch (`checked`), or a custom combobox/listbox (open it, click the option).
 */
export async function performSelect(el: Element, opts: { option?: string; checked?: boolean }): Promise<{ ok: boolean; error?: string; selected?: string; checked?: boolean; candidates?: string[] }> {
    bringIntoView(el);
    const select = el instanceof HTMLSelectElement ? el : (allElements(el).find((e) => e instanceof HTMLSelectElement) as HTMLSelectElement | undefined);
    if (select && opts.option !== undefined) {
        const want = norm(opts.option);
        const options = Array.from(select.options);
        const opt = options.find((o) => norm(o.label || o.text) === want || o.value === opts.option)
            ?? options.find((o) => norm(o.label || o.text).includes(want));
        if (!opt) return { ok: false, error: `no option ${JSON.stringify(opts.option)}`, candidates: options.map((o) => o.label || o.text).slice(0, 30) };
        select.focus();
        select.value = opt.value;
        select.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        return { ok: true, selected: opt.label || opt.text };
    }
    const role = roleOf(el);
    if (opts.checked !== undefined || role === "checkbox" || role === "switch" || role === "radio") {
        const input = el instanceof HTMLInputElement ? el : (allElements(el).find((e) => e instanceof HTMLInputElement && (e.type === "checkbox" || e.type === "radio")) as HTMLInputElement | undefined);
        const current = input ? input.checked : el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-pressed") === "true";
        const want = opts.checked ?? !current;
        if (current !== want) performClick(input && isVisible(input) ? input : el);
        const after = input ? input.checked : el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-pressed") === "true";
        return { ok: true, checked: after };
    }
    if (opts.option === undefined) return { ok: false, error: "pass option (for a dropdown) or checked (for a checkbox/switch)" };
    // Custom dropdown: open it, then click the option by name.
    performClick(el);
    await nextFrames(2);
    const pick = resolveTarget({ text: opts.option, role: "option" });
    const fallback = pick.ok ? pick : resolveTarget({ text: opts.option, role: "menuitem" });
    const final = fallback.ok ? fallback : resolveTarget({ text: opts.option });
    if (!final.ok) return { ok: false, error: `opened the dropdown but found no option ${JSON.stringify(opts.option)}`, candidates: (final.candidates ?? []).map((c) => c.name) };
    performClick(final.element);
    return { ok: true, selected: final.info.name };
}

export function nextFrames(n = 1): Promise<void> {
    return new Promise((resolve) => {
        let left = n;
        const step = () => {
            if (--left <= 0) resolve();
            else if (typeof requestAnimationFrame === "function") requestAnimationFrame(step);
            else setTimeout(step, 16);
        };
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(step);
        else setTimeout(step, 16);
        // rAF is paused in background tabs; never hang the dispatch.
        setTimeout(resolve, 120 * n);
    });
}

/** Wait (polling) until a deep selector / predicate yields an element. */
export async function waitForElement<T extends Element = Element>(find: () => T | null | undefined, timeoutMs = 4000): Promise<T | null> {
    const end = Date.now() + timeoutMs;
    for (;;) {
        const el = find();
        if (el) return el;
        if (Date.now() > end) return null;
        await new Promise((r) => setTimeout(r, 60));
    }
}

/* ─── visible text / accessible tree ──────────────────────────────────── */

const LANDMARK_ROLES = new Set(["dialog", "alertdialog", "navigation", "main", "region", "tabpanel", "menu", "listbox", "tablist", "toolbar", "form", "banner", "complementary"]);

/**
 * Compact accessible tree of what is on screen: headings, landmarks, and every
 * visible interactive element (with its ref), plus short text runs. Viewport
 * only by default; `all` includes scrolled-away content.
 */
export function visibleTextTree(opts: { all?: boolean; maxChars?: number; within?: string } = {}): { text: string; truncated: boolean; refs: number } {
    const maxChars = Math.max(500, Math.min(30000, opts.maxChars ?? 6000));
    const lines: string[] = [];
    let chars = 0;
    let refsOut = 0;
    let truncated = false;
    const emitted = new Set<Element>();
    const push = (depth: number, line: string) => {
        if (truncated) return;
        const l = `${"  ".repeat(Math.min(depth, 8))}${line}`;
        if (chars + l.length + 1 > maxChars) { truncated = true; return; }
        lines.push(l);
        chars += l.length + 1;
    };
    const roots = opts.within ? scopeRoots(opts.within) : [document.body];
    const visit = (node: Element, depth: number) => {
        if (truncated) return;
        if (SKIP_TAGS.has(node.tagName)) return;
        if (node.tagName === "SLOT") {
            const assigned = (node as HTMLSlotElement).assignedElements({ flatten: true });
            for (const a of assigned.length ? assigned : Array.from(node.children)) visit(a, depth);
            return;
        }
        if (node.getAttribute("aria-hidden") === "true" || node.hasAttribute("inert")) return;
        const style = getComputedStyleSafe(node);
        if (style && (style.display === "none" || style.visibility === "hidden")) return;
        const rect = node.getBoundingClientRect();
        if (!opts.all && style?.display !== "contents" && rect.width > 0 && rect.height > 0 && !inViewport(rect)) {
            // Off-screen subtree — but fixed overlays inside still matter only if visible; skip.
            return;
        }
        let childDepth = depth;
        const role = roleOf(node);
        if (isInteractive(node) && isVisible(node) && !emitted.has(node)) {
            emitted.add(node);
            const info = describe(node);
            refsOut++;
            let line = `${info.role} "${info.name.slice(0, 80)}" [${info.ref}]`;
            if (info.value !== undefined) line += ` value=${JSON.stringify(info.value.slice(0, 60))}`;
            if (info.checked !== undefined) line += info.checked ? " (checked)" : " (unchecked)";
            if (info.disabled) line += " (disabled)";
            if (info.obscured) line += " (covered)";
            push(depth, line);
            // Interactive leaf: its text is its name; don't repeat inner text.
            if (!node.children.length && !(node as HTMLElement).shadowRoot) return;
            if (!allElements(node).some((e) => e !== node && isInteractive(e) && isVisible(e))) return;
            childDepth = depth + 1;
        } else if (role === "heading" && isVisible(node)) {
            push(depth, `heading "${accessibleName(node).slice(0, 100)}"`);
            return;
        } else if (LANDMARK_ROLES.has(role) || node.tagName === "DIALOG") {
            const n = node.getAttribute("aria-label") || (node.getAttribute("aria-labelledby") ? accessibleName(node) : "");
            push(depth, `${role === "generic" ? node.tagName.toLowerCase() : role}${n ? ` "${n.slice(0, 60)}"` : ""}:`);
            childDepth = depth + 1;
        }
        // Text runs directly inside this node.
        const own = ownText(node);
        if (own && own.length > 1 && !isInteractive(node) && rect.width > 0) push(childDepth, `text ${JSON.stringify(own.slice(0, 160))}`);
        // A shadow host renders its shadow tree; light children arrive via <slot>.
        const sr = (node as HTMLElement).shadowRoot;
        for (const k of Array.from(sr ? sr.children : node.children)) visit(k, childDepth);
    };
    for (const r of roots) visit(r, 0);
    return { text: lines.join("\n"), truncated, refs: refsOut };
}
