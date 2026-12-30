import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export function mtpVolumes(output) {
  const volumes = new Map();
  let label = '';
  for (const line of output.split(/\r?\n/)) {
    const volume = /^\s*Volume\(\d+\): (.+)$/.exec(line);
    if (volume) label = volume[1];
    const mount = /^\s*Mount\(\d+\): (.+?) -> (mtp:\/\/[^\s/]+)\/?\s*$/.exec(line);
    const uri = mount?.[2] ?? /^\s*activation_root=(mtp:\/\/[^\s/]+)\/?\s*$/.exec(line)?.[1];
    if (!uri) continue;
    try {
      const id = decodeURIComponent(uri.slice('mtp://'.length));
      if (!id || /[\/\\\0]/.test(id)) continue;
      const previous = volumes.get(id);
      if (!previous?.mounted)
        volumes.set(id, { uri, label: mount?.[1] || label || id, mounted: !!mount });
    } catch {
      // A malformed URI does not represent a usable device.
    }
  }
  return volumes;
}

export function createMtpDrives(
  directory = join(process.env.XDG_RUNTIME_DIR || '/run/user/' + process.getuid(), 'gvfs'),
  run = (args, timeout) =>
    exec('/usr/bin/gio', args, {
      timeout,
      env: { ...process.env, LC_ALL: 'C' },
    }),
  entries = readdir
) {
  let pending;
  return () => {
    pending ??= (async () => {
      const { stdout } = await run(['mount', '-li'], 4000);
      const volumes = mtpVolumes(stdout);
      await Promise.allSettled(
        [...volumes.values()]
          .filter(volume => !volume.mounted)
          .map(volume => run(['mount', volume.uri], 6000))
      );
      const roots = [];
      for (const name of await entries(directory).catch(() => [])) {
        if (!name.startsWith('mtp:host=') || /[\/\\\0]/.test(name)) continue;
        try {
          const id = decodeURIComponent(name.slice('mtp:host='.length));
          const label = volumes.get(id)?.label;
          if (label) roots.push({ path: join(directory, name), label, id });
        } catch {
          // Ignore invalid mount names.
        }
      }
      return roots;
    })().finally(() => {
      pending = undefined;
    });
    return pending;
  };
}
