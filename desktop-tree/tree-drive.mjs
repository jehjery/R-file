import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, writeFile, lstat } from 'node:fs/promises';
import { join, win32 } from 'node:path';
const run = promisify(execFile);
export async function openDrive(
  { remote, path, runFile, id },
  shell,
  downloads,
  confirm,
  execute = run
) {
  if (
    typeof remote !== 'string' ||
    !/^[\p{L}\d_][\p{L}\d_. -]*$/u.test(remote) ||
    typeof path !== 'string' ||
    path
      .split('/')
      .some(part => !part || part === '.' || part === '..' || /[\\:\x00-\x1f]/.test(part))
  )
    return false;
  if (!runFile && typeof id === 'string' && /^[A-Za-z0-9_-]{12,256}$/.test(id)) {
    await shell.openExternal('https://drive.google.com/open?id=' + id);
    return true;
  }
  const bin = join(import.meta.dirname, process.platform === 'win32' ? 'rclone.exe' : 'rclone');
  const source = remote + ':' + path;
  const options = { windowsHide: true, timeout: 30000 };
  const { stdout } = await execute(
    bin,
    ['lsjson', source, '--stat', '--log-level', 'ERROR'],
    options
  );
  const item = JSON.parse(stdout);
  if (!item || item.IsDir || item.Name !== win32.basename(path)) return false;
  if (!runFile) {
    if (typeof item.ID !== 'string' || !/^[A-Za-z0-9_-]{6,256}$/.test(item.ID)) return false;
    await shell.openExternal('https://drive.google.com/open?id=' + item.ID);
    return true;
  }
  if (
    process.platform !== 'win32' ||
    !/\.(exe|msi)$/i.test(item.Name) ||
    /[<>|"*?]/.test(item.Name) ||
    /^(con|prn|aux|nul|com\d|lpt\d)\./i.test(item.Name)
  )
    return false;
  if (!(await confirm(item.Name))) return null;
  await mkdir(downloads, { recursive: true });
  const dest = join(await mkdtemp(join(downloads, 'R-file-')), item.Name);
  await execute(bin, ['copyto', source, dest, '--immutable', '--log-level', 'ERROR'], {
    windowsHide: true,
    timeout: 1800000,
  });
  const info = await lstat(dest);
  if (!info.isFile() || info.size !== item.Size || !info.size) return false;
  await writeFile(dest + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n');
  return (await shell.openPath(dest)) === '';
}
