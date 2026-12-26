import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createDeviceSync } from './tree-sync.mjs';

const [previous, directory, ...files] = process.argv.slice(2);
const windows = process.platform === 'win32';
const base = windows
  ? process.env.APPDATA
  : process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
const state = join(base, 'RClone Manager Tree', 'device-sync');
await access(join(state, 'config.xml'));
const sync = createDeviceSync({
  state,
  root: join(homedir(), 'R-File Sync'),
  binary: join(import.meta.dirname, 'vendor', 'syncthing', windows ? 'syncthing.exe' : 'syncthing'),
});
try {
  const path = resolve(directory);
  const id = await sync.bindFiles(previous, path, files);
  console.log(id, path, files);
} finally {
  await sync.stop();
}
