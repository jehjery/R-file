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

    fixture = TestBed.createComponent(NautilusSidebarComponent);
    fixture.componentRef.setInput('isMobile', false);
    fixture.componentRef.setInput('nautilusRemote', drive);
    fixture.componentRef.setInput('starredMode', false);
    fixture.componentRef.setInput('localDrives', [home]);
    fixture.componentRef.setInput('cloudRemotes', [drive]);
    fixture.componentRef.setInput('bookmarks', [docs]);
    fixture.componentRef.setInput('title', 'Files');
    fixture.componentRef.setInput('isDragging', false);
    fixture.componentRef.setInput('currentPath', '');
    fixture.detectChanges();
  });

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const one = (selector: string): HTMLElement => {
    const found = el().querySelector<HTMLElement>(selector);
    if (!found) throw new Error(`No element matches ${selector}`);
    return found;
  };
  const remoteItem = (name: string): HTMLElement => one(`[data-sidebar-remote-name="${name}"]`);
  const current = (): HTMLElement[] => [...el().querySelectorAll<HTMLElement>('[aria-current]')];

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

  it('places device sync next to search in the upper-left sidebar header', () => {
    const open = vi.fn();
    fixture.componentInstance.showSyncFolders.subscribe(open);
    expect(el().querySelector('[aria-label="treeSync.title"]')).toBeNull();
    fixture.componentRef.setInput('showDeviceSync', true);
    fixture.detectChanges();
    const sync = one('.header-start button[aria-label="treeSync.title"]');
    expect(sync.previousElementSibling?.getAttribute('aria-label')).toBe(
      'nautilus.sidebar.toggleSearch'
    );
    sync.click();
    expect(open).toHaveBeenCalledOnce();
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
    expect(getSize).toHaveBeenCalledWith(phone.name, 'DCIM', 'filemanager', expect.any(String));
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

  it('marks the bookmark of the open folder instead of its remote', () => {
    fixture.componentRef.setInput('currentPath', 'Documents');
    fixture.detectChanges();

    expect(current()).toEqual([one('[data-sidebar-bookmark-key]')]);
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
