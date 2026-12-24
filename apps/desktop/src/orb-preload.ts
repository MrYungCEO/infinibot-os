/**
 * Preload for the desktop orb + cards windows: the page's host bridge
 * (ui/src/ui/orb/orb-host.ts looks for window.infinibotOrb).
 */
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("infinibotOrb", {
  post: (msg: string) => ipcRenderer.send("orb:msg", String(msg)),
  onMessage: (cb: (m: unknown) => void) => {
    ipcRenderer.on("orb:host", (_e, m) => cb(m));
  },
});
