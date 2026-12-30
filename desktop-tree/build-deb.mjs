import {
  mkdirSync,
  createReadStream,
  createWriteStream,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { constants, createZstdCompress, gzipSync } from 'node:zlib';
const stage = 'dist/debian';
mkdirSync(stage, { recursive: true });
const linux = 'Bo-cai/Ubuntu-x64/RCloneTree';
const app = './opt/rclone-manager-tree/resources/app';
const files = new Map();
function tree(base, target) {
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    const source = path.join(base, entry.name);
    const destination = target + '/' + entry.name;
    if (destination === app + '/vendor/localsend') continue;
    if (entry.isDirectory()) tree(source, destination);
    else if (entry.isFile()) files.set(destination, source);
  }
}
tree(linux, './opt/rclone-manager-tree');
for (const name of [...files.keys()]) if (name.startsWith(app + '/web/')) files.delete(name);
tree(process.env.RFILE_WEB_DIR || 'dist/rclone-manager/browser', app + '/web');
for (const name of readdirSync('desktop-tree').filter(
  n =>
    /^(?!.*\.spec\.)(?:.*\.[cm]js|package\.json)$/.test(n) &&
    ![
      'build-deb.mjs',
      'linux-runtime.mjs',
      'linux-devices.mjs',
      'runtime.mjs',
      'tree-devices.mjs',
      'bind-files.mjs',
    ].includes(n)
))
  files.set(app + '/' + name, 'desktop-tree/' + name);
files.set(app + '/runtime.mjs', 'desktop-tree/linux-runtime.mjs');
files.set(app + '/tree-devices.mjs', 'desktop-tree/linux-devices.mjs');
// The Windows shortcut uses the 256px icon embedded in RCloneTree.exe.
const logo = 'backend/desktop/gen/android/app/src/main/res/drawable-xxxhdpi/rfile_logo.png';
files.set(app + '/drag.png', logo);
files.set('./usr/share/icons/hicolor/256x256/apps/rclone-manager-tree-deb.png', logo);
const launcher = Buffer.from(
  '[Desktop Entry]\nName=R-file\nType=Application\nExec=/opt/rclone-manager-tree/electron\nIcon=rclone-manager-tree-deb\nTerminal=false\nCategories=Utility;FileManager;\n'
);
files.set('./usr/share/applications/rclone-manager-tree-deb.desktop', launcher);
files.set(
  './usr/share/metainfo/com.rclone.manager.tree.metainfo.xml',
  'desktop-tree/rclone-manager-tree-deb.metainfo.xml'
);
const executable = new Set([
  'electron',
  'chrome_crashpad_handler',
  'chrome-sandbox',
  'rclone',
  'cloudflared',
  'rclone-manager-server',
  'rfile-lan',
  'syncthing',
]);
function header(name, size, mode, type = '0') {
  const out = Buffer.alloc(512);
  const put = (s, offset, len) => {
    if (Buffer.byteLength(s) > len) throw new Error('Invalid tar header field ' + s);
    out.write(s, offset, len);
  };
  const oct = (n, len) => n.toString(8).padStart(len - 1, '0') + '\0';
  let prefix = '';
  if (Buffer.byteLength(name) > 100) {
    let i = name.lastIndexOf('/');
    while (
      i > 0 &&
      (Buffer.byteLength(name.slice(i + 1)) > 100 || Buffer.byteLength(name.slice(0, i)) > 155)
    )
      i = name.lastIndexOf('/', i - 1);
    if (i < 1) throw new Error('Long tar path: ' + name);
    prefix = name.slice(0, i);
    name = name.slice(i + 1);
  }
  put(name, 0, 100);
  put(oct(mode, 8), 100, 8);
  put(oct(0, 8), 108, 8);
  put(oct(0, 8), 116, 8);
  put(oct(size, 12), 124, 12);
  put(oct(Math.floor(Date.now() / 1000), 12), 136, 12);
  out.fill(32, 148, 156);
  put(type, 156, 1);
  put('ustar\0', 257, 6);
  put('00', 263, 2);
  put('root', 265, 32);
  put('root', 297, 32);
  put(prefix, 345, 155);
  put(
    out
      .reduce((sum, n) => sum + n, 0)
      .toString(8)
      .padStart(6, '0') + '\0 ',
    148,
    8
  );
  return out;
}
function sizeOf(x) {
  return Buffer.isBuffer(x) ? x.length : statSync(x).size;
}
const pad = size => Buffer.alloc((512 - (size % 512)) % 512);
const stop = Buffer.alloc(1024);
const dirs = new Set();
for (const name of files.keys()) {
  let dir = name.slice(0, name.lastIndexOf('/'));
  while (dir !== '.' && !dirs.has(dir)) {
    dirs.add(dir);
    dir = dir.slice(0, dir.lastIndexOf('/'));
  }
}
async function* data() {
  for (const dir of [...dirs].sort()) yield header(dir + '/', 0, 0o755, '5');
  for (const [name, source] of files) {
    const size = sizeOf(source);
    const mode = name.endsWith('/chrome-sandbox')
      ? 0o4755
      : executable.has(path.posix.basename(name))
        ? 0o755
        : 0o644;
    yield header(name, size, mode);
    if (Buffer.isBuffer(source)) yield source;
    else yield* createReadStream(source);
    yield pad(size);
  }
  yield stop;
}
let ctl = readFileSync('desktop-tree/debian-control', 'utf8').replace(
  /^Installed-Size: .+$/m,
  'Installed-Size: ' + Math.ceil([...files.values()].reduce((a, v) => a + sizeOf(v), 0) / 1024)
);
const control = Buffer.from(ctl.replaceAll('\r\n', '\n'));
const ctlArchive = gzipSync(
  Buffer.concat([header('./control', control.length, 0o644), control, pad(control.length), stop]),
  { level: 6 }
);
const dataMember = 'data.tar.zst';
const dataPath = stage + '/' + dataMember;
await pipeline(
  Readable.from(data()),
  createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: 9 } }),
  createWriteStream(dataPath)
);
async function* ar() {
  yield Buffer.from('!<arch>\n');
  for (const [name, source] of [
    ['debian-binary', Buffer.from('2.0\n')],
    ['control.tar.gz', ctlArchive],
    [dataMember, dataPath],
  ]) {
    const size = sizeOf(source);
    yield Buffer.from(
      name.padEnd(16) +
        '0'.padEnd(12) +
        '0'.padEnd(6) +
        '0'.padEnd(6) +
        '100644'.padEnd(8) +
        String(size).padEnd(10) +
        '\x60\n'
    );
    if (Buffer.isBuffer(source)) yield source;
    else yield* createReadStream(source);
    if (size % 2) yield Buffer.from('\n');
  }
}
await pipeline(Readable.from(ar()), createWriteStream(stage + '/R-File-Ubuntu-x64.deb'));
