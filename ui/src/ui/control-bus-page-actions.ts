/**
 * Generic element actions of the "page" view — click / type / select / press /
 * hover / scroll_into_view / find_elements / get_visible_text on whatever page
 * is on screen. The DOM work lives in control-bus-dom.ts; this file adapts it
 * to UIControlBus action shapes + results.
 */

import type { ControlActionResult } from "./control-bus";
import { clickCanvasLabel } from "./control-bus-canvas-labels";
import * as dom from "./control-bus-dom";

const TARGET_ARGS = {
    text: "string? visible label / accessible name, fuzzy ('New document', 'spec')",
    name: "string? exact accessible name (case-insensitive)",
    role: "string? button|link|tab|textbox|checkbox|switch|menuitem|option|combobox|heading|...",
    testid: "string? data-testid / data-ui-target / id",
    selector: "string? CSS selector (pierces shadow DOM)",
    ref: "string? ref from find_elements / get_visible_text (most reliable)",
    index: "number? pick the n-th match (0-based) instead of failing on ambiguity",
    within: "string? only inside the dialog / panel / section whose title contains this",
} as const;

export const GENERIC_ELEMENT_ACTIONS: Array<{ type: string; args?: Record<string, unknown>; doc?: string }> = [
    { type: "click", args: { ...TARGET_ARGS, nodeId: "string? canvas label id (from an AMBIGUOUS canvas answer)" }, doc: "Also clicks labels drawn on a canvas (knowledge-graph nodes: selects + flies to the node and opens its details). Click any visible control by its label — buttons, links, tabs, list rows (e.g. a document title in the Documents tree), menu items, icon buttons (aria-label/title). Resolves accessible-name first inside every shadow root; visible elements only; prefers what is not covered by a modal. Ambiguous → ok=false code AMBIGUOUS with candidates (each has a ref) — retry with ref. Returns what was clicked plus the route afterwards." },
    { type: "double_click", args: { ...TARGET_ARGS }, doc: "Double-click (rename-in-place, open-on-double-click lists)." },
    { type: "hover", args: { ...TARGET_ARGS }, doc: "Hover an element (reveals hover menus / tooltips)." },
    { type: "type", args: { target: "string? label of the field (same as text)", ...TARGET_ARGS, value: "string text to type", clear: "boolean? default true (replace the content)", submit: "boolean? press Enter afterwards" }, doc: "Type into an input / textarea / rich editor found by label, placeholder or ref (a wrapper element works: its first text field is used). Fires real input/change events. Password / secret / card fields are refused (HUMAN_ONLY)." },
    { type: "select", args: { target: "string? label of the dropdown / checkbox", ...TARGET_ARGS, option: "string? option label or value", checked: "boolean? for checkbox / switch / radio" }, doc: "Choose a dropdown option (native <select> or custom combobox/listbox: it opens it and clicks the option), or set a checkbox/switch to checked=true|false." },
    { type: "press", args: { key: "string e.g. 'Enter', 'Escape', 'Tab', 'ArrowDown', 'Ctrl+K'", target: "string? label of the element to focus first", ...TARGET_ARGS }, doc: "Press a key (optionally on a target; else on the focused element). Escape closes most dialogs." },
    { type: "scroll_into_view", args: { target: "string? label", ...TARGET_ARGS }, doc: "Scroll an element into the centre of the viewport." },
    { type: "find_elements", args: { text: "string? (omit = every visible control)", role: "string?", within: "string?", selector: "string?", limit: "number? default 20" }, doc: "List matching visible elements WITHOUT acting: [{ref, role, name, context, inViewport, obscured, value?, checked?}]. Use the ref with click/type/select." },
    { type: "get_visible_text", args: { all: "boolean? include scrolled-away content (default: viewport only)", within: "string? only this dialog/panel", maxChars: "number? default 6000" }, doc: "Compact accessible tree of the current page: headings, landmarks, text and every control as `role \"name\" [ref]`. Read this instead of taking a screenshot, then click {ref}." },
];

export const GENERIC_ELEMENT_OPS = new Set(GENERIC_ELEMENT_ACTIONS.map((a) => a.type));

function specFrom(a: Record<string, unknown>): dom.TargetSpec {
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
    const spec: dom.TargetSpec = {
        text: str(a.text) ?? str(a.target) ?? str(a.query) ?? str(a.label),
        name: str(a.name),
        role: str(a.role),
        testid: str(a.testid) ?? str(a.testId),
        selector: str(a.selector),
        ref: str(a.ref),
        within: str(a.within),
    };
    if (typeof a.index === "number" && Number.isFinite(a.index)) spec.index = a.index;
    return spec;
}

function routeNow(): string {
    try { return `${window.location.pathname}${window.location.search}`; } catch { return ""; }
}

function openDialogName(): string | undefined {
    const d = dom.allElements().find((e) => {
        const r = dom.roleOf(e);
        return (r === "dialog" || r === "alertdialog" || (e.tagName === "DIALOG" && (e as HTMLDialogElement).open)) && dom.isVisible(e);
    });
    if (!d) return undefined;
    return d.getAttribute("aria-label") || dom.accessibleName(d).slice(0, 60) || "dialog";
}

function failure(r: Extract<dom.ResolveResult, { ok: false }>): ControlActionResult & Record<string, unknown> {
    return { ok: false, error: r.error, code: r.code, candidates: r.candidates } as ControlActionResult & Record<string, unknown>;
}

/** Resolve the target without acting — used for the Live Action cursor. */
export function previewTarget(a: Record<string, unknown>): Element | null {
    if (a.type === "find_elements" || a.type === "get_visible_text") return null;
    try {
        const r = dom.resolveTarget(specFrom(a));
        return r.ok ? r.element : null;
    } catch {
        return null;
    }
}

export async function runGenericElementAction(
    a: Record<string, unknown>,
    host?: { tab?: unknown },
): Promise<ControlActionResult> {
    if (typeof document === "undefined") return { ok: false, error: "no document — not in a browser" };
    const type = String(a.type);
    if (type === "find_elements") {
        const spec = specFrom(a);
        try {
            const matches = dom.findElements({ ...spec, limit: typeof a.limit === "number" ? a.limit : undefined });
            return { ok: true, result: { count: matches.length, matches, tab: host?.tab, route: routeNow() } };
        } catch (e) {
            return { ok: false, error: (e as Error).message };
        }
    }
    if (type === "get_visible_text") {
        const tree = dom.visibleTextTree({
            all: a.all === true,
            within: typeof a.within === "string" ? a.within : undefined,
            maxChars: typeof a.maxChars === "number" ? a.maxChars : undefined,
        });
        return {
            ok: true,
            result: { tab: host?.tab, route: routeNow(), title: document.title, dialog: openDialogName(), ...tree },
        };
    }

    const spec = specFrom(a);
    // press without a target acts on the focused element.
    const needsTarget = !(type === "press" && !spec.text && !spec.name && !spec.ref && !spec.selector && !spec.testid && !spec.role);
    let el: Element | null = null;
    let info: dom.ElementInfo | undefined;
    let matchedOn: string | undefined;
    if (needsTarget) {
        // Typing: prefer text fields when the label is ambiguous with a button.
        let r: dom.ResolveResult =
            type === "click" && typeof a.nodeId === "string"
                ? { ok: false, code: "NOT_FOUND", error: "canvas node" }
                : dom.resolveTarget(type === "type" && !spec.role && !spec.ref ? { ...spec, role: "textbox" } : spec);
        if (!r.ok && type === "type" && !spec.role && !spec.ref) r = dom.resolveTarget(spec);
        // Labels painted on a canvas (knowledge graph nodes…) aren't DOM:
        // a click by text that the DOM can't place goes to the canvas surface.
        if (!r.ok && r.code === "NOT_FOUND" && type === "click" && (spec.text || spec.name || typeof a.nodeId === "string")) {
            const c = await clickCanvasLabel(spec.text ?? spec.name ?? "", { id: typeof a.nodeId === "string" ? a.nodeId : undefined });
            if (c?.ok) {
                await dom.nextFrames(2);
                return { ok: true, result: { action: type, canvas: c.surface, node: c.node, matchedOn: "canvas-label", route: routeNow(), dialog: openDialogName(), tab: host?.tab } };
            }
            if (c && !c.ok) {
                return { ok: false, code: "AMBIGUOUS", error: `"${spec.text ?? spec.name}" matches several ${c.surface} labels — retry with nodeId`, candidates: c.candidates.map((x) => ({ nodeId: x.id, name: x.label })) } as ControlActionResult & Record<string, unknown>;
            }
        }
        if (!r.ok) return failure(r);
        el = r.element;
        info = r.info;
        matchedOn = r.matchedOn;
    }
    const verb = type === "type" ? "type" : type === "select" ? "select" : type === "press" ? "press" : "click";
    if (el && (type === "click" || type === "double_click" || type === "type" || type === "select" || type === "press")) {
        const g = dom.guardAction(el, verb);
        if (g.blocked) {
            return { ok: false, code: "HUMAN_ONLY", error: `Human-only: ${g.reason}. Ask the user to do this step themselves.`, kind: g.kind, element: info } as ControlActionResult & Record<string, unknown>;
        }
    }
    if (el && info?.disabled && (type === "click" || type === "double_click" || type === "type" || type === "select")) {
        return { ok: false, code: "DISABLED", error: `"${info.name}" is disabled right now (finish the required fields first, or it is not available).`, element: info } as ControlActionResult & Record<string, unknown>;
    }
    const before = routeNow();
    let extra: Record<string, unknown> = {};
    switch (type) {
        case "click":
            dom.performClick(el!);
            break;
        case "double_click":
            dom.performClick(el!, { double: true });
            break;
        case "hover":
            dom.performHover(el!);
            break;
        case "scroll_into_view":
            el!.scrollIntoView({ block: "center", behavior: "smooth" });
            break;
        case "type": {
            const value = typeof a.value === "string" ? a.value : typeof a.textValue === "string" ? a.textValue : undefined;
            if (value === undefined) return { ok: false, error: "value (string) required" };
            const r = dom.performType(el!, value, { clear: a.clear !== false, submit: a.submit === true });
            if (!r.ok) return { ok: false, error: r.error, element: info } as ControlActionResult & Record<string, unknown>;
            if (r.target && dom.guardAction(r.target, "type").blocked) {
                return { ok: false, code: "HUMAN_ONLY", error: "Human-only: that field is a password / secret field." } as ControlActionResult & Record<string, unknown>;
            }
            extra = { value: r.value };
            break;
        }
        case "select": {
            const r = await dom.performSelect(el!, {
                option: typeof a.option === "string" ? a.option : typeof a.value === "string" ? a.value : undefined,
                checked: typeof a.checked === "boolean" ? a.checked : undefined,
            });
            if (!r.ok) return { ok: false, error: r.error, candidates: r.candidates, element: info } as ControlActionResult & Record<string, unknown>;
            extra = { selected: r.selected, checked: r.checked };
            break;
        }
        case "press": {
            const key = typeof a.key === "string" && a.key.trim() ? a.key.trim() : "";
            if (!key) return { ok: false, error: "key required (e.g. 'Enter', 'Escape', 'Ctrl+K')" };
            if (el) {
                try { (el as HTMLElement).focus({ preventScroll: true }); } catch { /* ignore */ }
                if (dom.guardAction(el, "press").blocked) {
                    return { ok: false, code: "HUMAN_ONLY", error: "Human-only: keys are not sent to password / secret fields." } as ControlActionResult & Record<string, unknown>;
                }
            }
            extra = dom.performPress(el, key);
            break;
        }
        default:
            return { ok: false, error: `unknown action: ${type}` };
    }
    await dom.nextFrames(2);
    const after = routeNow();
    return {
        ok: true,
        result: {
            action: type,
            element: info,
            matchedOn,
            ...extra,
            route: after,
            ...(after !== before ? { navigatedFrom: before } : {}),
            dialog: openDialogName(),
            tab: host?.tab,
        },
    };
}
