// Preload for the desktop orb + cards windows: the page's host bridge
// (ui/src/ui/orb/orb-host.ts looks for window.infinibotOrb).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('infinibotOrb', {
  post: (msg) => ipcRenderer.send('orb:msg', String(msg)),
  onMessage: (cb) => {
    ipcRenderer.on('orb:host', (_e, m) => cb(m));
  },
});
