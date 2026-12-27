import { it, expect, vi, afterEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { LocalReceiveDialogComponent } from './local-receive-dialog.component';

function create(receive: ReturnType<typeof vi.fn>): LocalReceiveDialogComponent {
  TestBed.configureTestingModule({
    providers: [{ provide: MAT_DIALOG_DATA, useValue: { receive } }],
  });
  return TestBed.runInInjectionContext(() => new LocalReceiveDialogComponent());
}
afterEach(() => {
  vi.useRealTimers();
});
it.each(['accept', 'reject'] as const)(
  'requires explicit %s, stops on close and ignores duplicate clicks',
  async action => {
    vi.useFakeTimers();
    const receive = vi
      .fn()
      .mockResolvedValue({ phase: 'idle' })
      .mockResolvedValueOnce({ phase: 'listening' })
      .mockResolvedValueOnce({ phase: 'pending', names: ['Tệp'] })
      .mockResolvedValueOnce({ phase: action === 'accept' ? 'receiving' : 'declined' });
    const dialog = create(receive);
    await dialog.run('receive');
    await vi.advanceTimersByTimeAsync(510);
    expect(dialog.state().names).toEqual(['Tệp']);
    await Promise.all([dialog.run(action), dialog.run(action)]);
    dialog.ngOnDestroy();
    await vi.advanceTimersByTimeAsync(800);
    expect(receive.mock.calls.flat()).toEqual(['receive', 'status', action, 'stop']);
  }
);
it('stops after an error and allows a new session', async () => {
  const receive = vi.fn().mockResolvedValue({ phase: 'listening' }).mockRejectedValueOnce(Error());
  const dialog = create(receive);
  await dialog.run('receive');
  expect(dialog.state().phase).toBe('failed');
  await dialog.run('receive');
  expect(dialog.state().phase).toBe('listening');
  dialog.ngOnDestroy();
});
