'use strict';
// Squeezes any video, of any length, into a file small enough for Discord.
// Strategy: work out the bit budget from the duration, pick resolution, frame
// rate and audio quality to fit it, encode with two-pass H.264, and if the
// result is still too big, try again with less.

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const LIMIT_BYTES = 8 * 1000 * 1000;      // must end up under this
const BUDGET_BYTES = 7.5 * 1000 * 1000;   // what the bitrate maths aims for
const MAX_ATTEMPTS = 6;

class CompressError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = 'CompressError';
    this.detail = detail || '';
  }
}
class CancelledError extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'CancelledError';
  }
}

function run(ffmpeg, args, { signal, onLine } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { windowsHide: true });
    let stderr = '';
    let outBuf = '';
    const onAbort = () => child.kill('SIGKILL');
    if (signal) {
      if (signal.aborted) onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    child.stdout.on('data', (d) => {
      outBuf += d.toString();
      let i;
      while ((i = outBuf.indexOf('\n')) >= 0) {
        const line = outBuf.slice(0, i).trim();
        outBuf = outBuf.slice(i + 1);
        if (onLine) onLine(line);
      }
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 200000) stderr = stderr.slice(-100000);
    });
    child.on('error', (e) => reject(new CompressError('The video engine (FFmpeg) could not be started.', e.message)));
    child.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (signal && signal.aborted) return reject(new CancelledError());
      resolve({ code, stderr });
    });
  });
}

async function probe(ffmpeg, input) {
  const { stderr } = await run(ffmpeg, ['-hide_banner', '-i', input]);
  const dur = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const video = /Stream #[^\n]*Video:[^\n]*?(\d{2,5})x(\d{2,5})/.exec(stderr);
  const fps = /Stream #[^\n]*Video:[^\n]*?([\d.]+)\s*fps/.exec(stderr);
  const hasAudio = /Stream #[^\n]*Audio:/.test(stderr);
  if (!video) {
    throw new CompressError('This file does not contain a video ffmpeg can read.', stderr.slice(-4000));
  }
  const duration = dur ? Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]) : 0;
  if (!duration || !isFinite(duration)) {
    throw new CompressError('The length of this video could not be determined.', stderr.slice(-4000));
  }
  return {
    duration,
    width: Number(video[1]),
    height: Number(video[2]),
    fps: fps ? Number(fps[1]) : 30,
    hasAudio,
  };
}

// Picks settings that fit the bit budget. factor < 1 squeezes harder on retries.
function plan(info, factor) {
  const totalKbps = (BUDGET_BYTES * 8 * factor) / info.duration / 1000;

  let audioKbps = 0;
  let channels = 1;
  let sampleRate = 22050;
  if (info.hasAudio) {
    if (totalKbps >= 400) { audioKbps = 96; channels = 2; sampleRate = 44100; }
    else if (totalKbps >= 200) { audioKbps = 64; channels = 2; sampleRate = 44100; }
    else if (totalKbps >= 100) { audioKbps = 48; sampleRate = 44100; }
    else if (totalKbps >= 50) { audioKbps = 32; sampleRate = 32000; }
    else if (totalKbps >= 24) { audioKbps = 16; sampleRate = 22050; }
    else if (totalKbps >= 12) { audioKbps = 8; sampleRate = 8000; }
    else audioKbps = 0; // not enough room for sound at all
  }

  const videoKbps = Math.max(totalKbps - audioKbps, 0.5);

  const ladder = [
    [2500, 1080], [1200, 720], [600, 480], [350, 360], [180, 240],
    [90, 180], [45, 144], [20, 96], [8, 72], [0, 48],
  ];
  let height = ladder.find(([min]) => videoKbps >= min)[1];
  height = Math.min(height, info.height);
  height = Math.max(2, Math.floor(height / 2) * 2);

  let fps;
  if (videoKbps >= 600) fps = 30;
  else if (videoKbps >= 180) fps = 24;
  else if (videoKbps >= 60) fps = 15;
  else if (videoKbps >= 20) fps = 10;
  else if (videoKbps >= 6) fps = 5;
  else fps = 2;
  fps = Math.min(fps, Math.round(info.fps) || fps);

  let preset = 'medium';
  if (info.duration > 3600) preset = 'veryfast';
  else if (info.duration > 600) preset = 'faster';

  return { totalKbps, audioKbps, channels, sampleRate, videoKbps, height, fps, preset };
}

function uniquePath(dir, base, ext) {
  let candidate = path.join(dir, base + ext);
  let n = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${n})${ext}`);
    n++;
  }
  return candidate;
}

function progressParser(duration, from, to, onProgress) {
  return (line) => {
    const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
    if (!m || !onProgress) return;
    const seconds = Number(m[1]) / 1e6;
    const f = Math.min(Math.max(seconds / duration, 0), 1);
    onProgress(from + (to - from) * f);
  };
}

async function encode(ffmpeg, input, output, info, p, { signal, onProgress, from, to }) {
  const passlog = path.join(os.tmpdir(), `jlve-${process.pid}-${Date.now()}`);
  const nul = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const vf = `scale=-2:${p.height}:flags=bicubic,fps=${p.fps},format=yuv420p`;
  const v = `${Math.max(Math.round(p.videoKbps * 10) / 10, 0.5)}k`;
  const common = [
    '-hide_banner', '-y', '-nostats', '-progress', 'pipe:1',
    '-i', input, '-map', '0:v:0', '-vf', vf,
    '-c:v', 'libx264', '-preset', p.preset, '-b:v', v,
    '-x264-params', 'keyint=600:min-keyint=30',
    '-passlogfile', passlog,
  ];
  const mid = from + (to - from) * 0.45;
  try {
    const r1 = await run(ffmpeg, [...common, '-pass', '1', '-an', '-f', 'mp4', nul], {
      signal, onLine: progressParser(info.duration, from, mid, onProgress),
    });
    if (r1.code !== 0) throw new CompressError('The video could not be analysed.', r1.stderr.slice(-6000));

    const audio = p.audioKbps > 0
      ? ['-map', '0:a:0?', '-c:a', 'aac', '-b:a', `${p.audioKbps}k`, '-ac', String(p.channels), '-ar', String(p.sampleRate)]
      : ['-an'];
    const r2 = await run(ffmpeg, [...common, '-pass', '2', ...audio, '-movflags', '+faststart', output], {
      signal, onLine: progressParser(info.duration, mid, to, onProgress),
    });
    if (r2.code !== 0) throw new CompressError('The video could not be compressed.', r2.stderr.slice(-6000));
  } finally {
    for (const suffix of ['-0.log', '-0.log.mbtree', '-0.log.temp', '-0.log.mbtree.temp']) {
      await fsp.unlink(passlog + suffix).catch(() => {});
    }
  }
}

// options: { ffmpeg, input, outDir, onProgress(fraction), onStatus(text), signal, log(text) }
async function compressVideo(options) {
  const { ffmpeg, input, outDir, onProgress, signal, log } = options;
  const info = await probe(ffmpeg, input);
  if (log) log(`Source: ${JSON.stringify(info)}`);

  const base = path.basename(input, path.extname(input)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '') || 'video';
  const outPath = uniquePath(outDir, `${base}_8mb`, '.mp4');
  const tmpPath = outPath.replace(/\.mp4$/, '.part.mp4');

  let factor = 1;
  try {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (signal && signal.aborted) throw new CancelledError();
      const p = plan(info, factor);
      if (log) log(`Attempt ${attempt}: ${JSON.stringify(p)}`);
      // Each retry restarts the bar, but never moves it backwards visually.
      const from = attempt === 1 ? 0 : 0.5;
      await encode(ffmpeg, input, tmpPath, info, p, { signal, onProgress, from, to: 0.99 });
      const size = (await fsp.stat(tmpPath)).size;
      if (log) log(`Attempt ${attempt} size: ${size} bytes`);
      if (size <= LIMIT_BYTES) {
        await fsp.rename(tmpPath, outPath);
        if (onProgress) onProgress(1);
        return { outPath, bytes: size, attempts: attempt, plan: p };
      }
      // Shrink in proportion to the overshoot, with a little extra margin.
      factor *= Math.min(0.85, (LIMIT_BYTES / size) * 0.9);
    }
    throw new CompressError('The video could not be squeezed under 8 MB, even at the lowest quality.');
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

module.exports = { compressVideo, probe, plan, CompressError, CancelledError, LIMIT_BYTES };
