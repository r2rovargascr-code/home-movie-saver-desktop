'use strict';
// Makes a sector-for-sector copy of a DVD into a single .iso file.
// It reads the disc exactly as the drive hands it over and does not attempt to
// bypass or remove any copy protection. Sectors the drive refuses to return
// (damage or protection) end the rip with an error.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { execFile } = require('child_process');

const SECTOR = 2048;
const SECTORS_PER_READ = 32; // 64 KB per read
const SECTOR_RETRIES = 3;

class RipError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = 'RipError';
    this.detail = detail || '';
  }
}

class CancelledError extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'CancelledError';
  }
}

// Lists optical drives on Windows: [{ letter: 'D:', label, hasDisc, size }]
function listOpticalDrives() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve([]);
    const cmd =
      "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=5' | " +
      'Select-Object DeviceID,VolumeName,Size | ConvertTo-Json -Compress';
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', cmd],
      { windowsHide: true, timeout: 20000 },
      (err, stdout) => {
        if (err || !stdout || !stdout.trim()) return resolve([]);
        try {
          let data = JSON.parse(stdout.trim());
          if (!Array.isArray(data)) data = [data];
          resolve(
            data.map((d) => ({
              letter: d.DeviceID,
              label: d.VolumeName || '',
              hasDisc: !!d.Size,
              size: Number(d.Size) || 0,
            }))
          );
        } catch (e) {
          resolve([]);
        }
      }
    );
  });
}

function devicePathFor(letter) {
  return process.platform === 'win32' ? `\\\\.\\${letter.replace(/\\$/, '')}` : letter;
}

// Reads the ISO 9660 primary volume descriptor (sector 16) to learn the
// disc's size in sectors. DVD-Video discs carry this alongside UDF.
async function readVolumeSectors(fh) {
  const buf = Buffer.alloc(SECTOR);
  const { bytesRead } = await fh.read(buf, 0, SECTOR, 16 * SECTOR);
  if (bytesRead !== SECTOR) return null;
  if (buf[0] !== 1 || buf.toString('ascii', 1, 6) !== 'CD001') return null;
  const total = buf.readUInt32LE(80);
  return total > 0 ? total : null;
}

async function readWithRetry(fh, buf, length, position) {
  let lastErr;
  for (let i = 0; i < SECTOR_RETRIES; i++) {
    try {
      const { bytesRead } = await fh.read(buf, 0, length, position);
      return bytesRead;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

function safeName(name) {
  const cleaned = (name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim();
  return cleaned || 'DVD';
}

function uniquePath(dir, base, ext) {
  let candidate = path.join(dir, base + ext);
  let n = 1;
  while (fs.existsSync(candidate) || fs.existsSync(candidate + '.part')) {
    candidate = path.join(dir, `${base} (${n})${ext}`);
    n++;
  }
  return candidate;
}

// options: { letter, label, outDir, sizeHint, onProgress(fraction, bytesDone, bytesTotal), signal }
async function ripDisc(options) {
  const { letter, label, outDir, sizeHint, onProgress, signal } = options;
  const devicePath = options.devicePath || devicePathFor(letter);
  const outPath = uniquePath(outDir, safeName(label), '.iso');
  const partPath = outPath + '.part';

  let fh;
  let out;
  try {
    try {
      fh = await fsp.open(devicePath, 'r');
    } catch (e) {
      throw new RipError(
        `The drive ${letter} could not be opened. Make sure a disc is inserted.`,
        `${e.code || ''} ${e.message}`
      );
    }

    let totalSectors = await readVolumeSectors(fh).catch(() => null);
    if (!totalSectors && sizeHint) totalSectors = Math.ceil(sizeHint / SECTOR);
    const totalKnownFromDisc = !!totalSectors;

    out = await fsp.open(partPath, 'w');
    const buf = Buffer.alloc(SECTOR * SECTORS_PER_READ);
    const one = Buffer.alloc(SECTOR);
    let sector = 0;
    let lastReport = 0;

    while (!totalSectors || sector < totalSectors) {
      if (signal && signal.aborted) throw new CancelledError();
      const count = totalSectors ? Math.min(SECTORS_PER_READ, totalSectors - sector) : SECTORS_PER_READ;
      let bytesRead;
      try {
        bytesRead = await readWithRetry(fh, buf, count * SECTOR, sector * SECTOR);
      } catch (chunkErr) {
        // Fall back to single sectors so the exact failing sector is known.
        bytesRead = 0;
        for (let s = 0; s < count; s++) {
          try {
            const n = await readWithRetry(fh, one, SECTOR, (sector + s) * SECTOR);
            if (n === 0) break;
            one.copy(buf, s * SECTOR, 0, n);
            bytesRead += n;
          } catch (e) {
            if (!totalKnownFromDisc && sector + s > 0) {
              // Size unknown: an unreadable sector past the data is the end of the disc.
              break;
            }
            throw new RipError(
              `Sector ${sector + s} of the disc could not be read. The disc may be scratched, dirty or copy-protected.`,
              `${e.code || ''} ${e.message}`
            );
          }
        }
      }
      if (bytesRead === 0) break;
      await out.write(buf, 0, bytesRead);
      sector += Math.floor(bytesRead / SECTOR);
      if (bytesRead < count * SECTOR) break;

      const now = Date.now();
      if (onProgress && now - lastReport > 200) {
        lastReport = now;
        const done = sector * SECTOR;
        const total = totalSectors ? totalSectors * SECTOR : 0;
        onProgress(total ? done / total : 0, done, total);
      }
    }

    if (sector === 0) throw new RipError('The disc appears to be empty or unreadable.');
    if (totalKnownFromDisc && sector < totalSectors) {
      throw new RipError(
        `The disc ended early at sector ${sector} of ${totalSectors}. The disc may be damaged.`
      );
    }

    await out.close();
    out = null;
    await fh.close();
    fh = null;
    await fsp.rename(partPath, outPath);
    if (onProgress) onProgress(1, sector * SECTOR, sector * SECTOR);
    return { outPath, bytes: sector * SECTOR };
  } catch (err) {
    if (out) await out.close().catch(() => {});
    if (fh) await fh.close().catch(() => {});
    await fsp.unlink(partPath).catch(() => {});
    throw err;
  }
}

module.exports = { listOpticalDrives, ripDisc, RipError, CancelledError, SECTOR };
