import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { it, expect, vi } from 'vitest';
import { RfileTrashComponent } from './rfile-trash.component';

it('requires confirmation and cleans only the listed entries, preserving failures', async () => {
  const bridge = vi
    .fn()
    .mockResolvedValueOnce([{ id: 'a' }])
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce([{ id: 'a' }])
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce([]);
  TestBed.configureTestingModule({ providers: [{ provide: MAT_DIALOG_DATA, useValue: bridge }] });
  const dialog = TestBed.runInInjectionContext(() => new RfileTrashComponent());
  await dialog.update('list');
  dialog.clean();
  expect(bridge).toHaveBeenCalledTimes(1);
  await dialog.update('restore', ['a']);
  expect(dialog.error()).toBe('rfileBin.conflict');
  dialog.confirming.set(true);
  dialog.clean();
  await vi.waitFor(() => expect(dialog.busy()).toBe(false));
  expect(bridge).toHaveBeenCalledWith('clean', ['a']);
  expect(dialog.rows()).toEqual([]);
});
