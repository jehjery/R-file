import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { watch, statSync, mkdirSync, openSync, readSync, closeSync } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { join, basename, dirname, extname, relative } from 'node:path';
const run = promisify(execFile),
  shares = new Map();
const windows = process.platform === 'win32';
const bin = windows ? join(process.env.SystemRoot, 'System32') : '/usr/bin';
const localFile = file =>
  typeof file === 'string' &&
  !file.includes('\0') &&
  (windows ? /^[a-z]:[\\/]/i.test(file) : file.startsWith('/'));
export async function extract(file) {
  const fd = openSync(file, 'r'),
    buf = Buffer.alloc(4);
  try {
    readSync(fd, buf, 0, 4, 0);
  } finally {
    closeSync(fd);
  }
  const zip = buf.toString('hex').startsWith('504b');
  if (!zip && !/\.(7z|rar|tar|tgz|gz|bz2|xz|zst)$/i.test(file)) throw Error('format');
  const base = join(dirname(file), basename(file) + ' - Extracted');
  let dest = base;
  for (let i = 2; ; i++) {
    try {
      mkdirSync(dest);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST' || i > 100) throw e;
      dest = base + ' (' + i + ')';
    }
  }
  if (windows && zip)
    await run(
      join(bin, 'WindowsPowerShell/v1.0/powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.IO.Compression.FileSystem;[IO.Compression.ZipFile]::ExtractToDirectory($env:TREE_SRC,$env:TREE_DST)",
      ],
      {
        windowsHide: true,
        env: { ...process.env, TREE_SRC: file, TREE_DST: dest },
      }
    );
  else
    await run(
      join(bin, windows ? 'tar.exe' : 'bsdtar'),
      ['-xkf', file, '-C', dest, '--no-same-owner'],
      { windowsHide: true }
    );
  return dest;
}
function fileHandler(file, original) {
  return async (q, r) => {
    const deny = () => r.writeHead(404).end();
    let handle;
    try {
      handle = await open(file, 'r');
      const s = await handle.stat({ bigint: true });
      if (
        !s.isFile() ||
        s.ino !== original.ino ||
        s.dev !== original.dev ||
        s.mtimeNs !== original.mtimeNs ||
        s.size !== original.size
      )
        return deny();
      const size = Number(s.size),
        range = q.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
      const start = range ? Number(range[1]) : 0,
        end = range?.[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
      if (range && (start > end || start >= size))
        return r.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
      const type = {
        '.mp4': 'video/mp4',
        '.mp3': 'audio/mpeg',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png',
        '.pdf': 'application/pdf',
        '.txt': 'text/plain; charset=utf-8',
      }[extname(file).toLowerCase()];
      r.writeHead(range ? 206 : 200, {
        'Content-Type': type || 'application/octet-stream',
        'Content-Disposition':
          (type ? 'inline' : 'attachment') +
          "; filename*=UTF-8''" +
          encodeURIComponent(basename(file)),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex',
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        ...(range ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + size } : {}),
      });
      if (!size || q.method === 'HEAD') return r.end();
      const stream = handle.createReadStream({ start, end });
      handle = undefined;
      stream.on('error', () => r.destroy());
      r.on('close', () => stream.destroy());
      stream.pipe(r);
    } catch {
      if (!r.headersSent) deny();
      else r.destroy();
    } finally {
      if (handle) await handle.close().catch(() => {});
    }
  };
}

export async function fileServer(files, key) {
  const entries = [];
  async function add(path, name, selected = false) {
    if (entries.length >= 5000) throw Error('Too many entries');
    const stat = await lstat(path, { bigint: true });
    if (stat.isFile()) {
      entries.push({ name, handler: fileHandler(path, stat) });
    } else if (stat.isDirectory()) {
      entries.push({ name: name + '/' });
      const dir = await opendir(path);
      for await (const child of dir) {
        if (child.isFile() || child.isDirectory()) {
          const childPath = join(path, child.name);
          if (relative(childPath, await realpath(childPath)) === '') {
            await add(childPath, name + '/' + child.name);
          }
        }
      }
    } else if (selected) {
      throw Error('Select a regular file or folder');
    }
  }
  for (const file of files) {
    if ((await lstat(file)).isSymbolicLink()) throw Error('Select a regular file or folder');
    await add(await realpath(file), basename(file), true);
  }
  const base = '/' + key;
  const escape = text =>
    text.replace(
      /[&<>"']/g,
      character =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;',
        })[character]
    );
  const index =
    entries.length !== 1 || !entries[0].handler
      ? "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>" +
        '<title>R-file</title><main><h1>R-file</h1><ul>' +
        entries
          .map(({ name, handler }, i) =>
            handler
              ? `<li><a href="${base}/${i}" download>${escape(name)}</a></li>`
              : `<li>${escape(name)}</li>`
          )
          .join('') +
        '</ul></main>'
      : '';
  return createServer((request, response) => {
    if (!['GET', 'HEAD'].includes(request.method)) return response.writeHead(404).end();
    if (request.url === base) {
      if (!index) return void entries[0].handler(request, response);
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex',
      });
      return response.end(request.method === 'HEAD' ? undefined : index);
    }
    const offset = request.url.startsWith(base + '/') ? request.url.slice(base.length + 1) : '';
    const handler = index && /^\d{1,4}$/.test(offset) && entries[Number(offset)]?.handler;
    return handler ? void handler(request, response) : response.writeHead(404).end();
  });
}

export async function share(files, res) {
  const key = randomBytes(32).toString('hex'),
    server = await fileServer(files, key);
  if (res.destroyed) return;
  await new Promise((ok, bad) => server.once('error', bad).listen(0, '127.0.0.1', ok));
  const child = spawn(
    join(import.meta.dirname, windows ? 'cloudflared.exe' : 'cloudflared'),
    [
      'tunnel',
      '--no-autoupdate',
      '--protocol',
      'http2',
      '--url',
      'http://127.0.0.1:' + server.address().port,
    ],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }
  );
  let ready = false,
    closed = false;
  const stop = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    shares.delete(key);
    server.close();
    server.closeAllConnections();
    child.kill();
    if (!ready && !res.destroyed) res.writeHead(502).end();
  };
  let timer = setTimeout(stop, 35000);
  shares.set(key, stop);
  child.on('error', stop).on('exit', stop);
  res.on('close', () => {
    if (!res.writableFinished) stop();
  });
  let log = '';
  child.stderr.on('data', d => {
    log = (log + d).slice(-32768);
    const url = log.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0];
    if (!ready && !closed && url && log.includes('Registered tunnel connection')) {
      ready = true;
      clearTimeout(timer);
      timer = setTimeout(stop, 3600000);
      res.end(JSON.stringify({ url: url + '/' + key }));
    }
  });
}
process.on('exit', () => {
  for (const stop of shares.values()) stop();
});
export async function route(req, res) {
  try {
    if (req.url.startsWith('/tree/watch?')) {
      const path = new URL(req.url, 'http://localhost').searchParams.get('path');
      let timer;
      const w = watch(path, () => {
        clearTimeout(timer);
        timer = setTimeout(() => res.write('data: refresh\n\n'), 250);
      });
      w.on('error', () => res.end());
      res.on('close', () => {
        clearTimeout(timer);
        w.close();
      });
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
      });
      res.write(': ok\n\n');
      return;
    }
    if (
      req.method !== 'POST' ||
      req.headers.origin !== 'http://127.0.0.1:19763' ||
      req.headers['content-type'] !== 'application/json'
    )
      throw Error();
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 262144) throw Error();
    }
    const { path, paths, key } = JSON.parse(body);
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/tree/revoke') {
      shares.get(key)?.();
      return res.end('{}');
    }
    if (req.url === '/tree/share') {
      const files = paths ?? [path];
      if (
        !Array.isArray(files) ||
        files.length < 1 ||
        files.length > 100 ||
        !files.every(localFile)
      )
        throw Error();
      return await share(files, res);
    }
    if (!localFile(path) || !statSync(path).isFile()) throw Error();
    if (req.url === '/tree/extract') return res.end(JSON.stringify({ dest: await extract(path) }));
    throw Error();
  } catch {
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
}
