// Preload for the freeze-frame lasso window (lasso.html).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('infinibotLasso', {
  onInit: (cb) => {
    ipcRenderer.once('lasso:init', (_e, init) => cb(init));
  },
  done: (result) => ipcRenderer.send('lasso:done', result),
  cancel: () => ipcRenderer.send('lasso:cancel'),
});
