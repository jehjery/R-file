import { basename, join, isAbsolute } from 'node:path';
import { lstat, mkdir, readdir, mkdtemp, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { activePeer, download, upload, digest, safeName } from './tree-wireless-transfer.mjs';
import { portable } from './tree-portable.mjs';

export async function pastePhone({ source, target, move }, wire, shell) {
  if (!source?.phone && !target?.phone) throw Error('Missing phone');
  const endpoint = async side => {
    const device = side.phone;
    if (!device) return null;
    if (!Array.isArray(device.parts) || !device.parts.every(safeName)) throw Error('Invalid path');
    if (device.id) {
      if (!safeName(device.volume)) throw Error('Invalid storage');
      const run = (action, parts, file) =>
        portable(action, device.id, [device.volume, ...parts], undefined, file);
      return {
        list: parts => run('list', parts),
        mkdir: parts => run('mkdir', parts),
        pull: async (parts, path) => {
          await run('download', parts, path);
          return digest(join(path, parts.at(-1)));
        },
        push: async (file, parts) => {
          await run('upload', parts.slice(0, -1), file);
        },
        trash: async parts => {
          const backup = await mkdtemp(join(tmpdir(), 'rfile-trash-'));
          await run('delete', parts, backup);
          await shell.trashItem(backup);
        },
      };
    }
    const peer = await wire(activePeer, null, device.session);
    return {
      peer,
      list: async parts => (await peer.file('list', parts.join('/'))).rows,
      mkdir: parts => peer.file('mkdir', parts.join('/')),
      pull: (parts, path) => download(peer, parts.join('/'), join(path, parts.at(-1))),
      push: (file, parts) => upload(peer, file, parts.join('/')),
      hash: async parts => (await peer.file('hash', parts.join('/'))).hash,
      trash: parts => peer.file('delete', parts.join('/')),
    };
  };
  const src = await endpoint(source),
    dst = await endpoint(target);
  if (!dst && !isAbsolute(target.dir)) throw Error('Invalid destination');
  const verify = async (side, parts) => {
    if (side.hash) return side.hash(parts);
    const dir = await mkdtemp(join(tmpdir(), 'rfile-check-'));
    try {
      return await side.pull(parts, dir);
    } finally {
      await unlink(join(dir, parts.at(-1))).catch(() => {});
      await rmdir(dir).catch(() => {});
    }
  };
  const moved = [];
  async function copy(from, to, name, folder) {
    if (!safeName(name)) throw Error('Unsupported name');
    const dest = dst ? [...to, name] : join(to, name);
    if (!src) {
      const stat = await lstat(from);
      if (folder ? !stat.isDirectory() : !stat.isFile()) throw Error('Unsupported source');
    }
    if (folder) {
      if (move) throw Error('Use copy for folders');
      const entries = src
        ? await src.list(from)
        : (await readdir(from, { withFileTypes: true })).map(e => ({
            name: e.name,
            dir: e.isDirectory(),
          }));
      if (dst) await dst.mkdir(dest);
      else await mkdir(dest);
      for (const entry of entries)
        await copy(
          src ? [...from, entry.name] : join(from, entry.name),
          dest,
          entry.name,
          entry.dir
        );
      return;
    }
    const tmp = src && dst ? await mkdtemp(join(tmpdir(), 'rfile-copy-')) : null;
    try {
      const file = src ? join(tmp || to, name) : from;
      // Upload already reads and verifies the bytes it sends. Only a move needs
      // a separate source digest to validate the file before removing it.
      const sum = src ? await src.pull(from, tmp || to) : move ? await digest(file) : undefined;
      if (dst) await dst.push(file, dest);
      if (move) {
        const actual = dst ? await verify(dst, dest) : await digest(dest);
        if (actual !== sum) throw Error('Incomplete copy');
        moved.push({ from, sum });
      }
    } finally {
      if (tmp) {
        await unlink(join(tmp, name)).catch(() => {});
        await rmdir(tmp).catch(() => {});
      }
    }
  }
  const destination = dst ? target.phone.parts : target.dir;
  const direct = src?.peer && src.peer === dst?.peer && (await src.peer.wait())?.localPaste;
  const existing =
    dst && (!direct || source.items.length > 1)
      ? new Set((await dst.list(destination)).map(e => e.name.toLowerCase()))
      : null;
  for (const item of source.items) {
    if (
      !safeName(item.name) ||
      (!src && (!isAbsolute(item.file) || basename(item.file) !== item.name))
    )
      throw Error('Invalid item');
    if (!direct && move && item.dir) throw Error('Use copy for folders');
    if (existing?.has(item.name.toLowerCase())) throw Error('Destination exists');
    existing?.add(item.name.toLowerCase());
    if (src && dst && item.dir) {
      const prefix = [...source.phone.parts, item.name].join('/').toLowerCase() + '/';
      if ((destination.join('/').toLowerCase() + '/').startsWith(prefix))
        throw Error('Recursive copy');
    }
  }
  if (direct) {
    for (const item of source.items)
      await src.peer.file(move ? 'move' : 'copy', [...source.phone.parts, item.name].join('/'), {
        destination: destination.join('/'),
      });
    return;
  }
  for (const item of source.items)
    await copy(
      src ? [...source.phone.parts, item.name] : item.file,
      destination,
      item.name,
      item.dir
    );
  for (const { from, sum } of moved) {
    if ((src ? await verify(src, from) : await digest(from)) !== sum) throw Error('Source changed');
    if (src) await src.trash(from);
    else await shell.trashItem(from);
  }
}
