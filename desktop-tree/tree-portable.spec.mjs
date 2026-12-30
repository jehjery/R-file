import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createServer } from 'node:http';
import { servePhonePreview } from './tree-phone-preview.mjs';
import { createMtpReader, portableDocuments, portable } from './tree-portable.mjs';

function mockReader() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  child.exitCode = null;
  child.kill = mock.fn(() => child.stdout.end());
  return child;
}

test('MTP preview requests only the selected bytes and fails closed on a size change', async t => {
  const parts = ['Internal', 'Ảnh #1.jpg'];
  const reader = mock.fn(async ({ offset, count }) => {
    if (!count) return [500000];
    return [offset === 0 ? 12 : 500000, Buffer.alloc(count, 42).toString('base64')];
  });
  for (const path of [null, ['Internal'], ['Internal', '..'], ['Internal', 'a/b']]) {
    await assert.rejects(portable('preview', 'device', path, undefined, undefined, reader));
  }
  assert.equal(reader.mock.callCount(), 0);
  const server = createServer(servePhonePreview);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const route = await portable('preview', 'device', parts, undefined, undefined, reader);
  const url = 'http://127.0.0.1:' + server.address().port + route;
  const head = await fetch(url, { method: 'HEAD' });
  assert.equal(head.headers.get('content-type'), 'image/jpeg');
  assert.equal(reader.mock.callCount(), 1);
  const tail = await fetch(url, { headers: { range: 'bytes=-9' } });
  assert.equal(tail.status, 206);
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), Buffer.alloc(9, 42));
  assert.deepEqual(reader.mock.calls[1].arguments[0], {
    path: ['device', ...parts],
    offset: 499991,
    count: 9,
  });
  assert.equal((await fetch(url)).status, 502);
  assert.equal(reader.mock.calls[2].arguments[0].count, 196608);
});

test('reuses one hidden reader, keeps paths as data and reloads the same directory', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const child = mockReader();
  const launch = mock.fn(() => child);
  const read = createMtpReader(launch);
  const path = ['phone', 'Internal', 'Ảnh "A" & % !'];
  const writes = [];
  child.stdin.on('data', data => writes.push(JSON.parse(data.toString())));
  const first = read(path);
  await Promise.resolve();
  assert.deepEqual(writes, [path]);
  child.stdout.write('[{"name":"Ảnh"}]\r\n');
  assert.deepEqual(await first, [{ name: 'Ảnh' }]);
  const second = read(path);
  await Promise.resolve();
  assert.deepEqual(writes, [path, path]);
  child.stdout.write('[]\r\n');
  assert.deepEqual(await second, []);
  assert.equal(launch.mock.callCount(), 1);
  assert.equal(launch.mock.calls[0].arguments[2].windowsHide, true);
  t.mock.timers.tick(10000);
  assert.equal(child.stdin.writableEnded, true);
});

test('recycles a busy MTP worker between listings without counting preview chunks', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const children = [];
  const read = createMtpReader(() => {
    const child = mockReader();
    children.push(child);
    child.stdin.on('data', () => child.stdout.write('[]\n'));
    return child;
  });
  for (let i = 0; i < 15; i++) await read(['phone', 'volume']);
  for (let i = 0; i < 20; i++) await read({ path: ['phone', 'volume', 'a.mp4'], offset: i });
  assert.equal(children.length, 1);
  assert.equal(children[0].stdin.writableEnded, false);
  await read(['phone', 'volume']);
  assert.equal(children[0].stdin.writableEnded, true);
  await read(['phone', 'volume']);
  assert.equal(children.length, 2);
  t.mock.timers.tick(10000);
  assert.equal(children[1].stdin.writableEnded, true);
});

test('a large folder does not block navigation and only two readers can run', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = mockReader(),
    b = mockReader();
  const children = [a, b];
  const launch = mock.fn(() => children.shift());
  const read = createMtpReader(launch);
  const slow = read(['phone', 'Camera']);
  const other = read(['phone', 'Download']);
  const third = read(['phone', 'Pictures']);
  await Promise.resolve();
  assert.equal(launch.mock.callCount(), 2);
  b.stdout.write('[]\n');
  assert.deepEqual(await other, []);
  t.mock.timers.tick(26000);
  assert.equal(b.stdin.writableEnded, true);
  assert.equal(a.stdin.writableEnded, false);
  a.stdout.write('[{"name":"photo"}]\n');
  assert.deepEqual(await slow, [{ name: 'photo' }]);
  await Promise.resolve();
  a.stdout.write('[]\n');
  assert.deepEqual(await third, []);
  t.mock.timers.tick(10000);
  assert.equal(a.stdin.writableEnded, true);
});

test('recovers from a disconnected phone or invalid reply without misrouting the next list', async () => {
  const children = [];
  const read = createMtpReader(() => {
    const child = mockReader();
    children.push(child);
    child.stdin.once('data', () => {
      if (children.length === 1) child.stdout.end();
      else child.stdout.write(children.length === 2 ? 'null\n' : '[]\n');
    });
    return child;
  });
  await assert.rejects(read(['lost']));
  await assert.rejects(read(['missing']));
  assert.deepEqual(await read(['connected']), []);
  assert.equal(children.length, 3);
  children[2].stdin.once('data', () => children[2].stdout.write('bad\n'));
  await assert.rejects(read(['bad']));
  assert.equal(children[2].kill.mock.callCount(), 1);
});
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
