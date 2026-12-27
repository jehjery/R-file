import { connect } from 'node:tls';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';

import { createHmac, randomBytes } from 'node:crypto';
import { sendFiles, localSend, localSendPaths, lanBroadcast } from './tree-localsend.mjs';

test('discovers phones on private Wi-Fi subnets without probing public or host-only addresses', () => {
  assert.equal(lanBroadcast('192.168.10.101', '255.255.255.0'), '192.168.10.255');
  assert.equal(lanBroadcast('10.1.2.5', '255.255.254.0'), '10.1.3.255');
  assert.equal(lanBroadcast('10.1.2.5', '255.255.255.255'), undefined);
  assert.equal(lanBroadcast('8.8.8.8', '255.255.255.0'), undefined);
  assert.equal(lanBroadcast('192.168.10.101', null), undefined);
});

test('passes a folder and a Unicode file as separate arguments', async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'rfile-localsend-'));
  t.after(() => rm(fixture, { recursive: true }));
  const folder = join(fixture, 'Folder & name');
  const file = join(fixture, 'Việt #1.txt');
  await mkdir(folder);
  await writeFile(file, 'test');
  assert.deepEqual(await localSendPaths([folder, file, file]), [folder, file]);
  assert.deepEqual(await localSendPaths([file, join(fixture, 'missing')]), []);
});

test('rejects switches, relative paths, multiple lines and unsupported inputs', async () => {
  for (const paths of [null, [], ['--share'], ['relative.txt'], ['C:/send\nother'], [42]]) {
    assert.deepEqual(await localSendPaths(paths, 'win32'), []);
  }
  assert.deepEqual(await localSendPaths(['--text'], 'linux'), []);
  assert.deepEqual(await localSendPaths(['/home/test'], 'darwin'), []);
});

test('LocalSend v2 transfers only approved files over pinned TLS and refuses stale devices', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'rf-local-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const folder = join(dir, 'Tài liệu');
  await mkdir(folder);
  const file = join(dir, 'one.txt');
  await writeFile(file, 'first');
  await writeFile(join(folder, 'two.txt'), 'second');
  await writeFile(join(folder, 'empty.txt'), '');
  const pfx = join(dir, 'test.p12');
  const passphrase = randomBytes(24).toString('hex');
  execFileSync(
    'keytool',
    [
      '-genkeypair',
      '-storetype',
      'PKCS12',
      '-keystore',
      pfx,
      '-storepass:env',
      'TEST_STORE',
      '-alias',
      'test',
      '-dname',
      'CN=localhost',
      '-keyalg',
      'EC',
      '-validity',
      '1',
    ],
    { env: { ...process.env, TEST_STORE: passphrase }, stdio: 'pipe' }
  );
  const received = [],
    requests = [];
  let mode = 'all',
    senderAlias;
  const server = createServer({ pfx: await readFile(pfx), passphrase }, async (req, res) => {
    const url = new URL(req.url, 'https://localhost');
    const body = [];
    for await (const part of req) body.push(part);
    const data = Buffer.concat(body).toString();
    requests.push(url.pathname);
    if (url.pathname.endsWith('/pin-rejected')) return res.writeHead(204).end();
    if (url.pathname.endsWith('/prepare-upload')) return res.writeHead(401).end();
    if (url.pathname === '/api/localsend/v2/prepare-upload-pin') {
      assert.equal(url.search, '');
      const proof = createHmac('sha256', '1234')
        .update(req.headers['x-rfile-challenge'])
        .digest('hex');
      const { files, info } = JSON.parse(data);
      senderAlias = info.alias;
      const tokens = {};
      for (const [id, item] of Object.entries(files))
        if (mode === 'all' || id === '0') tokens[id] = item.fileName;
      if (mode === 'changed') await writeFile(file, 'unexpected change');
      return res.end(JSON.stringify({ sessionId: 'test & id', files: tokens, proof }));
    }
    received.push([url.searchParams.get('token'), data, url.searchParams.get('sessionId')]);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const peer = {
    ip: '127.0.0.1',
    port: server.address().port,
    protocol: 'https',
    fingerprint: 'invalid',
  };
  await assert.rejects(sendFiles(peer, [file]), /Device changed/);
  assert.deepEqual(requests, []);
  await new Promise((resolve, reject) => {
    const socket = connect(peer.port, '127.0.0.1', { rejectUnauthorized: false }, () => {
      peer.fingerprint = socket
        .getPeerCertificate()
        .fingerprint256.replaceAll(':', '')
        .toLowerCase();
      socket.end();
      resolve();
    });
    socket.on('error', reject);
  });
  await assert.rejects(sendFiles(peer, [file]), /refused/);
  await assert.rejects(sendFiles(peer, [file], '1235'), /PIN rejected/);
  assert.deepEqual(received, []);
  const updates = [];
  assert.equal(
    await sendFiles(
      peer,
      [file, folder],
      '1234',
      value => updates.push(value),
      undefined,
      'abc123456789'
    ),
    true
  );
  assert.match(senderAlias, /^R-file \w+ abc123$/);
  assert.equal(updates[0].bytes, 0);
  assert.equal(updates.at(-1).bytes, 11);
  assert.equal(updates.at(-1).total, 11);
  assert.equal(updates.at(-1).index, 3);
  assert.ok(updates.every((v, i) => !i || v.bytes >= updates[i - 1].bytes));
  const cancel = new AbortController();
  await assert.rejects(
    sendFiles(peer, [file], '1234', () => cancel.abort(), cancel.signal),
    { name: 'AbortError' }
  );
  assert.deepEqual(received.sort(), [
    ['Tài liệu/empty.txt', '', 'test & id'],
    ['Tài liệu/two.txt', 'second', 'test & id'],
    ['one.txt', 'first', 'test & id'],
  ]);
  assert.equal(requests.filter(p => p === '/api/localsend/v2/upload').length, 3);
  mode = 'partial';
  assert.equal(
    await sendFiles(peer, [file, folder], '1234', undefined, undefined, 'abc123', 'Tân - PC'),
    false
  );
  assert.equal(senderAlias, 'Tân - PC');
  assert.equal(received.length, 4);
  mode = 'changed';
  await assert.rejects(sendFiles(peer, [file], '1234'), /File changed/);
  assert.equal(received.length, 4);
  assert.equal(await localSend('unknown', [file]), false);
});

test('direct discovery accepts only LAN IPv4 targets', async () => {
  for (const value of ['127.0.0.1', '10.0.0.300', 'example.com', '1.1.1.1', '192.168.0.1:80'])
    await assert.rejects(
      localSend(undefined, undefined, undefined, undefined, undefined, value),
      /Invalid LAN/
    );
});
