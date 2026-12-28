const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
test('R-file release packaging versions', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rfile-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const read = file => fs.readFileSync(path.join(cwd, file), 'utf8');
  for (const file of [
    'desktop-tree/package.json',
    'backend/desktop/tauri.conf.json',
    'backend/Cargo.toml',
    'backend/Cargo.lock',
    'desktop-tree/debian-control',
    'desktop-tree/R-File.nsi',
  ]) {
    const dest = path.join(cwd, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(file, dest);
  }
  function run(version) {
    fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ version }));
    execFileSync(process.execPath, [require.resolve('./rfile-version.cjs')], {
      cwd,
      stdio: 'pipe',
    });
  }
  for (const bad of [null, '', '0.3.10-beta.1', '0.2.100', '1.2.3/']) assert.throws(() => run(bad));
  run('1.2.3');
  assert.equal(JSON.parse(read('desktop-tree/package.json')).version, '1.2.3');
  assert.equal(JSON.parse(read('backend/desktop/tauri.conf.json')).version, '1.2.3');
  assert.match(read('desktop-tree/debian-control'), /Version: 1\.2\.3-19/);
  assert.equal(read('desktop-tree/R-File.nsi').match(/"1\.2\.3(\.0)?"/g).length, 3);
  assert.equal(
    read('backend/Cargo.lock').match(/name = "rclone-manager[^"]*"\r?\nversion = "1\.2\.3"/g)
      .length,
    3
  );
  fs.writeFileSync(path.join(cwd, 'desktop-tree/R-File.nsi'), '');
  assert.throws(() => run('1.2.4'), /Missing version/);
});
