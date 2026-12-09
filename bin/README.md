# bin

Before running `node pack.js`, place these two files here (they are not stored in the repository because of their size):

- `ffmpeg.exe` — a 64-bit Windows build of FFmpeg that includes the libx264 encoder, for example the "essentials" build from https://www.gyan.dev/ffmpeg/builds/
- `FFMPEG-LICENSE.txt` — the licence text that comes with that build

The packager copies both into the app's `resources` folder, where the app looks for `ffmpeg.exe`.
