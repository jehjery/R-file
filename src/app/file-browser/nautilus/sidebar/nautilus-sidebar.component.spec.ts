import { ModalService } from 'src/app/services/ui/modal.service';
import { JobManagementService } from 'src/app/services/operations/job-management.service';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Signal, signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { axeViolations } from 'src/testing/axe';
import { ExplorerRoot, FileBrowserItem } from '@app/types';
import { IconService } from 'src/app/services/ui/icon.service';
import { PathService } from 'src/app/services/infrastructure/platform/path.service';
import { RemoteManagementService } from 'src/app/services/remote/remote-management.service';
import { NautilusSettingsService } from 'src/app/services/ui/nautilus-settings.service';
import { RemoteFileOperationsService } from 'src/app/services/remote/remote-file-operations.service';
import { NautilusSidebarComponent } from './nautilus-sidebar.component';
import { DriveCleanupComponent } from './drive-cleanup.component';
import { of } from 'rxjs';

const root = (name: string, isLocal = false): ExplorerRoot => ({
  name,
  label: name,
  type: isLocal ? 'hard-drive' : 'cloud',
  isLocal,
});

const bookmark = (remote: string, path: string): FileBrowserItem => ({
  entry: {
    ID: '',
    IsDir: true,
    MimeType: 'inode/directory',
    ModTime: '',
    Name: path.split('/').pop() ?? path,
    Path: path,
    Size: 0,
  },
  meta: { remote, isLocal: false },
});

describe('NautilusSidebarComponent', () => {
  let fixture: ComponentFixture<NautilusSidebarComponent>;
  const list = vi.fn();
  const home = root('Home', true);
  const drive = root('gdrive');
  const docs = bookmark('gdrive', 'Documents');

  beforeEach(async () => {
    localStorage.removeItem('rcman.nautilus.expandedFolders');
    list.mockReset();
    await TestBed.configureTestingModule({
      imports: [NautilusSidebarComponent],
      providers: [
        provideTranslateService(),
        { provide: ModalService, useValue: { openQuickAddRemote: vi.fn() } },
        { provide: JobManagementService, useValue: { activeJobs: signal([]) } },
        { provide: RemoteFileOperationsService, useValue: { getRemotePaths: list } },
        { provide: MatDialog, useValue: { open: vi.fn() } },
        { provide: IconService, useValue: { getIconName: (type: string): string => type } },
        {
          provide: PathService,
          useValue: {
            normalizeRemoteForRclone: (name: string): string => name + ':',
            normalizeRemoteName: (name: string): string => name.replace(/:$/, ''),
          },
        },
        {
          provide: RemoteManagementService,
          useValue: {
            getFeaturesSignal: (): Signal<object> => signal({}),
            hasFeature: (): boolean => false,
          },
        },
        {
          provide: NautilusSettingsService,
          useValue: {
            sidebarDriveOrder: signal<string[]>([]),
            sidebarHiddenDrives: signal(new Set<string>()),
            saveSidebarConfig: vi.fn(),
          },
        },
      ],
    }).compileComponents();

    fixture = createSidebar();
  });

  it('orders phone folders numerically and skips files when expanding the tree', async () => {
    const wire = vi.fn().mockResolvedValue([
      { name: 'Tệp 10', dir: true },
      { name: 'file.txt', dir: false },
      { name: 'Tệp 2', dir: true },
    ]);
    vi.stubGlobal('treeFiles', { wire });
    try {
      const sidebar = fixture.componentInstance;
      const key = sidebar.phoneKey('usb', null, ['Download']);
      await sidebar.togglePhone(key);
      expect(sidebar.phoneBranches().get(key)?.folders).toEqual(['Tệp 2', 'Tệp 10']);
      await sidebar.togglePhone(key);
      expect(sidebar.phoneBranches().has(key)).toBe(false);
      expect(wire).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('releases only disconnected phone branches and ignores late replies from a removed session', async () => {
    const a = { id: 'A', name: 'Redmi', transport: 'qr' };
    const b = { id: 'B', name: 'Redmi', transport: 'qr' };
    const device = { id: 'c', volume: 'Internal', name: 'Redmi', total: 50, free: 20 };
    const wire = vi.fn().mockResolvedValue([{ name: 'late', dir: true }]);
    vi.stubGlobal('treeFiles', { wire });
    try {
      const sidebar = fixture.componentInstance;
      fixture.componentRef.setInput('linkedPhones', [a, b]);
      sidebar.portableVolumes.set([device]);
      fixture.detectChanges();
      for (const session of ['B', 'A']) {
        sidebar.updatePhoneBranch({ location: { session, parts: [] }, folders: ['Thư mục'] });
      }
      const pending = sidebar.togglePhone(sidebar.phoneKey('A', null, ['Thư mục']));
      const mtp = sidebar.phoneKey('', device, []);
      sidebar.phoneBranches.update(m => new Map(m).set(mtp, { folders: ['DCIM'] }));
      fixture.componentRef.setInput('linkedPhones', [b]);
      fixture.detectChanges();
      expect(sidebar.activePhoneKey()).toBe('');
      await pending;
      expect([...sidebar.phoneBranches().keys()]).toEqual([sidebar.phoneKey('B', null, []), mtp]);
      sidebar.portableVolumes.set([]);
      fixture.detectChanges();
      expect([...sidebar.phoneBranches().keys()]).toEqual([sidebar.phoneKey('B', null, [])]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  function createSidebar(): ComponentFixture<NautilusSidebarComponent> {
    const fixture = TestBed.createComponent(NautilusSidebarComponent);
    fixture.componentRef.setInput('isMobile', false);
    fixture.componentRef.setInput('nautilusRemote', drive);
    fixture.componentRef.setInput('starredMode', false);
    fixture.componentRef.setInput('localDrives', [home]);
    fixture.componentRef.setInput('cloudRemotes', [drive]);
    fixture.componentRef.setInput('title', 'Files');
    fixture.componentRef.setInput('isDragging', false);
    fixture.componentRef.setInput('currentPath', '');
    fixture.detectChanges();
    return fixture;
  }

  it('opens cleanup for a desktop drive and refreshes the listing when changes were applied', () => {
    vi.stubGlobal('treeFiles', { driveCleanup: vi.fn() });
    try {
      const component = fixture.componentInstance;
      const modal = vi.mocked(TestBed.inject(MatDialog).open);
      modal.mockReturnValue({ afterClosed: () => of(true) } as ReturnType<MatDialog['open']>);
      const refreshed = vi.fn();
      component.filesRestored.subscribe(refreshed);
      component.openDriveCleanup(home);
      component.openDriveCleanup(drive);
      component.openDriveCleanup({ ...root('/', true), mtpId: 'phone' });
      expect(modal).not.toHaveBeenCalled();

      component.openDriveCleanup(root('E:\\', true));
      expect(modal).toHaveBeenCalledWith(
        DriveCleanupComponent,
        expect.objectContaining({ data: 'E:\\' })
      );
      expect(refreshed).toHaveBeenCalledOnce();

      const usb = root('/media/tan/USB', true);
      fixture.componentRef.setInput('localDrives', [home, usb]);
      fixture.detectChanges();
      component.deviceRows.set([
        { id: 'usb', model: 'USB', bus: 'USB', size: 64, letters: [usb.name] },
      ]);
      expect(component.localGroups().find(group => group.disk)?.entries).toContainEqual(usb);
      expect(component.canCleanDrive(usb)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const one = (selector: string): HTMLElement => {
    const found = el().querySelector<HTMLElement>(selector);
    if (!found) throw new Error(`No element matches ${selector}`);
    return found;
  };
  const remoteItem = (name: string): HTMLElement => one(`[data-sidebar-remote-name="${name}"]`);
  const current = (): HTMLElement[] => [...el().querySelectorAll<HTMLElement>('[aria-current]')];

  it('expands phone folders lazily and opens the selected branch in the correct session', async () => {
    const wire = vi.fn().mockResolvedValue([
      { name: 'DCIM', dir: true },
      { name: 'file.txt', dir: false },
    ]);
    vi.stubGlobal('treeFiles', { wire });
    try {
      fixture.componentRef.setInput('linkedPhones', [
        { id: 'one', transport: 'qr', name: 'Redmi', linked: true },
      ]);
      const selected = vi.fn();
      fixture.componentInstance.phoneSelected.subscribe(selected);
      fixture.detectChanges();
      const buttons = (): HTMLButtonElement[] =>
        Array.from(fixture.nativeElement.querySelectorAll('[data-sidebar-phone]'));
      expect(buttons()).toHaveLength(1);
      const toggle = buttons()[0].previousElementSibling as HTMLButtonElement;
      toggle.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(wire).toHaveBeenCalledWith('list', [], 'one');
      expect(buttons()).toHaveLength(3);
      buttons()[2].click();
      expect(selected).toHaveBeenCalledWith({ session: 'one', parts: ['DCIM'] });
      toggle.click();
      fixture.detectChanges();
      expect(buttons()).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('auto-expands the phone root and shows bytes reported by that session only', async () => {
    const c = fixture.componentInstance;
    fixture.componentRef.setInput('linkedPhones', [
      { id: 'phone-a', name: 'Redmi', transport: 'usb', linked: true, storage: '/', sizes: true },
    ]);
    c.updatePhoneBranch({ location: { session: 'phone-a', parts: [] }, folders: ['DCIM'] });
    fixture.detectChanges();
    const key = c.phoneSizeKey('phone-a', ['DCIM']);
    const wire = vi.fn().mockResolvedValue(1024);
    vi.stubGlobal('treeFiles', { wire });
    try {
      await c['updateSize'](key);
      fixture.detectChanges();
      expect(wire).toHaveBeenCalledExactlyOnceWith('size', ['DCIM'], 'phone-a');
      expect(fixture.nativeElement.textContent).toContain('DCIM');
      expect(fixture.nativeElement.textContent).toContain('1 KB');
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('opens the phone connection chooser without calling the USB helper', async () => {
    const selected = vi.fn();
    fixture.componentInstance.phoneSelected.subscribe(selected);
    await fixture.componentInstance.openPortable();
    expect(selected).toHaveBeenCalledWith('wireless');
    expect(TestBed.inject(MatDialog).open).not.toHaveBeenCalled();
  });

  it('places native Ubuntu and Windows phone storage next to drives and hides a linked duplicate', () => {
    const mtpId = 'Xiaomi_Redmi_ABC123';
    const mtp = {
      ...root('/run/user/1000/gvfs/mtp:host=' + mtpId, true),
      label: 'Redmi Linux',
      mtpId,
    };
    fixture.componentRef.setInput('localDrives', [home, mtp]);
    const component = fixture.componentInstance;
    component.portableVolumes.set([
      {
        name: 'Pixel Windows',
        id: 'mtp',
        volume: 'Storage',
        serial: 'DEF123',
        total: 0,
        free: null,
      },
    ]);
    fixture.detectChanges();
    expect(component.localGroups()[0].entries).toEqual([mtp]);
    expect(el().textContent).toContain('Redmi Linux');
    expect(el().textContent).toContain('Pixel Windows');
    fixture.componentRef.setInput('linkedPhones', [
      {
        id: 'redmi',
        name: 'Redmi linked',
        transport: 'usb',
        linked: true,
        serial: 'abc123',
        storage: '/',
      },
    ]);
    fixture.detectChanges();
    expect(component.localGroups()[0].entries).toEqual([]);
    expect(el().textContent).not.toContain('Redmi Linux');
    expect(el().textContent).toContain('Redmi linked');
  });

  it('shows phone connections with the Ubuntu bridge and without Windows portable storage', () => {
    const wire = vi.fn().mockResolvedValue([]);
    vi.stubGlobal('treeFiles', { wire, ubuntuDeb: true });
    try {
      fixture = createSidebar();
      const selected = vi.fn();
      fixture.componentInstance.phoneSelected.subscribe(selected);
      one('button[aria-label="wireless.title"]').click();
      expect(selected).toHaveBeenCalledExactlyOnceWith('wireless');
      expect(wire).toHaveBeenCalledExactlyOnceWith('devices');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('opens a single USB pane and falls back to browsing when the native helper fails', async () => {
    const device = { id: 'usb', name: 'Redmi', volume: 'Tệp', total: 100, free: 50 };
    const dockPhone = vi.fn().mockResolvedValueOnce(true).mockRejectedValueOnce(Error());
    const modal = TestBed.inject(MatDialog);
    vi.stubGlobal('treeFiles', { dockPhone });
    try {
      const selection = vi.fn();
      fixture.componentInstance.phoneSelected.subscribe(selection);
      await fixture.componentInstance.openPortable(device);
      expect(selection).toHaveBeenCalledWith(device);
      expect(dockPhone).not.toHaveBeenCalled();
      await fixture.componentInstance.mirror(device);
      expect(dockPhone).toHaveBeenCalledWith(
        'usb',
        'Tệp',
        expect.any(String),
        expect.any(String),
        expect.any(String),
        expect.objectContaining({ syncHelp: expect.any(String) })
      );
      expect(modal.open).not.toHaveBeenCalled();
      await fixture.componentInstance.mirror(device);
      expect(modal.open).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ data: device })
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('offers quick add even before the first cloud drive, outside picker mode', () => {
    fixture.componentRef.setInput('cloudRemotes', []);
    fixture.detectChanges();
    const button = 'button[aria-label="titlebar.menu.quickRemote"]';
    one(button).click();
    expect(TestBed.inject(ModalService).openQuickAddRemote).toHaveBeenCalledOnce();
    fixture.componentRef.setInput('isPickerMode', true);
    fixture.detectChanges();
    expect(el().querySelector(button)).toBeNull();
  });

  it('places sync in the two-column shortcuts and removes the bookmarks section', () => {
    const open = vi.fn();
    fixture.componentInstance.showSyncFolders.subscribe(open);
    expect(el().querySelector('[aria-label="treeSync.folders"]')).toBeNull();
    fixture.componentRef.setInput('showDeviceSync', true);
    fixture.detectChanges();
    const shortcuts = [...el().querySelectorAll<HTMLButtonElement>('.sidebar-shortcuts > button')];
    expect(shortcuts.map(button => button.getAttribute('aria-label'))).toEqual([
      'nautilus.titles.starred',
      'treeSync.folders',
    ]);
    expect(el().textContent).not.toMatch(/nautilus\.titles\.bookmarks|Dấu trang|Bookmarks/i);
    expect(el().querySelector('.header-start button[aria-label="treeSync.folders"]')).toBeNull();
    const sync = one('.sidebar-shortcuts button[aria-label="treeSync.folders"]');
    sync.click();
    expect(open).toHaveBeenCalledOnce();
  });

  it('opens connection and multi-device sync from mobile shortcuts without a separate QR row', () => {
    const openWireless = vi.fn();
    vi.stubGlobal('__rclone__', { openWireless, browseStorage: vi.fn() });
    const mobile = TestBed.createComponent(NautilusSidebarComponent);
    try {
      mobile.componentRef.setInput('isMobile', true);
      mobile.componentRef.setInput('nautilusRemote', drive);
      mobile.componentRef.setInput('starredMode', false);
      mobile.componentRef.setInput('localDrives', [home]);
      mobile.componentRef.setInput('cloudRemotes', []);
      mobile.componentRef.setInput('title', 'Files');
      mobile.componentRef.setInput('isDragging', false);
      mobile.componentRef.setInput('showDeviceSync', true);
      const sync = vi.fn();
      mobile.componentInstance.showSyncFolders.subscribe(sync);
      mobile.detectChanges();
      const root = mobile.nativeElement as HTMLElement;
      const connect = root.querySelector<HTMLButtonElement>(
        '.sidebar-shortcut[aria-label="treeSync.connect"]'
      );
      const syncButton = root.querySelector<HTMLButtonElement>(
        '.sidebar-shortcut[aria-label="treeSync.title"]'
      );
      expect(connect).not.toBeNull();
      expect(root.querySelector('button[aria-label="mobileLibrary.title"]')).toBeNull();
      expect(root.querySelector('section[aria-label="mobileLibrary.title"]')).not.toBeNull();
      expect(syncButton).not.toBeNull();
      connect?.click();
      syncButton?.click();
      expect(openWireless).toHaveBeenCalledOnce();
      expect(sync).toHaveBeenCalledOnce();
      expect(root.querySelector('[aria-label="wireless.scan"]')).toBeNull();
    } finally {
      mobile.destroy();
      vi.unstubAllGlobals();
    }
  });

  it('lists the mobile shortcuts below cloud drives without restoring or scanning a library', () => {
    const bridge = { browseStorage: vi.fn() };
    const section = 'section[aria-label="mobileLibrary.title"]';
    expect(el().querySelector(section)).toBeNull();
    vi.stubGlobal('__rclone__', bridge);
    const key = 'rcman.nautilus.mobileLibrary';
    try {
      localStorage.setItem(key, 'true');
      fixture = createSidebar();
      fixture.componentRef.setInput('isMobile', true);
      const storage = root('/storage/emulated/0', true);
      fixture.componentRef.setInput('localDrives', [storage]);
      fixture.detectChanges();
      const library = one(section);
      expect(remoteItem('gdrive').compareDocumentPosition(library)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING
      );
      expect(
        [...library.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))
      ).toEqual([
        'mobileLibrary.documents',
        'mobileLibrary.photos',
        'mobileLibrary.videos',
        'mobileLibrary.music',
        'mobileLibrary.archives',
        'mobileLibrary.apk',
        'mobileLibrary.downloads',
        'mobileLibrary.recent',
        'nautilus.titles.starred',
        'mobileLibrary.clean',
      ]);
      expect(el().querySelectorAll('[data-sidebar-starred]')).toHaveLength(1);
      const starred = vi.fn();
      const folder = vi.fn();
      const sidebarAction = vi.fn();
      fixture.componentInstance.sidenavAction.subscribe(sidebarAction);
      fixture.componentInstance.starredSelected.subscribe(starred);
      fixture.componentInstance.folderSelected.subscribe(folder);
      one('[data-sidebar-starred]').click();
      expect(sidebarAction).toHaveBeenCalledExactlyOnceWith('close');
      one('button[aria-label="mobileLibrary.downloads"]').click();
      expect(starred).toHaveBeenCalledOnce();
      expect(folder).toHaveBeenCalledExactlyOnceWith({ root: storage, path: 'Download' });
      expect(TestBed.inject(MatDialog).open).not.toHaveBeenCalled();
      expect(bridge.browseStorage).not.toHaveBeenCalled();
      fixture.componentRef.setInput('isPickerMode', true);
      fixture.detectChanges();
      expect(el().querySelector(section)).toBeNull();
      expect(el().querySelectorAll('[data-sidebar-starred]')).toHaveLength(1);
    } finally {
      localStorage.removeItem(key);
      vi.unstubAllGlobals();
    }
  });

  it('reveals Starred immediately on phones and leaves a desktop sidebar in place', () => {
    const action = vi.fn();
    const selected = vi.fn();
    fixture.componentInstance.sidenavAction.subscribe(action);
    fixture.componentInstance.starredSelected.subscribe(selected);
    one('[data-sidebar-starred]').click();
    expect(action).not.toHaveBeenCalled();
    fixture.componentRef.setInput('isMobile', true);
    fixture.componentRef.setInput('starredMode', true);
    fixture.detectChanges();
    one('[data-sidebar-starred]').click();
    expect(selected).toHaveBeenCalledTimes(2);
    expect(action).toHaveBeenCalledExactlyOnceWith('close');
  });

  it('opens only the selected category or cleanup and refreshes on successful cleanup', async () => {
    const bridge = { browseStorage: vi.fn() };
    vi.stubGlobal('__rclone__', bridge);
    try {
      fixture = createSidebar();
      const modal = vi.mocked(TestBed.inject(MatDialog).open);
      const subscribe = vi.fn();
      modal.mockReturnValue({
        componentInstance: { openFile: { subscribe: vi.fn() }, cleaned: { subscribe } },
      } as unknown as ReturnType<MatDialog['open']>);
      const refresh = vi.fn();
      fixture.componentInstance.filesRestored.subscribe(refresh);
      for (const kind of ['photos', 'recent', 'clean']) {
        one(`button[aria-label="mobileLibrary.${kind}"]`).click();
        await vi.waitFor(() =>
          expect(modal).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
              data: { bridge, kind },
            })
          )
        );
      }
      expect(modal).toHaveBeenCalledTimes(3);
      expect(refresh).not.toHaveBeenCalled();
      subscribe.mock.lastCall?.[0]();
      expect(refresh).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows live move progress and hides background size probes', () => {
    const active = signal([
      {
        jobid: 1,
        job_type: 'move',
        source: 'E:/videos',
        stats: { bytes: 1073741824, totalBytes: 4294967296, speed: 1048576 },
      },
      { jobid: 2, job_type: 'size' },
    ]);
    (
      TestBed.inject(JobManagementService).activeJobs as unknown as { set(value: unknown): void }
    ).set(active());
    const rows = fixture.componentInstance.transfers();
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ percent: 25, label: 'videos', speed: '1 MB/s' });
  });
  it('reads Android volume space separately from child folder sizes and hides the system partition', async () => {
    const phone = root('/storage/emulated/0', true);
    const sidebar = fixture.componentInstance;
    fixture.componentRef.setInput('localDrives', [root('/', true), phone]);
    fixture.detectChanges();
    expect(sidebar.localGroups().map(g => g.entries)).toEqual([[phone], []]);
    const getDiskUsage = vi.fn().mockResolvedValue({
      used: 123898384 * 1024,
      total: 243666924 * 1024,
      free: 119637468 * 1024,
    });
    const getSize = vi.fn().mockResolvedValue({ bytes: 1024 });
    Object.assign(TestBed.inject(RemoteFileOperationsService), { getDiskUsage, getSize });
    const key = sidebar.branchKey(phone, '');
    await sidebar['updateSize'](key);
    fixture.detectChanges();
    expect(getDiskUsage).toHaveBeenCalledWith(phone.name, undefined, 'filemanager');
    expect(getSize).not.toHaveBeenCalled();
    expect(el().querySelector('progress')?.value).toBe(51);
    expect(el().textContent).toContain('118.2 GiB / 232.4 GiB');
    expect(el().textContent).toContain(sidebar.sizeLabel(119637468 * 1024, true));
    const child = sidebar.branchKey(phone, 'DCIM');
    await sidebar['updateSize'](child);
    expect(getSize).toHaveBeenCalledWith(
      phone.name,
      'DCIM',
      'filemanager',
      expect.any(String),
      expect.any(AbortSignal)
    );
    expect(sidebar.usage().get(child)?.text).toBe('1 KB');
    getDiskUsage.mockRejectedValueOnce(Error('unavailable'));
    await sidebar['updateSize'](key);
    fixture.detectChanges();
    expect(el().querySelector('progress')).toBeNull();
    expect(sidebar.usage().get(key)?.text).toBe('—');
    const linux = root('/', true);
    fixture.componentRef.setInput('localDrives', [linux]);
    expect(sidebar.localGroups()[0].entries).toEqual([linux]);
  });

  it('separates drive roots from folder shortcuts without repeating the letter', () => {
    const disk = { ...root('E:/', true), label: 'WinDATA' };
    const folder = { ...root('E:/Download', true), label: 'Download' };
    fixture.componentRef.setInput('localDrives', [folder, disk]);
    fixture.detectChanges();
    expect(fixture.componentInstance.localGroups().map(g => g.entries)).toEqual([[disk], [folder]]);
    expect(remoteItem('E:/').textContent).toContain('E: WinDATA');
    expect(remoteItem('E:/Download').textContent).toContain('Download');
    expect(fixture.componentInstance.localLabel({ ...disk, label: 'E:' })).toBe('E:');
  });

  it('marks the open remote, and only it, as the current location', () => {
    expect(current()).toEqual([remoteItem('gdrive')]);
    expect(remoteItem('gdrive').getAttribute('aria-current')).toBe('true');
    expect(remoteItem('Home').hasAttribute('aria-current')).toBe(false);
  });

  it('moves the current location to Starred in starred mode', () => {
    fixture.componentRef.setInput('starredMode', true);
    fixture.detectChanges();

    expect(current()).toEqual([one('[data-sidebar-starred]')]);
  });

  it('marks the current drive without displaying a bookmarks section', () => {
    fixture.detectChanges();

    expect(current()).toEqual([remoteItem('gdrive')]);
    expect(el().querySelector('.sidebar-shortcut[aria-label*="bookmark"]')).toBeNull();
  });

  it('marks nothing as current when no location is open', () => {
    fixture.componentRef.setInput('nautilusRemote', null);
    fixture.detectChanges();

    expect(current()).toEqual([]);
  });

  it('exposes the search toggle state as pressed', () => {
    const toggle = one('mat-toolbar .header-start button');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    fixture.componentRef.setInput('isSearchMode', true);
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });

  it('lists only directories, opens nested paths and separates local and cloud', async () => {
    const sidebar = fixture.componentInstance;
    const child = bookmark('gdrive', 'A & B').entry;
    list.mockResolvedValueOnce({ list: [child, { ...child, Name: 'file', IsDir: false }] });
    await sidebar.toggleFolder(drive, '');
    expect(list).toHaveBeenCalledWith('gdrive:', '', { dirsOnly: true }, 'filemanager');
    fixture.detectChanges();
    const open = vi.fn();
    sidebar.folderSelected.subscribe(open);
    one('.tree-node .tree-node .tree-name').click();
    expect(open).toHaveBeenCalledWith({ root: drive, path: 'A & B' });
    list.mockResolvedValueOnce({ list: [] });
    await sidebar.toggleFolder(home, '');
    expect(list).toHaveBeenLastCalledWith('Home', '', { dirsOnly: true }, 'filemanager');
    expect(sidebar.branch(home, '')?.folders).toEqual([]);
    expect(sidebar.branch(drive, '')?.folders).toHaveLength(1);
  });

  it('ignores late responses after collapse and lets a failed branch retry', async () => {
    const sidebar = fixture.componentInstance;
    list.mockResolvedValueOnce({ list: [] });
    const pending = sidebar.toggleFolder(drive, '');
    await sidebar.toggleFolder(drive, '');
    await pending;
    expect(sidebar.branch(drive, '')).toBeUndefined();
    list.mockRejectedValueOnce(new Error('offline'));
    await sidebar.toggleFolder(drive, '');
    expect(sidebar.branch(drive, '')?.state).toBe('error');
    list.mockResolvedValueOnce({ list: null });
    await sidebar.toggleFolder(drive, '', true);
    expect(sidebar.branch(drive, '')?.state).toBe('ready');
  });

  it('expands the focused drive using arrows and keeps a live listing in sync', () => {
    fixture.componentRef.setInput('activeListing', [docs]);
    fixture.detectChanges();
    const button = remoteItem('gdrive');
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    fixture.detectChanges();
    expect(one('.tree-node .tree-node .tree-name').textContent).toContain('Documents');
    expect(list).not.toHaveBeenCalled();
    fixture.componentRef.setInput('activeListing', []);
    fixture.detectChanges();
    expect(el().querySelector('.tree-node .tree-node')).toBeNull();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    fixture.detectChanges();
    expect(fixture.componentInstance.branch(drive, '')).toBeUndefined();
  });

  it('keeps expanded folders when drive metadata refreshes without listing again', async () => {
    list.mockClear();
    list.mockResolvedValueOnce({ list: [docs.entry] });
    await fixture.componentInstance.toggleFolder(drive, '');
    fixture.componentRef.setInput('cloudRemotes', [{ ...drive }]);
    fixture.detectChanges();
    expect(fixture.componentInstance.branch(drive, '')?.state).toBe('ready');
    expect(list).toHaveBeenCalledTimes(1);
  });
  it('has no axe violations', async () => {
    expect(await axeViolations(el())).toEqual([]);
  });
});
