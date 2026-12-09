'use strict';
const { app, BrowserWindow, ipcMain, dialog, screen, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const ripper = require('./ripper');
const compressor = require('./compressor');

const BASE_W = 680;
const BASE_H = 720;

let win = null;
let job = null; // { controller, kind }

// ---------- folders in Documents ----------
function appFolder() {
  return path.join(app.getPath('documents'), 'Home Movie Saver');
}
function logsFolder() {
  return path.join(appFolder(), 'Error Logs');
}
function ensureFolders() {
  for (const dir of [appFolder(), logsFolder(), path.join(appFolder(), 'Images')]) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* ignore */ }
  }
}

function writeErrorLog(kind, err, context, lines) {
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(logsFolder(), `${stamp}-${kind}.log`);
    const body = [
      `Home Movie Saver error log`,
      `Time: ${new Date().toString()}`,
      `Task: ${kind}`,
      `App version: ${app.getVersion()}`,
      `Windows: ${process.getSystemVersion ? process.getSystemVersion() : ''}`,
      `Context: ${JSON.stringify(context, null, 2)}`,
      ``,
      `Message: ${err && err.message}`,
      `Type: ${err && err.name}`,
      ``,
      `Details:`,
      (err && err.detail) || '',
      ``,
      `Stack:`,
      (err && err.stack) || '',
      ``,
      `Job log:`,
      ...(lines || []),
    ].join('\r\n');
    fs.writeFileSync(file, body, 'utf8');
    return file;
  } catch (e) {
    return null;
  }
}

function ffmpegPath() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'ffmpeg.exe');
  if (process.platform === 'win32') return path.join(__dirname, '..', 'bin', 'ffmpeg.exe');
  return 'ffmpeg';
}

// ---------- window size ----------
// The whole interface is drawn at 680 x 720 and scaled as one piece, so the
// window always keeps the same shape. The size is remembered between launches.
const MIN_SCALE = 0.4;
const MAX_SCALE = 2;
const DEFAULT_SCALE = 0.65;
let scale = DEFAULT_SCALE;
let zoomedFrom = null; // size to return to after the green button
let saveTimer = null;
let dragTimer = null;

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
function stateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}
function loadState() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch (e) { return null; }
}
function saveStateSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    try { fs.writeFileSync(stateFile(), JSON.stringify({ scale, x: b.x, y: b.y })); } catch (e) { /* ignore */ }
  }, 400);
}
// Largest scale that still fits inside a screen's usable area.
function fitScale(workArea) {
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, (workArea.height - 16) / BASE_H, (workArea.width - 16) / BASE_W));
}

function applyScale(s, x, y) {
  if (!win || win.isDestroyed()) return;
  const w = Math.round(BASE_W * s);
  const h = Math.round(BASE_H * s);
  scale = w / BASE_W;
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: w, height: h });
  win.webContents.setZoomFactor(scale);
  saveStateSoon();
}

// Resizes around the window's centre and keeps it on screen.
function scaleAroundCentre(s) {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  s = clamp(s, MIN_SCALE, fitScale(wa));
  const w = BASE_W * s;
  const h = BASE_H * s;
  const x = clamp(b.x + b.width / 2 - w / 2, wa.x, wa.x + wa.width - w);
  const y = clamp(b.y + b.height / 2 - h / 2, wa.y, wa.y + wa.height - h);
  applyScale(s, x, y);
}

function stopDrag() {
  if (dragTimer) {
    clearInterval(dragTimer);
    dragTimer = null;
  }
}

// Corner handle: the top-left stays put and the window follows the cursor,
// with width and height locked together.
function startDrag() {
  if (!win || win.isDestroyed()) return;
  stopDrag();
  const start = win.getBounds();
  const c0 = screen.getCursorScreenPoint();
  const offX = start.x + start.width - c0.x;
  const offY = start.y + start.height - c0.y;
  const wa = screen.getDisplayNearestPoint({ x: start.x, y: start.y }).workArea;
  const maxS = clamp(
    Math.min((wa.x + wa.width - start.x) / BASE_W, (wa.y + wa.height - start.y) / BASE_H),
    MIN_SCALE,
    MAX_SCALE
  );
  const startedAt = Date.now();
  dragTimer = setInterval(() => {
    if (!win || win.isDestroyed() || Date.now() - startedAt > 120000) return stopDrag();
    const c = screen.getCursorScreenPoint();
    const tw = c.x + offX - start.x;
    const th = c.y + offY - start.y;
    let s = (tw * BASE_W + th * BASE_H) / (BASE_W * BASE_W + BASE_H * BASE_H);
    s = clamp(s, MIN_SCALE, maxS);
    if (Math.abs(s - scale) * BASE_W >= 1) applyScale(s, start.x, start.y);
  }, 16);
}

// ---------- window ----------
function createWindow() {
  const saved = loadState();
  let s = saved && Number.isFinite(saved.scale) ? saved.scale : DEFAULT_SCALE;
  let x;
  let y;
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    const wa = screen.getDisplayNearestPoint({ x: saved.x, y: saved.y }).workArea;
    s = clamp(s, MIN_SCALE, fitScale(wa));
    x = clamp(saved.x, wa.x, wa.x + wa.width - BASE_W * s);
    y = clamp(saved.y, wa.y, wa.y + wa.height - BASE_H * s);
  } else {
    const wa = screen.getPrimaryDisplay().workArea;
    s = clamp(s, MIN_SCALE, fitScale(wa));
    x = wa.x + (wa.width - BASE_W * s) / 2;
    y = wa.y + (wa.height - BASE_H * s) / 2;
  }
  const w = Math.round(BASE_W * s);
  const h = Math.round(BASE_H * s);
  scale = w / BASE_W;

  win = new BrowserWindow({
    x: Math.round(x),
    y: Math.round(y),
    width: w,
    height: h,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: 'Home Movie Saver',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      zoomFactor: scale,
    },
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(scale));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  // Ctrl + mouse wheel, Ctrl + / Ctrl - and Ctrl 0 also resize the window.
  win.webContents.on('zoom-changed', (e, direction) => {
    scaleAroundCentre(scale * (direction === 'in' ? 1.06 : 1 / 1.06));
  });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown' || !input.control || input.alt) return;
    if (input.key === '=' || input.key === '+') {
      e.preventDefault();
      scaleAroundCentre(scale * 1.08);
    } else if (input.key === '-' || input.key === '_') {
      e.preventDefault();
      scaleAroundCentre(scale / 1.08);
    } else if (input.key === '0') {
      e.preventDefault();
      scaleAroundCentre(DEFAULT_SCALE);
    }
  });

  win.on('moved', saveStateSoon);
  win.on('closed', () => {
    stopDrag();
    win = null;
    if (job) job.controller.abort();
  });
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---------- IPC ----------
ipcMain.handle('app:info', () => ({
  defaultFolder: app.getPath('videos'),
}));

ipcMain.on('win:minimize', () => win && win.minimize());
// Green button: switches between your chosen size and the largest size that fits the screen.
ipcMain.on('win:maximize', () => {
  if (!win || win.isDestroyed()) return;
  const fit = fitScale(screen.getDisplayMatching(win.getBounds()).workArea);
  if (scale < fit - 0.01) {
    zoomedFrom = scale;
    scaleAroundCentre(fit);
  } else {
    const back = zoomedFrom && zoomedFrom < fit - 0.01 ? zoomedFrom : DEFAULT_SCALE;
    zoomedFrom = null;
    scaleAroundCentre(back);
  }
});
ipcMain.on('win:resize-start', startDrag);
ipcMain.on('win:resize-end', stopDrag);
ipcMain.on('win:close', () => win && win.close());

ipcMain.handle('drives:list', () => ripper.listOpticalDrives());

ipcMain.handle('dialog:pickVideo', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a video to compress',
    properties: ['openFile'],
    filters: [
      { name: 'Videos', extensions: ['mp4', 'mkv', 'mov', 'avi', 'webm', 'wmv', 'flv', 'm4v', 'mpg', 'mpeg', 'ts', 'm2ts', 'vob', '3gp', 'ogv', 'gif'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  let size = 0;
  try { size = fs.statSync(file).size; } catch (e) { /* ignore */ }
  return { path: file, name: path.basename(file), size };
});

ipcMain.handle('dialog:pickFolder', async (e, current) => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose where to save',
    defaultPath: current || app.getPath('videos'),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return r.filePaths[0];
});

ipcMain.handle('shell:showFile', (e, file) => {
  if (file && fs.existsSync(file)) shell.showItemInFolder(file);
});

ipcMain.handle('job:cancel', () => {
  if (job) job.controller.abort();
});

ipcMain.handle('job:start', async (e, req) => {
  if (job) return { ok: false, message: 'A task is already running.' };
  const controller = new AbortController();
  job = { controller, kind: req.kind };
  const lines = [];
  const log = (s) => lines.push(`[${new Date().toISOString()}] ${s}`);
  let lastSent = 0;
  const onProgress = (fraction) => {
    const now = Date.now();
    if (now - lastSent > 150 || fraction >= 1) {
      lastSent = now;
      send('job:progress', { fraction });
    }
  };

  try {
    if (!fs.existsSync(req.outDir)) throw Object.assign(new Error('The destination folder no longer exists.'), { name: 'FolderError' });
    let result;
    if (req.kind === 'rip') {
      log(`Ripping drive ${req.letter} (${req.label}) to ${req.outDir}`);
      result = await ripper.ripDisc({
        letter: req.letter,
        label: req.label,
        outDir: req.outDir,
        sizeHint: req.size,
        onProgress: (f) => onProgress(f),
        signal: controller.signal,
      });
    } else {
      log(`Compressing ${req.input} to ${req.outDir}`);
      result = await compressor.compressVideo({
        ffmpeg: ffmpegPath(),
        input: req.input,
        outDir: req.outDir,
        onProgress,
        signal: controller.signal,
        log,
      });
    }
    log(`Done: ${result.outPath} (${result.bytes} bytes)`);
    return { ok: true, outPath: result.outPath, bytes: result.bytes };
  } catch (err) {
    if (err && err.name === 'CancelledError') return { ok: false, cancelled: true };
    const logFile = writeErrorLog(req.kind, err, req, lines);
    return {
      ok: false,
      message: (err && err.message) || 'Unknown error.',
      logFile,
    };
  } finally {
    job = null;
  }
});

// ---------- lifecycle ----------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    ensureFolders();
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
