import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { localSendPaths } from './tree-localsend.mjs';

test('passes a folder and a Unicode file as separate arguments', async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'rfile-localsend-'));
  t.after(() => rm(fixture, { recursive: true }));
  const folder = join(fixture, 'Folder & name');
  const file = join(fixture, 'Việt #1.txt');
  await mkdir(folder);
  await writeFile(file, 'test');
  assert.deepEqual(await localSendPaths([folder, file, file]), [folder, file]);
  assert.deepEqual(await localSendPaths([file, join(fixture, 'missing')]), []);
});

test('rejects switches, relative paths, multiple lines and unsupported inputs', async () => {
  for (const paths of [null, [], ['--share'], ['relative.txt'], ['C:/send\nother'], [42]]) {
    assert.deepEqual(await localSendPaths(paths, 'win32'), []);
  }
  assert.deepEqual(await localSendPaths(['--text'], 'linux'), []);
  assert.deepEqual(await localSendPaths(['/home/test'], 'darwin'), []);
});
