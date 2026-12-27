import { it, expect, vi } from 'vitest';
import { AndroidLan } from './lan-bridge';

it('uses scanned peers and sends the selected paths with progress', async () => {
  const port = {
    onmessage: null as null | ((e: { data: string }) => void),
    postMessage: vi.fn<(raw: string) => void>(),
  };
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
  const port = {
    onmessage: null as null | ((e: { data: string }) => void),
    postMessage: vi.fn<(raw: string) => void>(),
  };
  port.postMessage.mockImplementation(() => port.onmessage?.({ data: 'bad' }));
  const bridge = new AndroidLan(port);
  await expect(bridge.localSend()).rejects.toThrow();
  bridge.closeScan();
  await Promise.resolve();
  expect(port.postMessage).toHaveBeenLastCalledWith(JSON.stringify({ action: 'stop' }));
});

it('keeps the Android receiver running when a scan stops', async () => {
  const port = (): {
    onmessage: null | ((e: { data: string }) => void);
    postMessage: ReturnType<typeof vi.fn<(raw: string) => void>>;
  } => {
    const p = {
      onmessage: null as null | ((e: { data: string }) => void),
      postMessage: vi.fn<(raw: string) => void>(),
    };
    p.postMessage.mockImplementation(() => p.onmessage?.({ data: '{"phase":"listening"}' }));
    return p;
  };
  const send = port(),
    inbox = port();
  const bridge = new AndroidLan(send, inbox);
  await bridge.receive('receive');
  bridge.cancelLocalSend();
  await bridge.receive('status');
  expect(inbox.postMessage.mock.calls.map(([data]) => JSON.parse(data).action)).toEqual([
    'receive',
    'status',
  ]);
  expect(send.postMessage).toHaveBeenCalledWith('{"action":"stop"}');
});
