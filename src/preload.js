const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('clipster', {
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  startRecording: url => ipcRenderer.invoke('start-recording', url),
  stopRecording: () => ipcRenderer.invoke('stop-recording'),
  getState: () => ipcRenderer.invoke('get-state'),
  onState: cb => ipcRenderer.on('recording-state', (_e, value) => cb(value)),
  onLog: cb => ipcRenderer.on('log', (_e, value) => cb(value)),
  onError: cb => ipcRenderer.on('recording-error', (_e, value) => cb(value))
});
