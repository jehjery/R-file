import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { LocaleService } from 'src/app/services/i18n/locale.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileLibraryComponent } from './mobile-library.component';

describe(MobileLibraryComponent.name, () => {
  const bridge = {
    browseStorage: vi.fn(),
    storageResult: vi.fn(),
    cancelStorage: vi.fn(),
    cleanStorage: vi.fn(),
  };
  const dialog = { close: vi.fn(), disableClose: false };
  const page = JSON.stringify({ rows: [{ path: 'downloads', size: 42 }], more: true });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    bridge.browseStorage.mockReturnValue(7);
    bridge.storageResult.mockReturnValue(page);
    dialog.disableClose = false;
    TestBed.configureTestingModule({
      imports: [MobileLibraryComponent],
      providers: [
        provideTranslateService(),
        { provide: MAT_DIALOG_DATA, useValue: bridge },
        { provide: MatDialogRef, useValue: dialog },
        { provide: LocaleService, useValue: { locale: (): string => 'vi-VN' } },
      ],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens six categories and four shortcuts without an initial scan', () => {
    const fixture = TestBed.createComponent(MobileLibraryComponent);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelectorAll('.library-grid button')).toHaveLength(6);
    expect(el.querySelectorAll('.library-links button')).toHaveLength(4);
    expect(bridge.browseStorage).not.toHaveBeenCalled();
    fixture.componentInstance.show('recent');
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('.library-links button')?.click();
    expect(dialog.close).toHaveBeenCalledWith('file:downloads');
  });

  it('cancels obsolete pages and stops polling on close', () => {
    bridge.storageResult.mockReturnValue('');
    const fixture = TestBed.createComponent(MobileLibraryComponent);
    const view = fixture.componentInstance;
    view.show('photos');
    view.show('photos', 1);
    expect(bridge.cancelStorage).toHaveBeenCalledOnce();
    expect(bridge.browseStorage).toHaveBeenLastCalledWith('photos', 1);
    fixture.destroy();
    vi.advanceTimersByTime(1000);
    expect(bridge.storageResult).toHaveBeenCalledTimes(2);
    expect(bridge.cancelStorage).toHaveBeenCalledTimes(2);
  });

  it('cleans only after review and waits for the native response', () => {
    const view = TestBed.createComponent(MobileLibraryComponent).componentInstance;
    view.show('clean');
    expect(bridge.cleanStorage).not.toHaveBeenCalled();
    bridge.storageResult.mockReturnValueOnce('').mockReturnValueOnce('{"cleared":0}');
    view.clean();
    view.clean();
    expect(dialog.disableClose).toBe(true);
    expect(bridge.cleanStorage).toHaveBeenCalledExactlyOnceWith(7);
    vi.advanceTimersByTime(200);
    expect(view.cleared()).toBe(0);
    expect(dialog.disableClose).toBe(false);
  });

  it('does not report success on cancellation or malformed responses', () => {
    const view = TestBed.createComponent(MobileLibraryComponent).componentInstance;
    view.show('clean');
    bridge.storageResult.mockReturnValue('error');
    view.clean();
    expect(view.error()).toBe(true);
    expect(view.cleared()).toBeNull();
    expect(dialog.disableClose).toBe(false);
    view.show('documents');
    expect(view.error()).toBe(true);
    view.show('starred');
    expect(dialog.close).toHaveBeenCalledWith('starred');
  });
});
