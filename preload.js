const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('getState'),
  getChampions: () => ipcRenderer.invoke('getChampions'),
  action: (name, payload) => ipcRenderer.invoke('action', name, payload),
  onState: cb => ipcRenderer.on('state', (_e, s) => cb(s)),
  onChampions: cb => ipcRenderer.on('champions', () => cb()),
  onTracker: cb => ipcRenderer.on('tracker', (_e, d) => cb(d))
});
