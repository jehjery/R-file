import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inboxFiles } from './tree-receive.mjs';
test('lists only files inside LocalSend batches, even without a recorded sender', async t => {
  const downloads = await mkdtemp(join(tmpdir(), 'rfile-inbox-'));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  assert.deepEqual(await inboxFiles(downloads), []);
  const destination = join(downloads, 'R-file', 'R-file-123');
  await mkdir(join(destination, 'Thử'), { recursive: true });
  await writeFile(join(destination, 'Thử', 'a.txt'), '');
  await writeFile(join(downloads, 'R-file', 'other.txt'), '');
  assert.deepEqual(await inboxFiles(downloads), [{ destination, names: ['Thử/a.txt'] }]);
});
