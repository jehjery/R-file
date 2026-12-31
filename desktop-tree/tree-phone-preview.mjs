import { randomBytes } from 'node:crypto';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const mimeTypes = new Map(
  Object.entries({
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.bmp': 'image/bmp',
    '.ico': 'image/x-icon',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.m4v': 'video/mp4',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.opus': 'audio/ogg',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
    '.flac': 'audio/flac',
  })
);
const previews = new Map();

export async function openPhonePreview(peer, parts) {
  const name = parts.at(-1);
  const path = parts.join('/');
  const ranged = (await peer.wait?.())?.rangeRead;
  let size, time;
  if (ranged) {
    ({ size, time } = await peer.file('stat', path));
    if (!Number.isSafeInteger(time) || time < 0) throw Error('File unavailable');
  } else {
    // Older phones only expose metadata through a directory listing.
    const { rows } = await peer.file('list', parts.slice(0, -1).join('/'));
    size = rows.find(item => item.name === name && !item.dir)?.size;
  }
  if (peer.closed) throw Error('File unavailable');
  return registerPhonePreview(
    name,
    size,
    async (offset, count) => {
      const options = ranged ? { offset, count, size, time } : { offset };
      const { data } = await peer.file('read', path, options);
      if (ranged && (typeof data !== 'string' || Buffer.byteLength(data, 'base64') !== count))
        throw Error('File changed');
      return data;
    },
    peer
  );
}

export function registerPhonePreview(name, size, read, peer) {
  if (!Number.isSafeInteger(size) || size < 0) throw Error('File unavailable');
  for (const [id, preview] of previews) {
    if (preview.peer?.closed) previews.delete(id);
  }
  if (previews.size >= 32) previews.delete(previews.keys().next().value);
  const id = randomBytes(24).toString('hex');
  previews.set(id, { peer, read, name, size });
  return '/tree/phone-preview/' + id;
}

function contentRange(range, size) {
  if (!range) return [0, size - 1];
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || !size || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start < size && end >= start ? [start, end] : null;
}

export async function servePhonePreview(req, res) {
  const preview = previews.get(req.url.slice('/tree/phone-preview/'.length));
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
  if (!preview || preview.peer?.closed) return res.writeHead(404).end();
  const { read, name, size } = preview;
  const range = contentRange(req.headers.range, size);
  if (!range) return res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
  const [start, end] = range;
  const headers = {
    'Content-Type': mimeTypes.get(extname(name).toLowerCase()) ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start + 1,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
  if (req.headers.range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  const status = req.headers.range ? 206 : 200;
  if (req.method === 'HEAD' || !size) return res.writeHead(status, headers).end();

  async function* chunks() {
    for (let offset = start; offset <= end && !res.destroyed;) {
      const data = await read(offset, Math.min(196608, end - offset + 1));
      const buffer = Buffer.from(data, 'base64');
      const count = Math.min(buffer.length, end - offset + 1);
      if (!count || buffer.length > 196608) throw Error('Invalid read');
      offset += count;
      yield buffer.subarray(0, count);
    }
  }
  const body = chunks();
  try {
    const first = await body.next();
    if (res.destroyed) return;
    res.writeHead(status, headers);
    await pipeline(
      Readable.from(
        (async function* () {
          if (!first.done) yield first.value;
          yield* body;
        })()
      ),
      res
    );
  } catch {
    if (!res.headersSent && !res.destroyed) res.writeHead(502).end();
  } finally {
    await body.return();
  }
}
