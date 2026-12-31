import { createHash, randomBytes } from 'node:crypto';
import { open, lstat, link, rename, unlink, readdir, mkdir } from 'node:fs/promises';
import { openPhonePreview } from './tree-phone-preview.mjs';
import { basename, join, dirname, relative, sep } from 'node:path';
import { createReadStream, watch } from 'node:fs';
import { cablePhones, openCable } from './tree-usb-link.mjs';
import { lanAddresses, listenWireless } from './tree-wireless.mjs';

export function safeName(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    !/^[.]|[<>:"/\\|?*\x00-\x1f]|[ .]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)
  );
}
export async function digest(file) {
  const hash = createHash('sha256');
  for await (const part of createReadStream(file)) hash.update(part);
  return hash.digest('hex');
}

export async function upload(peer, file, path, expected = '') {
  const input = await open(file, 'r');
  try {
    const stat = await input.stat();
    if (!stat.isFile()) throw Error('Invalid source');
    await peer.file('begin', path, { size: stat.size, expected });
    const hash = createHash('sha256');
    const bytes = Buffer.alloc(196608);
    for (let offset = 0; offset < stat.size;) {
      const { bytesRead: n } = await input.read(
        bytes,
        0,
        Math.min(bytes.length, stat.size - offset),
        offset
      );
      if (!n) throw Error('Changed');
      hash.update(bytes.subarray(0, n));
      await peer.file('write', path, { offset, data: bytes.toString('base64', 0, n) });
      offset += n;
    }
    const end = await input.stat();
    if (stat.size !== end.size || stat.mtimeMs !== end.mtimeMs) throw Error('Changed');
    const sum = hash.digest('hex');
    await peer.file('finish', path, { hash: sum });
    return sum;
  } catch (err) {
    await peer.file('abort', path).catch(() => {});
    throw err;
  } finally {
    await input.close();
  }
}

export async function download(peer, path, file, expected = '', sum) {
  sum ??= (await peer.file('hash', path)).hash;
  const tmp = join(dirname(file), '.rfile-' + randomBytes(12).toString('hex') + '.tmp');
  const out = await open(tmp, 'wx');
  try {
    const hash = createHash('sha256');
    try {
      for (let offset = 0; ;) {
        const data = Buffer.from((await peer.file('read', path, { offset })).data, 'base64');
        if (data.length > 196608) throw Error('Invalid chunk');
        await out.writeFile(data);
        hash.update(data);
        offset += data.length;
        if (data.length !== 196608) break;
      }
    } finally {
      await out.close();
    }
    if (sum !== hash.digest('hex')) throw Error('Changed');
    if (!expected) await link(tmp, file);
    else {
      if (!(await lstat(file)).isFile() || (await digest(file)) !== expected)
        throw Error('Changed');
      await rename(tmp, file);
    }
    return sum;
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

function pairKey(local, remote) {
  // Editors may replace the file or restore its timestamp after writing.
  return [local.ino, local.ctimeMs, local.size, local.mtimeMs, remote.size, remote.time].join(':');
}

// Only reconcile edits after a common version has been observed in this session.
export async function reconcile(peer, dir, prefix, state, monitor) {
  if (peer.closed) throw Error('Disconnected');
  let conflict = false;
  const track = monitor?.observe(dir);
  const [local, { rows: remote }] = await Promise.all([
    readdir(dir),
    peer.file('list', prefix, track ? { syncWatch: true } : undefined),
  ]);
  const locals = new Set(local);
  const remotes = new Map(remote.map(item => [item.name, item]));
  const names = new Map();
  for (const name of [...local, ...remotes.keys()]) {
    if (!safeName(name)) continue;
    const key = name.toLowerCase();
    names.set(key, names.has(key) && names.get(key) !== name ? null : name);
  }
  // Batch only metadata reads. Never use prefetched stats for a write or descent:
  // a transfer in another directory may take minutes or be cancelled.
  const checks = [];
  for (const [key, name] of names) {
    if (peer.closed) throw Error('Disconnected');
    if (!name || !locals.has(name)) continue;
    const other = remotes.get(name);
    if (!other || other.dir) continue;
    const old = state.get(prefix ? prefix + '/' + name : name);
    if (!old?.key) continue;
    checks.push(
      lstat(join(dir, name)).then(info => {
        if (info.isFile() && old.key === pairKey(info, other)) {
          old.scan = monitor?.scan;
          if (old.conflict) conflict = true;
          names.delete(key);
        }
      })
    );
    if (checks.length === 16) {
      await Promise.all(checks);
      checks.length = 0;
    }
  }
  await Promise.all(checks);
  if (peer.closed) throw Error('Disconnected');
  for (const name of names.values()) {
    if (peer.closed) throw Error('Disconnected');
    if (!name) {
      conflict = true;
      continue;
    }
    const a = locals.has(name),
      b = remotes.get(name);
    const file = join(dir, name),
      path = prefix ? prefix + '/' + name : name;
    const info = a ? await lstat(file) : null;
    if (info && !info.isFile() && !info.isDirectory()) {
      conflict = true;
      continue;
    }
    if (info?.isDirectory() || b?.dir) {
      if (info?.isFile() || (b && !b.dir)) {
        conflict = true;
        continue;
      }
      if (!info) await mkdir(file);
      if (!b) await peer.file('mkdir', path);
      if (await reconcile(peer, file, path, state, monitor)) conflict = true;
      continue;
    }
    const old = state.get(path);
    const key = info && b ? pairKey(info, b) : null;
    let sum;
    if (!b) sum = await upload(peer, file, path);
    else if (!info) sum = await download(peer, path, file);
    else {
      const left = await digest(file),
        right = (await peer.file('hash', path)).hash;
      if (left === right) sum = left;
      else if (old?.sum === left) sum = await download(peer, path, file, left, right);
      else if (old?.sum === right) sum = await upload(peer, file, path, right);
      else {
        // Keep the last common version, never either side of a conflict.
        state.set(path, { key, sum: old?.sum, conflict: true, scan: monitor?.scan });
        conflict = true;
        continue;
      }
    }
    state.set(path, { key, sum, scan: monitor?.scan });
  }
  return conflict;
}

// A hint can skip an idle pass, never authorize a write. Force a fresh scan
// periodically for lost events, unavailable watches and suspended devices.
export function phoneSync(link, dir, path, supported, watchFolder = watch) {
  const state = new Map();
  const watchers = [];
  const recursive = process.platform === 'win32';
  let directories;
  let closed = false;
  let dirty = true;
  let deadline = 0;
  let conflict = false;
  const peer = {
    get closed() {
      return closed || link.closed;
    },
    file(action, name, options) {
      if (this.closed && action !== 'abort') return Promise.reject(Error('Disconnected'));
      return link.file(action, name, options);
    },
  };
  const changed = () => {
    dirty = true;
  };
  const monitor = {
    scan: 0,
    observe(folder) {
      if (!supported || dirty) return false;
      if (++directories > 256) {
        supported = false;
        return false;
      }
      // Windows monitors a subtree with a single native directory handle.
      // On Linux a recursive watch would crawl the tree a second time.
      if (recursive && watchers.length) return true;
      try {
        const base = relative(dir, folder);
        const watcher = watchFolder(folder, { persistent: false, recursive }, (_, name) => {
          changed();
          if (typeof name !== 'string' || !name) return;
          const child = join(base, name).split(sep).join('/');
          const entry = state.get(path ? path + '/' + child : child);
          if (entry) entry.key = null;
        });
        watcher.on('error', changed);
        watchers.push(watcher);
        return true;
      } catch {
        supported = false;
        return false;
      }
    },
  };
  function release() {
    for (const watcher of watchers) watcher.close();
    watchers.length = 0;
  }
  const enabled = supported;
  return {
    close() {
      if (closed) return;
      closed = true;
      release();
      if (enabled && !link.closed) void link.file('syncReset', '').catch(() => {});
    },
    async tick() {
      if (peer.closed) throw Error('Disconnected');
      if (supported && !dirty && performance.now() < deadline) {
        const status = await peer.file('syncProbe', '');
        if (peer.closed) throw Error('Disconnected');
        if (status.unchanged === true && !dirty) return { dir, conflict };
      }
      release();
      deadline = 0;
      if (supported) {
        // The phone reports writes even when both metadata fields are unchanged.
        // Invalidate the fast path only. The last shared digest still guards writes.
        const hints = await peer.file('syncReset', '');
        if (hints?.rescan === true) {
          for (const entry of state.values()) entry.key = null;
        } else if (Array.isArray(hints?.changed)) {
          for (const name of hints.changed) {
            const entry = state.get(name);
            if (entry) entry.key = null;
          }
        }
      }
      directories = 0;
      dirty = false;
      monitor.scan++;
      conflict = await reconcile(peer, dir, path, state, monitor);
      if (peer.closed) throw Error('Disconnected');
      // A path removed on both sides or replaced by a directory no longer
      // has a common ancestor. Do not carry its old digest into a later edit.
      for (const [name, entry] of state) if (entry.scan !== monitor.scan) state.delete(name);
      if (!supported && watchers.length) {
        release();
        await peer.file('syncReset', '');
      }
      deadline = performance.now() + 15000;
      return { dir, conflict };
    },
  };
}

export const activePeer = Symbol();
function wirelessSession(win, dialog) {
  let draft;
  let peer,
    generation = 0,
    sync,
    busy = false;
  const close = () => {
    generation++;
    peer?.close();
    sync?.close();
    draft = peer = sync = undefined;
  };
  return async (action, value) => {
    if (action === 'close') return close();
    if (action === 'devices')
      return (await cablePhones()).map(({ name, serial }) => ({ name, serial }));
    if (action === 'usb') {
      close();
      const ticket = generation;
      const link = await openCable(
        typeof value === 'string' ? value : value.serial,
        () => ticket === generation,
        undefined,
        undefined,
        value?.automatic === true
      );
      if (ticket !== generation) {
        link.close();
        return null;
      }
      peer = link;
      if (value.screen === true) {
        const offer = await link.wait();
        if (!offer || link !== peer) return null;
        link.screen(true);
      }
      return { usb: true };
    }
    if (action === 'open') {
      close();
      const ticket = generation;
      const list = lanAddresses();
      const next = await listenWireless(list.includes(value) ? value : list[0]);
      if (ticket !== generation) {
        next.close();
        return null;
      }
      peer = next;
      return { qr: peer.qr, addresses: list };
    }
    const link = peer;
    if (action === 'status') {
      if (!link || link.closed) return false;
      const hello = await link.wait();
      if (!hello) return false;
      const listing = value === true ? link.takeListing() : undefined;
      return { control: hello.control, appOnly: hello.appOnly, ...(listing ? { listing } : {}) };
    }
    if (!link || link.closed) throw Error('Disconnected');
    if (action === activePeer) return link;
    if (action === 'unwatch') return link.unwatch();
    if (action === 'wait') return link.wait();
    if (action === 'screen') return link.screen(value);
    if (action === 'frame') return link.frame();
    if (action === 'gesture') return link.gesture(value);
    if (action === 'stopSync') {
      sync?.close();
      sync = undefined;
      return;
    }
    if (!Array.isArray(value) || !value.every(safeName)) throw Error('Invalid path');
    if (action === 'rename') {
      if (value.length < 2) throw Error('Invalid path');
      return link.file('rename', value.slice(0, -1).join('/'), { name: value.at(-1) });
    }
    if (action === 'delete' || action === 'mkdir') {
      if (!value.length) throw Error('Invalid path');
      return link.file(action, value.join('/'));
    }
    const path = value.join('/');
    if (action === 'size' && path && (await link.wait())?.sizes)
      return (await link.file('size', path)).bytes;
    if (action === 'browse') return (await link.file('list', path, { watch: true })).rows;
    if (action === 'list') return (await link.file('list', path)).rows;
    if (action === 'preview' && value.length) return openPhonePreview(link, value);
    if (busy) throw Error('Busy');
    busy = true;
    try {
      if (action === 'edit' && value.length) {
        const name = value.at(-1);
        if (!/\.(txt|md|json|csv|log|docx|xlsx|pptx|odt|ods)$/i.test(name))
          throw Error('Unsupported document');
        const { filePaths } = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
        if (!filePaths.length || link !== peer) return false;
        const file = join(filePaths[0], name);
        const sum = await download(link, path, file);
        if (link !== peer) return false;
        const { shell } = await import('electron');
        if (await shell.openPath(file)) throw Error('Open failed');
        if (link !== peer) return false;
        draft = { path, file, sum };
        return true;
      } else if (action === 'save') {
        if (!draft || draft.path !== path || !(await lstat(draft.file)).isFile())
          throw Error('Invalid document');
        await upload(link, draft.file, path, draft.sum);
        draft = undefined;
        return true;
      } else if (action === 'upload') {
        const { filePaths } = await dialog.showOpenDialog(win, {
          properties: ['openFile', 'multiSelections'],
        });
        for (const file of filePaths) {
          if (!safeName(basename(file))) throw Error('Invalid name');
          await upload(link, file, [...value, basename(file)].join('/'));
        }
      } else if (action === 'download' && value.length) {
        const { filePaths } = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
        if (filePaths.length) await download(link, path, join(filePaths[0], value.at(-1)));
      } else if (action === 'sync' || action === 'tick') {
        if (action === 'sync') {
          const { filePaths } = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
          if (!filePaths.length || link !== peer) return null;
          const hello = await link.wait();
          if (!hello || link !== peer) return null;
          sync?.close();
          sync = phoneSync(link, filePaths[0], path, hello.syncWatch);
        }
        if (!sync) return null;
        const current = sync;
        try {
          return await current.tick();
        } catch (error) {
          current.close();
          if (sync === current) sync = undefined;
          throw error;
        }
      } else throw Error('Invalid action');
    } finally {
      busy = false;
    }
  };
}

// Each pairing owns its listener, transfer state and screen stream. Closing one
// phone must never interrupt another phone's connection.
export function wirelessBridge(win, dialog, create = () => wirelessSession(win, dialog)) {
  const sessions = new Map();
  const close = () => {
    for (const session of sessions.values()) void session('close');
    sessions.clear();
  };
  win.on('close', close);
  win.webContents.on('render-process-gone', close);
  win.webContents.on('did-navigate', close);
  return async (action, value, id = 'default') => {
    if (action === 'devices')
      return (await cablePhones()).map(({ name, serial }) => ({ name, serial }));
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id))
      throw Error('Invalid session');
    if (action === 'close') {
      const session = sessions.get(id);
      sessions.delete(id);
      return session?.('close');
    }
    let session = sessions.get(id);
    if (!session) {
      if (!['open', 'usb'].includes(action) || sessions.size >= 12) throw Error('Unavailable');
      session = create();
      sessions.set(id, session);
    }
    return session(action, value);
  };
}
