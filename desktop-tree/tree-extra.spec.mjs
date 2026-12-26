import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileServer } from './tree-extra.mjs';

test('one protected link exposes exactly the selected files', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'rfile-share-'));
  const files = [join(temp, 'Việt & 1.txt'), join(temp, 'file 2.txt')];
  await Promise.all(files.map((file, index) => writeFile(file, 'file ' + index)));
  await writeFile(join(temp, 'private.txt'), 'private');
  const server = await fileServer(files, 'share-key');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const index = await (await fetch(origin + '/share-key')).text();
  assert.match(index, /Việt &amp; 1\.txt/);
  assert.match(index, /file 2\.txt/);
  assert.doesNotMatch(index, /private\.txt/);
  assert.equal((await fetch(origin + '/share-key/2')).status, 404);
  assert.equal((await fetch(origin + '/bad-key/0')).status, 404);
  assert.equal(await (await fetch(origin + '/share-key/0')).text(), 'file 0');
  assert.equal(await (await fetch(origin + '/share-key/1')).text(), 'file 1');
  await writeFile(files[0], 'changed content');
  assert.equal((await fetch(origin + '/share-key/0')).status, 404);
});

test('a mixed selection lists nested files and empty folders without following junctions', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'rfile-mixed-'));
  const folder = join(temp, 'Folder & name');
  const privateDir = join(temp, 'other');
  const standalone = join(temp, 'selected.txt');
  const nested = join(folder, 'inner.txt');
  await mkdir(join(folder, 'empty'), { recursive: true });
  await mkdir(privateDir);
  await writeFile(nested, 'nested');
  await writeFile(standalone, 'selected');
  await writeFile(join(privateDir, 'private.txt'), 'private');
  const link = join(folder, 'linked');
  await symlink(privateDir, link, process.platform === 'win32' ? 'junction' : 'dir');
  const server = await fileServer([folder, standalone], 'share-key');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const index = await (await fetch(origin + '/share-key')).text();
  assert.match(index, /Folder &amp; name\/empty\//);
  assert.doesNotMatch(index, /private\.txt|linked/);
  const links = Array.from(index.matchAll(/href="([^"]+)"/g), match => match[1]);
  assert.equal(links.length, 2);
  assert.deepEqual(
    await Promise.all(links.map(async link => (await fetch(origin + link)).text())),
    ['nested', 'selected']
  );
  await assert.rejects(fileServer([link], 'rejected-key'));
});
