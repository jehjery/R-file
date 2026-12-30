import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listenWireless } from './tree-wireless.mjs';

const adbExe =
  process.platform === 'win32'
    ? fileURLToPath(new URL('./vendor/phone/adb.exe', import.meta.url))
    : 'adb';
function adb(args, stdin, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      adbExe,
      args,
      { windowsHide: true, signal, timeout: signal ? 0 : 8000 },
      (err, stdout) => {
        if (err) reject(Error('USB unavailable'));
        else resolve(stdout.trim());
      }
    );
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  });
}

// Never pick the first transport: wireless debugging and emulators may also appear here.
export async function cablePhones(run = adb) {
  const lines = (await run(['devices', '-l'])).split(/\r?\n/);
  const rows = await Promise.all(
    lines.map(async line => {
      const serial = /^([a-zA-Z0-9_-]{4,128})\s+device\b/.exec(line)?.[1];
      if (!serial || /^emulator-|^adb-.*_adb-tls/i.test(serial)) return;
      try {
        const prefix = ['-s', serial, 'shell'];
        const usb = await run([...prefix, 'dumpsys', 'usb']);
        if (!/^\s*connected=true\s*$/m.test(usb) || !/^\s*configured=true\s*$/m.test(usb)) return;
        for (const pkg of ['com.rclone.manager', 'com.rclone.manager.wireless']) {
          const component = pkg + '/com.rclone.manager.UsbConnect';
          const resolved = await run([
            ...prefix,
            'cmd',
            'package',
            'resolve-activity',
            '--brief',
            '-n',
            component,
          ]);
          if (
            !resolved
              .split(/\r?\n/)
              .some(item => item === component || item === pkg + '/.UsbConnect')
          )
            continue;
          const name = await run([...prefix, 'getprop', 'ro.product.marketname']);
          return {
            serial,
            name: name || line.match(/\bmodel:(\S+)/)?.[1]?.replaceAll('_', ' ') || 'Android',
            component,
          };
        }
      } catch {
        return;
      }
    })
  );
  return rows.filter(Boolean);
}

export async function openCable(
  serial,
  valid,
  run = adb,
  listen = listenWireless,
  automatic = false
) {
  const phone = (await cablePhones(run)).find(item => item.serial === serial);
  if (!phone || !valid()) throw Error('Disconnected');
  const link = await listen('127.0.0.1', automatic ? 60000 : 600000);
  const prefix = ['-s', phone.serial];
  try {
    const fields = link.qr.split('|');
    // tcp:0 allocates a fresh phone port. With --no-rebind, ADB 37.0.4
    // rejects its own reverse connection and terminates the host daemon.
    const port = await run([...prefix, 'reverse', 'tcp:0', 'tcp:' + fields[2]]);
    if (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535)
      throw Error('USB unavailable');
    link.closedPromise.then(() =>
      run([...prefix, 'reverse', '--remove', 'tcp:' + port]).catch(() => {})
    );
    fields[2] = port;
    if (!valid() || link.closed) throw Error('Disconnected');
    // Pass the ephemeral invitation on stdin, never in process arguments or a file.
    const output = await run(
      [...prefix, 'shell', '-T', 'sh'],
      'am start -n ' +
        phone.component +
        " --es invite '" +
        fields.join('|') +
        "'" +
        (automatic ? ' --ez auto_usb true' : '') +
        '\n'
    );
    if (!/Starting: Intent/.test(output) || /Error:|Exception|Warning:/.test(output))
      throw Error('Cannot start R-file');
    const watch = new AbortController();
    run([...prefix, 'wait-for-disconnect'], undefined, watch.signal).then(
      () => link.close(),
      () => {
        if (!watch.signal.aborted) link.close();
      }
    );
    link.closedPromise.then(() => watch.abort());
    return link;
  } catch (error) {
    link.close();
    throw error;
  }
}
