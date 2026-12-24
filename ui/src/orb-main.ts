/**
 * Entry for the desktop hotkey orb (dist/control-ui/orb.html). Loaded by the
 * Hyprland orb shell (extensions/infinibot-overlay/orb-shell.py) and by the
 * Electron orb window; in a plain browser tab it renders on a dark backdrop.
 *   #mode=cards → the data overlay cards surface instead of the orb.
 */
import { parseOrbHash } from "./ui/orb/orb-model.js";

const w = window as unknown as { webkit?: { messageHandlers?: { orb?: unknown } }; infinibotOrb?: unknown };
const inShell = Boolean(w.webkit?.messageHandlers?.orb) || Boolean(w.infinibotOrb);
const { mode } = parseOrbHash(location.hash);

if (mode === "cards") {
  void import("./ui/orb/orb-cards.js").then(() => {
    document.body.replaceChildren(document.createElement("infinibot-orb-cards"));
  });
  if (!inShell) document.body.classList.add("browser", "cards");
} else {
  void import("./ui/orb/orb-app.js");
  if (!inShell) document.body.classList.add("browser");
}
