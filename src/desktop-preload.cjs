const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hsrDesktop', {
  collectWarps: () => ipcRenderer.invoke('hsr:collect-warps'),
  collectionLog: () => ipcRenderer.invoke('hsr:collection-log'),
  collect: force => ipcRenderer.invoke('hsr:collect',force===true),
  automatic: trigger => ipcRenderer.invoke('hsr:automatic',trigger),
  versions: check => ipcRenderer.invoke('hsr:versions',check===true),
  updateAction: (action,value) => ipcRenderer.invoke('hsr:update-action',action,value),
  cancel: () => ipcRenderer.invoke('hsr:cancel'),
  onProgress: callback => ipcRenderer.on('hsr:progress', (_, text) => callback(text)),
  saveWarpPool: (name, values) => ipcRenderer.invoke('hsr:saveWarpPool', name, values),
  clearWarpPool: name => ipcRenderer.invoke('hsr:clearWarpPool', name),
  saveManualSheet: (id, values) => ipcRenderer.invoke('hsr:saveManualSheet', id, values),
  clearManualSheet: id => ipcRenderer.invoke('hsr:clearManualSheet', id),
  importSavedShowcase: () => ipcRenderer.invoke('hsr:showcase'),
  getState: () => ipcRenderer.invoke('hsr:state'),
  getInventoryCatalog: () => ipcRenderer.invoke('hsr:inventory-catalog'),
  exportSelectedInventory: (request) => ipcRenderer.invoke('hsr:inventory-export', request),
  saveSelectedInventory: (request) => ipcRenderer.invoke('hsr:inventory-save', request),
  saveAnalysisPreferences: (text) => ipcRenderer.invoke('hsr:analysis-preferences-save', text),
  importArchive: () => ipcRenderer.invoke('hsr:import'),
  syncGame: () => ipcRenderer.invoke('hsr:sync'),
  onSyncProgress: (callback) => {
    ipcRenderer.on('hsr:sync-progress', (_event, detail) => callback(detail));
  },
});
