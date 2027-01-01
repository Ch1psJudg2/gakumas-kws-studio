const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kwsDesktop', {
  isElectron: true,
  unityEnabled: process.env.KWS_ENABLE_UNITY === '1',
  getWindowMetrics: () => ipcRenderer.invoke('kws:window-metrics'),
  attachUnity: () => ipcRenderer.invoke('kws:attach-unity'),
});
