import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const endpointPattern = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/;

export function encodeRemoteInvitation(endpoint, secret) {
  return (
    'RFILE2.' +
    Buffer.from(JSON.stringify({ endpoint, key: secret.toString('hex') })).toString('base64url')
  );
}

export function decodeRemoteInvitation(code) {
  const data = typeof code === 'string' && /^RFILE2\.([A-Za-z0-9_-]{1,640})$/.exec(code.trim());
  if (!data) throw Error('Invalid Internet invitation');
  const { endpoint, key } = JSON.parse(Buffer.from(data[1], 'base64url'));
  if (
    typeof endpoint !== 'string' ||
    !endpointPattern.test(endpoint) ||
    typeof key !== 'string' ||
    !/^[a-f\d]{64}$/.test(key)
  )
    throw Error('Invalid Internet invitation');
  return { endpoint, secret: Buffer.from(key, 'hex') };
}

export function sealPairing(secret, context, payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secret, iv);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function openPairing(secret, context, message) {
  if (typeof message !== 'string' || !/^[A-Za-z0-9_-]{39,64000}$/.test(message)) {
    throw Error('Invalid encrypted pairing message');
  }
  const packet = Buffer.from(message, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', secret, packet.subarray(0, 12));
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(packet.subarray(12, 28));
  return JSON.parse(Buffer.concat([cipher.update(packet.subarray(28)), cipher.final()]));
}

export async function redeemRemoteInvitation(code, deviceID, phase) {
  const { endpoint, secret } = decodeRemoteInvitation(code);
  const nonce = randomBytes(16).toString('hex');
  const response = await fetch(endpoint + '/pair', {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      envelope: sealPairing(secret, 'rfile-request', { deviceID, nonce, phase }),
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error('Internet invitation rejected');
  const reader = response.body?.getReader();
  if (!reader) throw Error('Missing pairing response');
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 65536) throw Error('Pairing response too large');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const { envelope } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return openPairing(secret, 'rfile-reply:' + nonce, envelope);
}

export function openPairingTunnel(port) {
  const binary = join(
    import.meta.dirname,
    process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
  );
  return new Promise((resolve, reject) => {
    const child = spawn(
      binary,
      ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', 'http://127.0.0.1:' + port],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }
    );
    const stop = () => child.kill();
    const fail = () => {
      clearTimeout(timer);
      stop();
      reject(Error('Could not open the Internet invitation'));
    };
    const timer = setTimeout(fail, 30000);
    let log = '';
    let checking = false;
    let closed = false;
    child.once('exit', () => {
      closed = true;
    });
    child.once('error', fail).once('exit', fail);
    child.stderr.on('data', async chunk => {
      log = (log + chunk).slice(-8192);
      const endpoint = log.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0];
      if (!endpoint || checking || !log.includes('Registered tunnel connection')) return;
      checking = true;
      while (!closed) {
        const check = await fetch(endpoint + '/ready', {
          redirect: 'error',
          signal: AbortSignal.timeout(2000),
        }).catch(() => undefined);
        if (check?.status === 204 && check.headers.get('X-RFile-Pairing') === '1') {
          clearTimeout(timer);
          resolve({
            endpoint,
            stop,
            get active() {
              return !closed;
            },
          });
          return;
        }
        await check?.body?.cancel().catch(() => {});
        await delay(750);
      }
    });
  });
}
