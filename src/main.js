const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

let win;
let recorder = null;
let outputDir = app.getPath('videos');
let activeFile = null;
let stopping = false;

function toolPath(name) {
  const base = app.isPackaged ? path.join(process.resourcesPath, 'tools') : path.join(__dirname, '..', 'tools');
  const exe = path.join(base, name + '.exe');
  if (fs.existsSync(exe)) return exe;
  return name;
}
function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}
function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 1050, minHeight: 700,
    backgroundColor: '#090b12', title: 'CLIPSTER AI',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
}
app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { if (recorder) recorder.kill(); });

ipcMain.handle('choose-folder', async () => {
  const result = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  if (!result.canceled && result.filePaths[0]) outputDir = result.filePaths[0];
  return outputDir;
});
ipcMain.handle('start-recording', async (_event, rawUrl) => {
  if (recorder) throw new Error('Запись уже идёт.');
  let parsed;
  try { parsed = new URL(rawUrl); } catch { throw new Error('Вставь корректную ссылку на эфир.'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Поддерживаются только HTTP/HTTPS ссылки.');
  fs.mkdirSync(outputDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  activeFile = path.join(outputDir, 'CLIPSTER_' + stamp + '.mkv');
  const args = ['--no-part', '--live-from-start', '--ffmpeg-location', toolPath('ffmpeg'), '-f', 'bv*+ba/best', '--merge-output-format', 'mkv', '-o', activeFile, rawUrl];
  const child = spawn(toolPath('yt-dlp'), args, { windowsHide: true });
  recorder = child;
  stopping = false;
  send('recording-state', { recording: true, file: activeFile });
  child.stdout.on('data', d => send('log', String(d).trim()));
  child.stderr.on('data', d => send('log', String(d).trim()));
  child.on('error', err => {
    send('recording-error', 'Не удалось запустить yt-dlp: ' + err.message);
    recorder = null;
    send('recording-state', { recording: false, file: activeFile });
  });
  child.on('close', code => {
    const file = activeFile;
    recorder = null;
    send('recording-state', { recording: false, file, code });
    if (code !== 0 && !stopping) send('recording-error', 'Запись завершилась с кодом ' + code + '. Проверь ссылку и доступность эфира.');
    stopping = false;
  });
  return { file: activeFile };
});
ipcMain.handle('stop-recording', async () => {
  if (!recorder) return false;
  stopping = true;
  recorder.kill('SIGINT');
  return true;
});
ipcMain.handle('get-state', () => ({ outputDir, recording: !!recorder, file: activeFile }));
