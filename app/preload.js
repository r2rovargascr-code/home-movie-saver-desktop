'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('encoder', {
  info: () => ipcRenderer.invoke('app:info'),
  minimize: () => ipcRenderer.send('win:minimize'),
  maximize: () => ipcRenderer.send('win:maximize'),
  close: () => ipcRenderer.send('win:close'),
  resizeStart: () => ipcRenderer.send('win:resize-start'),
  resizeEnd: () => ipcRenderer.send('win:resize-end'),
  listDrives: () => ipcRenderer.invoke('drives:list'),
  pickVideo: () => ipcRenderer.invoke('dialog:pickVideo'),
  pickFolder: (current) => ipcRenderer.invoke('dialog:pickFolder', current),
  showFile: (file) => ipcRenderer.invoke('shell:showFile', file),
  start: (req) => ipcRenderer.invoke('job:start', req),
  cancel: () => ipcRenderer.invoke('job:cancel'),
  onProgress: (cb) => {
    const handler = (e, data) => cb(data);
    ipcRenderer.on('job:progress', handler);
    return () => ipcRenderer.removeListener('job:progress', handler);
  },
});
