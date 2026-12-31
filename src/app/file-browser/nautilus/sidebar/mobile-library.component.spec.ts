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
    cleanSelection: vi.fn(),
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
        { provide: MAT_DIALOG_DATA, useValue: { bridge, kind: 'clean' } },
        { provide: MatDialogRef, useValue: dialog },
        { provide: LocaleService, useValue: { locale: (): string => 'vi-VN' } },
      ],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps selections on the right files when sorted and sends one batch', () => {
    TestBed.inject(MAT_DIALOG_DATA).kind = 'photos';
    bridge.storageResult.mockReturnValue(
      JSON.stringify({
        rows: [
          { path: 'Camera/z.jpg', size: 1 },
          { path: 'Pictures/a.jpg', size: 2 },
        ],
        more: false,
      })
    );
    const fixture = TestBed.createComponent(MobileLibraryComponent);
    fixture.detectChanges();
    const view = fixture.componentInstance;
    const open = vi.fn();
    view.openFile.subscribe(open);
    const first = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '.library-item'
    );
    first?.dispatchEvent(
      Object.assign(new MouseEvent('pointerdown'), { pointerType: 'touch', isPrimary: true })
    );
    vi.advanceTimersByTime(500);
    expect(view.selected()).toEqual(new Set([0]));
    view.grid.set(true);
    view.sort.set('name');
    fixture.detectChanges();
    expect(view.matches()[0].row.path).toBe('Pictures/a.jpg');
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('.tiles .library-item')
      ?.click();
    expect(view.selected().size).toBe(2);
    view.run('rename');
    expect(open).not.toHaveBeenCalled();
    view.run('copy');
    expect(open).toHaveBeenCalledWith({
      action: 'copy',
      paths: ['Pictures/a.jpg', 'Camera/z.jpg'],
    });
    expect(dialog.close).toHaveBeenCalledOnce();
  });

  it('opens the chosen results directly and returns to the sidebar on back', () => {
    TestBed.inject(MAT_DIALOG_DATA).kind = 'recent';
    const fixture = TestBed.createComponent(MobileLibraryComponent);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('h2')?.textContent).toBe('mobileLibrary.recent');
    expect(bridge.browseStorage).toHaveBeenCalledExactlyOnceWith('recent', 0);
    const open = vi.fn();
    fixture.componentInstance.openFile.subscribe(open);
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('.library-links button')?.click();
    expect(open).toHaveBeenCalledWith({ action: 'open', paths: ['downloads'] });
    expect(dialog.close).not.toHaveBeenCalled();
    el.querySelector<HTMLButtonElement>('footer button:last-child')?.click();
    expect(bridge.browseStorage).toHaveBeenLastCalledWith('recent', 1);
    el.querySelector<HTMLButtonElement>('header button')?.click();
    expect(dialog.close).toHaveBeenCalledOnce();
    expect(bridge.browseStorage).toHaveBeenCalledTimes(2);
  });

  it('renders quick results on the first retry and slows down for a long scan', () => {
    const view = TestBed.createComponent(MobileLibraryComponent).componentInstance;
    bridge.storageResult.mockReturnValueOnce('');
    view.show();
    expect(view.result()).toBeNull();
    vi.advanceTimersByTime(40);
    expect(view.result()?.rows).toHaveLength(1);
    bridge.storageResult.mockReset().mockReturnValue('');
    view.show();
    vi.advanceTimersByTime(5000);
    expect(bridge.storageResult.mock.calls.length).toBeLessThan(15);
    bridge.storageResult.mockReturnValue(page);
    vi.advanceTimersByTime(500);
    expect(view.result()?.rows).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels obsolete pages and stops polling on close', () => {
    bridge.storageResult.mockReturnValue('');
    TestBed.inject(MAT_DIALOG_DATA).kind = 'photos';
    const fixture = TestBed.createComponent(MobileLibraryComponent);
    const view = fixture.componentInstance;
    fixture.detectChanges();
    view.show(1);
    expect(bridge.cancelStorage).toHaveBeenCalledOnce();
    expect(bridge.browseStorage).toHaveBeenLastCalledWith('photos', 1);
    fixture.destroy();
    vi.advanceTimersByTime(1000);
    expect(bridge.storageResult).toHaveBeenCalledTimes(2);
    expect(bridge.cancelStorage).toHaveBeenCalledTimes(2);
  });

  it('cleans only after review and waits for the native response', () => {
    const view = TestBed.createComponent(MobileLibraryComponent).componentInstance;
    const cleaned = vi.fn();
    view.cleaned.subscribe(cleaned);
    view.show();
    view.clean();
    expect(bridge.cleanSelection).not.toHaveBeenCalled();
    view.toggle(true, 0);
    bridge.storageResult.mockReturnValueOnce('').mockReturnValueOnce('{"cleared":0}');
    view.clean();
    view.clean();
    expect(dialog.disableClose).toBe(true);
    expect(bridge.cleanSelection).toHaveBeenCalledExactlyOnceWith(7, '0', false);
    expect(cleaned).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(cleaned).toHaveBeenCalledOnce();
    expect(view.cleared()).toBe(0);
    expect(dialog.disableClose).toBe(false);
  });

  it('only sends the chosen original indices after filtering and clears choices on rescan', () => {
    bridge.storageResult.mockReturnValue(
      JSON.stringify({
        rows: [
          { path: 'keep', size: 70 },
          { path: 'QA/empty', size: 0 },
          { path: 'QA/dup', keep: 'QA/original', size: 25 },
        ],
        more: false,
      })
    );
    const view = TestBed.createComponent(MobileLibraryComponent).componentInstance;
    view.show();
    view.toggle(true, 0);
    view.filterFiles('qa/');
    expect(view.selected().size).toBe(0);
    view.toggle(true);
    expect(view.allSelected()).toBe(true);
    view.toggle(false, 1);
    expect(view.allSelected()).toBe(false);
    bridge.storageResult.mockReturnValueOnce('{"cleared":0}');
    view.clean();
    expect(bridge.cleanSelection).toHaveBeenCalledExactlyOnceWith(7, '2', false);
    view.show();
    expect(view.filter()).toBe('');
    expect(view.selected().size).toBe(0);
  });

  it('does not report success on cancellation or malformed responses', () => {
    const view = TestBed.createComponent(MobileLibraryComponent).componentInstance;
    view.show();
    bridge.storageResult.mockReturnValue('error');
    view.previews.set(true);
    view.clean();
    expect(bridge.cleanSelection).toHaveBeenCalledExactlyOnceWith(7, '', true);
    expect(view.error()).toBe(true);
    expect(view.cleared()).toBeNull();
    expect(dialog.disableClose).toBe(false);
    view.show();
    expect(view.error()).toBe(true);
    expect(dialog.close).not.toHaveBeenCalled();
  });
});
