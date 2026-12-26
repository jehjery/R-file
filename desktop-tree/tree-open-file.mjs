import { stat } from 'node:fs/promises';
import { win32 } from 'node:path';

export async function openWindowsFile(file, openPath) {
  if (typeof file !== 'string' || /[\x00-\x1f"<>|?*]/.test(file)) return false;
  const path = win32.normalize(file);
  const drive = /^[a-z]:\\/i.test(path);
  const network = /^\\\\[^.\\][^\\]*\\[^\\]+\\/u.test(path);
  if ((!drive && !network) || path.slice(drive ? 2 : 0).includes(':')) return false;

  try {
    if (!(await stat(path)).isFile()) return false;
    return (await openPath(path)) === '';
  } catch {
    return false;
  }
}
