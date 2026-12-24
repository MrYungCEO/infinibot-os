/**
 * The orb page's host: the Hyprland orb shell (WebKit message handler), the
 * Electron orb window (preload bridge `window.infinibotOrb`), or a plain
 * browser tab (no-ops; used by tests and screenshots).
 */

export type HostMessage =
  | { type: "state"; mode: string; visible: boolean; clip: unknown; share: boolean }
  | { type: "shown"; mode: string }
  | { type: "hidden" }
  | { type: "escape" }
  | { type: "clip-error"; error: string }
  | { type: "share"; on: boolean }
  | { type: "share-stopped" }
  | { type: "glow-dismissed" }
  | { type: "event"; event: string; payload: unknown };

type WebkitBridge = { messageHandlers?: { orb?: { postMessage(m: string): void } } };
type ElectronBridge = { post(m: string): void; onMessage(cb: (m: HostMessage) => void): void };

export type HostKind = "orb-shell" | "electron" | "browser";

export interface OrbHost {
  kind: HostKind;
  post(op: string, extra?: Record<string, unknown>): void;
  onMessage(cb: (m: HostMessage) => void): void;
}

export function createOrbHost(): OrbHost {
  const w = window as unknown as { webkit?: WebkitBridge; infinibotOrb?: ElectronBridge; __infinibotOrbHost?: { receive(m: HostMessage): void } };
  const listeners = new Set<(m: HostMessage) => void>();
  w.__infinibotOrbHost = { receive: (m) => listeners.forEach((l) => l(m)) };
  const webkit = w.webkit?.messageHandlers?.orb;
  const electron = w.infinibotOrb;
  const kind: HostKind = webkit ? "orb-shell" : electron ? "electron" : "browser";
  if (electron) electron.onMessage((m) => listeners.forEach((l) => l(m)));
  return {
    kind,
    post(op, extra = {}) {
      const msg = JSON.stringify({ op, ...extra });
      if (webkit) webkit.postMessage(msg);
      else if (electron) electron.post(msg);
      else if (op === "close") window.dispatchEvent(new CustomEvent("infinibot-orb:close"));
    },
    onMessage(cb) {
      listeners.add(cb);
    },
  };
}
