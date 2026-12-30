import assert from 'node:assert/strict';
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDriveCleanup } from './tree-drive-cleanup.mjs';

async function fixture(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'rfile-cleanup-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'volume');
  const bin = join(base, 'trash');
  await mkdir(root);
  await mkdir(bin);
  const cleanup = createDriveCleanup(
    path => rename(path, join(bin, 'moved')),
    candidate => candidate === root
  );
  return { base, root, bin, cleanup };
}

test('previews only eligible empty folders, checks them again and keeps the root', async t => {
  const { base, root, cleanup } = await fixture(t);
  const [empty, changed, hidden, synced, outside, parent] = [
    'café',
    'changed',
    '.hidden',
    'sync',
    'outside',
    'parent',
  ].map(name => join(root, name));
  for (const path of [empty, changed, hidden, synced, parent]) await mkdir(path);
  await writeFile(join(parent, '.hidden'), 'data');
  await mkdir(join(synced, '.stfolder'));
  await mkdir(join(synced, 'empty'));
  const target = join(base, 'external');
  await mkdir(target);
  await mkdir(join(target, 'untouched'));
  await symlink(target, outside, 'junction');
  assert.equal(await cleanup('scan', { root: target, mode: 'empty' }), null);
  const preview = await cleanup('scan', { root, mode: 'empty' });
  assert.deepEqual(
    preview.rows.map(row => row.path),
    [empty, changed]
  );
  await writeFile(join(changed, 'new.txt'), 'added after scan');
  assert.deepEqual(
    await cleanup('apply', {
      id: preview.id,
      rows: preview.rows.map(row => row.id),
    }),
    { removed: 1, skipped: 1 }
  );
  await assert.rejects(readFile(empty), { code: 'ENOENT' });
  assert.equal(await readFile(join(changed, 'new.txt'), 'utf8'), 'added after scan');
});

test('groups by content across distinct names and keeps a copy while moving selected files to trash', async t => {
  const { root, bin, cleanup } = await fixture(t);
  await mkdir(join(root, 'sub'));
  const keep = join(root, 'a.dat');
  const copy = join(root, 'sub', 'b.txt');
  await writeFile(keep, 'matching');
  await writeFile(copy, 'matching');
  await writeFile(join(root, 'unique.txt'), 'smallest');
  await writeFile(join(root, 'hard.txt'), 'hardlink');
  await link(join(root, 'hard.txt'), join(root, 'hard-copy.txt'));
  const preview = await cleanup('scan', { root, mode: 'duplicates' });
  assert.deepEqual(preview.rows, [{ id: 0, path: copy, keep }]);
  assert.equal(await cleanup('apply', { id: 'invalid', rows: [0] }), null);
  assert.equal(await cleanup('apply', { id: preview.id, rows: [copy] }), null);
  assert.deepEqual(await cleanup('apply', { id: preview.id, rows: [0, 0] }), {
    removed: 1,
    skipped: 0,
  });
  assert.equal(await readFile(keep, 'utf8'), 'matching');
  assert.equal(await readFile(join(bin, 'moved'), 'utf8'), 'matching');
  assert.equal(await cleanup('apply', { id: preview.id, rows: [0] }), null);
});

test('keeps duplicates when the retained copy was edited or disappeared', async t => {
  const { root, cleanup } = await fixture(t);
  for (const name of ['a', 'b']) await writeFile(join(root, name), 'old');
  const preview = await cleanup('scan', { root, mode: 'duplicates' });
  assert.ok(preview.rows.length);
  await writeFile(join(root, 'a'), 'new');
  assert.deepEqual(await cleanup('apply', { id: preview.id, rows: [0] }), {
    removed: 0,
    skipped: 1,
  });
  assert.equal(await readFile(join(root, 'b'), 'utf8'), 'old');
});

test('removes nested empty folders from the bottom up regardless of selection order', async t => {
  const { root, cleanup } = await fixture(t);
  const parent = join(root, 'parent');
  const child = join(parent, 'child');
  await mkdir(child, { recursive: true });
  const preview = await cleanup('scan', { root, mode: 'empty' });
  assert.deepEqual(
    preview.rows.map(row => row.path),
    [child, parent]
  );
  assert.deepEqual(await cleanup('apply', { id: preview.id, rows: [1, 0] }), {
    removed: 2,
    skipped: 0,
  });
});

test('a trash failure leaves both files intact', async t => {
  const { root } = await fixture(t);
  const cleanup = createDriveCleanup(
    async () => {
      throw Error('Trash unavailable');
    },
    path => path === root
  );
  for (const name of ['a', 'b']) await writeFile(join(root, name), 'same');
  const preview = await cleanup('scan', { root, mode: 'duplicates' });
  assert.deepEqual(await cleanup('apply', { id: preview.id, rows: [0] }), {
    removed: 0,
    skipped: 1,
  });
  for (const name of ['a', 'b']) assert.equal(await readFile(join(root, name), 'utf8'), 'same');
});

test('cancelling a scan or closing a preview invalidates its results', async t => {
  const { root, cleanup } = await fixture(t);
  await mkdir(join(root, 'empty'));
  const pending = cleanup('scan', { root, mode: 'empty' });
  await cleanup('cancel');
  assert.equal(await pending, null);
  const preview = await cleanup('scan', { root, mode: 'empty' });
  await cleanup('cancel');
  assert.equal(await cleanup('apply', { id: preview.id, rows: [0] }), null);
});
