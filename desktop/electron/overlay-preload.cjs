const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlay', {
  pick: point => ipcRenderer.invoke('ask-window:pick', point),
  cancel: () => ipcRenderer.invoke('ask-window:cancel'),
});
