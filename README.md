# Home Movie Saver

A Windows 10 desktop app with two jobs:

- **ISO rip** — copies a DVD sector by sector into a single `.iso` file, so the menus, extras and disc structure are preserved exactly. It reads the disc as the drive provides it and does not bypass copy protection; discs the drive will not read stop with an error.
- **Video compress** — squeezes any video, of any length, into an MP4 under 8 MB that plays on Discord. Longer videos get lower resolution, frame rate and audio quality; extremely long videos lose their sound.

## Download

GitHub builds the Windows app automatically every time the code changes.

1. Open the [Actions tab](../../actions/workflows/build-windows.yml) and click the most recent successful **Build Windows app** run.
2. Under **Artifacts**, click **Home-Movie-Saver-win64** to download it as a zip (you must be signed in to GitHub).
3. Right-click the zip, choose **Extract All**, then open **Home Movie Saver.exe** inside the extracted folder. Keep the `.exe` in that folder; create a shortcut if you want it elsewhere.

Downloads are kept for 90 days. To make a fresh one at any time, open the Actions tab, choose **Build Windows app**, then **Run workflow**.

Windows SmartScreen may warn about an unrecognised app because it is not code-signed: choose **More info**, then **Run anyway**.

## Using it

- **Menu** — the two icons behave like files on a macOS desktop: one click selects, a double-click (or Enter) opens.
- **ISO rip** — insert a DVD; the drive is picked automatically, or use **Choose…**. Pick a destination folder and press **Start Rip**.
- **Video compress** — choose any video and a destination folder, then press **Start Compress**. The result is saved as `<name>_8mb.mp4`.
- **Window size** — drag the handle in the bottom-right corner; the window keeps its shape. Ctrl + mouse wheel, Ctrl + / Ctrl − and Ctrl + 0 also work. The green button switches between your size and the largest size that fits the screen. The size is remembered.
- **Folders** — on first launch the app creates `Documents\Home Movie Saver`, containing `Error Logs` (a log is written for every failure) and `Images` (reserved for a future feature).

## Building from source

Requirements: Node.js 20 or later.

1. `npm install`
2. Place a 64-bit Windows `ffmpeg.exe` that includes the libx264 encoder in `bin/`, with its licence as `bin/FFMPEG-LICENSE.txt` (see `bin/README.md`).
3. `node pack.js` — the packaged app is written to `dist/Home Movie Saver-win32-x64`.

`npm start` runs the app in development mode (on Windows it uses `bin/ffmpeg.exe`; elsewhere it uses `ffmpeg` from the PATH).

## Project layout

| Path | Purpose |
| --- | --- |
| `app/main.js` | Window, sizing, folders, error logs, task control |
| `app/ripper.js` | DVD drive detection and sector-by-sector ISO copy |
| `app/compressor.js` | Bit-budget planning and two-pass H.264 encoding under 8 MB |
| `app/preload.js` | Safe bridge between the interface and the app |
| `app/ui/` | Interface (menu, select, loading, done and error screens) |
| `app/assets/` | Folder image |
| `pack.js` | Builds the Windows 64-bit package |

## Third-party software

See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
