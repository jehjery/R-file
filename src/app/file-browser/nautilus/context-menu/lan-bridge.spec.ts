import { it, expect, vi } from 'vitest';
import { AndroidLan } from './lan-bridge';

it('uses scanned peers and sends the selected paths with progress', async () => {
  const port = { onmessage: null as null | ((e: { data: string }) => void), postMessage: vi.fn() };
  const bridge = new AndroidLan(port);
  const replies = [
    { phase: 'ready', peers: [{ id: 'one' }] },
    { phase: 'sending', bytes: 2, total: 3, names: ['abc'] },
    { phase: 'done', bytes: 3, total: 3, names: ['abc'] },
  ];
  port.postMessage.mockImplementation(() =>
    port.onmessage?.({ data: JSON.stringify(replies.shift()) })
  );
  expect(await bridge.localSend()).toEqual([{ id: 'one' }]);
  const progress = vi.fn();
  expect(await bridge.localSend('one', ['/storage/abc/'], '', progress)).toBe(true);
  expect(JSON.parse(port.postMessage.mock.calls[1][0]).paths).toEqual(['/storage/abc']);
  expect(progress.mock.calls.map(([p]) => p.bytes)).toEqual([2, 3]);
});
it('rejects malformed replies and stops on close', async () => {
  const port = { onmessage: null as null | ((e: { data: string }) => void), postMessage: vi.fn() };
  port.postMessage.mockImplementation(() => port.onmessage?.({ data: 'bad' }));
  const bridge = new AndroidLan(port);
  await expect(bridge.localSend()).rejects.toThrow();
  bridge.closeScan();
  await Promise.resolve();
  expect(port.postMessage).toHaveBeenLastCalledWith(JSON.stringify({ action: 'stop' }));
});
