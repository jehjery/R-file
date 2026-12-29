import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { phonePanel } from './tree-phone.mjs';

const win = { isDestroyed: () => false, getNativeWindowHandle: () => Buffer.alloc(8, 1) };
const device = { name: 'Redmi', id: 'usb', volume: 'Dữ liệu' };
test('wireless pseudo devices cannot start adb', async () => {
  const panel = phonePanel(
    win,
    async () => [device],
    () => assert.fail()
  );
  assert.equal(await panel.open('android-wifi', 'Wi-Fi', '', 280), false);
});

test('only embeds a connected volume with valid bounds, then releases it', async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
  });
  let count = 0;
  const panel = phonePanel(
    win,
    async () => [device],
    (exe, args, { env }) => {
      count++;
      assert.equal(env.RF_VOLUME, device.volume);
      assert.equal(env.RF_LEFT, '285');
      queueMicrotask(() => {
        child.stdout.write('ready\nsend\n');
      });
      return child;
    }
  );
  for (const left of [null, 0, NaN, 10000])
    assert.equal(await panel.open('usb', device.volume, '', left), false);
  assert.equal(await panel.open('unknown', device.volume, '', 285), false);
  assert.equal(await panel.open('usb', device.volume, '', 285), 'send');
  assert.equal(count, 1);
  panel.close();
  assert.ok(child.stdin.writableEnded);
});
test('sidebar navigation cancels pending USB enumeration', async () => {
  const panel = phonePanel(
    win,
    async () => [device],
    () => assert.fail()
  );
  const opened = panel.open('usb', device.volume, '', 285);
  panel.close();
  assert.equal(await opened, true);
});
test('missing native helper allows the file browser fallback', async () => {
  const panel = phonePanel(
    win,
    async () => [device],
    () => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
      });
      queueMicrotask(() => child.emit('error', Error()));
      return child;
    }
  );
  assert.equal(await panel.open('usb', device.volume, '', 285), false);
});
