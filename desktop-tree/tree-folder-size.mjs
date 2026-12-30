import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export async function localFolderSize(path, signal, run = spawn) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\0'))
    throw Error('Invalid path');
  signal?.throwIfAborted();
  // GNU find streams apparent sizes and skips symlinks. The process releases all
  // traversal memory on completion instead of growing the persistent rclone daemon.
  const child = run('/usr/bin/find', ['-H', path, '-type', 'f', '-printf', '%s\\n'], {
    signal,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let bytes = 0;
  let count = 0;
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.once('error', reject);
    lines.on('line', line => {
      const size = Number(line);
      if (!/^\d+$/.test(line) || !Number.isSafeInteger(bytes + size)) {
        child.kill();
        reject(Error('Invalid size'));
        return;
      }
      bytes += size;
      count++;
    });
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) resolve({ bytes, count });
      else reject(Error('Cannot read folder size'));
    });
  });
}
