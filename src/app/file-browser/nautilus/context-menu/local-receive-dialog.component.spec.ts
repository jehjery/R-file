import { it, expect, vi, afterEach, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Subject } from 'rxjs';
import { LocalInbox, LAN_RECEIVER } from './local-receive-dialog.component';
const receive = vi.fn();
const localSend = vi.fn();
let inbox: LocalInbox;
let closed: Subject<void>;
const open = vi.fn();
beforeEach(() => {
  localStorage.removeItem('rcman.lan.receipts');
  localStorage.removeItem('rcman.lan.alias');
  vi.useFakeTimers();
  vi.resetAllMocks();
  closed = new Subject();
  open.mockReturnValue({ afterClosed: () => closed });
  TestBed.configureTestingModule({
    providers: [
      { provide: LAN_RECEIVER, useValue: { receive, localSend } },
      { provide: MatDialog, useValue: { open, getDialogById: vi.fn() } },
    ],
  });
  inbox = TestBed.inject(LocalInbox);
  receive.mockResolvedValue({ phase: 'listening' });
  localSend.mockResolvedValue([]);
});
afterEach(() => {
  inbox.ngOnDestroy();
  localStorage.removeItem('rcman.lan.receipts');
  localStorage.removeItem('rcman.lan.alias');
  vi.useRealTimers();
});
it.each(['accept', 'reject'] as const)(
  'waits silently and requires explicit %s before resuming',
  async action => {
    receive
      .mockResolvedValueOnce({ phase: 'listening' })
      .mockResolvedValueOnce({ phase: 'pending', names: ['Tệp'] })
      .mockResolvedValueOnce({ phase: action === 'accept' ? 'done' : 'declined' });
    inbox.setEnabled(true);
    inbox.setEnabled(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(open).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(670);
    expect(inbox.state().names).toEqual(['Tệp']);
    expect(open).toHaveBeenCalledTimes(1);
    expect(receive.mock.calls.flat()).toEqual(['receive', 'status']);
    await Promise.all([inbox.run(action), inbox.run(action)]);
    await vi.advanceTimersByTimeAsync(270);
    expect(receive.mock.calls.flat()).toEqual(['receive', 'status', action, 'receive']);
    expect(inbox.state().phase).toBe(action === 'accept' ? 'done' : 'declined');
    receive.mockResolvedValueOnce({ phase: 'pending', names: ['Next'] });
    await vi.advanceTimersByTimeAsync(900);
    expect(inbox.state().names).toEqual(['Next']);
    expect(inbox.answered()).toBe(false);
    closed.next();
    expect(receive).toHaveBeenLastCalledWith('reject');
  }
);
it('discovers nearby devices without the desktop inbox API and shows the IP after retry', async () => {
  localSend.mockResolvedValue([{ id: 'pc', alias: 'TT' }]);
  receive
    .mockResolvedValueOnce({ phase: 'failed' })
    .mockResolvedValue({ phase: 'listening', addresses: ['192.168.10.10'] });
  inbox.setEnabled(true);
  await vi.advanceTimersByTimeAsync(10);
  inbox.open();
  await vi.advanceTimersByTimeAsync(5100);
  expect(inbox.nearby()[0]?.alias).toBe('TT');
  expect(inbox.state().addresses).toEqual(['192.168.10.10']);
});

it('does not redraw identical listener states but detects IP and alias changes', async () => {
  const listener = { phase: 'listening', addresses: ['10.0.0.2'], alias: 'Phone' };
  receive
    .mockResolvedValueOnce(listener)
    .mockResolvedValueOnce({ ...listener, addresses: [...listener.addresses] })
    .mockResolvedValueOnce({ ...listener, addresses: ['10.0.0.3'] })
    .mockResolvedValueOnce({ ...listener, alias: 'Redmi', addresses: ['10.0.0.3'] });
  inbox.setEnabled(true);
  await vi.advanceTimersByTimeAsync(900);
  expect(inbox.state()).toBe(listener);
  await vi.advanceTimersByTimeAsync(850);
  expect(inbox.state().addresses).toEqual(['10.0.0.3']);
  await inbox.run('rename', 'Redmi');
  expect(inbox.state().alias).toBe('Redmi');
  await vi.advanceTimersByTimeAsync(850);
  expect(inbox.state().addresses).toBeUndefined();
});

it('slows pending and hidden progress checks but still accepts immediately', async () => {
  receive.mockResolvedValue({ phase: 'pending' });
  inbox.setEnabled(true);
  await vi.advanceTimersByTimeAsync(10000);
  expect(receive).toHaveBeenCalledTimes(11);
  inbox.setMode('suspended');
  receive.mockResolvedValue({ phase: 'receiving' });
  await inbox.run('accept');
  expect(receive).toHaveBeenLastCalledWith('accept');
  await vi.advanceTimersByTimeAsync(10000);
  expect(receive).toHaveBeenCalledTimes(22);
  inbox.setMode('foreground');
  await vi.advanceTimersByTimeAsync(2000);
  expect(receive).toHaveBeenCalledTimes(27);
});

it('keeps listening when status closes and stops on vault lock', async () => {
  inbox.setEnabled(true);
  await vi.advanceTimersByTimeAsync(10);
  inbox.open();
  closed.next();
  await vi.advanceTimersByTimeAsync(900);
  inbox.setEnabled(false);
  await vi.advanceTimersByTimeAsync(3000);
  expect(receive.mock.calls.flat()).toEqual(['receive', 'status', 'stop']);
});
it('releases an idle receiver and resumes exactly once without reviving it when locked', async () => {
  inbox.setEnabled(true);
  await vi.advanceTimersByTimeAsync(1);
  inbox.setMode('suspended');
  inbox.setMode('suspended');
  await vi.advanceTimersByTimeAsync(60000);
  expect(receive.mock.calls.flat()).toEqual(['receive', 'stop']);
  inbox.setMode('foreground');
  inbox.setMode('foreground');
  await vi.advanceTimersByTimeAsync(900);
  expect(receive.mock.calls.flat()).toEqual(['receive', 'stop', 'receive', 'status']);
  inbox.setEnabled(false);
  receive.mockClear();
  inbox.setMode('suspended');
  inbox.setEnabled(true);
  inbox.setEnabled(false);
  inbox.setMode('foreground');
  await vi.advanceTimersByTimeAsync(10000);
  expect(receive).not.toHaveBeenCalled();
});

it('polls less in standby while still delivering incoming offers', async () => {
  inbox.setMode('standby');
  inbox.setEnabled(true);
  await vi.advanceTimersByTimeAsync(60000);
  expect(receive.mock.calls.filter(([action]) => action === 'status')).toHaveLength(20);
  receive.mockResolvedValueOnce({ phase: 'pending' });
  await vi.advanceTimersByTimeAsync(3000);
  expect(open).toHaveBeenCalledOnce();
});

it('checks on return from standby without duplicating a status request in flight', async () => {
  inbox.setMode('standby');
  inbox.setEnabled(true);
  await vi.advanceTimersByTimeAsync(1);
  let resolve!: (value: unknown) => void;
  receive.mockImplementationOnce(() => new Promise(done => (resolve = done)));
  inbox.setMode('foreground');
  inbox.setMode('standby');
  inbox.setMode('foreground');
  expect(receive.mock.calls.flat()).toEqual(['receive', 'status']);
  resolve({ phase: 'pending' });
  await vi.advanceTimersByTimeAsync(1);
  expect(open).toHaveBeenCalledOnce();
});

it('retains the approved list through compact progress but never reuses it for a different sender', async () => {
  const names = ['Thư mục/ảnh.jpg', 'a.txt'];
  receive
    .mockResolvedValueOnce({ phase: 'pending', sender: 'PC', names })
    .mockResolvedValueOnce({ phase: 'receiving', sender: 'PC', names: null, bytes: 1 })
    .mockResolvedValueOnce({ phase: 'receiving', sender: 'PC', bytes: 2 })
    .mockResolvedValueOnce({ phase: 'receiving', sender: 'Other' });
  inbox.setEnabled(true);
  await vi.advanceTimersByTimeAsync(1);
  await inbox.run('accept');
  expect(inbox.state().names).toBe(names);
  await vi.advanceTimersByTimeAsync(250);
  expect(inbox.state().bytes).toBe(2);
  expect(inbox.state().names).toBe(names);
  await vi.advanceTimersByTimeAsync(250);
  expect(inbox.state().names).toBeUndefined();
});

it('finishes an accepted transfer before suspending and retains the receipt', async () => {
  receive
    .mockResolvedValueOnce({ phase: 'pending' })
    .mockResolvedValueOnce({ phase: 'receiving' })
    .mockResolvedValueOnce({ phase: 'done', names: ['a'], sender: 'PC', destination: '/dir' });
  inbox.setEnabled(true);
  await vi.advanceTimersByTimeAsync(1);
  inbox.setMode('suspended');
  await inbox.run('accept');
  await vi.advanceTimersByTimeAsync(6000);
  expect(receive.mock.calls.flat()).toEqual(['receive', 'accept', 'status', 'stop']);
  expect(inbox.groups()[0][1][0].names).toEqual(['a']);
});

it('ignores late responses after suspension and cancels failed retries', async () => {
  let resolve!: (value: unknown) => void;
  receive.mockImplementationOnce(() => new Promise(done => (resolve = done)));
  inbox.setEnabled(true);
  inbox.setMode('suspended');
  resolve({ phase: 'pending' });
  await vi.advanceTimersByTimeAsync(1000);
  expect(open).not.toHaveBeenCalled();
  receive.mockRejectedValueOnce(Error());
  inbox.setMode('foreground');
  await vi.advanceTimersByTimeAsync(1);
  inbox.setMode('suspended');
  await vi.advanceTimersByTimeAsync(6000);
  expect(receive.mock.calls.flat()).toEqual(['receive', 'stop', 'receive', 'stop']);
});
it('recovers after failure and ignores a delayed request after teardown', async () => {
  let finish!: (result: unknown) => void;
  receive
    .mockRejectedValueOnce(Error())
    .mockImplementationOnce(() => new Promise(resolve => (finish = resolve)));
  inbox.setEnabled(true);
  await vi.advanceTimersByTimeAsync(5100);
  expect(receive.mock.calls.flat()).toEqual(['receive', 'receive']);
  inbox.setEnabled(false);
  finish({ phase: 'pending' });
  await vi.advanceTimersByTimeAsync(1000);
  expect(open).not.toHaveBeenCalled();
});

it('groups completed receipts by alias and IP, preserves names and reloads after unlock', async () => {
  inbox.setEnabled(true);
  await vi.advanceTimersByTimeAsync(10);
  const received = {
    phase: 'done',
    sender: 'PC · 192.168.1.2',
    destination: '/a',
    names: ['Thử #1.txt', 'b'],
    total: 11,
  };
  for (const state of [
    received,
    received,
    { ...received, destination: '/b' },
    { ...received, sender: 'PC · 192.168.1.3', destination: '/c' },
    { ...received, phase: 'declined', destination: '/d' },
    { ...received, phase: 'failed', destination: '/e' },
  ]) {
    receive.mockResolvedValueOnce(state);
    await inbox.run('status');
  }
  inbox.setEnabled(false);
  expect(inbox.groups()).toEqual([]);
  inbox.setEnabled(true);
  expect(inbox.groups().map(([sender, list]) => [sender, list.map(r => r.destination)])).toEqual([
    ['PC · 192.168.1.3', ['/c']],
    ['PC · 192.168.1.2', ['/b', '/a']],
  ]);
  expect(inbox.groups()[1][1][0].names).toEqual(received.names);
});
it('ignores malformed local history and empty transfers', async () => {
  localStorage.setItem('rcman.lan.receipts', '[null,{}]');
  receive.mockResolvedValueOnce({ phase: 'done', names: [] });
  inbox.setEnabled(true);
  await vi.advanceTimersByTimeAsync(10);
  expect(inbox.groups()).toEqual([]);
});

it('keeps the confirmed Unicode alias across restarts and ignores refused changes', async () => {
  inbox.setEnabled(true);
  await vi.advanceTimersByTimeAsync(10);
  receive.mockResolvedValue({ phase: 'listening', alias: 'Máy của Tân' });
  await inbox.run('rename', 'Máy của Tân');
  expect(receive).toHaveBeenLastCalledWith('rename', 'Máy của Tân');
  await inbox.run('rename', 'other');
  inbox.setEnabled(false);
  inbox.setEnabled(true);
  expect(receive).toHaveBeenLastCalledWith('receive', 'Máy của Tân');
});

it('requires digits for a PIN offer, keeps leading zeros and rearms after rejection', async () => {
  receive
    .mockResolvedValueOnce({ phase: 'pending', pinRequired: true })
    .mockResolvedValueOnce({ phase: 'wrongPin' });
  inbox.setEnabled(true);
  await vi.advanceTimersByTimeAsync(1);
  for (const pin of ['', undefined, 'abc', '1234567890123'])
    await inbox.run('accept', undefined, pin);
  expect(receive).toHaveBeenCalledTimes(1);
  await inbox.run('accept', undefined, '0012');
  expect(receive).toHaveBeenLastCalledWith('accept', undefined, '0012');
  await vi.advanceTimersByTimeAsync(260);
  expect(receive).toHaveBeenLastCalledWith('receive');
  expect(inbox.groups()).toEqual([]);
});
