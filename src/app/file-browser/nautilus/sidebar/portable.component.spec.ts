import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { it, expect, vi, afterEach } from 'vitest';
import { PortableComponent } from './portable.component';
afterEach(() => {
  vi.unstubAllGlobals();
});
it('browses immutable shell results, handles disconnects and keeps the last folder', async () => {
  TestBed.configureTestingModule({
    providers: [{ provide: MAT_DIALOG_DATA, useValue: { id: 'phone', volume: 'Internal' } }],
  });
  const api = vi
    .fn()
    .mockResolvedValueOnce(
      Object.freeze([
        { name: 'a', dir: false },
        { name: 'DCIM', dir: true },
      ])
    )
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce(true);
  vi.stubGlobal('treeFiles', { portable: api });
  const ui = TestBed.runInInjectionContext(() => new PortableComponent());
  await ui.load();
  expect(ui.entries()[0].name).toBe('DCIM');
  await ui.load('DCIM');
  expect(ui.parts()).toEqual(['Internal', 'DCIM']);
  await ui.load('missing');
  expect(ui.error()).toBe(true);
  await ui.load(undefined, true);
  expect(api).toHaveBeenLastCalledWith('explore', 'phone', ['Internal', 'DCIM']);
});
