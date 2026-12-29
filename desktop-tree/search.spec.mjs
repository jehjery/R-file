import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';

function search(root, query) {
  const worker = new Worker(new URL('./search.cjs', import.meta.url), {
    workerData: { testRoots: [root], query },
  });
  const batches = [];
  worker.on('message', batch => batches.push(batch));
  return new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('exit', code => {
      if (code === 0) resolve(batches);
      else reject(new Error(`Search exited with code ${code}`));
    });
  });
}

test('search folds Vietnamese names and returns paths for files and directories', async t => {
  const root = await mkdtemp(join(tmpdir(), 'rfile-search-'));
  t.after(() => rm(root, { recursive: true }));
  const folder = join(root, 'Đà Nẵng');
  await mkdir(folder);
  await writeFile(join(folder, 'ĐÀ NẴNG.txt'), '');
  assert.deepEqual(
    (await search(root, 'da nang')).flatMap(batch => batch.rows),
    [
      { name: 'Đà Nẵng', dir: true, folder },
      { name: 'ĐÀ NẴNG.txt', dir: false, folder },
    ]
  );
  assert.deepEqual(
    (await search(root, 'xyz')).flatMap(batch => batch.rows),
    []
  );
});

test('search caps batches inside a large directory and stops after 1,000 results', async t => {
  const root = await mkdtemp(join(tmpdir(), 'rfile-search-'));
  t.after(() => rm(root, { recursive: true }));
  const seed = join(root, 'seed');
  await mkdir(seed);
  await Promise.all(
    Array.from({ length: 51 }, (_, i) => writeFile(join(seed, `match-${i}.txt`), ''))
  );
  assert.deepEqual(
    (await search(seed, 'MATCH')).map(batch => batch.rows.length),
    [50, 1]
  );
  for (let i = 0; i < 19; i++) {
    await cp(seed, join(root, String(i)), { recursive: true });
  }
  const batches = await search(root, 'match');
  assert.equal(batches.flatMap(batch => batch.rows).length, 1000);
  assert.ok(batches.every(batch => batch.rows.length <= 50));
  assert.match(batches.at(-1).status, /1\.000/);
});
