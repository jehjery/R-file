import { lstat } from 'node:fs/promises';
import { posix, win32 } from 'node:path';

export async function localSendPaths(paths, platform = process.platform) {
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 100) return [];
  if (platform !== 'win32' && platform !== 'linux') return [];
  const style = platform === 'win32' ? win32 : posix;
  if (
    !paths.every(
      path =>
        typeof path === 'string' &&
        !/[\0\r\n]/.test(path) &&
        (style === win32 ? /^[a-z]:[\\/]/i.test(path) : style.isAbsolute(path))
    )
  )
    return [];
  const normalized = [...new Set(paths.map(path => style.normalize(path)))];
  const items = await Promise.all(normalized.map(path => lstat(path).catch(() => undefined)));
  return items.every(item => item?.isFile() || item?.isDirectory()) ? normalized : [];
}
