const { packager } = require('@electron/packager');
packager({
  dir: '.',
  out: 'dist',
  overwrite: true,
  platform: 'win32',
  arch: 'x64',
  asar: true,
  prune: true,
  executableName: 'Home Movie Saver',
  appCopyright: 'Home Movie Saver',
  win32metadata: { CompanyName: 'Home Movie Saver', ProductName: 'Home Movie Saver', FileDescription: 'Home Movie Saver' },
  extraResource: ['bin/ffmpeg.exe', 'bin/FFMPEG-LICENSE.txt'],
  ignore: [/^\/node_modules($|\/)/, /^\/package-lock\.json$/, /^\/test($|\/)/, /^\/winbin($|\/)/, /^\/bin($|\/)/, /^\/dist($|\/)/, /^\/pack\.js$/],
}).then(p => console.log('OUT', p)).catch(e => { console.error(e); process.exit(1); });
