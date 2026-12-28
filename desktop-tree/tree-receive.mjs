import { opendir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

export function createReceiver(downloads, instance = '') {
  let worker;
  let queue = Promise.resolve();
  function stop() {
    if (!worker) return;
    worker.child.stdin.end();
    worker.lines.close();
    worker = undefined;
  }
  async function command(action, alias, pin) {
    if (!['receive', 'rename', 'status', 'accept', 'reject', 'stop'].includes(action))
      throw Error('Invalid action');
    if (action === 'stop') {
      stop();
      return { phase: 'idle' };
    }
    if (action === 'receive') {
      stop();
      const binary = join(
        import.meta.dirname,
        process.platform === 'win32' ? 'rfile-lan.exe' : 'rfile-lan'
      );
      const child = spawn(binary, [], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
        env: {
          ...process.env,
          GOMEMLIMIT: process.env.GOMEMLIMIT || '32MiB',
          RFILE_INSTANCE: instance,
          RFILE_INBOX: join(downloads, 'R-file'),
        },
      });
      child.on('error', () => child.stdin.destroy());
      child.stdin.on('error', () => child.kill());
      worker = { child, lines: createInterface({ input: child.stdout }) };
    }
    if (!worker) return { phase: 'idle' };
    const { child, lines } = worker;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const abort = () => controller.abort();
    child.once('exit', abort);
    try {
      const response = once(lines, 'line', { signal: controller.signal });
      child.stdin.write(JSON.stringify({ action, alias, pin }) + '\n');
      const [line] = await response;
      const state = JSON.parse(line);
      if (['failed', 'done', 'wrongPin', 'declined'].includes(state.phase)) stop();
      return state;
    } catch {
      stop();
      return { phase: 'failed' };
    } finally {
      clearTimeout(timeout);
      child.off('exit', abort);
    }
  }
  return (action, alias, pin) => {
    const result = queue.then(() => command(action, alias, pin));
    queue = result.catch(() => {});
    return result;
  };
}

export async function inboxFiles(downloads) {
  const root = join(downloads, 'R-file');
  const batches = [];
  let remaining = 500;
  async function collect(dir, prefix, names, depth) {
    const stream = await opendir(dir).catch(() => null);
    if (!stream) return;
    for await (const entry of stream) {
      if (--remaining < 0) break;
      if (entry.isFile()) names.push(prefix + entry.name);
      else if (entry.isDirectory() && depth < 16)
        await collect(join(dir, entry.name), prefix + entry.name + '/', names, depth + 1);
    }
  }
  const folders = await opendir(root).catch(() => null);
  if (!folders) return [];
  for await (const folder of folders) {
    if (!folder.isDirectory() || !/^R-file-\d+$/.test(folder.name)) continue;
    const destination = join(root, folder.name);
    const names = [];
    await collect(destination, '', names, 0);
    if (names.length) batches.push({ destination, names });
    if (remaining <= 0 || batches.length >= 50) break;
  }
  return batches;
}
