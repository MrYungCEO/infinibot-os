/**
 * Click labels that are DRAWN, not in the DOM (canvas / WebGL scenes).
 *
 * The DOM resolver can't see text painted on a <canvas>. A canvas surface
 * exposes its labels to agents through one tiny contract on its host element:
 *
 *   el.uiControlLabels?(): Array<{ id: string; label: string }>
 *   el.uiControlActivate?(id: string): void | Promise<void>
 *
 * Built-in adapter: <infinibot-knowledge-graph> (canvas/WebGL graph). It is
 * read through its runtime fields (nodes[], selectNode) so the graph files
 * stay untouched; clicking a label does what a real click on the node does —
 * select it and fly to it, which opens its details panel (whose Open / Focus
 * buttons are ordinary DOM controls for a follow-up click_text).
 */

import * as dom from "./control-bus-dom";

export type CanvasLabel = { id: string; label: string };
type Provider = { surface: string; host: Element; labels: CanvasLabel[]; activate: (id: string) => void | Promise<void> };

function graphProvider(el: Element): Provider | null {
    const g = el as unknown as { nodes?: Array<{ id?: unknown; label?: unknown }>; selectNode?: (id: string, fly?: boolean) => void };
    if (!Array.isArray(g.nodes) || typeof g.selectNode !== "function") return null;
    const labels: CanvasLabel[] = [];
    for (const n of g.nodes) if (typeof n?.id === "string" && typeof n.label === "string" && n.label) labels.push({ id: n.id, label: n.label });
    return { surface: "knowledge-graph", host: el, labels, activate: (id) => g.selectNode!.call(g, id, true) };
}

function contractProvider(el: Element): Provider | null {
    const c = el as unknown as { uiControlLabels?: () => CanvasLabel[]; uiControlActivate?: (id: string) => void | Promise<void> };
    if (typeof c.uiControlLabels !== "function" || typeof c.uiControlActivate !== "function") return null;
    let labels: CanvasLabel[] = [];
    try { labels = c.uiControlLabels.call(c) ?? []; } catch { labels = []; }
    return { surface: el.tagName.toLowerCase(), host: el, labels, activate: (id) => c.uiControlActivate!.call(c, id) };
}

export function canvasProviders(): Provider[] {
    const out: Provider[] = [];
    for (const el of dom.allElements()) {
        if (!dom.isVisible(el)) continue;
        const p = contractProvider(el) ?? (el.tagName === "INFINIBOT-KNOWLEDGE-GRAPH" ? graphProvider(el) : null);
        if (p && p.labels.length) out.push(p);
    }
    return out;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** exact (case-insensitive) → prefix → contains; several at the best tier → ambiguous. */
export function matchLabels(labels: CanvasLabel[], text: string): { hit?: CanvasLabel; candidates: CanvasLabel[] } {
    const q = norm(text);
    if (!q) return { candidates: [] };
    const tiers = [
        labels.filter((l) => norm(l.label) === q),
        labels.filter((l) => norm(l.label).startsWith(q)),
        labels.filter((l) => norm(l.label).includes(q)),
    ];
    for (const t of tiers) {
        if (t.length === 1) return { hit: t[0], candidates: t };
        if (t.length > 1) return { candidates: t.slice(0, 8) };
    }
    return { candidates: [] };
}

/** Try to click a drawn label. undefined = no canvas surface knows this text. */
export async function clickCanvasLabel(
    text: string,
    opts: { id?: string } = {},
): Promise<
    | { ok: true; surface: string; node: CanvasLabel }
    | { ok: false; code: "AMBIGUOUS"; surface: string; candidates: CanvasLabel[] }
    | undefined
> {
    for (const p of canvasProviders()) {
        const byId = opts.id ? p.labels.find((l) => l.id === opts.id) : undefined;
        const m = byId ? { hit: byId, candidates: [byId] } : matchLabels(p.labels, text);
        if (m.hit) {
            await p.activate(m.hit.id);
            return { ok: true, surface: p.surface, node: m.hit };
        }
        if (m.candidates.length > 1) return { ok: false, code: "AMBIGUOUS", surface: p.surface, candidates: m.candidates };
    }
    return undefined;
}
