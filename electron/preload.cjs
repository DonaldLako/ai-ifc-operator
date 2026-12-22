const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  isDesktop: true,
  fetch: (req) => ipcRenderer.invoke('llm-fetch', req),
});
