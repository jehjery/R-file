import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cablePhones, openCable } from './tree-usb-link.mjs';
const component = 'com.rclone.manager.wireless/com.rclone.manager.UsbConnect';
function deviceFixture() {
  const calls = [];
  let close;
  const closedPromise = new Promise(resolve => {
    close = resolve;
  });
  const listen = async (address, ttl) => {
    assert.equal(ttl, 600000);
    assert.equal(address, '127.0.0.1');
    return { qr: 'RFILE1|127.0.0.1|32345|pin|code', close, closedPromise };
  };
  const run = async (args, stdin, signal) => {
    if (args.includes('wait-for-disconnect'))
      return new Promise(resolve => signal.addEventListener('abort', resolve));
    calls.push({ args, stdin });
    if (args[0] === 'devices')
      return 'List of devices attached\nemulator-5554 device\n192.168.1.4:4455 device\ncable1 unauthorized\ncable2 device model:Redmi\ncable3 device model:Other';
    if (args[1] === 'cable3') return 'connected=false\nconfigured=true';
    assert.equal(args[1], 'cable2');
    if (args[3] === 'dumpsys') return ' connected=true\n configured=true';
    if (args.includes('resolve-activity'))
      return args.at(-1) === component ? component : 'No activity found';
    if (args[3] === 'getprop') return 'Redmi';
    if (args.includes('tcp:0')) {
      assert.deepEqual(args, ['-s', 'cable2', 'reverse', 'tcp:0', 'tcp:32345']);
      return '55321';
    }
    if (args.includes('--remove')) return '';
    if (stdin) return 'Starting: Intent';
    assert.fail();
  };
  return { run, listen, calls };
}
test('only lists configured USB devices with the correct app entry point', async () => {
  const { run } = deviceFixture();
  assert.deepEqual(await cablePhones(run), [{ serial: 'cable2', component, name: 'Redmi' }]);
  assert.deepEqual(await cablePhones(async () => ''), []);
});
test('binds the selected device only, sends invitation on stdin and removes its own mapping', async () => {
  const { run, listen, calls } = deviceFixture();
  const link = await openCable('cable2', () => true, run, listen);
  const invite = calls.at(-1);
  assert.match(invite.stdin, /127\.0\.0\.1\|55321\|pin\|code/);
  assert.ok(!invite.args.join(' ').includes('code'));
  link.close();
  await link.closedPromise;
  assert.deepEqual(calls.at(-1).args, ['-s', 'cable2', 'reverse', '--remove', 'tcp:55321']);
});
test('never substitutes another phone for disconnected or cancelled choices', async () => {
  const { run, listen, calls } = deviceFixture();
  await assert.rejects(openCable('cable1', () => true, run, listen));
  await assert.rejects(openCable('cable2', () => false, run, listen));
  assert.ok(!calls.some(call => call.args.includes('reverse')));
});

test('unplug closes the session immediately', async () => {
  const { run, listen, calls } = deviceFixture();
  const link = await openCable(
    'cable2',
    () => true,
    (args, ...other) =>
      args.includes('wait-for-disconnect') ? Promise.resolve() : run(args, ...other),
    listen
  );
  await link.closedPromise;
  assert.ok(calls.at(-1).args.includes('--remove'));
});

test('automatic USB requests use a short invitation and request pairing without taps', async () => {
  const { run, calls } = deviceFixture();
  let close;
  const closedPromise = new Promise(resolve => {
    close = resolve;
  });
  const listen = async (_address, ttl) => {
    assert.equal(ttl, 60000);
    return { qr: 'RFILE1|127.0.0.1|32345|pin|code', close, closedPromise };
  };
  const link = await openCable('cable2', () => true, run, listen, true);
  assert.match(calls.at(-1).stdin, / --ez auto_usb true\n$/);
  link.close();
  await link.closedPromise;
});
