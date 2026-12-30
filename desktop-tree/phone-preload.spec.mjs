import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const preload = readFileSync(new URL('./preload.cjs', import.meta.url), 'utf8');

for (const platform of ['linux', 'win32', 'darwin']) {
  test(`phone capabilities exposed for ${platform}`, async () => {
    let bridge;
    const calls = [];
    const window = {};
    window.top = window;
    const userActivation = { isActive: false };
    runInNewContext(preload, {
      process: { platform },
      location: { origin: 'http://127.0.0.1:19763' },
      window,
      navigator: { userActivation },
      addEventListener() {},
      require: () => ({
        contextBridge: {
          exposeInMainWorld(name, value) {
            assert.equal(name, 'treeFiles');
            bridge = value;
          },
        },
        ipcRenderer: {
          invoke(...args) {
            calls.push(args);
            return Promise.resolve(true);
          },
        },
      }),
    });
    assert.equal(typeof bridge.portable, platform === 'win32' ? 'function' : 'undefined');
    if (platform === 'darwin') {
      assert.equal(bridge.wire, undefined);
      assert.equal(bridge.phonePaste, undefined);
      return;
    }
    await assert.rejects(bridge.wire('open', undefined, 'phone'), /Unavailable/);
    await assert.rejects(bridge.phonePaste({}), /Unavailable/);
    assert.equal(await bridge.wire('devices'), true);
    userActivation.isActive = true;
    assert.equal(await bridge.wire('open', undefined, 'phone'), true);
    assert.equal(await bridge.phonePaste({}), true);
    assert.deepEqual(
      calls.map(([channel, action]) => [channel, action]),
      [
        ['tree:wire', 'devices'],
        ['tree:wire', 'open'],
        ['tree:phone-paste', {}],
      ]
    );
  });
}
