import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createDeviceSync, decodeInvitation, prepareDirect, queueNames } from './tree-sync.mjs';
import {
  decodeRemoteInvitation,
  encodeRemoteInvitation,
  openPairing,
  sealPairing,
} from './tree-sync-remote.mjs';

test('authenticates pairing messages and binds replies to their request', () => {
  const key = Buffer.alloc(32, 42);
  const body = { folderID: 'rfile-aaaabbbbccccdddd' };
  const code = encodeRemoteInvitation('https://test.trycloudflare.com', key);
  assert.deepEqual(decodeRemoteInvitation(code).secret, key);
  const packet = sealPairing(key, 'rfile-reply:request-A', body);
  assert.deepEqual(openPairing(key, 'rfile-reply:request-A', packet), body);
  assert.throws(() => openPairing(key, 'rfile-reply:request-B', packet));
  assert.throws(() => openPairing(Buffer.alloc(32), 'rfile-reply:request-A', packet));
  assert.throws(() =>
    decodeRemoteInvitation(encodeRemoteInvitation('https://test.trycloudflare.com.evil.test', key))
  );
});

const invitation = {
  hosts: ['192.168.10.123', '10.0.0.5', '172.16.1.2'],
  port: 24000,
  pin: Array(32).fill('AB').join(':'),
  token: 'ab'.repeat(32),
};
const encode = input => 'RFILE1.' + Buffer.from(JSON.stringify(input)).toString('base64url');

test('decodes an R-File LAN invitation without leaking its secret', () => {
  assert.deepEqual(decodeInvitation(' ' + encode(invitation) + ' '), invitation);
});

test('rejects invalid codes, non-LAN hosts, and unsafe ports', () => {
  for (const code of [
    '',
    null,
    'RFILE1.----',
    encode({ ...invitation, hosts: [] }),
    encode({ ...invitation, hosts: ['127.0.0.1'] }),
    encode({ ...invitation, hosts: ['8.8.8.8'] }),
    encode({ ...invitation, hosts: ['192.168.1.999'] }),
    encode({ ...invitation, port: 80 }),
    encode({ ...invitation, pin: 'wrong' }),
    encode({ ...invitation, token: 'wrong' }),
  ])
    assert.throws(() => decodeInvitation(code));
});

test('lists active, queued and pending files once across connected peers', () => {
  const a = { name: 'nested/tên #1.txt' };
  assert.deepEqual(
    queueNames([
      null,
      { progress: [a], queued: [{ name: 'b' }] },
      { rest: [a, {}, null, { name: 'c' }] },
    ]),
    [a.name, 'b', 'c']
  );
  assert.equal(
    queueNames([{ rest: Array.from({ length: 101 }, (_, i) => ({ name: String(i) })) }]).length,
    100
  );
});

test('background refresh leaves an idle engine asleep and does not hydrate history', async t => {
  const base = await mkdtemp(join(tmpdir(), 'rfile-idle-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const sync = createDeviceSync({
    state: base,
    root: join(base, 'files'),
    binary: join(base, 'missing'),
  });
  const history = [{ kind: 'local', item: 'file' }];
  await writeFile(join(base, 'rfile-history.json'), JSON.stringify(history));
  await sync.resume();
  const leftover = join(sync.root, 'rfile-aaaabbbbccccdddd');
  await mkdir(leftover, { recursive: true });
  await writeFile(join(leftover, 'keep.txt'), 'previously synced');
  await writeFile(
    join(base, 'config.xml'),
    '<configuration><folder id="default" label="rfile-aaaabbbbccccdddd"/></configuration>'
  );
  await sync.resume();
  assert.deepEqual(await sync.panel(undefined, true), { folders: [], history: [] });
  assert.deepEqual((await sync.panel()).history, history);
  assert.equal(await readFile(join(leftover, 'keep.txt'), 'utf8'), 'previously synced');
  await sync.stop();
});
test('validates original paths without copying', async t => {
  const d = await mkdtemp(join(tmpdir(), 'rfile-src-'));
  t.after(() => rm(d, { recursive: true, force: true }));
  const a = join(d, 'Tệp 1.txt');
  await writeFile(a, 'original');
  await mkdir(join(d, 'other'));
  const b = join(d, 'other', 'b');
  await writeFile(b, 'other');
  await symlink(
    join(d, 'other'),
    join(d, 'link'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  assert.deepEqual(await prepareDirect([a]), { path: d, names: ['Tệp 1.txt'] });
  for (const invalid of [null, [], [a, b], [join(d, 'link')], [join(d, 'missing')]])
    await assert.rejects(prepareDirect(invalid));
  assert.equal(await readFile(a, 'utf8'), 'original');
});
test(
  'downloads selected files when a second Syncthing device redeems the code',
  {
    skip: !process.env.RFILE_TEST_SYNCTHING,
    timeout: 130000,
  },
  async t => {
    const fixture = await mkdtemp(join(tmpdir(), 'rfile-stage-e2e-'));
    const pair = ['a', 'b'].map(name =>
      createDeviceSync({
        state: join(fixture, name + '-state'),
        root: join(fixture, name + '-files'),
        binary: process.env.RFILE_TEST_SYNCTHING,
      })
    );
    t.after(async () => {
      await Promise.allSettled(pair.map(device => device.stop()));
      await delay(1000);
      await rm(fixture, { recursive: true, maxRetries: 4, retryDelay: 200 });
    });
    const source = join(fixture, 'ảnh QA.txt');
    await writeFile(source, 'R-File automatic transfer test');
    await mkdir(pair[0].root);
    const code = await pair[0].invite([], process.env.RFILE_TEST_WAN === '1');
    assert.equal(
      (await readdir(pair[0].root)).some(name => name.startsWith('rfile-')),
      false
    );
    await pair[1].join(code);
    const [folder] = await readdir(pair[1].root);
    await writeFile(join(pair[0].root, folder, 'ảnh QA.txt'), await readFile(source));
    const target = join(pair[1].root, folder, 'ảnh QA.txt');
    let received;
    for (let attempt = 0; attempt < 45 && !received; attempt++) {
      received = await readFile(target, 'utf8').catch(() => undefined);
      if (!received) await delay(1000);
    }
    assert.equal(received, 'R-File automatic transfer test');
    const reply = join(pair[0].root, folder, 'reply.txt');
    await writeFile(join(pair[1].root, folder, 'reply.txt'), 'synced in reverse');
    const sender = await pair[0].panel(folder);
    assert.equal(sender.folders[0].id, folder);
    assert.equal(sender.folders[0].machines.length, 2);
    assert.ok(sender.folders[0].machines.every(Boolean));
    assert.ok(Array.isArray(sender.folders[0].progress.receiving));
    assert.ok(Array.isArray(sender.folders[0].progress.sending));
    assert.equal(sender.folders[0].path, join(pair[0].root, folder));
    assert.equal(sender.folders[0].progress?.items >= 1, true);
    assert.equal(await pair[1].openFolder(folder), join(pair[1].root, folder));
    assert.equal(await pair[1].openFolder(), join(pair[1].root, folder));
    assert.equal(await pair[1].openFolder('../outside'), null);
    await writeFile(join(pair[1].root, folder, '.stignore'), '// QA trigger');
    for (let attempt = 0; attempt < 55 && !(await readFile(reply).catch(() => null)); attempt++) {
      await delay(1000);
    }
    assert.equal(await readFile(reply, 'utf8'), 'synced in reverse');
    const completed = await pair[0].panel();
    assert.ok(
      completed.history.some(
        entry =>
          entry.kind === 'finished' &&
          entry.operation === 'update' &&
          entry.item === 'reply.txt' &&
          Number.isFinite(Date.parse(entry.time))
      )
    );
    const persisted = JSON.parse(await readFile(join(fixture, 'a-state', 'rfile-history.json')));
    assert.ok(persisted.some(entry => entry.kind === 'finished' && entry.item === 'reply.txt'));
    const local = await pair[1].panel();
    assert.ok(
      local.history.some(
        entry =>
          entry.kind === 'local' &&
          !!entry.actor &&
          ['create', 'update'].includes(entry.operation) &&
          entry.item === 'reply.txt'
      )
    );
    await unlink(reply);
    let deleted = false;
    for (let attempt = 0; attempt < 35 && !deleted; attempt++) {
      const panel = await pair[1].panel();
      deleted = panel.history.some(
        entry =>
          entry.kind === 'finished' &&
          !!entry.actor &&
          !!entry.target &&
          entry.operation === 'delete' &&
          entry.item === 'reply.txt'
      );
      if (!deleted) await delay(1000);
    }
    assert.ok(deleted, 'logs a synchronized delete');
    await pair[1].disconnect(folder);
    const receiver = await pair[1].panel();
    assert.deepEqual(receiver.folders, []);
    assert.ok(
      receiver.history.some(entry => entry.kind === 'disconnected' && entry.folder === folder)
    );
    assert.equal(await readFile(target, 'utf8'), 'R-File automatic transfer test');
    assert.equal(await pair[1].openFolder(folder), null);
    await pair[0].stop();
    await delay(800);
    const config = join(fixture, 'a-state', 'config.xml');
    const fastConfig = await readFile(config, 'utf8');
    assert.match(fastConfig, /fsWatcherDelayS="0\.25"/);
    await writeFile(config, fastConfig.replace('fsWatcherDelayS="0.25"', 'fsWatcherDelayS="10"'));
    const restarted = createDeviceSync({
      state: join(fixture, 'a-state'),
      root: pair[0].root,
      binary: process.env.RFILE_TEST_SYNCTHING,
    });
    try {
      await restarted.resume();
      assert.match(await readFile(config, 'utf8'), /fsWatcherDelayS="0\.25"/);
    } finally {
      await restarted.stop();
    }
  }
);

test(
  'direct selection stays in two separate folders and excludes other files',
  { skip: !process.env.RFILE_TEST_SYNCTHING, timeout: 120000 },
  async t => {
    const fixture = await mkdtemp(join(tmpdir(), 'rfile-direct-'));
    const pair = ['a', 'b'].map(name =>
      createDeviceSync({
        state: join(fixture, name + '-state'),
        root: join(fixture, name + '-files'),
        binary: process.env.RFILE_TEST_SYNCTHING,
      })
    );
    t.after(async () => {
      await Promise.allSettled(pair.map(d => d.stop()));
      await delay(1200);
      await rm(fixture, { recursive: true, maxRetries: 5 });
    });
    const dirs = ['Thử nghiệm 1', 'nested/Another Path'].map(d => join(fixture, d));
    for (const d of dirs) await mkdir(d, { recursive: true });
    const names = ['file (1).exe', 'file.exe'];
    const file = (i, n) => join(dirs[i], names[n]);
    await writeFile(file(0, 0), 'one');
    await writeFile(file(1, 1), 'two');
    await writeFile(join(dirs[0], 'private.txt'), 'excluded');
    await writeFile(join(dirs[1], 'private2.txt'), 'excluded');
    await pair[1].join(await pair[0].invite());
    const old = (await pair[0].panel()).folders[0].id;
    for (const bad of [[], null, ['..'], ['../abc'], ['*'], ['abc', 'ABC'], ['abc\n!/**']])
      await assert.rejects(pair[0].bindFiles(old, dirs[0], bad));
    await assert.rejects(pair[0].bindFiles(old, fixture, names), /Overlapping/);
    const id = await pair[0].bindFiles(old, dirs[0], names);
    assert.equal(await pair[1].bindFiles(old, dirs[1], [...names].reverse()), id);
    const check = async (p, value) => {
      const start = Date.now();
      while (Date.now() - start < 35000) {
        const data = await readFile(p, 'utf8').catch(e => {
          if (e.code !== 'ENOENT') throw e;
        });
        if (data === value) {
          console.log(value ?? 'delete', Date.now() - start);
          return;
        }
        await delay(50);
      }
      assert.fail('Transfer timeout ' + p);
    };
    await check(file(1, 0), 'one');
    await check(file(0, 1), 'two');
    for (const i of [0, 1]) {
      assert.equal(await pair[i].openFolder(), dirs[i]);
      await writeFile(file(i, i), 'edited' + i);
      await check(file(1 - i, i), 'edited' + i);
      await unlink(file(i, i));
      await check(file(1 - i, i), undefined);
      await writeFile(file(i, i), 'new' + i);
      await check(file(1 - i, i), 'new' + i);
      assert.ok(!(await readdir(dirs[i])).includes(i ? 'private.txt' : 'private2.txt'));
    }
  }
);

test(
  'code pairs selected paths directly, without staging or overwriting',
  { skip: !process.env.RFILE_TEST_SYNCTHING, timeout: 120000 },
  async t => {
    const fixture = await mkdtemp(join(tmpdir(), 'rfile-auto-'));
    const pair = ['a', 'b'].map(name =>
      createDeviceSync({
        state: join(fixture, name + '-state'),
        root: join(fixture, name + '-files'),
        binary: process.env.RFILE_TEST_SYNCTHING,
      })
    );
    t.after(async () => {
      await Promise.allSettled(pair.map(d => d.stop()));
      await delay(1200);
      await rm(fixture, { recursive: true, maxRetries: 5 });
    });
    const dirs = ['Thử nghiệm 1', 'nested/Another Path'].map(d => join(fixture, d));
    for (const d of dirs) await mkdir(d, { recursive: true });
    const names = ['file (1).exe', 'ảnh QA.txt'];
    const file = (i, n) => join(dirs[i], names[n]);
    await writeFile(file(0, 0), 'one');
    await writeFile(file(0, 1), 'two');
    await writeFile(join(dirs[0], 'private.txt'), 'excluded');
    await writeFile(join(dirs[1], 'private2.txt'), 'excluded');
    const send = () =>
      pair[0].invite(
        names.map((_, i) => file(0, i)),
        process.env.RFILE_TEST_WAN === '1'
      );
    const code = await send();
    assert.equal(await pair[1].join(code, () => undefined), false);
    await writeFile(file(1, 0), 'mine');
    await assert.rejects(
      pair[1].join(code, () => dirs[1]),
      /Destination exists/
    );
    assert.equal(await readFile(file(1, 0), 'utf8'), 'mine');
    await unlink(file(1, 0));
    assert.equal((await pair[0].panel()).folders.length, 0);
    await pair[1].join(code, selection => {
      assert.deepEqual(selection, names);
      return dirs[1];
    });
    const check = async (p, value) => {
      const start = Date.now();
      while (Date.now() - start < 35000) {
        const data = await readFile(p, 'utf8').catch(e => {
          if (e.code !== 'ENOENT') throw e;
        });
        if (data === value) {
          console.log(value ?? 'delete', Date.now() - start);
          return;
        }
        await delay(50);
      }
      assert.fail('Transfer timeout ' + p);
    };
    await check(file(1, 0), 'one');
    await check(file(1, 1), 'two');
    const nextCode = await send();
    assert.notEqual(nextCode, code);
    if (process.env.RFILE_TEST_WAN === '1') {
      assert.equal(
        decodeRemoteInvitation(code).endpoint,
        decodeRemoteInvitation(nextCode).endpoint
      );
      await assert.rejects(pair[1].join(code, () => dirs[1]));
    }
    await pair[1].join(nextCode, () => assert.fail('already paired, must not prompt'));
    await pair[1].join(nextCode, () => assert.fail('selected, must not prompt'), [dirs[1]]);
    for (const i of [0, 1]) {
      assert.equal(await pair[i].openFolder(), dirs[i]);
      assert.equal((await pair[i].panel()).folders.length, 1);
      await assert.rejects(readdir(pair[i].root), { code: 'ENOENT' });
      await writeFile(file(i, i), 'edited' + i);
      await check(file(1 - i, i), 'edited' + i);
      await unlink(file(i, i));
      await check(file(1 - i, i), undefined);
      await writeFile(file(i, i), 'new' + i);
      await check(file(1 - i, i), 'new' + i);
      assert.ok(!(await readdir(dirs[i])).includes(i ? 'private.txt' : 'private2.txt'));
    }
    for (const i of [0, 1]) {
      const [shared] = (await pair[i].panel()).folders;
      assert.deepEqual((await pair[i].panel(shared.id)).folders[0].selected, [...names].sort());
      const marker = join(dirs[i], '.stignore');
      if (i) await writeFile(marker, '// custom', { flag: 'r+' });
      await pair[i].disconnect(shared.id);
      if (i) assert.ok((await readFile(marker, 'utf8')).startsWith('// custom'));
      else await assert.rejects(readFile(marker), { code: 'ENOENT' });
    }
  }
);

test(
  'three devices share one selected folder, resume offline edits and never include siblings',
  { skip: !process.env.RFILE_TEST_SYNCTHING, timeout: 130000 },
  async t => {
    const fixture = await mkdtemp(join(tmpdir(), 'rfile-three-'));
    const dirs = ['Máy A', 'Máy B', 'Máy C'].map(d => join(fixture, d));
    const start = i =>
      createDeviceSync({
        state: join(fixture, 'state' + i),
        root: join(fixture, 'root' + i),
        binary: process.env.RFILE_TEST_SYNCTHING,
        tunnel:
          process.env.RFILE_TEST_WAN === '1'
            ? undefined
            : async () => {
                throw Error('offline');
              },
      });
    const devices = dirs.map((_, i) => start(i));
    t.after(async () => {
      await Promise.allSettled(devices.map(d => d.stop()));
      await delay(1200);
      await rm(fixture, { recursive: true, maxRetries: 5 });
    });
    for (const dir of dirs) await mkdir(dir);
    const folder = i => join(dirs[i], i === 1 ? 'test' : 'Dự án');
    const file = i => join(folder(i), 'nested', 'tên #1.txt');
    await mkdir(join(folder(0), 'nested'), { recursive: true });
    await writeFile(file(0), 'initial');
    await writeFile(join(dirs[0], 'private.txt'), 'no');
    const check = async (i, value) => {
      const now = Date.now();
      while (Date.now() - now < 30000) {
        const actual = await readFile(file(i), 'utf8').catch(e => {
          if (e.code !== 'ENOENT') throw e;
        });
        if (actual === value) {
          console.log('peer', i, value ?? 'delete', Date.now() - now);
          return;
        }
        await delay(80);
      }
      assert.fail('peer ' + i + ' timed out on ' + value);
    };
    const legacy = '!/rustdesk-1.5.5-x86_64 (1).exe\n!/rustdesk-1.5.5-x86_64.exe\n*\n';
    const sourceMarker = join(folder(0), '.stignore');
    const sourceFilter = '!/collision.txt\n!/nested\n!/same.txt\n*\n';
    await writeFile(join(folder(0), 'same.txt'), 'same');
    await writeFile(join(folder(0), 'collision.txt'), 'machine A');
    await writeFile(sourceMarker, sourceFilter);
    for (const i of [1, 2]) {
      await mkdir(folder(i));
      const code = await devices[0].invite(
        [folder(0)],
        process.env.RFILE_TEST_WAN === '1' ? true : 'auto'
      );
      const connect = () =>
        devices[i].join(code, () => assert.fail('selected, must not prompt'), [folder(i)]);
      const marker = join(folder(i), '.stignore');
      for (const custom of [
        '// my rules\n!/old.exe\n*\n',
        '!/secret*\n*\n',
        '#include ignore.txt\n',
        '*\n',
        '',
      ]) {
        await writeFile(marker, custom);
        await assert.rejects(connect(), /Different selection/);
        assert.equal(await readFile(marker, 'utf8'), custom);
      }
      if (i === 1) assert.equal(await readFile(sourceMarker, 'utf8'), sourceFilter);
      const old = i === 1 ? legacy : legacy.replaceAll('\n', '\r\n');
      await writeFile(marker, old);
      const state = join(fixture, 'state' + i);

      if (i === 1) {
        await mkdir(join(folder(i), 'nested'));
        await writeFile(join(folder(i), 'nested', 'only1.txt'), 'peer1');
        await writeFile(join(folder(i), 'same.txt'), 'same');
        await writeFile(join(folder(i), 'collision.txt'), 'machine B');
        await assert.rejects(connect(), /Different selection/);
        assert.equal(await readFile(marker, 'utf8'), old);
        const receipt = createHash('sha256')
          .update(folder(i) + '\0' + old)
          .digest('hex');
        await writeFile(join(state, 'rfile-0123456789abcdef.rules'), receipt);
      }
      await connect();
      await assert.rejects(readFile(marker), { code: 'ENOENT' });
      const backups = (await readdir(state)).filter(name => name.endsWith('.stignore.bak'));
      assert.equal(backups.length, 1);
      assert.equal(await readFile(join(state, backups[0]), 'utf8'), old);
      assert.equal(await devices[i].openFolder(), folder(i));
      assert.ok(!(await readdir(dirs[i])).includes('.stignore'));
      await check(i, 'initial');
      if (i === 2) await writeFile(join(folder(i), 'nested', 'only2.txt'), 'peer2');
      const both = async () => {
        const copies = (await readdir(folder(i))).filter(n => n.startsWith('collision'));
        const contents = await Promise.all(copies.map(n => readFile(join(folder(i), n), 'utf8')));
        return contents.sort();
      };
      for (let n = 0; n < 120; n++) {
        if (
          (await readdir(join(folder(0), 'nested'))).includes('only' + i + '.txt') &&
          (await both()).length === 2
        )
          break;
        await delay(100);
      }
      assert.deepEqual(await both(), ['machine A', 'machine B']);
      assert.equal(
        await readFile(join(folder(0), 'nested', 'only' + i + '.txt'), 'utf8'),
        'peer' + i
      );
      assert.equal((await readdir(folder(i))).filter(n => n.startsWith('same')).length, 1);
      await assert.rejects(readFile(join(dirs[i], 'private.txt')), { code: 'ENOENT' });
    }
    const [shared] = (await devices[0].panel()).folders;
    assert.equal((await devices[0].panel(shared.id)).folders.length, 1);
    await writeFile(file(2), 'from C');
    await check(1, 'from C');
    await devices[1].stop();
    await delay(1500);
    await writeFile(file(0), 'offline');
    await check(2, 'offline');
    assert.equal((await devices[0].panel(shared.id)).folders[0].progress?.outgoing, undefined);
    devices[1] = start(1);
    await devices[1].resume();
    await check(1, 'offline');
    await unlink(file(1));
    await check(2, undefined);
    await check(0, undefined);
    async function waitForUnshare(device, path, count = 1) {
      const start = Date.now();
      while (Date.now() - start < 20000) {
        const panel = await device.panel();
        if (
          panel.history.filter(e => e.kind === 'disconnected' && e.actor && e.item === path)
            .length >= count
        )
          return panel;
        await delay(1100);
      }
      assert.fail('Timed out waiting for remote unshare');
    }
    await devices[1].disconnect(shared.id);
    const remaining = await waitForUnshare(devices[0], folder(0));
    assert.equal(remaining.folders[0].machines.length, 2);
    assert.ok(
      remaining.history.some(e => e.kind === 'disconnected' && e.actor && e.item === folder(0))
    );
    const again = await devices[0].invite([folder(0)]);
    await devices[1].join(again, () => assert.fail('already selected'), [folder(1)]);
    await writeFile(file(1), 'reconnected');
    await check(0, 'reconnected');
    const independent = dirs.slice(0, 2).map(d => join(d, 'different'));
    for (const path of independent) await mkdir(path);
    await devices[1].join(await devices[0].invite([independent[0]]), () => independent[1]);
    const connected = await devices[1].panel(shared.id);
    assert.equal(connected.folders.find(f => f.id === shared.id).connected, true);
    await devices[0].disconnect(shared.id);
    const other = await waitForUnshare(devices[1], folder(1), 2);
    assert.deepEqual(
      other.folders.map(f => f.path),
      [independent[1]]
    );
    assert.ok(
      other.history.some(e => e.kind === 'disconnected' && e.actor && e.item === folder(1))
    );
    assert.equal(await readFile(file(1), 'utf8'), 'reconnected');
  }
);

test(
  'preselected files join without a picker and conflicting contents stay untouched',
  { skip: !process.env.RFILE_TEST_SYNCTHING, timeout: 75000 },
  async t => {
    const dir = await mkdtemp(join(tmpdir(), 'rfile-preselected-'));
    const pair = [0, 1].map(i =>
      createDeviceSync({
        state: join(dir, 'state' + i),
        root: join(dir, 'root' + i),
        binary: process.env.RFILE_TEST_SYNCTHING,
      })
    );
    t.after(async () => {
      await Promise.allSettled(pair.map(d => d.stop()));
      await delay(1100);
      await rm(dir, { recursive: true, maxRetries: 5 });
    });
    const files = [0, 1].map(i => join(dir, 'dir' + i, 'Tệp thử.txt'));
    for (const i of [0, 1]) {
      await mkdir(join(dir, 'dir' + i));
      await writeFile(files[i], String(i));
    }
    const code = await pair[0].invite([files[0]]);
    const joinSelected = () => pair[1].join(code, () => assert.fail('must not prompt'), [files[1]]);
    await assert.rejects(joinSelected(), /Destination exists/);
    assert.equal(await readFile(files[1], 'utf8'), '1');
    await writeFile(files[1], '0');
    assert.equal(await joinSelected(), true);
    assert.equal(await pair[1].openFolder(), join(dir, 'dir1'));
    await delay(3000);
    await writeFile(files[1], 'updated');
    for (let i = 0; i < 180; i++) {
      // Windows can briefly hide the target during Syncthing's replacement.
      const current = await readFile(files[0], 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (current === 'updated') return;
      await delay(100);
    }
    assert.fail('selected path did not sync');
  }
);
