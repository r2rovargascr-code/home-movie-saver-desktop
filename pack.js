const { packager } = require('@electron/packager');
packager({
  dir: '.',
  out: 'dist',
  overwrite: true,
  platform: 'win32',
  arch: 'x64',
  asar: true,
  prune: true,
  executableName: 'Rewind',
  appCopyright: 'Rewind',
  win32metadata: { CompanyName: 'Rewind', ProductName: 'Rewind', FileDescription: 'Rewind' },
  extraResource: ['bin/ffmpeg.exe', 'bin/FFMPEG-LICENSE.txt'],
  ignore: [/^\/node_modules($|\/)/, /^\/package-lock\.json$/, /^\/test($|\/)/, /^\/winbin($|\/)/, /^\/bin($|\/)/, /^\/dist($|\/)/, /^\/pack\.js$/],
}).then(p => console.log('OUT', p)).catch(e => { console.error(e); process.exit(1); });
