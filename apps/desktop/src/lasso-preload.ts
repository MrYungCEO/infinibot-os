/** Preload for the freeze-frame lasso window (src/renderer/lasso.html). */
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("infinibotLasso", {
  onInit: (cb: (init: { frame: string; width: number; height: number }) => void) => {
    ipcRenderer.once("lasso:init", (_e, init) => cb(init));
  },
  done: (result: { dataUrl: string; width: number; height: number; bbox: { x: number; y: number; width: number; height: number } }) =>
    ipcRenderer.send("lasso:done", result),
  cancel: () => ipcRenderer.send("lasso:cancel"),
});
