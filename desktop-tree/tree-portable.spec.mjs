import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { portableDocuments, portable } from './tree-portable.mjs';
test('validates MTP actions and passes folder names only as data', async t => {
  if (!process.env.SystemRoot) {
    process.env.SystemRoot = 'C:/Windows';
    t.after(() => {
      delete process.env.SystemRoot;
    });
  }
  const run = mock.fn(async () => ({ stdout: '[]' }));
  for (const name of ['..', '.', null, 'a/b', '']) {
    await assert.rejects(portable('list', 'd', [name], run));
  }
  await assert.rejects(portable('delete', 'd', [], run));
  await assert.rejects(portable('rename', 'd', ['volume', 'new'], run));
  await assert.rejects(portable('delete', 'd', ['volume'], run));
  await assert.rejects(portable('download', 'd', ['volume', 'file'], run));
  assert.equal(run.mock.callCount(), 0);
  const parts = ["Ảnh & Tân's"];
  assert.deepEqual(await portable('list', 'd', parts, run), []);
  const [, args, options] = run.mock.calls[0].arguments;
  assert.deepEqual(JSON.parse(options.env.RF_MTP).parts, parts);
  assert.equal(args.join(' ').includes(parts[0]), false);
  await Promise.all([
    portable('devices', undefined, undefined, run),
    portable('devices', undefined, undefined, run),
  ]);
  assert.equal(run.mock.callCount(), 2);
});

test('MTP edits stay on the original device and reject conflicts; failed uploads restore the original', async t => {
  const work = await mkdtemp(join(tmpdir(), 'rf-doc-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const parts = ['Internal', 'Download', 'sample.txt'];
  let remote = 'start',
    fail = false;
  const edit = portableDocuments(
    null,
    { showOpenDialog: async () => ({ filePaths: [work] }) },
    { openPath: async () => '' },
    async (action, id, segments, run, local) => {
      assert.equal(id, 'test');
      if (action === 'upload') {
        if (fail) {
          fail = false;
          throw Error('interrupted');
        }
        remote = await readFile(local, 'utf8');
      } else {
        await writeFile(join(local, parts.at(-1)), remote);
        if (action === 'delete') remote = null;
      }
    }
  );
  await assert.rejects(edit('edit', 'test', ['Internal', 'a.exe']));
  await edit('edit', 'test', parts);
  await writeFile(join(work, parts.at(-1)), 'changed');
  await assert.rejects(edit('save', 'another', parts));
  remote = 'other';
  await assert.rejects(edit('save', 'test', parts));
  assert.equal(remote, 'other');
  remote = 'start';
  fail = true;
  await assert.rejects(edit('save', 'test', parts));
  assert.equal(remote, 'start');
  await edit('save', 'test', parts);
  assert.equal(remote, 'changed');
});
