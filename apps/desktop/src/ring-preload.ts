/** Preload for the click-through action ring window (src/renderer/ring.html). */
import { contextBridge, ipcRenderer } from "electron";

export type RingMsg =
  | { type: "show"; id: string; rect: { x: number; y: number; width: number; height: number }; label?: string; point?: boolean; reducedMotion?: boolean }
  | { type: "clear"; id?: string };

contextBridge.exposeInMainWorld("infinibotRing", {
  onMessage: (cb: (m: RingMsg) => void) => {
    ipcRenderer.on("ring:msg", (_e, m: RingMsg) => cb(m));
  },
});
