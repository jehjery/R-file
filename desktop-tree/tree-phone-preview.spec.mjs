import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openPhonePreview, servePhonePreview } from './tree-phone-preview.mjs';

test('paired phones stat a single file and bound every preview chunk to its byte range', async t => {
  const path = 'Ảnh/Video #1.mp4';
  const calls = [];
  const size = 500000;
  let modified = false;
  const peer = {
    wait: () => ({ rangeRead: true }),
    async file(action, target, options) {
      assert.equal(target, path);
      calls.push([action, options]);
      if (action === 'stat') return { size, time: 123 };
      assert.equal(action, 'read');
      assert.equal(options.size, size);
      assert.equal(options.time, 123);
      return { data: Buffer.alloc(modified ? 1 : options.count, 65).toString('base64') };
    },
  };
  const server = createServer((req, res) => void servePhonePreview(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url =
    'http://127.0.0.1:' + server.address().port + (await openPhonePreview(peer, path.split('/')));
  assert.deepEqual(calls, [['stat', undefined]]);
  const range = value => fetch(url, { headers: { range: 'bytes=' + value } });
  assert.equal(await (await range('0-1')).text(), 'AA');
  assert.equal(await (await range('-3')).text(), 'AAA');
  assert.equal((await (await range('100-196710')).arrayBuffer()).byteLength, 196611);
  assert.equal((await range('500000-')).status, 416);
  assert.deepEqual(
    calls.slice(1).map(([, v]) => [v.offset, v.count]),
    [
      [0, 2],
      [499997, 3],
      [100, 196608],
      [196708, 3],
    ]
  );
  modified = true;
  assert.equal((await range('0-1')).status, 502);
  peer.file = async () => ({ size: -1, time: 123 });
  await assert.rejects(openPhonePreview(peer, path.split('/')), /unavailable/);
  peer.file = async () => ({ size, time: NaN });
  await assert.rejects(openPhonePreview(peer, path.split('/')), /unavailable/);
});

test('streams ranges from the linked device and rejects unavailable files', async t => {
  const content = Buffer.alloc(400000, 97);
  const offsets = [];
  const peer = {
    closed: false,
    async file(action, path, options) {
      if (action === 'list') {
        assert.equal(path, 'Download');
        return {
          rows: [
            { name: 'Ảnh #1.png', size: content.length, dir: false },
            { name: 'empty.txt', size: 0, dir: false },
            { name: 'folder', dir: true },
          ],
        };
      }
      assert.equal(action, 'read');
      assert.equal(path, 'Download/Ảnh #1.png');
      offsets.push(options.offset);
      return { data: content.subarray(options.offset, options.offset + 196608).toString('base64') };
    },
  };
  const server = createServer((req, res) => void servePhonePreview(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const url = base + (await openPhonePreview(peer, ['Download', 'Ảnh #1.png']));
  assert.deepEqual(offsets, []);
  const head = await fetch(url, { method: 'HEAD' });
  assert.equal(head.headers.get('content-type'), 'image/png');
  assert.equal(head.headers.get('content-length'), '400000');
  assert.deepEqual(offsets, []);
  const range = await fetch(url, { headers: { range: 'bytes=200000-399999' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), 'bytes 200000-399999/400000');
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), content.subarray(200000));
  assert.deepEqual(offsets, [200000, 396608]);
  const suffix = await fetch(url, { headers: { range: 'bytes=-4' } });
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), content.subarray(-4));
  assert.equal((await fetch(url, { headers: { range: 'bytes=400000-' } })).status, 416);
  assert.equal((await fetch(url, { method: 'POST' })).status, 405);
  await assert.rejects(openPhonePreview(peer, ['Download', 'folder']), /unavailable/);
  const empty = await fetch(base + (await openPhonePreview(peer, ['Download', 'empty.txt'])));
  assert.equal(await empty.text(), '');
  peer.closed = true;
  assert.equal((await fetch(url)).status, 404);
});
