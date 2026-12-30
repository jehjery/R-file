import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createMtpDrives, mtpVolumes } from './linux-mtp.mjs';

const listing = `
Volume(0): Redmi Turbo
  activation_root=mtp://Xiaomi_Redmi_123/
Volume(1): Flash drive
  activation_root=file:///media/test/flash
Mount(0): Pixel -> mtp://%5Busb%3A001%2C004%5D/
Mount(1): Network -> smb://example/share/
Volume(2): Broken
  activation_root=mtp://bad%2Fpath/
`;

test('discovers mounted and unmounted MTP volumes, including escaped hosts', () => {
  assert.deepEqual(
    [...mtpVolumes(listing)],
    [
      ['Xiaomi_Redmi_123', { label: 'Redmi Turbo', uri: 'mtp://Xiaomi_Redmi_123', mounted: false }],
      ['[usb:001,004]', { label: 'Pixel', uri: 'mtp://%5Busb%3A001%2C004%5D', mounted: true }],
    ]
  );
});

test('automounts MTP only, exposes actual mount paths and removes unplugged devices', async () => {
  const calls = [];
  let attached = true;
  const mount = 'mtp:host=Xiaomi_Redmi_123';
  const other = 'mtp:host=%5Busb%3A001%2C004%5D';
  const directory = join('runtime', 'gvfs');
  const scan = createMtpDrives(
    directory,
    async args => {
      calls.push(args);
      return { stdout: attached ? listing : '' };
    },
    async () => [mount, other, 'smb:host=server']
  );
  const first = scan();
  assert.equal(scan(), first);
  assert.deepEqual(await first, [
    { path: join(directory, mount), label: 'Redmi Turbo', id: 'Xiaomi_Redmi_123' },
    { path: join(directory, other), label: 'Pixel', id: '[usb:001,004]' },
  ]);
  assert.deepEqual(calls, [
    ['mount', '-li'],
    ['mount', 'mtp://Xiaomi_Redmi_123'],
  ]);
  attached = false;
  assert.deepEqual(await scan(), []);
});
