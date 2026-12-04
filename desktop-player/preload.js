'use strict';

/* Secure preload: expose a tiny, explicit API. No Node access in renderer. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  extract: (payload) => ipcRenderer.invoke('extract', payload),
  playStream: (payload) => ipcRenderer.invoke('player:play', payload),
  checkStream: (payload) => ipcRenderer.invoke('stream:health', payload),
  clearCaptureSession: () => ipcRenderer.invoke('capture:clearSession'),
  openExternal: (url) => ipcRenderer.invoke('openExternal', url),
  savedList: () => ipcRenderer.invoke('saved:list'),
  savedRemove: (url) => ipcRenderer.invoke('saved:remove', url),
  savedRename: (payload) => ipcRenderer.invoke('saved:rename', payload),
  savedSetCategory: (payload) => ipcRenderer.invoke('saved:setCategory', payload),
  savedSetHealth: (payload) => ipcRenderer.invoke('saved:setHealth', payload),
  savedClear: () => ipcRenderer.invoke('saved:clear'),
  savedExport: () => ipcRenderer.invoke('saved:export'),
  savedImport: () => ipcRenderer.invoke('saved:import'),
  onStreamAdded: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('stream:added', handler);
    return () => ipcRenderer.removeListener('stream:added', handler);
  },
  onProgress: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('extract:progress', handler);
    return () => ipcRenderer.removeListener('extract:progress', handler);
  },
  onBridgeStatus: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('bridge:status', handler);
    return () => ipcRenderer.removeListener('bridge:status', handler);
  },
  onBridgeBulk: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('bridge:bulk', handler);
    return () => ipcRenderer.removeListener('bridge:bulk', handler);
  }
});
