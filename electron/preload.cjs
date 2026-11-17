const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('blochHost', {
  onOpenFile: cb => ipcRenderer.on('open-file', (_e, f) => cb(f)),
  pickSave: opts => ipcRenderer.invoke('pick-save', opts),
  writeFile: opts => ipcRenderer.invoke('write-file', opts),
  openDialog: () => ipcRenderer.send('open-dialog'),
  setProjection: on => ipcRenderer.send('projection-state', on),
  onMenu: cb => ipcRenderer.on('menu', (_e, action) => cb(action)),
});
