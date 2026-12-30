import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { zstdDecompressSync } from 'node:zlib';

const android = 'backend/desktop/gen/android/app/src/main';
const logo = android + '/res/drawable-xxxhdpi/rfile_logo.png';

test('standard, round and adaptive Android icons use the Windows shortcut artwork', () => {
  const manifest = readFileSync(android + '/AndroidManifest.xml', 'utf8');
  for (const name of ['icon', 'roundIcon'])
    assert.ok(manifest.includes(`android:${name}="@mipmap/ic_launcher"`));
  for (const density of ['anydpi', 'anydpi-v26']) {
    const xml = readFileSync(android + '/res/mipmap-' + density + '/ic_launcher.xml', 'utf8');
    assert.match(xml, /"@drawable\/rfile_logo"/);
  }
  // 256px PNG embedded in the Windows runtime's RCloneTree.exe.
  assert.equal(
    createHash('sha256').update(readFileSync(logo)).digest('hex'),
    'f6d386ce78023523091cd810437c7994531c4b739712841e69572487f36fb43b'
  );
});

test('Ubuntu packages the same icon for the launcher and window over an old runtime', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'rfile-logo-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const name of [
    logo,
    'desktop-tree/debian-control',
    'desktop-tree/rclone-manager-tree-deb.metainfo.xml',
    'desktop-tree/linux-runtime.mjs',
    'desktop-tree/linux-devices.mjs',
  ]) {
    mkdirSync(join(cwd, dirname(name)), { recursive: true });
    copyFileSync(name, join(cwd, name));
  }
  const app = join(cwd, 'Bo-cai/Ubuntu-x64/RCloneTree/resources/app');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'drag.png'), 'old icon');
  mkdirSync(join(cwd, 'web'));
  execFileSync(process.execPath, [resolve('desktop-tree/build-deb.mjs')], {
    cwd,
    env: { ...process.env, RFILE_WEB_DIR: 'web' },
  });
  const tar = zstdDecompressSync(readFileSync(join(cwd, 'dist/debian/data.tar.zst')));
  const png = readFileSync(logo);
  assert.ok(tar.includes('\nIcon=rclone-manager-tree-deb\n'));
  for (const path of [
    './usr/share/icons/hicolor/256x256/apps/rclone-manager-tree-deb.png',
    './opt/rclone-manager-tree/resources/app/drag.png',
  ]) {
    const offset = tar.indexOf(path);
    assert.ok(offset >= 0, path);
    assert.deepEqual(tar.subarray(offset + 512, offset + 512 + png.length), png);
  }
});
