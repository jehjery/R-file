import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, readFile, realpath, rmdir } from 'node:fs/promises';
import { basename, dirname, join, parse, relative, resolve, sep } from 'node:path';

const rootOnly =
  process.platform === 'win32'
    ? /^(?:windows|program files(?: \(x86\))?|programdata|system volume information|recovery|boot|efi|msocache|pagefile\.sys|swapfile\.sys|hiberfil\.sys|dumpstack\.log(?:\.tmp)?)$/i
    : /^(?:bin|boot|dev|etc|lib(?:32|64|x32)?|opt|proc|root|run|sbin|snap|sys|tmp|usr|var)$/;
const limit = 200;
function isDrive(root, mounts) {
  if (process.platform === 'win32') return /^[a-z]:[\\/]*$/i.test(root);
  if (root === '/') return true;
  return (
    !!mounts.get(root)?.startsWith('/dev/') &&
    (!rootOnly.test(root.split('/')[1]) || root.startsWith('/run/media/'))
  );
}

async function mountPoints() {
  if (process.platform !== 'linux') return new Map();
  const table = await readFile('/proc/self/mountinfo', 'utf8');
  return new Map(
    table
      .trimEnd()
      .split('\n')
      .map(line => {
        const [mount, fs] = line.split(' - ');
        const path = mount
          .split(' ')[4]
          .replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
        return [path, fs.split(' ')[1]];
      })
  );
}

const sameEntry = (a, b) => a.dev === b.dev && a.ino === b.ino;
const unchanged = (a, b) =>
  sameEntry(a, b) &&
  a.size === b.size &&
  a.nlink === b.nlink &&
  a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs;

async function digest(path, size, signal) {
  signal.throwIfAborted();
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== size) return;
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({
      autoClose: false,
      highWaterMark: 128 * 1024,
      signal,
    })) {
      hash.update(chunk);
    }
    if (unchanged(stat, await handle.stat())) return { stat, hash: hash.digest('hex') };
  } finally {
    await handle.close();
  }
}

function skipName(name, topLevel) {
  return (
    name.startsWith('.') ||
    name.toLowerCase() === '$recycle.bin' ||
    (process.platform === 'win32' && name.toLowerCase() === 'appdata') ||
    (topLevel && rootOnly.test(name))
  );
}

export function createDriveCleanup(trashItem, acceptsRoot = isDrive) {
  let current;
  let busy = false;

  async function safePath(scan, file, mounts) {
    if (relative(file, await realpath(file)) !== '') throw Error('Redirected path');
    for (let path = dirname(file); ; path = dirname(path)) {
      if (path !== scan.root && mounts.has(path)) throw Error('Mounted directory');
      const marker = await lstat(join(path, '.stfolder')).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (marker) throw Error('Synced directory');
      if (path === scan.root) break;
    }
    const stat = await lstat(file);
    if (mounts.has(file) || stat.dev !== scan.rootStat.dev) throw Error('Different volume');
    return stat;
  }

  return async (action, value) => {
    if (action === 'cancel') {
      current?.controller?.abort();
      if (!busy) current = undefined;
      return true;
    }
    if (busy) return null;
    busy = true;
    try {
      if (action === 'scan') {
        current = undefined;
        if (typeof value?.root !== 'string' || !['empty', 'duplicates'].includes(value.mode))
          return null;
        if (process.platform === 'linux' && !value.root.startsWith('/')) return null;
        const root = resolve(/^[a-z]:$/i.test(value.root) ? value.root + sep : value.root);
        const next = {
          id: randomUUID(),
          root,
          mode: value.mode,
          candidates: [],
          controller: new AbortController(),
        };
        current = next;
        const { signal } = next.controller;
        const mounts = await mountPoints();
        if (!acceptsRoot(process.platform === 'win32' ? value.root : root, mounts)) {
          current = undefined;
          return null;
        }
        next.rootStat = await lstat(root);
        if (!next.rootStat.isDirectory() || relative(root, await realpath(root))) {
          current = undefined;
          return null;
        }
        const sizes = new Map();
        async function walk(dir) {
          signal.throwIfAborted();
          const entries = await readdir(dir, { withFileTypes: true }).catch(error => {
            if (dir === root) throw error;
          });
          if (!entries || entries.some(entry => entry.name.toLowerCase() === '.stfolder'))
            return false;
          let empty = true;
          entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
          for (const entry of entries) {
            signal.throwIfAborted();
            if (next.candidates.length === limit) return false;
            const file = join(dir, entry.name);
            if (skipName(entry.name, dir === root) || mounts.has(file)) {
              empty = false;
              continue;
            }
            if (entry.isDirectory()) {
              const stat = await lstat(file).catch(() => null);
              const childEmpty =
                stat?.isDirectory() && stat.dev === next.rootStat.dev && (await walk(file));
              empty &&= childEmpty;
              continue;
            }
            empty = false;
            if (next.mode === 'duplicates' && entry.isFile()) {
              const stat = await lstat(file).catch(() => null);
              if (!stat?.isFile() || stat.nlink !== 1 || stat.dev !== next.rootStat.dev) continue;
              const group = sizes.get(stat.size);
              if (Array.isArray(group)) group.push(file);
              else sizes.set(stat.size, group ? [group, file] : file);
            }
          }
          if (!empty || next.mode !== 'empty' || dir === root || next.candidates.length === limit)
            return false;
          const stat = await lstat(dir).catch(() => null);
          if (!stat?.isDirectory()) return false;
          next.candidates.push({ path: dir, stat });
          return true;
        }
        await walk(root);
        for (const [size, files] of sizes) {
          if (next.candidates.length === limit) break;
          if (!Array.isArray(files)) continue;
          const hashes = new Map();
          for (const file of files) {
            try {
              if (relative(file, await realpath(file)) !== '') continue;
              const match = await digest(file, size, signal);
              if (!match) continue;
              const keeper = hashes.get(match.hash);
              if (keeper) next.candidates.push({ path: file, stat: match.stat, keeper });
              else hashes.set(match.hash, { path: file, stat: match.stat, hash: match.hash });
              if (next.candidates.length === limit) break;
            } catch {
              signal.throwIfAborted();
            }
          }
        }
        signal.throwIfAborted();
        next.controller = undefined;
        return {
          id: next.id,
          limited: next.candidates.length === limit,
          rows: next.candidates.map(({ path, keeper }, id) => ({
            id,
            path,
            keep: keeper?.path,
          })),
        };
      }

      const scan = current;
      if (
        action !== 'apply' ||
        !scan ||
        value?.id !== scan.id ||
        !Array.isArray(value.rows) ||
        value.rows.length > limit ||
        !value.rows.every(id => Number.isInteger(id) && scan.candidates[id])
      )
        return null;
      scan.controller = new AbortController();
      const { signal } = scan.controller;
      const mounts = await mountPoints();
      if (!acceptsRoot(scan.root, mounts) || !sameEntry(scan.rootStat, await lstat(scan.root)))
        throw Error('Drive changed');
      let removed = 0;
      let skipped = 0;
      for (const id of [...new Set(value.rows)].sort((a, b) => a - b)) {
        const item = scan.candidates[id];
        try {
          signal.throwIfAborted();
          const stat = await safePath(scan, item.path, mounts);
          if (!item.keeper) {
            if (!sameEntry(stat, item.stat) || !stat.isDirectory()) throw Error('Changed folder');
            await rmdir(item.path);
          } else {
            const keeper = await safePath(scan, item.keeper.path, mounts);
            if (!unchanged(stat, item.stat) || !unchanged(keeper, item.keeper.stat))
              throw Error('Changed file');
            const kept = await digest(item.keeper.path, keeper.size, signal);
            const copy = await digest(item.path, stat.size, signal);
            if (
              kept?.hash !== item.keeper.hash ||
              copy?.hash !== item.keeper.hash ||
              !unchanged(await safePath(scan, item.keeper.path, mounts), keeper) ||
              !unchanged(await safePath(scan, item.path, mounts), stat)
            )
              throw Error('Changed file');
            signal.throwIfAborted();
            await trashItem(item.path);
          }
          removed++;
        } catch {
          skipped++;
        }
      }
      current = undefined;
      return { removed, skipped };
    } catch {
      current = undefined;
      return null;
    } finally {
      busy = false;
    }
  };
}
