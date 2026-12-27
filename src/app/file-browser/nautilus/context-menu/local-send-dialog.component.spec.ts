import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { LocalSendDialogComponent } from './local-send-dialog.component';

describe('LocalSend dialog', () => {
  const peer = { id: 'one', alias: 'Phone', address: 'LAN', mobile: true, recent: true };
  let dialog: LocalSendDialogComponent;
  const sender = { localSend: vi.fn(), cancelLocalSend: vi.fn() };
  beforeEach(() => {
    vi.resetAllMocks();
    TestBed.configureTestingModule({
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: { sender, files: [{ path: '/a' }, { path: '/b' }] } },
        { provide: MatDialogRef, useValue: { disableClose: false } },
      ],
    });
    dialog = TestBed.runInInjectionContext(() => new LocalSendDialogComponent());
  });
  it('discovers on open, handles an empty scan and refreshes recent devices first', async () => {
    sender.localSend
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ...peer, id: 'two', recent: false }, peer])
      .mockRejectedValueOnce(Error());
    dialog.ngOnInit();
    expect(dialog.scanning()).toBe(true);
    await Promise.resolve();
    expect(dialog.peers()).toEqual([]);
    await dialog.refresh();
    expect(dialog.peers()[0]).toBe(peer);
    await dialog.refresh();
    expect(dialog.status()).toBe('treeShare.scanFailed');
    expect(dialog.peers()).toEqual([]);
  });
  it('reports bytes, blocks duplicate clicks and waits for final acknowledgement', async () => {
    let finish!: (ok: boolean) => void;
    sender.localSend.mockImplementationOnce(() => new Promise(resolve => (finish = resolve)));
    const job = dialog.send(peer, '123');
    expect(dialog.status()).toBe('treeShare.approval');
    await dialog.send(peer, '123');
    await dialog.refresh();
    expect(sender.localSend).toHaveBeenCalledExactlyOnceWith(
      'one',
      ['/a', '/b'],
      '123',
      expect.any(Function)
    );
    const progress = sender.localSend.mock.calls[0][3];
    progress({ bytes: 0, total: 0 });
    expect(dialog.percent()).toBe(0);
    progress({ bytes: 4, total: 10 });
    expect(dialog.percent()).toBe(40);
    progress({ bytes: 10, total: 10 });
    expect(dialog.percent()).toBe(99);
    finish(true);
    await job;
    expect(dialog.percent()).toBe(100);
    expect(dialog.dialog.disableClose).toBe(false);
  });
  it('distinguishes cancellation and partial transfer from completion', async () => {
    sender.localSend.mockRejectedValueOnce(Error()).mockResolvedValueOnce(false);
    const job = dialog.send(peer, '');
    dialog.cancel();
    dialog.cancel();
    await job;
    expect(sender.cancelLocalSend).toHaveBeenCalledTimes(1);
    expect(dialog.status()).toBe('treeShare.stopped');
    await dialog.send(peer, '');
    expect(dialog.status()).toBe('treeShare.localFailed');
  });

  it('retries an empty scan and limits manual searches to the supplied address', async () => {
    vi.useFakeTimers();
    try {
      sender.localSend.mockResolvedValue([]);
      await dialog.refresh();
      await vi.advanceTimersByTimeAsync(4100);
      expect(sender.localSend).toHaveBeenCalledTimes(2);
      await dialog.refresh(' 192.168.1.4 ');
      expect(sender.localSend.mock.calls.at(-1)?.[4]).toBe('192.168.1.4');
      dialog.ngOnDestroy();
      await vi.advanceTimersByTimeAsync(5000);
      expect(sender.localSend).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
