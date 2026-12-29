import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { portable } from './tree-portable.mjs';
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
