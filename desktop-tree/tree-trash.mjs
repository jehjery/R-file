import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

const exists = async path =>
  lstat(path).catch(e => {
    if (e.code !== 'ENOENT') throw e;
  });
const within = (base, path) => {
  const d = relative(base, path);
  return !isAbsolute(d) && d !== '..' && !d.startsWith('..' + sep);
};
async function move(from, to, staging) {
  if (await exists(to)) throw Error('occupied');
  try {
    await rename(from, to);
    return;
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
  }
  // Cross-volume copies reserve each destination and leave the originals
  // in place until every file has finished copying.
  const copied = [];
  async function copy(src, dst) {
    const stat = await lstat(src);
    if (stat.isDirectory()) {
      await mkdir(dst, { mode: stat.mode });
      for (const name of await readdir(src)) await copy(join(src, name), join(dst, name));
    } else if (stat.isFile() && stat.nlink === 1) {
      await copyFile(src, dst, constants.COPYFILE_EXCL);
      if ((await lstat(dst)).size !== stat.size) throw Error('incomplete');
    } else throw Error('unsupported');
    await utimes(dst, stat.atime, stat.mtime);
    copied.push({ src, stat });
  }
  await copy(from, staging ?? to);
  for (const { src, stat } of copied) {
    const now = await lstat(src);
    if (
      now.ino !== stat.ino ||
      now.dev !== stat.dev ||
      now.mtimeMs !== stat.mtimeMs ||
      now.size !== stat.size
    )
      throw Error('changed');
  }
  if (staging) await rename(staging, to);
  for (const { src, stat } of copied) {
    if (stat.isDirectory()) await rmdir(src);
    else await unlink(src);
  }
}

export function createTrash(root) {
  let pending = Promise.resolve();
  function validate(path) {
    if (
      typeof path !== 'string' ||
      !isAbsolute(path) ||
      resolve(path) !== path ||
      parse(path).root === path ||
      within(root, path) ||
      within(path, root) ||
      (process.platform === 'win32' && (!/^[a-z]:\\/i.test(path) || path.slice(2).includes(':')))
    )
      throw Error('invalid path');
  }
  async function entry(id) {
    if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) throw Error('invalid id');
    const dir = join(root, id);
    if (!(await lstat(dir)).isDirectory()) throw Error('invalid directory');
    const data = JSON.parse(await readFile(join(dir, 'record.json'), 'utf8'));
    validate(data.path);
    if (!Number.isSafeInteger(data.time) || !(await exists(join(dir, 'item'))))
      throw Error('incomplete');
    return { id, path: data.path, time: data.time };
  }
  async function run(action, values) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (relative(root, await realpath(root))) throw Error('redirected');
    if (action === 'list') {
      const result = [];
      for (const id of await readdir(root)) {
        const item = await entry(id).catch(() => null);
        if (item) result.push(item);
      }
      return result.sort((a, b) => b.time - a.time);
    }
    if (!Array.isArray(values) || !values.length) throw Error('empty');
    if (action === 'put') {
      const paths = values.map(p => {
        if (typeof p !== 'string' || !isAbsolute(p)) throw Error('invalid');
        return resolve(p);
      });
      for (const path of paths) {
        validate(path);
        if (
          relative(path, await realpath(path)) ||
          paths.some(p => p !== path && within(p, path)) ||
          ['.stignore', '.stfolder'].includes(basename(path).toLowerCase())
        )
          throw Error('unsafe');
      }
      for (const path of new Set(paths)) {
        const dir = join(root, randomBytes(16).toString('hex'));
        await mkdir(dir, { mode: 0o700 });
        await writeFile(join(dir, 'record.json'), JSON.stringify({ path, time: Date.now() }), {
          flag: 'wx',
          mode: 0o600,
        });
        try {
          await move(path, join(dir, 'item'), join(dir, 'partial'));
        } catch (error) {
          if (!(await exists(join(dir, 'item'))) && (await exists(path)))
            await rm(dir, { recursive: true });
          throw error;
        }
      }
    } else if (action === 'restore' || action === 'clean') {
      for (const id of values) {
        const { path } = await entry(id);
        const dir = join(root, id);
        if (action === 'restore') {
          const parent = dirname(path);
          if (relative(parent, await realpath(parent))) throw Error('redirected');
          await move(join(dir, 'item'), path);
        } else await rm(join(dir, 'item'), { recursive: true });
        await unlink(join(dir, 'record.json'));
        await rmdir(dir);
      }
    } else throw Error('invalid action');
    return true;
  }
  return (action, values) => {
    const result = pending.then(() => run(action, values));
    pending = result.catch(() => {});
    return result;
  };
}
