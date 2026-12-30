import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DriveCleanupComponent } from './drive-cleanup.component';

describe(DriveCleanupComponent.name, () => {
  const bridge = vi.fn();
  const close = vi.fn();
  const rows = [
    { id: 0, path: 'E:\\a-copy.txt', keep: 'E:\\a.txt' },
    { id: 1, path: 'E:\\b-copy.txt', keep: 'E:\\b.txt' },
  ];

  beforeEach(() => {
    bridge.mockReset().mockResolvedValue(true);
    close.mockClear();
    vi.stubGlobal('treeFiles', { driveCleanup: bridge });
    TestBed.configureTestingModule({
      imports: [DriveCleanupComponent],
      providers: [
        provideTranslateService(),
        { provide: MAT_DIALOG_DATA, useValue: 'E:\\' },
        { provide: MatDialogRef, useValue: { close } },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  it('previews duplicate paths and applies only selected rows', async () => {
    const fixture = TestBed.createComponent(DriveCleanupComponent);
    const component = fixture.componentInstance;
    bridge.mockResolvedValueOnce({ id: 'scan-id', limited: false, rows });
    await component.scan('duplicates');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(rows[0].keep);
    expect(bridge).toHaveBeenCalledWith('scan', { root: 'E:\\', mode: 'duplicates' });
    await component.remove();
    expect(bridge).toHaveBeenCalledTimes(1);

    component.toggleAll(rows);
    component.select(0, false);
    bridge.mockResolvedValueOnce({ removed: 1, skipped: 0 });
    await component.remove();
    expect(bridge).toHaveBeenLastCalledWith('apply', { id: 'scan-id', rows: [1] });
    component.close();
    expect(close).toHaveBeenCalledWith(true);
  });

  it('clears old selections and surfaces the failure when a new scan fails', async () => {
    const component = TestBed.createComponent(DriveCleanupComponent).componentInstance;
    bridge
      .mockResolvedValueOnce({ id: 'scan-id', limited: false, rows })
      .mockResolvedValueOnce(null);
    await component.scan('duplicates');
    component.toggleAll(rows);
    await component.scan('empty');
    expect(component.preview()).toBeNull();
    expect(component.selected().size).toBe(0);
    expect(component.error()).toBe(true);
  });
});
