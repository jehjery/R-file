import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, symlink, truncate, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { localFolderSize } from './tree-folder-size.mjs';

test('totals streamed file sizes and rejects incomplete or cancelled scans', async () => {
  const run = (program, args, options) => {
    assert.equal(program, '/usr/bin/find');
    assert.deepEqual(args, ['-H', '/test', '-type', 'f', '-printf', '%s\\n']);
    return spawn(process.execPath, ['-e', 'console.log("12\\n20\\n0")'], options);
  };
  assert.deepEqual(await localFolderSize('/test', undefined, run), { count: 3, bytes: 32 });
  const failure = (_program, _args, options) =>
    spawn(process.execPath, ['-e', 'console.log("12");process.exitCode=1'], options);
  await assert.rejects(localFolderSize('/test', undefined, failure), /Cannot read folder size/);
  await assert.rejects(localFolderSize('-delete', undefined, run), /Invalid path/);
  const controller = new AbortController();
  const pending = localFolderSize('/test', controller.signal, (_program, _args, options) =>
    spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 10000)'], options)
  );
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test(
  'counts actual Linux files, including hidden and sparse files, without following child links',
  { skip: process.platform !== 'linux' },
  async t => {
    const base = await mkdtemp(join(tmpdir(), 'rfile-folder-size-'));
    t.after(() => rm(base, { recursive: true, force: true }));
    const dir = join(base, 'Tệp & ảnh');
    await mkdir(dir);
    await writeFile(join(dir, '.hidden'), 'abc');
    await writeFile(join(dir, 'file\nname'), 'hello');
    const sparse = join(dir, 'sparse');
    await writeFile(sparse, '');
    await truncate(sparse, 1048576);
    await symlink('.', join(dir, 'cycle'));
    await symlink(dir, join(base, 'root-link'));
    assert.deepEqual(await localFolderSize(dir), { count: 3, bytes: 1048584 });
    assert.deepEqual(await localFolderSize(join(base, 'root-link')), { count: 3, bytes: 1048584 });
    await assert.rejects(localFolderSize(join(base, 'missing')), /Cannot read folder size/);
  }
);
