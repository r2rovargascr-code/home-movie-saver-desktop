'use strict';
const api = window.encoder;
const $ = (id) => document.getElementById(id);

const state = {
  mode: 'rip',            // 'rip' | 'compress'
  drive: null,            // { letter, label, hasDisc, size }
  video: null,            // { path, name, size }
  dest: null,             // folder path
  running: false,
  cancelling: false,
  startedAt: 0,
  lastFraction: 0,
  sourceName: '',
};

// ---------- helpers ----------
function show(screen) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('on', s.id === `screen-${screen}`));
  $('backBtn').classList.toggle('hidden', screen !== 'select');
}
function baseName(p) {
  const parts = String(p || '').split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || p || '';
}
function formatBytes(n) {
  if (!n) return '';
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}
function formatRemaining(seconds) {
  if (!isFinite(seconds) || seconds < 0) return 'Estimating time remaining';
  if (seconds < 60) return 'Less than a minute left';
  const m = Math.round(seconds / 60);
  if (m < 60) return `About ${m} min left`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return `About ${h} h ${rest} min left`;
}

// ---------- window controls ----------
$('minBtn').addEventListener('click', () => api.minimize());
$('maxBtn').addEventListener('click', () => api.maximize());
$('closeBtn').addEventListener('click', () => api.close());

// ---------- resize handle (keeps the window's shape) ----------
const grip = $('grip');
let resizing = false;
grip.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  grip.setPointerCapture(e.pointerId);
  resizing = true;
  document.body.classList.add('resizing');
  api.resizeStart();
});
function endResize() {
  if (!resizing) return;
  resizing = false;
  document.body.classList.remove('resizing');
  api.resizeEnd();
}
grip.addEventListener('pointerup', endResize);
grip.addEventListener('pointercancel', endResize);
grip.addEventListener('lostpointercapture', endResize);
window.addEventListener('blur', endResize);

// ---------- menu: behaves like icons on a macOS desktop ----------
const items = Array.from(document.querySelectorAll('.icon-item'));
function selectItem(item) {
  items.forEach((i) => i.classList.toggle('selected', i === item));
  if (item) item.focus({ preventScroll: true });
}
function openItem(item) {
  if (!item) return;
  openMode(item.dataset.mode);
}
items.forEach((item) => {
  item.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    selectItem(item);
  });
  item.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    openItem(item);
  });
});
// Clicking empty space clears the selection, as on a desktop.
$('screen-menu').addEventListener('mousedown', () => selectItem(null));
document.addEventListener('keydown', (e) => {
  if (!$('screen-menu').classList.contains('on')) return;
  const current = items.findIndex((i) => i.classList.contains('selected'));
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
    selectItem(items[Math.min(items.length - 1, current + 1)] || items[0]);
    e.preventDefault();
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
    selectItem(items[Math.max(0, current - 1)] || items[0]);
    e.preventDefault();
  } else if (e.key === 'Enter' && current >= 0) {
    openItem(items[current]);
  }
});

function backToMenu() {
  selectItem(items[0]);
  show('menu');
}
$('backBtn').addEventListener('click', backToMenu);
$('doneMenuBtn').addEventListener('click', backToMenu);
$('errorMenuBtn').addEventListener('click', backToMenu);

// ---------- select screen ----------
const SMALL_DVD = '<div class="dvd-tile small"><div class="disc"></div></div>';
const SMALL_COMPRESS =
  '<div class="compress-icon small"><div class="ci-inner"><div class="disc"></div>' +
  '<div class="playbar"><svg width="18" height="20" viewBox="0 0 18 20" aria-hidden="true"><path d="M3 2 L16 10 L3 18 Z" fill="#8E8E93"/></svg>' +
  '<div class="track"><div class="thumb"></div></div></div></div></div>';

function openMode(mode) {
  state.mode = mode;
  $('sourceIcon').innerHTML = mode === 'rip' ? SMALL_DVD : SMALL_COMPRESS;
  $('startBtn').textContent = mode === 'rip' ? 'Start Rip' : 'Start Compress';
  renderSource();
  renderDest();
  show('select');
  if (mode === 'rip') autoPickDrive();
}

function renderSource() {
  if (state.mode === 'rip') {
    const d = state.drive;
    if (!d) {
      $('sourceTitle').textContent = 'No disc selected';
      $('sourceSub').textContent = 'Choose a DVD drive';
    } else if (!d.hasDisc) {
      $('sourceTitle').textContent = 'No disc inserted';
      $('sourceSub').textContent = `Drive ${d.letter} · insert a DVD`;
    } else {
      $('sourceTitle').textContent = d.label || 'DVD';
      $('sourceSub').textContent = `Drive ${d.letter} · DVD · ISO rip${d.size ? ' · ' + formatBytes(d.size) : ''}`;
    }
  } else {
    const v = state.video;
    $('sourceTitle').textContent = v ? v.name : 'No video selected';
    $('sourceSub').textContent = v ? `Video · compress${v.size ? ' · ' + formatBytes(v.size) : ''}` : 'Choose any video file';
  }
  updateStart();
}
function renderDest() {
  $('destTitle').textContent = baseName(state.dest) || 'No folder selected';
  $('destSub').textContent = state.dest || 'Choose where to save';
  updateStart();
}
function updateStart() {
  const sourceReady = state.mode === 'rip' ? !!(state.drive && state.drive.hasDisc) : !!state.video;
  $('startBtn').disabled = !(sourceReady && state.dest);
}

async function autoPickDrive() {
  const drives = await api.listDrives();
  if (state.mode !== 'rip') return;
  if (state.drive) {
    const again = drives.find((d) => d.letter === state.drive.letter);
    if (again) state.drive = again;
  }
  if (!state.drive) {
    state.drive = drives.find((d) => d.hasDisc) || drives[0] || null;
  }
  renderSource();
}

$('chooseSource').addEventListener('click', async () => {
  if (state.mode === 'rip') {
    openPicker();
  } else {
    const v = await api.pickVideo();
    if (v) { state.video = v; renderSource(); }
  }
});
$('chooseDest').addEventListener('click', async () => {
  const folder = await api.pickFolder(state.dest);
  if (folder) { state.dest = folder; renderDest(); }
});

// ---------- drive picker ----------
async function fillDriveList() {
  const list = $('driveList');
  list.innerHTML = '<div class="drive-empty">Looking for DVD drives…</div>';
  const drives = await api.listDrives();
  list.innerHTML = '';
  if (!drives.length) {
    list.innerHTML = '<div class="drive-empty">No DVD drive was found. Connect a drive and press Refresh.</div>';
    return;
  }
  drives.forEach((d) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'drive';
    b.disabled = !d.hasDisc;
    b.innerHTML = SMALL_DVD + '<div class="card-text"><div class="card-title"></div><div class="card-sub"></div></div>';
    b.querySelector('.card-title').textContent = d.hasDisc ? (d.label || 'DVD') : 'No disc inserted';
    b.querySelector('.card-sub').textContent = `Drive ${d.letter}${d.size ? ' · ' + formatBytes(d.size) : ''}`;
    b.addEventListener('click', () => {
      state.drive = d;
      renderSource();
      closePicker();
    });
    list.appendChild(b);
  });
}
function openPicker() {
  $('drivePicker').classList.remove('hidden');
  fillDriveList();
}
function closePicker() {
  $('drivePicker').classList.add('hidden');
}
$('refreshDrives').addEventListener('click', fillDriveList);
$('closePicker').addEventListener('click', closePicker);
$('drivePicker').addEventListener('mousedown', (e) => {
  if (e.target === $('drivePicker')) closePicker();
});

// ---------- running a task ----------
function setProgress(fraction) {
  const f = Math.max(state.lastFraction, Math.min(1, fraction || 0));
  state.lastFraction = f;
  const pct = Math.floor(f * 100);
  $('lineFill').style.width = `${f * 100}%`;
  const verb = state.mode === 'rip' ? 'Ripping' : 'Compressing';
  $('loadingTitle').textContent = `${verb} ${state.sourceName}… ${pct}%`;
  const elapsed = (Date.now() - state.startedAt) / 1000;
  const remaining = f > 0.02 ? (elapsed * (1 - f)) / f : NaN;
  $('loadingSub').textContent = `${formatRemaining(remaining)} · Saving to ${baseName(state.dest)}`;
}
api.onProgress(({ fraction }) => {
  if (state.running) setProgress(fraction);
});

$('startBtn').addEventListener('click', async () => {
  if (state.running || $('startBtn').disabled) return;
  state.running = true;
  state.cancelling = false;
  state.startedAt = Date.now();
  state.lastFraction = 0;
  state.sourceName = state.mode === 'rip' ? (state.drive.label || 'DVD') : state.video.name;
  $('cancelBtn').disabled = false;
  $('cancelBtn').textContent = 'Cancel';
  setProgress(0);
  show('loading');

  const req = state.mode === 'rip'
    ? { kind: 'rip', letter: state.drive.letter, label: state.drive.label, size: state.drive.size, outDir: state.dest }
    : { kind: 'compress', input: state.video.path, outDir: state.dest };

  const result = await api.start(req);
  state.running = false;

  if (result.ok) {
    const what = state.mode === 'rip' ? state.sourceName : state.video.name;
    $('doneSub').textContent = `${what} was saved to ${state.dest} as ${baseName(result.outPath)} (${formatBytes(result.bytes)})`;
    show('done');
  } else if (result.cancelled) {
    show('select');
  } else {
    $('errorSub').textContent = result.message || 'Something unexpected happened.';
    $('errorLog').textContent = result.logFile
      ? 'A log was saved in Documents › Home Movie Saver › Error Logs.'
      : '';
    show('error');
  }
});

$('cancelBtn').addEventListener('click', async () => {
  if (!state.running || state.cancelling) return;
  state.cancelling = true;
  $('cancelBtn').disabled = true;
  $('cancelBtn').textContent = 'Cancelling…';
  await api.cancel();
});

$('retryBtn').addEventListener('click', () => openMode(state.mode));

// ---------- start-up ----------
(async () => {
  const info = await api.info();
  state.dest = info.defaultFolder;
  selectItem(items[0]);
})();
