import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, rm, rename, open, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const repo = 'jehjery/R-file';
const versions = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

export async function cleanInstalledUpdate(dir, current, os) {
  const name = { win32: 'R-file-Setup.exe', linux: 'R-file.deb' }[os];
  if (!name || !versions.test(current)) return;
  const directory = await lstat(dir).catch(() => null);
  if (!directory?.isDirectory() || directory.isSymbolicLink()) return;
  const receipt = join(dir, name + '.version');
  const marker = await lstat(receipt).catch(() => null);
  if (!marker?.isFile() || marker.isSymbolicLink() || marker.size > 32) return;
  const version = (await readFile(receipt, 'utf8')).trim();
  if (!versions.test(version) || newer(version, current)) return;
  const installer = join(dir, name);
  for (let attempt = 0; ; attempt++) {
    try {
      await unlink(installer);
      break;
    } catch (error) {
      if (error.code === 'ENOENT') break;
      if (attempt >= 4 || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      await delay(500, undefined, { ref: false });
    }
  }
  await unlink(receipt).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
}

function newer(version, current) {
  const installed = current.split('.').map(Number);
  return (
    version
      .split('.')
      .map((x, i) => Number(x) - installed[i])
      .find(x => x !== 0) > 0
  );
}

// Ubuntu can replace the package while the previous Electron process is still open.
export async function ubuntuVersion(current, query = promisify(execFile)) {
  try {
    const { stdout } = await query(
      '/usr/bin/dpkg-query',
      ['-W', '-f=${Status} ${Version}', 'rclone-manager-tree'],
      { timeout: 3000 }
    );
    const installed = /^(?:install|hold) ok installed (\d+\.\d+\.\d+)-\d+$/.exec(
      stdout.trim()
    )?.[1];
    if (installed && versions.test(installed) && newer(installed, current)) return installed;
  } catch {
    // Portable installations may have no package record.
  }
  return current;
}

export async function installUbuntuUpdate(file, version, execute = promisify(execFile)) {
  // Ubuntu's Polkit agent prompts for authorization. APT resolves dependencies
  // and waits briefly for background package jobs without removing packages.
  const installation = execute('/usr/bin/pkexec', [
    '--disable-internal-agent',
    '/usr/bin/apt-get',
    '-y',
    '--no-remove',
    '-o',
    'DPkg::Lock::Timeout=60',
    'install',
    file,
  ]);
  installation.child?.stdin.end();
  await installation;
  const installed = await ubuntuVersion('0.0.0', execute);
  if (newer(version, installed)) throw Error('Package version was not installed');
  return installed;
}

export function selectRelease(data, current, os) {
  if (
    !versions.test(current) ||
    data?.draft !== false ||
    data.prerelease !== false ||
    !data.tag_name?.startsWith('v')
  )
    throw Error('Invalid release');
  const version = data.tag_name.slice(1);
  if (!versions.test(version)) throw Error('Invalid version');
  if (!newer(version, current)) return null;
  const suffix = { win32: 'windows-x64-setup.exe', linux: 'ubuntu-amd64.deb' }[os];
  if (!suffix) throw Error('Unsupported platform');
  const name = 'R-file-' + version + '-' + suffix;
  const url = 'https://github.com/' + repo + '/releases/download/v' + version + '/' + name;
  const asset = data.assets.find(a => a.name === name);
  if (
    asset?.browser_download_url !== url ||
    !/^sha256:[a-f0-9]{64}$/.test(asset.digest) ||
    !Number.isSafeInteger(asset.size) ||
    asset.size < 1 ||
    asset.size > 1024 ** 3
  )
    throw Error('Invalid asset');
  return { version, url, digest: asset.digest, size: asset.size };
}
export async function saveInstaller(response, asset, file) {
  const partial = file + '.part';
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    if (!response.ok || !response.body) throw Error('No download');
    await rm(partial, { force: true });
    const output = await open(partial, 'wx', 0o600);
    try {
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > asset.size) throw Error('File too large');
        hash.update(chunk);
        await output.writeFile(chunk);
      }
    } finally {
      await output.close();
    }
    if (bytes !== asset.size || 'sha256:' + hash.digest('hex') !== asset.digest)
      throw Error('Bad checksum');
    await rename(partial, file);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}
export function createUpdater(app) {
  let busy = false;
  let offer;
  const dir = join(app.getPath('userData'), 'updates');
  const installedVersion = () =>
    process.platform === 'linux' ? ubuntuVersion(app.getVersion()) : app.getVersion();
  // Serialize startup cleanup with the first update action.
  const startup = Promise.resolve(installedVersion())
    .then(version => cleanInstalledUpdate(dir, version, process.platform))
    .catch(() => {});
  return async (action, version) => {
    if (busy) throw Error('Busy');
    busy = true;
    try {
      await startup;
      const current = await installedVersion();
      if (action === 'check') {
        await cleanInstalledUpdate(dir, current, process.platform).catch(() => {});
        const res = await fetch('https://api.github.com/repos/' + repo + '/releases/latest', {
          redirect: 'error',
          signal: AbortSignal.timeout(20000),
        });
        if (!res.ok) throw Error('Check failed');
        offer = selectRelease(await res.json(), current, process.platform);
        return {
          version: offer?.version ?? current,
          currentVersion: current,
          updateAvailable: !!offer,
          installation: {
            installation: process.platform === 'win32' ? 'nsis' : 'deb',
            canInstall: true,
          },
        };
      }
      if (
        action !== 'install' ||
        !offer ||
        version !== offer.version ||
        (process.platform === 'linux' && !newer(version, current))
      )
        throw Error('No matching release');
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const file = join(dir, process.platform === 'win32' ? 'R-file-Setup.exe' : 'R-file.deb');
      const signal = AbortSignal.timeout(20 * 60 * 1000);
      let res = await fetch(offer.url, { redirect: 'manual', signal });
      if (res.status === 302) {
        const next = new URL(res.headers.get('location'));
        if (next.protocol !== 'https:' || !next.hostname.endsWith('.githubusercontent.com'))
          throw Error('Invalid host');
        res = await fetch(next, { redirect: 'error', signal });
      }
      await saveInstaller(res, offer, file);
      if (process.platform === 'win32') {
        const child = spawn(file, ['/S', '/RFILEUPDATE'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        await once(child, 'spawn');
        child.unref();
      } else {
        await writeFile(file + '.version', offer.version, { mode: 0o600 });
        const installed = await installUbuntuUpdate(file, offer.version);
        await cleanInstalledUpdate(dir, installed, 'linux').catch(() => {});
        offer = undefined;
      }
      return true;
    } finally {
      busy = false;
    }
  };
}
