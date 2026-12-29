const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('clipster', {
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  startRecording: url => ipcRenderer.invoke('start-recording', url),
  stopRecording: () => ipcRenderer.invoke('stop-recording'),
  analyzeVideo: url => ipcRenderer.invoke('analyze-video', url),
  openPath: target => ipcRenderer.invoke('open-path', target),
  getState: () => ipcRenderer.invoke('get-state'),
  onState: cb => ipcRenderer.on('recording-state', (_e, value) => cb(value)),
  onLog: cb => ipcRenderer.on('log', (_e, value) => cb(value)),
  onError: cb => ipcRenderer.on('recording-error', (_e, value) => cb(value)),
  onAnalysisState: cb => ipcRenderer.on('analysis-state', (_e, value) => cb(value)),
  onAnalysisPreview: cb => ipcRenderer.on('analysis-preview', (_e, value) => cb(value)),
  onAnalysisLog: cb => ipcRenderer.on('analysis-log', (_e, value) => cb(value)),
  onAnalysisComplete: cb => ipcRenderer.on('analysis-complete', (_e, value) => cb(value)),
  onAnalysisError: cb => ipcRenderer.on('analysis-error', (_e, value) => cb(value))
});
