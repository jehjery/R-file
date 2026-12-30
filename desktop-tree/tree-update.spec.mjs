import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cleanInstalledUpdate,
  installUbuntuUpdate,
  ubuntuVersion,
  selectRelease,
  saveInstaller,
  createUpdater,
} from './tree-update.mjs';

const name = 'R-file-0.3.13-windows-x64-setup.exe';
const asset = {
  name,
  size: 3,
  browser_download_url: 'https://github.com/jehjery/R-file/releases/download/v0.3.13/' + name,
  digest: 'sha256:' + createHash('sha256').update('abc').digest('hex'),
};
const release = { draft: false, prerelease: false, tag_name: 'v0.3.13', assets: [asset] };
test('only official, stable, newer platform-specific release assets are accepted', async () => {
  assert.equal(selectRelease(release, '0.3.9', 'win32').version, '0.3.13');
  for (const current of ['0.3.13', '0.3.100', '1.0.0'])
    assert.equal(selectRelease(release, current, 'win32'), null);
  for (const patch of [
    { draft: true },
    { prerelease: true },
    { tag_name: 'v0.4.1-beta' },
    { assets: [] },
    { assets: [{ ...asset, digest: null }] },
    { assets: [{ ...asset, browser_download_url: 'https://example.com/' + name }] },
  ])
    assert.throws(() => selectRelease({ ...release, ...patch }, '0.3.12', 'win32'));
  assert.throws(() => selectRelease(release, '0.3.12', 'linux'));
  await assert.rejects(
    createUpdater({ getPath: tmpdir, getVersion: () => '0.3.12' })('install', '0.3.13')
  );
});
test('checks file size and digest before replacing installer; cleans partial data', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rf-release-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'update');
  await saveInstaller(new Response('abc'), asset, file);
  for (const body of ['a', 'abd', 'abcd'])
    await assert.rejects(saveInstaller(new Response(body), asset, file));
  assert.deepEqual(await readdir(dir), ['update']);
  assert.equal(await readFile(file, 'utf8'), 'abc');
});

for (const [os, name] of [
  ['win32', 'R-file-Setup.exe'],
  ['linux', 'R-file.deb'],
]) {
  test(`cleans only the confirmed ${os} installer and handles repeated starts`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'rf-cleanup-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const installer = join(dir, name);
    const marker = installer + '.version';
    const other = 'keep.txt';
    await writeFile(join(dir, other), 'keep');
    await writeFile(installer, 'download');
    await cleanInstalledUpdate(dir, '0.3.28', os);
    assert.equal(await readFile(installer, 'utf8'), 'download');
    for (const version of ['0.3.29', 'broken']) {
      await writeFile(marker, version);
      await cleanInstalledUpdate(dir, '0.3.28', os);
      assert.equal(await readFile(installer, 'utf8'), 'download');
    }
    await writeFile(marker, '0.3.29');
    await cleanInstalledUpdate(dir, '0.3.29', os);
    await cleanInstalledUpdate(dir, '0.3.29', os);
    assert.deepEqual(await readdir(dir), [other]);
    await mkdir(installer);
    await writeFile(marker, '0.3.29');
    await assert.rejects(cleanInstalledUpdate(dir, '0.3.29', os));
    assert.equal(await readFile(marker, 'utf8'), '0.3.29');
  });
}

test('Ubuntu uses only the official DEB and recognizes upgrades before restart', async () => {
  const debName = 'R-file-0.3.13-ubuntu-amd64.deb';
  const data = {
    ...release,
    assets: [
      asset,
      {
        ...asset,
        name: debName,
        browser_download_url: asset.browser_download_url.replace(name, debName),
      },
    ],
  };
  const version = async status => ubuntuVersion('0.3.9', async () => ({ stdout: status }));
  assert.equal(selectRelease(data, '0.3.9', 'linux').url, data.assets[1].browser_download_url);
  assert.equal(selectRelease(data, await version('install ok installed 0.3.13-19'), 'linux'), null);
  assert.equal(await version('hold ok installed 0.3.14-19'), '0.3.14');
  for (const status of [
    'install ok unpacked 0.3.13-19',
    'install ok installed 0.3.8-18',
    '',
    'install ok installed junk',
  ])
    assert.equal(await version(status), '0.3.9');
  assert.equal(
    await ubuntuVersion('0.3.9', async () => {
      throw Error();
    }),
    '0.3.9'
  );
});

test('Ubuntu installs the downloaded DEB through Polkit and verifies the dpkg result', async () => {
  const file = '/home/user/.config/R-file/updates/R-file.deb';
  const calls = [];
  const run = async (program, args) => {
    calls.push([program, args]);
    return { stdout: program.endsWith('dpkg-query') ? 'install ok installed 0.3.30-19' : '' };
  };
  assert.equal(await installUbuntuUpdate(file, '0.3.30', run), '0.3.30');
  assert.deepEqual(calls, [
    [
      '/usr/bin/pkexec',
      [
        '--disable-internal-agent',
        '/usr/bin/apt-get',
        '-y',
        '--no-remove',
        '-o',
        'DPkg::Lock::Timeout=60',
        'install',
        file,
      ],
    ],
    ['/usr/bin/dpkg-query', ['-W', '-f=${Status} ${Version}', 'rclone-manager-tree']],
  ]);
});

test('Ubuntu rejects a cancelled install, package failure or unconfirmed package version', async () => {
  for (const code of [126, 127, 100]) {
    const failure = Object.assign(new Error('Install failed'), { code });
    await assert.rejects(
      installUbuntuUpdate('/tmp/R-file.deb', '0.3.30', async () => {
        throw failure;
      }),
      failure
    );
  }
  for (const status of ['install ok unpacked 0.3.30-19', 'install ok installed 0.3.29-19', '']) {
    await assert.rejects(
      installUbuntuUpdate('/tmp/R-file.deb', '0.3.30', async () => ({ stdout: status })),
      /Package version was not installed/
    );
  }
});
