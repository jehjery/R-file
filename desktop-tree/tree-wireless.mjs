import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { randomBytes, X509Certificate } from 'node:crypto';
import { createServer } from 'node:tls';
import { fileURLToPath } from 'node:url';

const local = ip => /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
export function lanAddresses(networks = networkInterfaces()) {
  return Object.entries(networks)
    .sort(([a], [b]) => Number(/wi-?fi/i.test(b)) - Number(/wi-?fi/i.test(a)))
    .flatMap(([, rows]) => rows)
    .filter(r => r.family === 'IPv4' && !r.internal && local(r.address))
    .map(r => r.address);
}

// A short-lived certificate and one-use capability are only ever held in memory.
async function identity(linuxHelper = fileURLToPath(new URL('./rfile-lan', import.meta.url))) {
  if (process.platform === 'linux') {
    const { stdout } = await promisify(execFile)(linuxHelper, ['phone-identity'], {
      timeout: 5000,
    });
    const { key, cert } = JSON.parse(stdout);
    return { key, cert, pin: fingerprint(cert) };
  }
  const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const { stdout } = await promisify(execFile)(
    ps,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference='Stop'
$key=[System.Security.Cryptography.RSA]::Create(2048)
$req=[System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=R-file Wireless',$key,[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
$cert=$req.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5),[DateTimeOffset]::UtcNow.AddHours(2))
[Convert]::ToBase64String($cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx,''))
[Convert]::ToBase64String($cert.RawData)
$cert.Dispose()
$key.Dispose()`,
    ],
    { windowsHide: true, timeout: 15000 }
  );
  const [key, cert] = stdout.trim().split(/\r?\n/);
  return {
    pfx: Buffer.from(key, 'base64'),
    passphrase: '',
    pin: fingerprint(Buffer.from(cert, 'base64')),
  };
}

function fingerprint(cert) {
  return new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase();
}

export async function listenWireless(address, ttl = 180000, linuxHelper) {
  const usb = address === '127.0.0.1';
  let resolveClose;
  const closedPromise = new Promise(resolve => {
    resolveClose = resolve;
  });
  if (!usb && !lanAddresses().includes(address)) throw Error('LAN unavailable');
  const { pin, ...credentials } = await identity(linuxHelper);
  const secret = randomBytes(24).toString('base64url');
  let socket,
    hello,
    display = 0,
    nextDisplay = 0,
    onFrame,
    needsKey = true,
    waiter,
    counter = 0,
    watch,
    update,
    closed = false;
  const frames = [];
  const clients = new Set(),
    pending = new Map();
  const server = createServer({
    ...credentials,
    minVersion: 'TLSv1.2',
    handshakeTimeout: 5000,
  });
  server.maxConnections = 5;
  const expiry = setTimeout(close, ttl);
  const ping = setInterval(() => {
    if (socket && !socket.destroyed) send({ type: 'ping' });
  }, 5000);
  function close() {
    if (closed) return;
    closed = true;
    resolveClose();
    clearTimeout(expiry);
    clearInterval(ping);
    server.close();
    for (const peer of clients) peer.destroy();
    waiter?.(null);
    onFrame?.(null);
    frames.length = 0;
    for (const p of pending.values()) p.reject(Error('Disconnected'));
    pending.clear();
    watch = update = undefined;
  }
  function send(msg) {
    if (closed || !socket || socket.destroyed) throw Error('Disconnected');
    socket.write(JSON.stringify(msg) + '\n');
  }
  function receive(peer, line) {
    const msg = JSON.parse(line);
    if (!socket) {
      if (closed || msg.type !== 'hello' || msg.secret !== secret) return peer.destroy();
      socket = peer;
      hello = {
        name: String(msg.name).slice(0, 90),
        control: msg.control === true,
        ...(msg.appOnly === true ? { appOnly: true } : {}),
        folder: String(msg.folder || '').slice(0, 255),
        manual: msg.manual === true,
        ...(msg.sizes === true && msg.folder ? { sizes: true } : {}),
        ...(msg.localPaste === true && msg.folder ? { localPaste: true } : {}),
        ...(msg.liveFiles === true && msg.folder ? { liveFiles: true } : {}),
        ...(msg.syncWatch === true && msg.folder ? { syncWatch: true } : {}),
        ...(msg.rangeRead === true && msg.folder ? { rangeRead: true } : {}),
      };
      server.close();
      clearTimeout(expiry);
      for (const other of clients) if (other !== peer) other.destroy();
      socket.setTimeout(0);
      socket.setKeepAlive(true, 15000);
      socket.write('OK\n');
      waiter?.(hello);
    } else if (peer === socket && msg.type === 'pong' && typeof msg.control === 'boolean') {
      hello.control = msg.control;
      hello.appOnly = msg.appOnly === true;
    } else if (peer === socket && msg.type === 'screen' && msg.id === display) {
      resetDisplay();
    } else if (peer === socket && msg.type === 'frame') {
      if (!display || (hello.manual && msg.id !== display)) return;
      if (
        typeof msg.data !== 'string' ||
        msg.data.length > 2097152 ||
        !Number.isSafeInteger(msg.time)
      )
        return peer.destroy();
      // Drop a stale chain instead of queuing a delayed screen. Resume at the next key frame.
      if (frames.length >= 4) {
        frames.length = 0;
        needsKey = true;
      }
      if (needsKey && msg.key !== true) return;
      needsKey = false;
      const packet = {
        key: msg.key === true,
        time: msg.time,
        data: Buffer.from(msg.data, 'base64'),
      };
      if (onFrame) {
        onFrame(packet);
        onFrame = undefined;
      } else frames.push(packet);
    } else if (peer === socket && msg.type === 'listing' && watch && msg.id === watch.id) {
      // Retain only the most recent snapshot for this view. Never use this
      // cache to decide whether to overwrite, delete or sync files.
      if (msg.error) update = { path: watch.path, error: true };
      else if (
        Array.isArray(msg.rows) &&
        msg.rows.every(
          r =>
            r &&
            typeof r.name === 'string' &&
            r.name &&
            !/[\\/\x00]/.test(r.name) &&
            !r.name.startsWith('.') &&
            typeof r.dir === 'boolean' &&
            Number.isSafeInteger(r.size) &&
            Number.isSafeInteger(r.time)
        )
      )
        update = { path: watch.path, rows: msg.rows };
    } else if (peer === socket && msg.type === 'file') {
      const p = pending.get(msg.id);
      if (p) msg.error ? p.reject(Error('File transfer failed')) : p.resolve(msg);
    }
  }
  function resetDisplay() {
    display = 0;
    frames.length = 0;
    needsKey = true;
    onFrame?.(null);
    onFrame = undefined;
  }
  server.on('secureConnection', peer => {
    if (closed || socket || (usb ? peer.remoteAddress !== address : !local(peer.remoteAddress)))
      return peer.destroy();
    clients.add(peer);
    peer.on('error', () => peer.destroy());
    peer.once('close', () => {
      clients.delete(peer);
      if (socket === peer) close();
    });
    peer.setTimeout(6000, () => peer.destroy());
    peer.setNoDelay();
    peer.setEncoding('utf8');
    let buffer = '';
    peer.on('data', part => {
      buffer += part;
      if (buffer.length > (peer === socket ? 8388608 : 16384)) return peer.destroy();
      try {
        for (let i; (i = buffer.indexOf('\n')) !== -1;) {
          receive(peer, buffer.slice(0, i));
          buffer = buffer.slice(i + 1);
        }
      } catch {
        peer.destroy();
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', err => {
      close();
      reject(err);
    });
    server.listen(0, address, resolve);
  });
  return {
    closedPromise,
    qr: ['RFILE1', address, server.address().port, pin, secret].join('|'),
    close,
    get closed() {
      return closed;
    },
    wait: () =>
      closed
        ? null
        : (hello ??
          new Promise(resolve => {
            waiter = resolve;
          })),
    screen(enable) {
      if (closed || !hello || typeof enable !== 'boolean') throw Error('Disconnected');
      resetDisplay();
      if (enable) display = ++nextDisplay;
      if (hello.manual) send({ type: 'screen', id: display });
    },
    frame() {
      if (closed || !display || onFrame) return null;
      return (
        frames.shift() ??
        new Promise(resolve => {
          onFrame = resolve;
        })
      );
    },
    gesture(data) {
      if (
        !display ||
        closed ||
        !hello?.control ||
        !Array.isArray(data) ||
        data.length !== 5 ||
        !data.every(Number.isFinite)
      )
        return;
      const [x, y, u, v, ms] = data;
      if ([x, y, u, v].every(n => n >= 0 && n <= 1))
        send({ type: 'tap', id: display, x, y, u, v, ms });
    },
    takeListing() {
      const result = update;
      update = undefined;
      return result;
    },
    unwatch() {
      if (watch && !closed) send({ type: 'unwatch' });
      watch = update = undefined;
    },
    async file(action, path, extra = {}) {
      if (!hello?.folder || pending.size >= 3) throw Error('Files unavailable');
      const id = ++counter;
      if (action === 'list' && extra.watch && hello.liveFiles) {
        watch = { id, path };
        update = undefined;
      }
      let timer;
      try {
        return await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(Error('Timed out')), 120000);
          pending.set(id, { resolve, reject });
          send({ ...extra, type: 'file', action, path, id });
        });
      } finally {
        clearTimeout(timer);
        pending.delete(id);
      }
    },
  };
}
