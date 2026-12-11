'use strict';
// Bridge only for the app's own local pages (offline/settings), never for the remote tombola pages.
const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('webhus', {
    retry: () => ipcRenderer.invoke('tombola:retry'),
    setServer: (url) => ipcRenderer.invoke('tombola:set-server', url),
  });
}
