import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { wirelessBridge } from './tree-wireless-transfer.mjs';

test('pairings have independent lifetimes and closing the window closes all', async () => {
  const win = new EventEmitter();
  win.webContents = new EventEmitter();
  const sessions = [];
  const wire = wirelessBridge(win, {}, () => {
    const calls = [];
    sessions.push(calls);
    return async (action, value) => {
      calls.push([action, value]);
      return calls.length;
    };
  });
  await wire('open', 'a', 'phone-a');
  await wire('usb', 'b', 'phone-b');
  win.webContents.emit('did-start-loading');
  await wire('close', undefined, 'phone-a');
  await wire('status', undefined, 'phone-b');
  assert.deepEqual(
    sessions[0].map(c => c[0]),
    ['open', 'close']
  );
  assert.deepEqual(
    sessions[1].map(c => c[0]),
    ['usb', 'status']
  );
  win.emit('close');
  assert.deepEqual(
    sessions[1].map(c => c[0]),
    ['usb', 'status', 'close']
  );
  await assert.rejects(wire('status', undefined, 'phone-b'));
  await assert.rejects(wire('open', undefined, '../bad'));
});
