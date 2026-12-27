import { it, expect, vi, afterEach, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Subject } from 'rxjs';
import { LocalInbox, LAN_RECEIVER } from './local-receive-dialog.component';
const receive = vi.fn();
let inbox: LocalInbox;
let closed: Subject<void>;
const open = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  closed = new Subject();
  open.mockReturnValue({ afterClosed: () => closed });
  TestBed.configureTestingModule({
    providers: [
      { provide: LAN_RECEIVER, useValue: { receive } },
      { provide: MatDialog, useValue: { open, getDialogById: vi.fn() } },
    ],
  });
  inbox = TestBed.inject(LocalInbox);
  receive.mockResolvedValue({ phase: 'listening' });
});
afterEach(() => {
  inbox.ngOnDestroy();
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
