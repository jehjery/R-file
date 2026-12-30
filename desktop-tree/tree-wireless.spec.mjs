import { pastePhone } from './tree-phone-paste.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { connect } from 'node:tls';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { lanAddresses, listenWireless } from './tree-wireless.mjs';
import { upload, download, reconcile } from './tree-wireless-transfer.mjs';

const linuxHelper = process.env.RFILE_TEST_PHONE_IDENTITY;
const skipTransport =
  process.platform !== 'win32' && !(process.platform === 'linux' && linuxHelper);
const listen = (host, ttl) => listenWireless(host, ttl, linuxHelper);

test('prefers Wi-Fi, ignores public, loopback and IPv6 addresses', () => {
  const addr = address => ({ address, family: 'IPv4' });
  assert.deepEqual(
    lanAddresses({
      Ethernet: [addr('172.16.4.2'), addr('8.8.8.8')],
      'Wi-Fi': [
        addr('192.168.10.2'),
        addr('127.0.0.1'),
        { ...addr('10.0.0.1'), internal: true },
        { family: 'IPv6', address: '::1' },
      ],
    }),
    ['192.168.10.2', '172.16.4.2']
  );
});
async function joinDevice(t, peer, control, valid = true, liveFiles = false) {
  const [, host, port, pin, secret] = peer.qr.split('|');

  const client = connect({ host, port: Number(port), rejectUnauthorized: false });
  t.after(() => client.destroy());
  await once(client, 'secureConnect');
  assert.equal(client.getPeerCertificate().fingerprint256.replaceAll(':', '').toLowerCase(), pin);
  client.write(
    JSON.stringify({
      type: 'hello',
      secret: valid ? secret : 'bad',
      name: 'Redmi',
      control,
      manual: control,
      liveFiles,
      folder: liveFiles ? '/' : '',
    }) + '\n'
  );
  return client;
}

test(
  'USB forwards taps and swipes only within the display and ends pending waits',
  { skip: skipTransport, timeout: 25000 },
  async t => {
    const peer = await listen('127.0.0.1');
    t.after(() => peer.close());
    const offer = peer.wait();
    const client = await joinDevice(t, peer, true);
    const lines = createInterface({ input: client })[Symbol.asyncIterator]();
    assert.equal((await lines.next()).value, 'OK');
    assert.equal((await offer).control, true);
    assert.equal(peer.frame(), null);
    peer.gesture([0, 0, 1, 1, 80]);
    peer.screen(true);
    assert.deepEqual(JSON.parse((await lines.next()).value), { type: 'screen', id: 1 });
    const frame = peer.frame();
    for (const id of [0, 1])
      client.write(JSON.stringify({ type: 'frame', id, key: true, time: id, data: 'YWJj' }) + '\n');
    assert.equal((await frame).time, 1);
    for (const invalid of [
      null,
      [],
      [0, 0, 1, 1],
      [-0.1, 0, 0, 0, 250],
      [1, 1, 1.2, 0, 100],
      [0, 0, 1, 1, NaN],
    ])
      peer.gesture(invalid);
    for (const data of [
      [0.4, 0.5, 0.4, 0.5, 50],
      [0, 1, 1, 0, 387],
    ]) {
      peer.gesture(data);
      const [x, y, u, v, ms] = data;
      assert.deepEqual(JSON.parse((await lines.next()).value), {
        type: 'tap',
        id: 1,
        x,
        y,
        u,
        v,
        ms,
      });
    }
    client.write(JSON.stringify({ type: 'pong', control: false }) + '\n');
    const ack = peer.frame();
    client.write(JSON.stringify({ type: 'frame', id: 1, key: true, time: 2, data: 'YWJj' }) + '\n');
    await ack;
    assert.equal((await peer.wait()).control, false);
    peer.gesture([0, 0, 1, 1, 100]);
    const pending = peer.frame();
    peer.screen(false);
    assert.equal(await pending, null);
    assert.deepEqual(JSON.parse((await lines.next()).value), { type: 'screen', id: 0 });
    assert.equal(peer.closed, false);
    peer.gesture([0, 0, 1, 1, 80]);
    peer.screen(true);
    assert.deepEqual(JSON.parse((await lines.next()).value), { type: 'screen', id: 2 });
    const denied = peer.frame();
    client.write(JSON.stringify({ type: 'screen', id: 2 }) + '\n');
    assert.equal(await denied, null);
    assert.equal(peer.closed, false);
    peer.screen(true);
    const last = peer.frame();
    peer.close();
    assert.equal(await last, null);
    assert.equal(await peer.wait(), null);
  }
);

test(
  'single use QR, invalid secret, viewing without control, channel cleanup and expiry',
  { skip: skipTransport || !lanAddresses().length, timeout: 25000 },
  async t => {
    const peer = await listen(lanAddresses()[0]);
    t.after(() => peer.close());
    const host = lanAddresses()[0];
    const fail = await joinDevice(t, peer, false, false);
    await once(fail, 'close');
    const client = await joinDevice(t, peer, false);
    const lines = createInterface({ input: client })[Symbol.asyncIterator]();
    assert.equal((await lines.next()).value, 'OK');
    assert.deepEqual(await peer.wait(), {
      name: 'Redmi',
      control: false,
      folder: '',
      manual: false,
    });
    peer.screen(true);
    await assert.rejects(peer.file('list', ''));
    peer.gesture([0, 0, 1, 1, 100]);
    const next = peer.frame();
    for (const key of [false, true])
      client.write(JSON.stringify({ type: 'frame', time: 100, data: 'YWJj', key }) + '\n');
    assert.deepEqual(await next, { key: true, time: 100, data: Buffer.from('abc') });
    const last = peer.frame();
    client.end();
    await once(client, 'close');
    assert.equal(await last, null);
    peer.close();
    assert.equal(await peer.wait(), null);
    const exp = await listen(host, 150);
    assert.equal(await exp.wait(), null);
    assert.equal(exp.closed, true);
  }
);

const digest = value => createHash('sha256').update(value).digest('hex');
function phone() {
  const rows = new Map();
  let pending = null,
    version = 0;
  const set = (key, data) => rows.set(key, { data: Buffer.from(data), time: ++version });
  return {
    set,
    rows,
    async file(action, path, value) {
      const current = rows.get(path)?.data;
      switch (action) {
        case 'list':
          return {
            rows: [...rows].map(([name, row]) => ({
              name,
              size: row.data.length,
              time: row.time,
              dir: false,
            })),
          };
        case 'hash':
          return { hash: digest(current) };
        case 'read':
          return { data: current.subarray(value.offset, value.offset + 196608).toString('base64') };
        case 'begin':
          assert.equal(value.expected, current ? digest(current) : '');
          pending = [];
          break;
        case 'write':
          pending.push(Buffer.from(value.data, 'base64'));
          break;
        case 'finish':
          assert.equal(value.hash, digest(Buffer.concat(pending)));
          set(path, Buffer.concat(pending));
          pending = null;
          break;
        case 'delete':
          rows.delete(path);
          break;
        case 'abort':
          pending = null;
          break;
        default:
          assert.fail(action);
      }
    },
  };
}
test('two-way missing files, byte boundaries, changed files, conflicting edits and traversal', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rf-transfer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const remote = phone(),
    state = new Map();
  const local = join(dir, 'Tân.txt');
  const other = join(dir, 'b.bin');
  await writeFile(local, 'Windows');
  remote.set('b.bin', Buffer.alloc(196608, 42));
  remote.set('zero', '');
  remote.set('../bad.txt', 'ignored');
  remote.set('nul.txt', 'ignored');
  assert.equal(await reconcile(remote, dir, '', state), false);
  assert.deepEqual((await readdir(dir)).sort(), ['Tân.txt', 'b.bin', 'zero']);
  assert.equal(remote.rows.get('Tân.txt').data.toString(), 'Windows');
  assert.equal((await readFile(other)).length, 196608);
  await writeFile(other, Buffer.alloc(450000, 1));
  remote.set('Tân.txt', 'Android');
  assert.equal(await reconcile(remote, dir, '', state), false);
  assert.equal(await readFile(local, 'utf8'), 'Android');
  assert.equal(remote.rows.get('b.bin').data.length, 450000);
  await writeFile(local, 'edit 1');
  remote.set('Tân.txt', 'edit 2');
  assert.equal(await reconcile(remote, dir, '', state), true);
  assert.equal(await readFile(local, 'utf8'), 'edit 1');
  assert.equal(remote.rows.get('Tân.txt').data.toString(), 'edit 2');
  await assert.rejects(download(remote, 'Tân.txt', local));
  await assert.rejects(download(remote, 'Tân.txt', other, '', 'wrong hash'));
  await assert.rejects(upload(remote, local, 'Tân.txt'));
  assert.deepEqual((await readdir(dir)).sort(), ['Tân.txt', 'b.bin', 'zero']);
});

test('warm sync skips stable files across batches, keeps conflicts and rechecks changed pairs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rf-warm-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const remote = phone();
  const state = new Map();
  const operations = [];
  const peer = {
    file(action, path, value) {
      operations.push([action, path]);
      return remote.file(action, path, value);
    },
  };
  for (let i = 0; i < 37; i++) {
    const name = 'mục ' + i;
    await writeFile(join(dir, name), 'base');
    remote.set(name, 'base');
  }
  const sync = () => reconcile(peer, dir, '', state);
  assert.equal(await sync(), false);
  operations.length = 0;
  assert.equal(await sync(), false);
  assert.deepEqual(operations, [['list', '']]);

  const local = join(dir, 'mục 30');
  await writeFile(local, 'edit on PC');
  remote.set('mục 30', 'edit on phone');
  remote.set('mục 1', 'phone');
  await writeFile(join(dir, 'mục 17'), 'desktop');
  assert.equal(await sync(), true);
  assert.equal(await readFile(join(dir, 'mục 1'), 'utf8'), 'phone');
  assert.equal(remote.rows.get('mục 17').data.toString(), 'desktop');
  assert.equal(await readFile(local, 'utf8'), 'edit on PC');
  assert.equal(remote.rows.get('mục 30').data.toString(), 'edit on phone');
  assert.equal(await sync(), true);
  operations.length = 0;
  assert.equal(await sync(), true);
  assert.deepEqual(operations, [['list', '']]);

  remote.set('mục 30', 'base');
  assert.equal(await sync(), false);
  assert.equal(remote.rows.get('mục 30').data.toString(), 'edit on PC');
  peer.closed = true;
  operations.length = 0;
  await assert.rejects(sync(), /Disconnected/);
  assert.deepEqual(operations, []);
});

test('warm sync never treats a case collision as an unchanged pair', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rf-case-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const remote = phone();
  const state = new Map();
  await writeFile(join(dir, 'one.txt'), 'base');
  remote.set('one.txt', 'base');
  assert.equal(await reconcile(remote, dir, '', state), false);
  remote.set('ONE.txt', 'other');
  assert.equal(await reconcile(remote, dir, '', state), true);
  assert.equal(await readFile(join(dir, 'one.txt'), 'utf8'), 'base');
  assert.equal(remote.rows.get('ONE.txt').data.toString(), 'other');
});

test('phone clipboard moves verified files only, rejects conflicts and unsafe paths', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rf-paste-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const remote = phone();
  const wire = async () => remote;
  const target = { dir },
    source = { phone: { session: 'a', parts: [] }, items: [{ name: 'a.txt' }, { name: 'b.txt' }] };
  remote.set('a.txt', 'aa');
  remote.set('b.txt', 'bb');
  await pastePhone({ source, target }, wire);
  assert.equal(await readFile(join(dir, 'b.txt'), 'utf8'), 'bb');
  await assert.rejects(pastePhone({ source, target, move: true }, wire));
  assert.equal(remote.rows.size, 2);
  await assert.rejects(
    pastePhone({ source: { ...source, items: [{ name: '../c' }] }, target }, wire)
  );
  const target2 = { dir: await mkdtemp(join(dir, 'out-')) };
  await pastePhone({ source, target: target2, move: true }, wire);
  assert.equal(remote.rows.size, 0);
  const pc = { items: [{ name: 'a.txt', file: join(dir, 'a.txt') }] };
  await pastePhone({ source: pc, target: source }, wire);
  assert.equal(remote.rows.get('a.txt').data.toString(), 'aa');
  await assert.rejects(pastePhone({ source: pc, target: source, move: true }, wire));
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'aa');
});

test(
  'accepts snapshots only for the active phone directory, ignores stale or invalid pushes',
  { skip: skipTransport, timeout: 25000 },
  async t => {
    const peer = await listen('127.0.0.1');
    t.after(() => peer.close());
    const client = await joinDevice(t, peer, false, true, true);
    const lines = createInterface({ input: client })[Symbol.asyncIterator]();
    assert.equal((await lines.next()).value, 'OK');
    assert.equal((await peer.wait()).liveFiles, true);
    const send = m => client.write(JSON.stringify(m) + '\n');
    async function list(path, watch) {
      const result = peer.file('list', path, { watch });
      const req = JSON.parse((await lines.next()).value);
      assert.equal(req.path, path);
      send({ type: 'file', id: req.id, rows: [] });
      await result;
      return req.id;
    }
    const first = await list('', true);
    const id = await list('Download', true);
    const row = { name: 'Tân.txt', time: 10, size: 8, dir: false };
    send({ type: 'listing', id, rows: [] });
    send({ type: 'listing', id, rows: [row] });
    send({ type: 'listing', id: first, rows: [] });
    send({ type: 'listing', id, rows: [{ ...row, name: '../bad' }] });
    await list('DCIM', false);
    assert.deepEqual(peer.takeListing(), { path: 'Download', rows: [row] });
    assert.equal(peer.takeListing(), undefined);
    send({ type: 'listing', id, error: true });
    await list('', false);
    assert.deepEqual(peer.takeListing(), { path: 'Download', error: true });
    peer.unwatch();
    assert.equal(JSON.parse((await lines.next()).value).type, 'unwatch');
    send({ type: 'listing', id, rows: [row] });
    await list('DCIM', false);
    assert.equal(peer.takeListing(), undefined);
  }
);

test('on-device pastes only send commands, preserving folder boundaries', async () => {
  const calls = [];
  const peer = {
    wait: async () => ({ localPaste: true }),
    file: async (...args) => {
      calls.push(args);
      if (args[0] === 'list') return { rows: [] };
      if (!['copy', 'move'].includes(args[0])) throw Error('unexpected transfer');
    },
  };
  const wire = async () => peer;
  const source = {
    phone: { session: 'a', parts: ['Download'] },
    items: [
      { name: 'A.txt', dir: false },
      { name: 'B', dir: true },
    ],
  };
  const target = { phone: { session: 'a', parts: ['Test'] } };
  for (const move of [false, true]) {
    calls.length = 0;
    await pastePhone({ source, target, move }, wire);
    assert.deepEqual(calls, [
      ['list', 'Test'],
      [move ? 'move' : 'copy', 'Download/A.txt', { destination: 'Test' }],
      [move ? 'move' : 'copy', 'Download/B', { destination: 'Test' }],
    ]);
  }
  await assert.rejects(
    pastePhone(
      { source, target: { phone: { session: 'a', parts: ['Download', 'B', 'child'] } } },
      wire
    )
  );
});
