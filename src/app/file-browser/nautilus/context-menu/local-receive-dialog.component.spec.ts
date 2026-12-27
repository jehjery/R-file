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
