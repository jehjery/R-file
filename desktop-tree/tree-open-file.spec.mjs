import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { mock, test } from 'node:test';
import { openWindowsFile } from './tree-open-file.mjs';

test('rejects relative paths, URLs and Windows device namespaces', async () => {
  const open = mock.fn();
  for (const file of [
    null,
    'setup.exe',
    'C:setup.exe',
    'https://example.test/file.exe',
    'C:\\setup.exe:stream',
    '\\\\?\\C:\\setup.exe',
    '\\\\.\\pipe\\setup.exe',
    'C:\\setup.exe\0',
  ]) {
    assert.equal(await openWindowsFile(file, open), false);
  }
  assert.equal(open.mock.callCount(), 0);
});

test(
  'uses the Windows shell for a real local file and surfaces failure',
  { skip: process.platform !== 'win32' },
  async t => {
    const folder = await mkdtemp(join(tmpdir(), 'rfile-open-'));
    t.after(() => rm(folder, { recursive: true }));
    const fixture = join(folder, 'Bộ cài & thử.exe');
    await writeFile(fixture, 'test fixture');
    const open = mock.fn(async () => '');
    assert.equal(await openWindowsFile(fixture.replaceAll('\\', '/'), open), true);
    assert.deepEqual(open.mock.calls[0].arguments, [win32.normalize(fixture)]);
    assert.equal(await openWindowsFile(folder, open), false);
    assert.equal(await openWindowsFile(join(folder, 'missing.exe'), open), false);
    assert.equal(open.mock.callCount(), 1);
    assert.equal(await openWindowsFile(fixture, async () => 'No association'), false);
  }
);
