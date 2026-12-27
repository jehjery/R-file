import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { openDrive } from './tree-drive.mjs';
const file = { remote: 'GoogleDrive', path: 'Thử 1.xlsx' };
test('Drive opens private ID even with unknown size, never a share link', async () => {
  const urls = [];
  const shell = { openExternal: async url => urls.push(url) };
  const id = 'fake000000000001';
  const stat = async () => ({ stdout: JSON.stringify({ Name: file.path, Size: -1, ID: id }) });
  assert.equal(await openDrive({ ...file, id }, shell), true);
  assert.equal(await openDrive(file, shell, null, null, stat), true);
  assert.equal(
    await openDrive(file, shell, null, null, async () => ({
      stdout: JSON.stringify({ Name: file.path }),
    })),
    false
  );
  for (const path of ['../x', 'c:/x', '/bad', ''])
    assert.equal(await openDrive({ ...file, id, path }, shell), false);
  assert.deepEqual(urls, Array(2).fill('https://drive.google.com/open?id=' + id));
});
test(
  'Drive executable requires consent and Internet zone before mocked launch',
  { skip: process.platform !== 'win32' },
  async t => {
    const dir = await mkdtemp(join(tmpdir(), 'rfile-run-'));
    t.after(async () => {
      if (dirname(dir) === tmpdir()) await rm(dir, { recursive: true, force: true });
    });
    const app = { ...file, path: 'installer.EXE', runFile: true };
    let copies = 0;
    const execute = async (_, args) => {
      if (args[0] === 'lsjson') return { stdout: JSON.stringify({ Name: app.path, Size: 4 }) };
      copies++;
      await writeFile(args[2], 'test');
    };
    const shell = {
      openPath: async path => {
        assert.match(await readFile(path + ':Zone.Identifier', 'utf8'), /ZoneId=3/);
        return '';
      },
    };
    assert.equal(await openDrive(app, shell, dir, async () => false, execute), null);
    assert.equal(copies, 0);
    assert.equal(await openDrive(app, shell, dir, async () => true, execute), true);
    assert.equal(copies, 1);
  }
);
