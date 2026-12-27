import { createSocket } from 'node:dgram';
import { createServer, request } from 'node:http';
import { request as secureRequest } from 'node:https';
import { isIPv4 } from 'node:net';
import { connect } from 'node:tls';
import { once } from 'node:events';
import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { open, opendir, realpath, lstat } from 'node:fs/promises';
import { join, basename, relative, posix, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pipeline } from 'node:stream/promises';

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
const info = {
  alias: 'R-file',
  deviceType: 'desktop',
  version: '2.0',
  protocol: 'http',
  port: 53317,
  fingerprint: randomBytes(32).toString('hex'),
  download: false,
};
const group = '224.0.0.167';
const base = '/api/localsend/v2/';
const peers = new Map();
let lastReceiver, scan;
const local = ip => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
async function readJson(stream, limit = 1048576) {
  let length = 0;
  const data = [];
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > limit) throw Error('Too large');
    data.push(chunk);
  }
  return length ? JSON.parse(Buffer.concat(data).toString()) : {};
}

export function lanBroadcast(address, netmask) {
  if (!isIPv4(address) || !local(address) || !isIPv4(netmask)) return;
  const mask = netmask.split('.').map(Number);
  if (mask[3] >= 254) return;
  const target = address
    .split('.')
    .map((n, i) => Number(n) | (255 - mask[i]))
    .join('.');
  if (local(target) && target !== address) return target;
}

async function discover(addressHint, instance) {
  if (addressHint && (!isIPv4(addressHint) || !local(addressHint)))
    throw Error('Invalid LAN address');
  const found = new Map();
  function record(device, ip) {
    if (
      !local(ip) ||
      (addressHint && ip !== addressHint) ||
      device?.announce === true ||
      (instance && device?.rfileInstance === instance) ||
      device?.fingerprint === info.fingerprint ||
      !/^2\./.test(device?.version) ||
      typeof device.alias !== 'string' ||
      !device.alias.trim() ||
      !['https', 'http'].includes(device.protocol)
    )
      return;
    const port = device.port ?? 53317;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return;
    const fingerprint = String(device.fingerprint).replaceAll(':', '').toLowerCase();
    if (device.protocol === 'https' && !/^[a-f0-9]{64}$/.test(fingerprint)) return;
    if (found.size < 64)
      found.set(ip + ':' + port, {
        ip,
        port,
        alias: device.alias.slice(0, 64),
        mobile: device.deviceType === 'mobile',
        protocol: device.protocol,
        fingerprint,
      });
  }
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== base + 'register' || !local(req.socket.remoteAddress))
      return res.writeHead(404).end();
    try {
      record(await readJson(req, 8192), req.socket.remoteAddress);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(info));
    } catch {
      res.writeHead(400).end();
    }
  });
  const udp = createSocket({ type: 'udp4', reuseAddr: true });
  try {
    server.listen(0, '0.0.0.0');
    await once(server, 'listening');
    udp.bind(addressHint || instance ? 0 : 53317);
    await once(udp, 'listening');
    udp.on('message', (msg, remote) => {
      if (msg.length <= 8192 && local(remote.address)) {
        try {
          record(JSON.parse(msg.toString()), remote.address);
        } catch {
          /* Ignore malformed broadcasts. */
        }
      }
    });
    const message = Buffer.from(
      JSON.stringify({
        ...info,
        rfileInstance: instance,
        port: server.address().port,
        announce: true,
      })
    );
    const addresses = Object.values(networkInterfaces())
      .flat()
      .filter(n => n.family === 'IPv4' && !n.internal && local(n.address));

    if (!addressHint) udp.setBroadcast(true);
    const probe = async host =>
      new Promise(resolve => udp.send(message, 53317, host, () => resolve()));
    for (let attempt = 0; attempt < 2; attempt++) {
      if (addressHint) await probe(addressHint);
      else {
        for (const { address, netmask } of addresses) {
          try {
            if (!attempt && !instance) udp.addMembership(group, address);
            udp.setMulticastInterface(address);
            await probe(group);
          } catch {
            /* Broadcast is still possible without multicast. */
          }
          const broadcast = lanBroadcast(address, netmask);
          if (broadcast) await probe(broadcast);
        }
        await probe('255.255.255.255');
      }
      await delay(450);
      if (found.size) break;
      await delay(900);
    }

    // The receive panel can discover devices while a send dialog is still open.
    for (const [id, peer] of peers) {
      if (peer.expires < Date.now() || peers.size > 192) peers.delete(id);
    }
    return [...found.values()].map(peer => {
      const id = randomBytes(16).toString('hex');
      peers.set(id, { ...peer, expires: Date.now() + 120000 });
      return {
        id,
        alias: peer.alias,
        address: peer.ip + ' · ' + peer.protocol.toUpperCase(),
        mobile: peer.mobile,
        recent: peer.fingerprint === lastReceiver,
      };
    });
  } finally {
    server.close();
    server.closeAllConnections();
    udp.close();
  }
}

async function post(peer, endpoint, body, size, signal, headers) {
  const options = {
    signal,
    host: peer.ip,
    port: peer.port,
    path: base + endpoint,
    method: 'POST',
    headers: {
      'Content-Type': size === undefined ? 'application/json' : 'application/octet-stream',
      'Content-Length': size ?? body.length,
      ...headers,
    },
  };
  const secure = peer.protocol === 'https';
  if (secure) {
    // LocalSend uses self-signed certificates. Verify the advertised digest before writing data.
    options.createConnection = (_, done) => {
      const socket = connect({ host: peer.ip, port: peer.port, rejectUnauthorized: false });
      const failed = e => done(e);
      socket.once('error', failed);
      socket.setTimeout(10000, () => socket.destroy(Error('Timeout')));
      socket.once('secureConnect', () => {
        if (
          socket.getPeerCertificate().fingerprint256?.replaceAll(':', '').toLowerCase() !==
          peer.fingerprint
        )
          return socket.destroy(Error('Device changed'));
        socket.off('error', failed);
        done(null, socket);
      });
    };
  }
  const req = (secure ? secureRequest : request)(options);
  req.setTimeout(90000, () => req.destroy(Error('Timeout')));
  const reply = once(req, 'response');
  const send = size === undefined ? req.end(body) : pipeline(body, req, { signal });
  const [[res]] = await Promise.all([reply, send]);
  if (res.statusCode !== 200 && res.statusCode !== 204) {
    res.destroy();
    throw Error('Transfer refused');
  }
  return readJson(res);
}

export async function sendFiles(peer, paths, pin = '', progress, signal, instance, alias) {
  if (!peer || !/^\d{0,12}$/.test(pin)) throw Error('Invalid device or PIN');
  const files = {},
    sources = new Map(),
    names = new Set();
  async function add(path, name) {
    signal?.throwIfAborted();
    if (relative(path, await realpath(path)) || name.includes('\\') || /[\r\n]/.test(name))
      throw Error('Unsafe path');
    const stat = await lstat(path);
    if (stat.isDirectory()) {
      const dir = await opendir(path);
      for await (const item of dir) {
        if (item.isDirectory() || item.isFile())
          await add(join(path, item.name), name + '/' + item.name);
      }
    } else if (stat.isFile()) {
      if (names.has(name) || sources.size >= 5000) throw Error('Invalid selection');
      names.add(name);
      const id = String(sources.size);
      sources.set(id, { path, stat });
      files[id] = { id, fileName: name, size: stat.size, fileType: 'application/octet-stream' };
    }
  }
  for (const path of await localSendPaths(paths)) await add(path, basename(path));
  if (!sources.size) throw Error('No files');
  if (pin && peer.protocol !== 'https') throw Error('PIN requires HTTPS');
  const nonce = randomBytes(24).toString('hex');
  const {
    sessionId,
    files: tokens,
    proof,
  } = await post(
    peer,
    pin ? 'prepare-upload-pin' : 'prepare-upload',
    Buffer.from(
      JSON.stringify({
        info: instance
          ? {
              ...info,
              alias:
                alias ||
                'R-file ' +
                  (process.platform === 'win32' ? 'windows' : process.platform) +
                  ' ' +
                  instance.slice(0, 6),
            }
          : info,
        files,
      })
    ),
    undefined,
    signal,
    pin ? { 'X-Rfile-Challenge': nonce } : undefined
  );
  if (!sessionId || !tokens) throw Error('No session');
  if (pin) {
    const expected = createHmac('sha256', pin).update(nonce).digest('hex');
    if (
      typeof proof !== 'string' ||
      !/^[0-9a-f]{64}$/.test(proof) ||
      !timingSafeEqual(Buffer.from(expected), Buffer.from(proof))
    ) {
      await post(peer, 'pin-rejected', Buffer.alloc(0), undefined, signal, {
        'X-Rfile-Session': sessionId,
      }).catch(() => undefined);
      throw Error('PIN rejected');
    }
  }
  const accepted = Object.values(files).filter(
    f => typeof tokens[f.id] === 'string' && tokens[f.id]
  );
  const total = accepted.reduce((sum, f) => sum + f.size, 0);
  let sent = 0,
    bytes = 0,
    lastUpdate = 0;
  for (const [fileId, { path, stat }] of sources) {
    signal?.throwIfAborted();
    const token = tokens[fileId];
    if (typeof token !== 'string' || !token) continue;
    if (relative(path, await realpath(path))) throw Error('Path changed');
    const file = await open(path, 'r');
    try {
      const current = await file.stat();
      if (!current.isFile() || ['dev', 'ino', 'size', 'mtimeMs'].some(k => current[k] !== stat[k]))
        throw Error('File changed');
      const name = files[fileId].fileName;
      const report = () =>
        progress?.({ bytes, total, name, index: sent + 1, count: accepted.length });
      report();
      const stream = file.createReadStream({ autoClose: false, end: Math.max(0, stat.size - 1) });
      async function* chunks() {
        for await (const chunk of stream) {
          yield chunk;
          bytes += chunk.length;
          if (Date.now() - lastUpdate >= 100) {
            lastUpdate = Date.now();
            report();
          }
        }
      }
      await post(
        peer,
        'upload?' + new URLSearchParams({ sessionId, fileId, token }),
        chunks(),
        stat.size,
        signal
      );
      report();
      sent++;
    } finally {
      await file.close();
    }
  }
  return sent === sources.size;
}

export async function localSend(id, paths, pin, progress, signal, addressHint, instance, alias) {
  if (!id)
    return (scan ??= discover(addressHint, instance).finally(() => {
      scan = undefined;
    }));
  const peer = peers.get(id);
  if (!peer || Date.now() > peer.expires) return false;
  const ok = await sendFiles(peer, paths, pin, progress, signal, instance, alias);
  if (ok) lastReceiver = peer.fingerprint;
  return ok;
}
