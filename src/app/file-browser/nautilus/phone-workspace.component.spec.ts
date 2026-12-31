import { NautilusFileOperationsService } from 'src/app/services/ui/nautilus-file-operations.service';
import { batchPhoneNames, editablePhoneFile } from './phone-workspace.component';
import { TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { MatIconTestingModule } from '@angular/material/icon/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { describe, it, expect, vi } from 'vitest';
import { NautilusSettingsService } from 'src/app/services/ui/nautilus-settings.service';
import { FileViewerService } from 'src/app/services/ui/file-viewer.service';
import { sameCable, screenPoint, PhoneWorkspaceComponent } from './phone-workspace.component';
import { NautilusViewPaneComponent } from './view-pane/nautilus-view-pane.component';

it.each(['mtp', 'wireless'] as const)(
  'navigates to a parent or the phone root through the %s address bar',
  async transport => {
    const wire = vi.fn().mockResolvedValue([]);
    const portable = vi.fn().mockResolvedValue([]);
    vi.stubGlobal('treeFiles', { wire, portable });
    try {
      TestBed.configureTestingModule({
        imports: [MatIconTestingModule],
        providers: [
          provideTranslateService(),
          { provide: NautilusFileOperationsService, useValue: { phoneSource: signal(null) } },
          {
            provide: NautilusSettingsService,
            useValue: {
              layout: signal('list'),
              iconSize: signal(48),
              listRowHeight: signal(32),
              sortColumn: signal('name'),
              sortAscending: signal(true),
              sortKey: signal('name'),
              sortDirection: signal('asc'),
            },
          },
        ],
      }).overrideComponent(PhoneWorkspaceComponent, {
        remove: { imports: [NautilusViewPaneComponent] },
        add: { schemas: [NO_ERRORS_SCHEMA] },
      });
      const fixture = TestBed.createComponent(PhoneWorkspaceComponent);
      fixture.componentRef.setInput(
        'device',
        transport === 'wireless'
          ? 'wireless'
          : { id: 'phone', name: 'Redmi', volume: 'Storage', total: 0, free: null }
      );
      fixture.componentRef.setInput('session', 'breadcrumb');
      const component = fixture.componentInstance;
      fixture.detectChanges();
      await fixture.whenStable();
      if (transport === 'wireless') {
        component.folder.set('Redmi');
        component.offer.set({
          name: 'Redmi',
          manual: true,
          control: false,
          folder: '/',
          liveFiles: true,
        });
      }
      await component.load(['DCIM', 'Máy ảnh', 'Máy ảnh']);
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;
      const crumbs = (): HTMLButtonElement[] =>
        Array.from(host.querySelectorAll<HTMLButtonElement>('main header nav button'));
      expect(crumbs().map(button => button.textContent.trim())).toEqual([
        transport === 'wireless' ? 'Redmi' : 'Storage',
        'DCIM',
        'Máy ảnh',
        'Máy ảnh',
      ]);
      expect(crumbs()[3].getAttribute('aria-current')).toBe('location');
      crumbs()[2].click();
      await fixture.whenStable();
      expect(component.parts()).toEqual(['DCIM', 'Máy ảnh']);
      if (transport === 'wireless') {
        expect(wire).toHaveBeenLastCalledWith('browse', ['DCIM', 'Máy ảnh'], 'breadcrumb');
      } else {
        expect(portable).toHaveBeenLastCalledWith('list', 'phone', ['Storage', 'DCIM', 'Máy ảnh']);
      }
      fixture.detectChanges();
      crumbs()[0].click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(component.parts()).toEqual([]);
      expect(crumbs()).toHaveLength(1);
      expect(crumbs()[0].getAttribute('aria-current')).toBe('location');
      if (transport === 'wireless') {
        expect(wire).toHaveBeenLastCalledWith('browse', [], 'breadcrumb');
      } else {
        expect(portable).toHaveBeenLastCalledWith('list', 'phone', ['Storage']);
        let finish!: (rows: unknown[]) => void;
        portable.mockImplementationOnce(() => new Promise(resolve => (finish = resolve)));
        const pending = component.load(['Camera']);
        fixture.detectChanges();
        expect(crumbs()[0].disabled).toBe(false);
        await component.load(['Download']);
        expect(component.busy()).toBe(false);
        expect(component.readingMtp()).toBe(false);
        finish([{ name: 'old.jpg', dir: false }]);
        await pending;
        expect(component.parts()).toEqual(['Download']);
        expect(component.files()).toEqual([]);
      }
      fixture.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  }
);

describe('phone controls', () => {
  it('opens MTP files without a save dialog and discards a late preview after navigation', async () => {
    const row = { name: 'Thử #1.txt', size: 18, dir: false };
    const portable = vi.fn().mockResolvedValue([row]);
    const openDirectUrl = vi.fn();
    vi.stubGlobal('treeFiles', { portable, wire: vi.fn().mockResolvedValue(undefined) });
    try {
      TestBed.configureTestingModule({
        providers: [
          { provide: FileViewerService, useValue: { openDirectUrl } },
          { provide: NautilusFileOperationsService, useValue: {} },
          {
            provide: NautilusSettingsService,
            useValue: { sortColumn: (): string => 'name', sortAscending: (): boolean => true },
          },
        ],
      });
      TestBed.overrideComponent(PhoneWorkspaceComponent, { set: { template: '', imports: [] } });
      const fixture = TestBed.createComponent(PhoneWorkspaceComponent);
      fixture.componentRef.setInput('device', { name: 'Redmi', id: 'mtp', volume: 'Storage' });
      fixture.componentRef.setInput('session', 'mtp');
      const c = fixture.componentInstance;
      await c.load(['Download']);
      const item = c.files()[0];
      portable.mockResolvedValueOnce('/tree/phone-preview/photo');
      c.activate(item);
      await Promise.resolve();
      expect(portable).toHaveBeenLastCalledWith('preview', 'mtp', [
        'Storage',
        'Download',
        row.name,
      ]);
      expect(openDirectUrl).toHaveBeenCalledWith('/tree/phone-preview/photo', row.name, item.entry);
      let finish!: (url: string) => void;
      portable.mockImplementationOnce(() => new Promise(resolve => (finish = resolve)));
      c.activate(item);
      await c.load([]);
      finish('/tree/phone-preview/late');
      await Promise.resolve();
      portable.mockRejectedValueOnce(Error('Disconnected'));
      c.activate(c.files()[0]);
      await Promise.resolve();
      expect(c.fileError()).toBe(true);
      expect(openDirectUrl).toHaveBeenCalledTimes(1);
      expect(portable.mock.calls.some(([action]) => ['edit', 'download'].includes(action))).toBe(
        false
      );
      fixture.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sends only one swipe for a wheel burst and cancels queued touches when hidden', () => {
    vi.useFakeTimers();
    const wire = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('treeFiles', { wire });
    try {
      TestBed.configureTestingModule({
        providers: [
          { provide: NautilusFileOperationsService, useValue: {} },
          { provide: NautilusSettingsService, useValue: {} },
        ],
      });
      TestBed.overrideComponent(PhoneWorkspaceComponent, { set: { template: '', imports: [] } });
      const fixture = TestBed.createComponent(PhoneWorkspaceComponent);
      fixture.componentRef.setInput('session', 'wheel');
      const component = fixture.componentInstance;
      component.active.set(true);
      const wheel = new WheelEvent('wheel', { deltaY: 80 });
      component.wheel(wheel);
      vi.advanceTimersByTime(100);
      expect(wire).not.toHaveBeenCalled();
      component.offer.set({ name: 'Redmi', manual: true, control: true, folder: '/' });
      component.wheel(wheel);
      component.wheel(wheel);
      vi.advanceTimersByTime(100);
      expect(wire).toHaveBeenCalledExactlyOnceWith('gesture', [0.5, 0.72, 0.5, 0.29, 270], 'wheel');
      component.wheel(wheel);
      component.stopScreen(false);
      vi.advanceTimersByTime(100);
      expect(wire).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
describe('R-file Wireless touch mapping', () => {
  const video = {
    width: 480,
    height: 960,
    getBoundingClientRect: () => ({ left: 20, top: 60, width: 600, height: 800 }),
  } as HTMLCanvasElement;
  const point = (clientX: number, clientY: number): PointerEvent =>
    ({ clientX, clientY }) as PointerEvent;
  it('clips side margins and maps the visible screen', () => {
    expect(screenPoint(video, point(320, 460))).toEqual([0.5, 0.5]);
    expect(screenPoint(video, point(120, 60))).toEqual([0, 0]);
    expect(screenPoint(video, point(100, 60))).toBeNull();
  });
  it('lets a captured swipe finish past the screen edge but rejects starts in the margins', () => {
    const release = (x: number, y: number): PointerEvent =>
      ({ ...point(x, y), type: 'pointerup' }) as PointerEvent;
    expect(screenPoint(video, release(320, -50))).toEqual([0.5, 0]);
    expect(screenPoint(video, release(100, 890))).toEqual([0, 1]);
    expect(screenPoint(video, release(NaN, 10))).toBeNull();
    expect(screenPoint(video, point(320, -50))).toBeNull();
  });
  it('ignores a missing frame, rotated letterboxing and invalid positions', () => {
    expect(screenPoint({ ...video, width: 0 } as HTMLCanvasElement, point(400, 200))).toBeNull();
    expect(screenPoint({ ...video, width: 1920 } as HTMLCanvasElement, point(200, 61))).toBeNull();
    expect(screenPoint(video, point(NaN, 0))).toBeNull();
  });
});

describe('matching a phone to its USB volume', () => {
  const volume = {
    id: 'id',
    name: 'Redmi',
    serial: 'ABC123',
    volume: 'storage',
    total: 0,
    free: null,
  };
  it('matches the Windows USB parent ID regardless of case or renamed model', () => {
    expect(sameCable(volume, { serial: 'abc123', name: 'Phone' })).toBe(true);
  });
  it('does not guess from duplicate names or missing serial numbers', () => {
    expect(sameCable(volume, { serial: 'abc122', name: 'Redmi' })).toBe(false);
    expect(sameCable({ ...volume, serial: null }, { serial: '', name: 'Redmi' })).toBe(false);
  });
});

it('limits phone editing to documents', () => {
  expect(editablePhoneFile('Tân.XLSX')).toBe(true);
  for (const name of ['', 'file.txt.exe', '../a.txt', 'a:foo.txt'])
    expect(editablePhoneFile(name)).toBe(false);
});

it('selects a range, toggles a row, preserves a right-click group and clears it', async () => {
  const wire = vi.fn().mockResolvedValue(['a', 'b', 'c'].map(name => ({ name, dir: false })));
  vi.stubGlobal('treeFiles', { wire });
  try {
    TestBed.configureTestingModule({
      providers: [
        { provide: NautilusFileOperationsService, useValue: {} },
        {
          provide: NautilusSettingsService,
          useValue: { sortColumn: (): string => 'name', sortAscending: (): boolean => true },
        },
      ],
    });
    TestBed.overrideComponent(PhoneWorkspaceComponent, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(PhoneWorkspaceComponent);
    fixture.componentRef.setInput('device', 'wireless');
    fixture.componentRef.setInput('session', 'pick');
    const c = fixture.componentInstance;
    await c.load();
    const [a, b, d] = c.files();
    c.select(b, new MouseEvent('click'), 1);
    expect(c.chosen()).toEqual([b]);
    c.select(a, new MouseEvent('click'), 2);
    expect(c.selected()).toBe(a);
    c.select(d, new MouseEvent('click', { shiftKey: true }));
    expect(c.chosen().length).toBe(3);
    c.select(b, new MouseEvent('click', { ctrlKey: true }));
    c.context(a);
    expect(c.chosen().length).toBe(2);
    const files = ['a.txt', 'b.TXT', 'Tân (1).txt'].map(Name => ({
      ...a,
      entry: { ...a.entry, Name },
    }));
    expect(batchPhoneNames(files.slice(0, 2), files, 'Tân')).toEqual([
      ['a.txt', 'Tân (2).txt'],
      ['b.TXT', 'Tân (3).TXT'],
    ]);
    expect(batchPhoneNames([], files, 'X')).toEqual([]);
    c.context(null);
    expect(c.chosen().length).toBe(0);
    c.select(d, new MouseEvent('click', { shiftKey: true }), 2);
    expect(c.chosen()).toEqual([d]);
    fixture.destroy();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('refreshes the visible USB folder from R-file pushes, without re-reading MTP or interrupting selection', async () => {
  vi.useFakeTimers();
  const row = { name: 'Tân.txt', dir: false, size: 12, time: 1 };
  const offer = {
    name: 'Redmi',
    folder: '/',
    liveFiles: true,
    localPaste: true,
    manual: true,
    control: false,
  };
  let listing = { path: 'Download', rows: [row, { ...row, name: 'new.txt' }] };
  const openDirectUrl = vi.fn();
  const wire = vi.fn(async (action: string): Promise<unknown> => {
    if (action === 'usb') return { usb: true };
    if (action === 'wait') return offer;
    if (action === 'status') return { control: false, listing };
    if (action === 'browse') return [row];
    if (action === 'preview') return '/tree/phone-preview/token';
    return undefined;
  });
  const portable = vi.fn();
  vi.stubGlobal('treeFiles', { wire, portable });
  try {
    TestBed.configureTestingModule({
      providers: [
        { provide: FileViewerService, useValue: { openDirectUrl } },
        { provide: NautilusFileOperationsService, useValue: {} },
        {
          provide: NautilusSettingsService,
          useValue: { sortColumn: (): string => 'name', sortAscending: (): boolean => true },
        },
      ],
    });
    TestBed.overrideComponent(PhoneWorkspaceComponent, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(PhoneWorkspaceComponent);
    fixture.componentRef.setInput('device', { name: 'Redmi', id: 'mtp', volume: 'Storage' });
    fixture.componentRef.setInput('session', 'phone-a');
    const c = fixture.componentInstance;
    fixture.componentRef.setInput('visible', false);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    c.parts.set(['Download']);
    fixture.componentRef.setInput('autoCable', { name: 'Redmi', serial: '1234' });
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    expect(wire).toHaveBeenCalledWith(
      'usb',
      { serial: '1234', screen: false, automatic: true },
      'phone-a'
    );
    fixture.componentRef.setInput('visible', true);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    expect(wire).toHaveBeenCalledWith('browse', ['Download'], 'phone-a');
    c.select(c.files()[0]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.files()).toHaveLength(2);
    expect(c.chosen()[0].entry.Name).toBe(row.name);
    const selected = c.chosen()[0];
    c.activate(selected);
    await vi.advanceTimersByTimeAsync(0);
    expect(wire).toHaveBeenCalledWith('preview', ['Download', row.name], 'phone-a');
    expect(openDirectUrl).toHaveBeenCalledWith(
      '/tree/phone-preview/token',
      row.name,
      selected.entry
    );
    expect(wire.mock.calls.some(([action]) => ['edit', 'download'].includes(action))).toBe(false);
    listing = { path: 'DCIM', rows: [] };
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.files()).toHaveLength(2);
    await c.mutate('rename', 'renamed.txt');
    expect(wire).toHaveBeenCalledWith('rename', ['Download', row.name, 'renamed.txt'], 'phone-a');
    const folders = ['Tệp 10', 'Tệp 2', 'Tệp 1'];
    const visibleListing = vi.fn();
    c.listing.subscribe(visibleListing);
    listing = {
      path: 'Download',
      rows: folders.map(name => ({ ...row, name, dir: true })),
    };
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.selection().size).toBe(0);
    const sortedFolders = ['Tệp 1', 'Tệp 2', 'Tệp 10'];
    expect(c.files().map(item => item.entry.Name)).toEqual(sortedFolders);
    expect(visibleListing).toHaveBeenLastCalledWith(
      expect.objectContaining({ folders: sortedFolders })
    );
    expect(portable).not.toHaveBeenCalled();
    expect(wire.mock.calls.filter(([action]) => action === 'browse')).toHaveLength(1);
    wire.mockClear();
    fixture.componentRef.setInput('visible', false);
    fixture.detectChanges();
    expect(wire).toHaveBeenCalledWith('unwatch', undefined, 'phone-a');
    fixture.componentRef.setInput('visible', true);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    expect(wire).toHaveBeenCalledWith('browse', ['Download'], 'phone-a');
    expect(wire.mock.calls.some(([action]) => ['close', 'usb', 'open'].includes(action))).toBe(
      false
    );
    fixture.destroy();
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
