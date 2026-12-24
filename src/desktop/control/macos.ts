/**
 * macOS desktop action adapter — not built yet. Every call fails with one
 * clear sentence, which the voice fast path speaks as-is (no delegation, no
 * 45-second agent run that ends in the same answer).
 */

import { unsupportedAdapter, type DesktopAdapter } from "./adapter.js";

export const MACOS_UNSUPPORTED_REASON =
  "Desktop control isn't supported on macOS yet. It works on Linux with Hyprland and on Windows.";

export function createMacosAdapter(): DesktopAdapter {
  return unsupportedAdapter("macos", MACOS_UNSUPPORTED_REASON);
}
