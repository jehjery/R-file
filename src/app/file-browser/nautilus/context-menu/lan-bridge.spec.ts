import { it, expect, vi } from 'vitest';
import { AndroidLan } from './lan-bridge';

it('releases the one-shot scanner on success and failure without touching the inbox', async () => {
  const send = {
    onmessage: null as null | ((e: { data: string }) => void),
    postMessage: vi.fn<(raw: string) => void>(),
  };
  const inbox = { onmessage: null, postMessage: vi.fn() };
  const lan = new AndroidLan(send, inbox);
  const replies = [
    { phase: 'ready', peers: [{ id: 'one' }] },
    { phase: 'idle' },
    { phase: 'failed' },
    { phase: 'idle' },
  ];
  send.postMessage.mockImplementation(() =>
    send.onmessage?.({ data: JSON.stringify(replies.shift()) })
  );
  expect(await lan.nearbyDevices()).toEqual([{ id: 'one' }]);
  await expect(lan.nearbyDevices()).rejects.toThrow();
  await Promise.resolve();
  expect(send.postMessage.mock.calls.map(([raw]) => JSON.parse(raw).action)).toEqual([
    'scan',
    'stop',
    'scan',
    'stop',
  ]);
  expect(inbox.postMessage).not.toHaveBeenCalled();
  expect(await new AndroidLan(send).nearbyDevices()).toEqual([]);
  expect(send.postMessage).toHaveBeenCalledTimes(4);
});

it('does not interrupt a new send dialog that takes over a nearby scan', async () => {
  const send = {
    onmessage: null as null | ((e: { data: string }) => void),
    postMessage: vi.fn<(raw: string) => void>(),
  };
  const lan = new AndroidLan(send, { onmessage: null, postMessage: vi.fn() });
  send.postMessage.mockImplementation(() =>
    send.onmessage?.({ data: '{"phase":"ready","peers":[]}' })
  );
  const old = lan.nearbyDevices();
  const active = lan.localSend();
  await expect(old).rejects.toThrow();
  expect(await active).toEqual([]);
  expect(await lan.nearbyDevices()).toEqual([]);
  expect(send.postMessage.mock.calls.map(([raw]) => JSON.parse(raw).action)).toEqual([
    'scan',
    'scan',
  ]);
  lan.closeScan();
});

it('uses scanned peers and sends the selected paths with progress', async () => {
  const port = {
    onmessage: null as null | ((e: { data: string }) => void),
    postMessage: vi.fn<(raw: string) => void>(),
  };
  const bridge = new AndroidLan(port);
  const replies = [
    { phase: 'ready', peers: [{ id: 'one' }] },
    { phase: 'sending', bytes: 2, total: 3, names: ['abc'] },
    { phase: 'done', bytes: 3, total: 3, count: 1 },
  ];
  port.postMessage.mockImplementation(() =>
    port.onmessage?.({ data: JSON.stringify(replies.shift()) })
  );
  expect(await bridge.localSend()).toEqual([{ id: 'one' }]);
  const progress = vi.fn();
  expect(await bridge.localSend('one', ['/storage/abc/'], '', progress)).toBe(true);
  expect(JSON.parse(port.postMessage.mock.calls[1][0]).paths).toEqual(['/storage/abc']);
  expect(progress.mock.calls.map(([p]) => p.bytes)).toEqual([2, 3]);
  expect(progress.mock.calls.map(([p]) => p.count)).toEqual([1, 1]);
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
