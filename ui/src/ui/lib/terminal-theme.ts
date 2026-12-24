/**
 * Terminal Theme
 * Black & gold color scheme for xterm.js matching infinibot's aesthetic
 */

import type { ITheme } from '@xterm/xterm';

export const TERMINAL_THEME: ITheme = {
    background: '#040404',
    foreground: '#a1a1aa',
    cursor: 'var(--g-primary)',
    cursorAccent: '#040404',
    selectionBackground: 'color-mix(in srgb, var(--g-primary) 20%, transparent)',
    selectionForeground: '#fafafa',
    selectionInactiveBackground: 'color-mix(in srgb, var(--g-primary) 10%, transparent)',

    // Standard colors
    black: '#0a0a0a',
    red: '#f87171',
    green: '#4ade80',
    yellow: 'var(--g-primary)',
    blue: '#60a5fa',
    magenta: '#c084fc',
    cyan: '#22d3ee',
    white: '#e4e4e7',

    // Bright colors
    brightBlack: '#3f3f46',
    brightRed: '#fca5a5',
    brightGreen: '#86efac',
    brightYellow: '#fcd34d',
    brightBlue: '#93c5fd',
    brightMagenta: '#d8b4fe',
    brightCyan: '#67e8f9',
    brightWhite: '#fafafa',
};

export const TERMINAL_OPTIONS = {
    fontFamily: "'JetBrains Mono', 'Fira Code', 'SF Mono', monospace",
    fontSize: 13,
    lineHeight: 1.2,
    letterSpacing: 0,
    cursorBlink: true,
    cursorStyle: 'block' as const,
    scrollback: 10000,
    tabStopWidth: 4,
    theme: TERMINAL_THEME,
    allowProposedApi: true,
};

// ── Glass pane body clarity ─────────────────────────────────────
//
// Terminal panes render as rounded clear-glass cards (views/terminals-glass
// .styles.ts). By default ("clear") the body is frosted glass: one backdrop
// blur per pane shows the background photo through a light tint, and the
// text carries a soft shadow so it stays legible over light and dark photos.
// "solid" is the optional max-contrast body. The text itself is never blurred.

export type TerminalBodyClarity = "solid" | "clear";
export const TERMINAL_BODY_CLARITY_KEY = "infinibot.terminals.bodyClarity.v1";
/** Appearance first-paint cache owned by the Appearance settings (glass build). */
export const APPEARANCE_CACHE_KEY = "infinibot.appearance.v1";
/** DOM event the Appearance controller fires on every applied change. */
export const APPEARANCE_EVENT = "infinibot:appearance";

export function getTerminalBodyClarity(): TerminalBodyClarity {
    try {
        return globalThis.localStorage?.getItem(TERMINAL_BODY_CLARITY_KEY) === "solid" ? "solid" : "clear";
    } catch {
        return "clear";
    }
}

export function setTerminalBodyClarity(value: TerminalBodyClarity): void {
    try {
        globalThis.localStorage?.setItem(TERMINAL_BODY_CLARITY_KEY, value);
    } catch {
        /* storage full / disabled — the toggle still applies for this view */
    }
}

/**
 * Appearance → "Glass clarity" (0..100) as a 0..1 factor, or null when the
 * user has not set one. Read from the Appearance first-paint cache so the
 * panes follow the same preference without a second store.
 */
export function readAppearanceGlassClarity(raw?: string | null): number | null {
    try {
        const text = raw !== undefined ? raw : globalThis.localStorage?.getItem(APPEARANCE_CACHE_KEY);
        if (!text) return null;
        const rec = JSON.parse(text) as { glassClarity?: unknown };
        const n = typeof rec?.glassClarity === "number" ? rec.glassClarity : Number.NaN;
        if (!Number.isFinite(n)) return null;
        return Math.min(1, Math.max(0, n / 100));
    } catch {
        return null;
    }
}

/**
 * Inline custom properties for a terminal page / grid panel host: the
 * Appearance clarity (0..1) when the user set one. Gutter, header and
 * scrollbar sizes are compiled into the glass CSS from lib/grid-geometry.
 */
export function terminalGlassStyleVars(clarity: number | null): string {
    return clarity === null ? "" : `--tg-clarity:${clarity.toFixed(2)}`;
}
