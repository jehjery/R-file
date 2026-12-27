import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createTrash } from './tree-trash.mjs';

test('restore original folder, refuse replacement and clean only the displayed set', async t => {
  const fixture = async base => {
    const dir = await mkdtemp(join(base, 'rfile-bin-'));
    t.after(async () => {
      if (dirname(dir) === base) await rm(dir, { recursive: true, force: true });
    });
    return dir;
  };
  const root = await fixture(tmpdir());
  const source = process.env.RFILE_TEST_VOLUME
    ? await fixture(process.env.RFILE_TEST_VOLUME)
    : root;
  const folder = join(source, 'Thử');
  const file = join(folder, 'a.txt');
  const second = join(source, 'second.txt');
  await mkdir(folder);
  await writeFile(file, 'data');
  await writeFile(second, 'later');
  const trash = createTrash(join(root, 'bin'));
  assert.deepEqual(await trash('list'), []);
  await assert.rejects(trash('put', [root]));
  await assert.rejects(trash('put', [folder, file]));
  await assert.rejects(trash('clean', ['../']));
  await trash('put', [folder]);
  await assert.rejects(readFile(file));
  const [row] = await trash('list');
  assert.equal(row.path, folder);
  await writeFile(folder, 'existing');
  await assert.rejects(trash('restore', [row.id]));
  assert.equal(await readFile(folder, 'utf8'), 'existing');
  await rm(folder);
  await trash('restore', [row.id]);
  assert.equal(await readFile(file, 'utf8'), 'data');
  await trash('put', [file]);
  const snapshot = await trash('list');
  await trash('put', [second]);
  await trash(
    'clean',
    snapshot.map(r => r.id)
  );
  const remaining = await trash('list');
  assert.deepEqual(
    remaining.map(r => r.path),
    [second]
  );
  await trash('restore', [remaining[0].id]);
  assert.equal(await readFile(second, 'utf8'), 'later');
});
