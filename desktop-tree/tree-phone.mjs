import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function phonePanel(win, portable, launch = spawn) {
  let child;
  let generation = 0;
  function close() {
    generation++;
    child?.stdin.end();
    child = undefined;
  }
  return {
    close,
    resize(width) {
      if (Number.isInteger(width) && width > 0 && width <= 4096)
        child?.stdin.write(String(width) + '\n');
    },
    async open(id, volume, help, left, openLabel = '', sendLabel = '', labels = {}) {
      if (!Number.isInteger(left) || left < 1 || left > 4096 || typeof help !== 'string')
        return false;
      close();
      const ticket = generation;
      const devices = await portable('devices');
      if (ticket !== generation || win.isDestroyed()) return true;
      const device = devices.find(row => row.id === id && row.volume === volume);
      if (!device) return false;
      const exe = fileURLToPath(new URL('./vendor/phone/PhonePane.exe', import.meta.url));
      const proc = launch(exe, [], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
        env: {
          ...process.env,
          RF_LABELS: JSON.stringify(labels),
          RF_ID: id,
          RF_VOLUME: volume,
          RF_NAME: device.name,
          RF_HELP: help,
          RF_OPEN: openLabel,
          RF_SEND: sendLabel,
          RF_HWND: win.getNativeWindowHandle().readBigUInt64LE().toString(),
          RF_LEFT: String(left),
        },
      });
      child = proc;
      proc.stdin.on('error', () => {});
      return new Promise(resolve => {
        const timeout = setTimeout(() => {
          if (child !== proc) resolve(true);
          else {
            resolve(false);
            close();
          }
        }, 15000);
        let ready = false;
        createInterface({ input: proc.stdout }).on('line', line => {
          if (line === 'ready') {
            ready = true;
            clearTimeout(timeout);
          }
          if (ready && line === 'send' && ticket === generation) resolve('send');
        });
        const done = () => {
          clearTimeout(timeout);
          if (child === proc) child = undefined;
          resolve(ready || ticket !== generation);
        };
        proc.once('error', done);
        proc.once('exit', done);
      });
    },
  };
}
