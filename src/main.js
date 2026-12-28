const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

let win;
let recorder = null;
let analysisRunning = false;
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
    width: 1440, height: 980, minWidth: 1050, minHeight: 720,
    backgroundColor: '#090b12', title: 'CLIPSTER AI',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
}
app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { if (recorder) recorder.kill();  });

function runProcess(command, args, onOutput) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { const s = String(chunk); stdout += s; if (onOutput) onOutput(s, 'stdout'); });
    child.stderr.on('data', chunk => { const s = String(chunk); stderr += s; if (onOutput) onOutput(s, 'stderr'); });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve({ stdout, stderr }) : reject(new Error((stderr || stdout || 'Process failed').slice(-2500))));
  });
}
function ensureOutputDirectory() {
  // A selected drive root (for example F:\\) already exists. Calling
  // mkdirSync on the root itself can fail with EPERM on Windows.
  let candidate = outputDir;
  try {
    if (!fs.existsSync(candidate)) fs.mkdirSync(candidate, { recursive: true });
    fs.accessSync(candidate, fs.constants.W_OK);
    const probe = path.join(candidate, '.clipster-write-test-' + process.pid);
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return candidate;
  } catch (error) {
    const fallback = path.join(app.getPath('videos'), 'CLIPSTER');
    try {
      fs.mkdirSync(fallback, { recursive: true });
      fs.accessSync(fallback, fs.constants.W_OK);
      outputDir = fallback;
      send('analysis-log', 'Папка сохранения недоступна. Используем: ' + fallback);
      return fallback;
    } catch (fallbackError) {
      throw new Error('Не удалось записать ни в выбранную папку, ни в папку Видео\\CLIPSTER. Проверь права доступа к диску.');
    }
  }
}
function safeName(value) {
  return String(value || 'video').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').replace(/\s+/g, ' ').slice(0, 90).trim() || 'video';
}
function parseDuration(text) {
  const m = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}
function parseSilence(stderr, duration) {
  const events = [];
  const re = /silence_(start|end):\s*([\d.]+)/g;
  let m;
  while ((m = re.exec(stderr))) events.push({ type: m[1], time: Number(m[2]) });
  const active = [];
  let cursor = 0;
  for (const e of events) {
    if (e.type === 'start') {
      if (e.time - cursor >= 8) active.push([cursor, e.time]);
    } else cursor = e.time;
  }
  if (duration - cursor >= 8) active.push([cursor, duration]);
  return active;
}
function makeCandidates(active, sceneTimes, duration) {
  const candidates = [];
  for (const [start, end] of active) {
    const span = end - start;
    if (span < 12) continue;
    const window = 42;
    if (span <= 58) {
      const a = Math.max(0, start - 5), b = Math.min(duration, end + 5);
      candidates.push({ start: a, length: Math.max(12, b - a) });
    } else {
      for (let t = start; t < end; t += 34) {
        const a = Math.max(0, t - 4), b = Math.min(duration, t + window);
        if (b - a >= 12) candidates.push({ start: a, length: b - a });
      }
    }
  }
  const ranked = candidates.map(c => {
    const scenes = sceneTimes.filter(t => t >= c.start && t <= c.start + c.length).length;
    const density = scenes / Math.max(1, c.length / 10);
    return { ...c, score: Math.round(Math.min(99, 45 + density * 12 + Math.min(c.length, 45) * 0.45)), scenes };
  }).sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of ranked) {
    if (picked.every(p => Math.abs(p.start - c.start) > Math.min(p.length, c.length) * 0.7)) picked.push(c);
    if (picked.length >= 8) break;
  }
  return picked.sort((a, b) => a.start - b.start);
}
function timeLabel(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return [Math.floor(s / 3600), Math.floor(s % 3600 / 60), s % 60].map(v => String(v).padStart(2, '0')).join(':');
}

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
  outputDir = ensureOutputDirectory();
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

ipcMain.handle('analyze-video', async (_event, rawUrl) => {
  if (analysisRunning) throw new Error('Анализ уже выполняется.');
  let parsed;
  try { parsed = new URL(rawUrl); } catch { throw new Error('Вставь корректную ссылку на видео или запись стрима.'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Поддерживаются только HTTP/HTTPS ссылки.');
  outputDir = ensureOutputDirectory();
  const jobDir = path.join(outputDir, 'CLIPSTER_Highlights_' + new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(jobDir, { recursive: true });
  analysisRunning = true;
  const template = path.join(jobDir, 'source_%(id)s.%(ext)s');
  send('analysis-state', { running: true, message: 'Скачиваем исходное видео…', progress: 5 });
  try {
    let downloadedPath = '';
    const dl = await runProcess(toolPath('yt-dlp'), ['--no-playlist', '--newline', '--print', 'after_move:filepath', '--ffmpeg-location', toolPath('ffmpeg'), '-f', 'bv*+ba/best', '--merge-output-format', 'mp4', '-o', template, rawUrl], chunk => {
      for (const line of chunk.split(/\r?\n/)) {
        const clean = line.trim();
        if (clean.startsWith('[')) send('analysis-log', clean.slice(0, 250));
        if (clean && /\.(mp4|mkv|webm|mov)$/i.test(clean) && !clean.startsWith('[')) downloadedPath = clean;
      }
    });
    if (!downloadedPath || !fs.existsSync(downloadedPath)) {
      const matches = fs.readdirSync(jobDir).filter(f => /\.(mp4|mkv|webm|mov)$/i.test(f));
      if (matches.length) downloadedPath = path.join(jobDir, matches[0]);
    }
    if (!downloadedPath || !fs.existsSync(downloadedPath)) throw new Error('Не удалось найти скачанное видео после загрузки.');
    send('analysis-state', { running: true, message: 'Изучаем звук и смену сцен…', progress: 38 });
    const probe = await runProcess(toolPath('ffmpeg'), ['-hide_banner', '-i', downloadedPath, '-f', 'null', '-'], () => {});
    const duration = parseDuration(probe.stderr);
    if (!duration) throw new Error('Не получилось определить длительность видео.');
    const audio = await runProcess(toolPath('ffmpeg'), ['-hide_banner', '-i', downloadedPath, '-vn', '-af', 'silencedetect=noise=-34dB:d=1.0', '-f', 'null', '-'], () => {});
    send('analysis-state', { running: true, message: 'Анализируем динамику изображения…', progress: 58 });
    let sceneResult = { stderr: '' };
    try {
      sceneResult = await runProcess(toolPath('ffmpeg'), ['-hide_banner', '-i', downloadedPath, '-an', '-vf', "select='gt(scene,0.28)',showinfo", '-f', 'null', '-'], () => {});
    } catch (e) { sceneResult.stderr = e.message; }
    const sceneTimes = [...sceneResult.stderr.matchAll(/pts_time:([\d.]+)/g)].map(m => Number(m[1]));
    const active = parseSilence(audio.stderr, duration);
    const candidates = makeCandidates(active, sceneTimes, duration);
    if (!candidates.length) {
      const count = Math.min(5, Math.max(1, Math.floor(duration / 90)));
      for (let i = 0; i < count; i++) candidates.push({ start: Math.max(0, duration * (i + 0.5) / count - 18), length: Math.min(36, duration), score: 50, scenes: 0 });
    }
    send('analysis-state', { running: true, message: 'Нарезаем лучшие фрагменты…', progress: 76 });
    const clips = [];
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const out = path.join(jobDir, 'CLIP_' + String(i + 1).padStart(2, '0') + '.mp4');
      await runProcess(toolPath('ffmpeg'), ['-y', '-ss', String(c.start), '-i', downloadedPath, '-t', String(c.length), '-vf', 'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out], () => {});
      clips.push({ name: path.basename(out), path: out, start: timeLabel(c.start), end: timeLabel(c.start + c.length), score: c.score, scenes: c.scenes });
      send('analysis-state', { running: true, message: 'Готово клипов: ' + clips.length + ' из ' + candidates.length, progress: 76 + Math.round((i + 1) / candidates.length * 22) });
    }
    fs.writeFileSync(path.join(jobDir, 'highlights.json'), JSON.stringify({ source: downloadedPath, duration, clips }, null, 2), 'utf8');
    send('analysis-complete', { folder: jobDir, clips, source: path.basename(downloadedPath) });
    send('analysis-state', { running: false, message: 'Готово! Найдено клипов: ' + clips.length, progress: 100 });
    return { folder: jobDir, clips };
  } catch (error) {
    send('analysis-state', { running: false, message: 'Ошибка анализа', progress: 0 });
    send('analysis-error', error.message || String(error));
    throw error;
  } finally {
    analysisRunning = false;
  }
});
ipcMain.handle('open-path', async (_event, target) => { if (typeof target !== 'string' || !path.isAbsolute(target)) throw new Error('Некорректный путь.'); const resolved = path.resolve(target); if (!resolved.startsWith(path.resolve(outputDir))) throw new Error('Путь вне папки CLIPSTER.'); return require('electron').shell.openPath(resolved); });
ipcMain.handle('get-state', () => ({ outputDir, recording: !!recorder, file: activeFile, analyzing: analysisRunning }));
