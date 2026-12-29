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

// Conservative defaults: keep analysis responsive without monopolizing the PC.
const RESOURCE_LIMITS = { scanWorkers: 2, scanThreads: 1, encodeThreads: 2, previewEvery: 6, previewWidth: 480 };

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

function detectPlatform(rawUrl) {
  const host = new URL(rawUrl).hostname.toLowerCase();
  if (host.includes('twitch.tv')) return 'twitch';
  if (host.includes('youtube.com') || host === 'youtu.be' || host.endsWith('.youtube.com')) return 'youtube';
  return 'other';
}
function extractTwitchVideoId(rawUrl) {
  const u = new URL(rawUrl);
  const match = u.pathname.match(/\/videos\/(\d+)/i);
  return match ? match[1] : null;
}
function collectYouTubeChatEvents(value, out) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) { for (const item of value) collectYouTubeChatEvents(item, out); return; }
  const renderer = value.liveChatTextMessageRenderer || value.liveChatPaidMessageRenderer ||
    value.liveChatMembershipItemRenderer || value.liveChatPaidStickerRenderer;
  if (renderer) {
    const offset = Number(renderer.timestampText?.simpleText || 0);
    const offsetMs = Number(renderer.timestampUsec || 0) / 1000;
    const videoOffset = Number(renderer.videoOffsetTimeMsec || 0);
    const textRuns = renderer.message?.runs || renderer.headerSubtext?.runs || [];
    const body = textRuns.map(x => x.text || x.emoji?.shortcuts?.[0] || '').join(' ').trim();
    const seconds = videoOffset ? videoOffset / 1000 : offsetMs ? offsetMs / 1000 : offset;
    if (body && Number.isFinite(seconds)) out.push({ time: seconds, text: body });
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === 'liveChatTextMessageRenderer' || key === 'liveChatPaidMessageRenderer' ||
        key === 'liveChatMembershipItemRenderer' || key === 'liveChatPaidStickerRenderer') continue;
    collectYouTubeChatEvents(child, out);
  }
}
function parseChatFile(file, platform) {
  if (!file || !fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file, 'utf8');
  if (platform === 'twitch') {
    const data = JSON.parse(raw);
    return (data.comments || []).filter(c => c && c.message && c.message.body)
      .map(c => ({ time: Number(c.content_offset_seconds || 0), text: String(c.message.body) }))
      .filter(c => Number.isFinite(c.time));
  }
  const events = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      const replay = row.replayChatItemAction || row;
      const seconds = Number(replay.videoOffsetTimeMsec || row.videoOffsetTimeMsec || 0) / 1000;
      for (const action of replay.actions || []) {
        const item = action.addChatItemAction?.item || action.addLiveChatTickerItemAction?.item || {};
        const renderer = item.liveChatTextMessageRenderer || item.liveChatPaidMessageRenderer ||
          item.liveChatMembershipItemRenderer || item.liveChatPaidStickerRenderer;
        if (!renderer) continue;
        const runs = renderer.message?.runs || renderer.headerSubtext?.runs || [];
        const body = runs.map(x => x.text || x.emoji?.shortcuts?.[0] || '').join(' ').trim();
        if (body && Number.isFinite(seconds)) events.push({ time: seconds, text: body });
      }
    } catch {}
  }
  return events;
}
function scoreChatWindow(chat, start, end) {
  const messages = chat.filter(m => m.time >= start && m.time <= end);
  const laughter = messages.filter(m => /(?:а?ха){2,}|ахах+|хехе+|лол|lmao|lol|rofl|😂|🤣|💀|kekw|lul|omegalul/i.test(m.text));
  const density = messages.length / Math.max(1, (end - start) / 10);
  return {
    count: messages.length,
    laughter: laughter.length,
    points: Math.min(24, Math.round(density * 2.2 + laughter.length * 3.5))
  };
}

function timeLabel(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return [Math.floor(s / 3600), Math.floor(s % 3600 / 60), s % 60].map(v => String(v).padStart(2, '0')).join(':');
}

function parseVtt(text) {
  const cues = [];
  const stamp = /(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})/;
  const blocks = String(text || '').replace(/\r/g, '').split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split('\n').map(x => x.trim()).filter(Boolean);
    const timing = lines.findIndex(x => x.includes('-->'));
    if (timing < 0) continue;
    const pair = lines[timing].split('-->');
    const parse = value => {
      const m = value.trim().match(stamp);
      return m ? Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000 : NaN;
    };
    const start = parse(pair[0]), end = parse(pair[1]);
    const body = lines.slice(timing + 1).join(' ').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && body) cues.push({ start, end, text: body });
  }
  return cues;
}
function srtStamp(seconds) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms % 3600000 / 60000), s = Math.floor(ms % 60000 / 1000), milli = ms % 1000;
  return String(h).padStart(2,'0') + ':' + String(m).padStart(2,'0') + ':' + String(s).padStart(2,'0') + ',' + String(milli).padStart(3,'0');
}
function assTime(seconds) {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360000), m = Math.floor(cs % 360000 / 6000), sec = Math.floor(cs % 6000 / 100), centi = cs % 100;
  return h + ':' + String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0') + '.' + String(centi).padStart(2, '0');
}
function assEscape(text) {
  return String(text || '').replace(/\\/g, '\\\\').replace(/{/g, '\\{').replace(/}/g, '\\}').replace(/\r?\n/g, ' ');
}
function writeClipAss(cues, start, end, file) {
  const selected = cues.filter(c => c.end > start && c.start < end);
  if (!selected.length) return 0;
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1080',
    'PlayResY: 1920',
    'ScaledBorderAndShadow: yes',
    'WrapStyle: 2',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Arial,58,&H00FFFFFF,&H0000D7FF,&H00101018,&H80000000,-1,0,0,0,100,100,0,0,1,5,2,2,70,70,300,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];
  const events = [];
  let count = 0;
  for (const cue of selected) {
    const words = assEscape(cue.text).split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    const cueStart = Math.max(0, cue.start - start);
    const cueEnd = Math.max(cueStart + 0.25, Math.min(end, cue.end) - start);
    const chunkSize = 5;
    for (let offset = 0; offset < words.length; offset += chunkSize) {
      const chunk = words.slice(offset, offset + chunkSize);
      const chunkStart = cueStart + (cueEnd - cueStart) * offset / words.length;
      const chunkEnd = cueStart + (cueEnd - cueStart) * Math.min(words.length, offset + chunk.length) / words.length;
      for (let i = 0; i < chunk.length; i++) {
        const wordStart = chunkStart + (chunkEnd - chunkStart) * i / chunk.length;
        const wordEnd = chunkStart + (chunkEnd - chunkStart) * (i + 1) / chunk.length;
        const line = chunk.map((word, j) => j === i
          ? '{\\c&H0000D7FF&\\b1\\fscx108\\fscy108\\t(0,90,\\fscx100\\fscy100)}' + word + '{\\c&H00FFFFFF&\\b1}'
          : word).join(' ');
        events.push('Dialogue: 0,' + assTime(wordStart) + ',' + assTime(Math.max(wordStart + 0.08, wordEnd)) + ',Default,,0,0,0,,' + line);
        count++;
      }
    }
  }
  fs.writeFileSync(file, header.concat(events).join('\n') + '\n', 'utf8');
  return count;
}
function ffmpegSubtitlePath(file) {
  return path.resolve(file).replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1\\:').replace(/'/g, "\\'");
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
  const tempDir = path.join(jobDir, '.work');
  fs.mkdirSync(tempDir, { recursive: true });
  try {
    send('analysis-state', { running: true, message: 'Получаем данные о видео — исходник не скачивается…', progress: 3 });
    const infoResult = await runProcess(toolPath('yt-dlp'), ['--no-playlist', '--skip-download', '--dump-single-json', rawUrl], () => {});
    let info;
    try { info = JSON.parse(infoResult.stdout.trim().split(/\r?\n/).filter(Boolean).pop()); }
    catch { throw new Error('Не удалось получить информацию о видео от yt-dlp.'); }
    const duration = Number(info.duration || 0);
    if (!duration || !Number.isFinite(duration)) throw new Error('Не удалось определить длительность видео.');
    send('analysis-state', { running: true, message: 'Ищем субтитры и подключаемся к видеопотоку…', progress: 8 });
    const platform = detectPlatform(rawUrl);
    let chat = [];
    let chatStatus = platform === 'other' ? 'Чат: платформа не поддерживается' : 'Чат: не удалось получить';
    if (platform === 'twitch') {
      const vodId = extractTwitchVideoId(rawUrl);
      const chatTool = toolPath('TwitchDownloaderCLI');
      if (vodId && fs.existsSync(chatTool)) {
        const chatFile = path.join(tempDir, 'twitch-chat.json');
        try {
          await runProcess(chatTool, ['chatdownload', '--id', vodId, '--log-level', 'None', '--threads', '1', '-o', chatFile, '--collision', 'Overwrite'], () => {});
          chat = parseChatFile(chatFile, 'twitch');
          if (chat.length) chatStatus = 'Чат Twitch найден · ' + chat.length + ' сообщений';
        } catch (error) {
          send('analysis-log', 'Не удалось получить чат Twitch: ' + error.message.slice(0, 220));
        }
      } else if (!fs.existsSync(chatTool)) {
        send('analysis-log', 'Модуль чтения чата Twitch не найден в сборке.');
      }
    } else if (platform === 'youtube') {
      const chatPattern = path.join(tempDir, 'youtube-chat.%(ext)s');
      try {
        await runProcess(toolPath('yt-dlp'), [
          '--no-playlist', '--skip-download', '--write-subs', '--sub-langs', 'live_chat',
          '-o', chatPattern, rawUrl
        ], () => {});
        const chatFile = fs.readdirSync(tempDir).map(name => path.join(tempDir, name))
          .find(file => /youtube-chat.*\.(?:json3|json)$/i.test(file));
        if (chatFile) {
          chat = parseChatFile(chatFile, 'youtube');
          if (chat.length) chatStatus = 'Чат YouTube найден · ' + chat.length + ' сообщений';
        }
      } catch (error) {
        send('analysis-log', 'Чат YouTube недоступен для этой записи: ' + error.message.slice(0, 220));
      }
    }
    send('analysis-log', chatStatus);

    let captions = [];
    let captionStatus = 'Субтитры для этой записи не найдены';
    try {
      await runProcess(toolPath('yt-dlp'), [
        '--no-playlist', '--skip-download', '--write-subs', '--write-auto-subs',
        '--sub-langs', 'ru,ru-orig,en,en-US', '--sub-format', 'vtt/best',
        '-o', path.join(tempDir, 'captions.%(ext)s'), rawUrl
      ], () => {});
      const vttFile = fs.readdirSync(tempDir).map(name => path.join(tempDir, name)).find(file => /\\.vtt$/i.test(file));
      if (vttFile) {
        captions = parseVtt(fs.readFileSync(vttFile, 'utf8'));
        if (captions.length) captionStatus = 'Субтитры найдены · ' + captions.length + ' реплик';
      }
    } catch (error) {
      send('analysis-log', 'Не удалось получить дорожку субтитров: ' + error.message.slice(0, 250));
    }
    send('analysis-state', { running: true, message: captionStatus + '. Анализируем видео…', progress: 12 });
    const directResult = await runProcess(toolPath('yt-dlp'), ['--no-playlist', '-g', '-f', 'best', rawUrl], () => {});
    const streamUrl = directResult.stdout.trim().split(/\r?\n/).filter(Boolean)[0];
    if (!streamUrl || !/^https?:\/\//i.test(streamUrl)) throw new Error('Платформа не выдала прямой адрес видеопотока.');
    // Fast scan: sample short windows across the VOD using HTTP range seeks.
    // This avoids decoding the entire three-hour stream in real time.
    const scanStarted = Date.now();
    const sampleCount = 24;
    const sampleLength = 6;
    const sampleTimes = Array.from({ length: sampleCount }, (_, i) =>
      Math.max(0, Math.min(duration - sampleLength, (i + 0.5) * duration / sampleCount))
    );
    const samples = [];
    let cursor = 0;
    async function scanWorker() {
      while (cursor < sampleTimes.length) {
        const index = cursor++;
        const at = sampleTimes[index];
        try {
          const result = await runProcess(toolPath('ffmpeg'), [
            '-hide_banner', '-nostats', '-threads', String(RESOURCE_LIMITS.scanThreads), '-filter_threads', '1', '-ss', at.toFixed(2), '-i', streamUrl,
            '-t', String(sampleLength), '-af', 'volumedetect',
            '-vf', "select='gt(scene,0.20)',showinfo", '-f', 'null', '-'
          ], () => {});
          const mean = Number((result.stderr.match(/mean_volume:\s*(-?[\d.]+) dB/) || [])[1] || -60);
          const peaks = Number((result.stderr.match(/max_volume:\s*(-?[\d.]+) dB/) || [])[1] || -60);
          const scenes = [...result.stderr.matchAll(/pts_time:([\d.]+)/g)].length;
          samples.push({ start: at, score: Math.max(0, Math.min(99, Math.round((mean + 60) * 0.9 + (peaks + 60) * 0.35 + scenes * 9))), scenes, mean, peaks });
        } catch {
          samples.push({ start: at, score: 0, scenes: 0, mean: -60, peaks: -60 });
        }
        const done = samples.length;
        send('analysis-state', {
          running: true,
          message: 'Экономный анализ: проверено ' + done + ' из ' + sampleCount + ' участков…',
          progress: 18 + Math.round(done / sampleCount * 42),
          inspectedAt: at,
          inspectedScore: samples[samples.length - 1].score
        });
        // Show a more continuous live view of what CLIPSTER is inspecting.
        // Every third sample keeps the preview useful without adding a frame grab for every sample.
        if (index % RESOURCE_LIMITS.previewEvery === 0 || index === sampleCount - 1) {
          const previewFile = path.join(tempDir, 'preview_' + index + '.jpg');
          try {
            await runProcess(toolPath('ffmpeg'), [
              '-y', '-hide_banner', '-loglevel', 'error', '-ss', at.toFixed(2), '-i', streamUrl,
              '-frames:v', '1', '-threads', '1', '-vf', 'scale=' + RESOURCE_LIMITS.previewWidth + ':-2', '-q:v', '7', previewFile
            ]);
            const image = fs.readFileSync(previewFile).toString('base64');
            send('analysis-preview', { image: 'data:image/jpeg;base64,' + image, at, score: samples[samples.length - 1].score });
            fs.unlinkSync(previewFile);
          } catch (previewError) {
            send('analysis-log', 'Не удалось обновить предпросмотр кадра: ' + previewError.message.slice(0, 120));
          }
        }
      }
    }
    await Promise.all(Array.from({ length: RESOURCE_LIMITS.scanWorkers }, () => scanWorker()));
    const ranked = samples.map(sample => {
      const start = Math.max(0, sample.start - 18);
      const end = Math.min(duration, start + 42);
      const spoken = captions.filter(c => c.end > start && c.start < end);
      const words = spoken.map(c => c.text).join(' ').toLowerCase();
      const speechPoints = Math.min(24, spoken.length * 1.8);
      const chatReaction = scoreChatWindow(chat, start, end);
      const streamerLaugh = /\b(?:а?ха){2,}|ахах+|хах+|хехе+|\[?laugh(?:s|ing)?\]?|сме[её]тся|смех\b/i.test(words);
      const streamerLaughPoints = streamerLaugh ? 14 : 0;
      const reactionPoints = /\b(вау|ого|нет|да ладно|серьёзно|жесть|ах|лол|wow|omg|no way|let's go|nice|gg)\b/i.test(words) ? 12 : 0;
      return { ...sample, start, length: Math.min(42, duration), score: Math.min(99, sample.score + speechPoints + reactionPoints + chatReaction.points + streamerLaughPoints), subtitleCues: spoken.length, chatMessages: chatReaction.count, chatLaughs: chatReaction.laughter, streamerLaugh };
    }).sort((a, b) => b.score - a.score);
    const candidates = [];
    for (const sample of ranked) {
      const reasons = [];
      if (sample.chatLaughs) reasons.push('чат смеётся (' + sample.chatLaughs + ')');
      else if (sample.chatMessages >= 8) reasons.push('чат оживился (' + sample.chatMessages + ')');
      if (sample.streamerLaugh) reasons.push('смех стримера по субтитрам');
      if (!reasons.length && sample.subtitleCues) reasons.push('активная речь');
      const candidate = { start: sample.start, length: sample.length, score: sample.score, scenes: sample.scenes, subtitleCues: sample.subtitleCues, chatMessages: sample.chatMessages, chatLaughs: sample.chatLaughs, streamerLaugh: sample.streamerLaugh, reason: reasons.join(' · ') || 'динамика видео' };
      if (candidates.every(p => Math.abs(p.start - candidate.start) > 55)) candidates.push(candidate);
      if (candidates.length >= 5) break;
    }
    candidates.sort((a, b) => a.start - b.start);
    if (!candidates.length) throw new Error('Не удалось найти подходящие фрагменты в видеопотоке.');
    const scanSeconds = Math.round((Date.now() - scanStarted) / 1000);
    send('analysis-state', { running: true, message: 'Поиск завершён за ' + scanSeconds + ' сек. Собираем до 5 лучших клипов…', progress: 62 });
    send('analysis-state', { running: true, message: 'Загружаем только выбранные фрагменты и собираем клипы…', progress: 70 });
    const clips = [];
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const out = path.join(jobDir, 'CLIP_' + String(i + 1).padStart(2, '0') + '.mp4');
      const tempPattern = path.join(tempDir, 'segment_' + String(i + 1).padStart(2, '0') + '.%(ext)s');
      const from = Math.max(0, c.start);
      const to = Math.min(duration, c.start + c.length);
      try {
        await runProcess(toolPath('yt-dlp'), ['--no-playlist', '--no-part', '--download-sections', '*' + from.toFixed(2) + '-' + to.toFixed(2), '--force-keyframes-at-cuts', '--ffmpeg-location', toolPath('ffmpeg'), '-f', 'best', '-o', tempPattern, rawUrl], () => {});
        const segment = fs.readdirSync(tempDir).map(name => path.join(tempDir, name)).find(file => fs.statSync(file).isFile() && !/\\.(?:part|vtt|srt|json)$/i.test(file));
        if (!segment) throw new Error('Не удалось получить выбранный фрагмент.');
        const assFile = path.join(tempDir, 'clip_' + String(i + 1).padStart(2, '0') + '.ass');
        const subtitleCount = writeClipAss(captions, from, to, assFile);
        const baseFilters = '[0:v]split=2[bg][fg];[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=22:10[blur];[fg]scale=1080:1920:force_original_aspect_ratio=decrease[fit];[blur][fit]overlay=(W-w)/2:(H-h)/2';
        const subtitleFilter = subtitleCount
          ? ",ass=filename='" + ffmpegSubtitlePath(assFile) + "'"
          : '';
        const filter = baseFilters + subtitleFilter + '[v]';
        await runProcess(toolPath('ffmpeg'), ['-y', '-i', segment, '-filter_complex', filter, '-map', '[v]', '-map', '0:a?', '-c:v', 'libx264', '-threads', String(RESOURCE_LIMITS.encodeThreads), '-filter_threads', '1', '-filter_complex_threads', '1', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out], () => {});
        fs.unlinkSync(segment);
        if (fs.existsSync(assFile)) fs.unlinkSync(assFile);
      } catch (error) {
        throw new Error('Не удалось вырезать фрагмент ' + (i + 1) + ': ' + error.message);
      }
      clips.push({ name: path.basename(out), path: out, start: timeLabel(c.start), end: timeLabel(c.start + c.length), score: c.score, scenes: c.scenes, subtitles: c.subtitleCues > 0 ? 'Добавлены' : 'Нет дорожки', chatMessages: c.chatMessages || 0, chatLaughs: c.chatLaughs || 0, reason: c.reason || 'динамика видео' });
      send('analysis-state', { running: true, message: 'Готово клипов: ' + clips.length + ' из ' + candidates.length, progress: 62 + Math.round((i + 1) / candidates.length * 36) });
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.writeFileSync(path.join(jobDir, 'highlights.json'), JSON.stringify({ source: rawUrl, title: info.title || '', duration, clips, subtitles: captionStatus, chat: chatStatus, chatMessages: chat.length, sourceDownloadedInFull: false }, null, 2), 'utf8');
    send('analysis-complete', { folder: jobDir, clips, source: info.title || 'VOD' });
    send('analysis-state', { running: false, message: 'Готово! ' + captionStatus + '. ' + chatStatus + '. Полный исходник не сохранялся. Создано клипов: ' + clips.length, progress: 100 });
    return { folder: jobDir, clips };
  } catch (error) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    send('analysis-state', { running: false, message: 'Ошибка анализа', progress: 0 });
    send('analysis-error', error.message || String(error));
    throw error;
  } finally {
    analysisRunning = false;
  }
});
ipcMain.handle('open-path', async (_event, target) => { if (typeof target !== 'string' || !path.isAbsolute(target)) throw new Error('Некорректный путь.'); const resolved = path.resolve(target); if (!resolved.startsWith(path.resolve(outputDir))) throw new Error('Путь вне папки CLIPSTER.'); return require('electron').shell.openPath(resolved); });
ipcMain.handle('get-state', () => ({ outputDir, recording: !!recorder, file: activeFile, analyzing: analysisRunning }));
