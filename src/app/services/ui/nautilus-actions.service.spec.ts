import { JobManagementService } from '../operations/job-management.service';
import { RemoteManagementService } from '../remote/remote-management.service';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Clipboard } from '@angular/cdk/clipboard';
import { TranslateService } from '@ngx-translate/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NautilusActionsService } from './nautilus-actions.service';
import { NautilusTabService } from './nautilus-tab.service';
import { NautilusSelectionService } from './nautilus-selection.service';
import { NautilusFileOperationsService } from './nautilus-file-operations.service';
import { NautilusService } from './nautilus.service';
import { NotificationService } from './notification.service';
import { ModalService } from './modal.service';
import { FileViewerService } from './file-viewer.service';
import { PathService } from '../infrastructure/platform/path.service';
import { RemoteFileOperationsService } from '../remote/remote-file-operations.service';
import { RemoteFacadeService } from '../facade/remote-facade.service';
import { DownloadService } from '../operations/download.service';
import { ExplorerRoot, FileBrowserItem } from '@app/types';

const remote: ExplorerRoot = { name: 'drive', label: 'Drive', isLocal: false, type: 'drive' };

it('opens Windows files through the shell and keeps cloud files in the viewer', async () => {
  const file = {
    entry: { Name: 'Bộ cài & thử.EXE', Path: 'Downloads/Bộ cài & thử.EXE', IsDir: false },
    meta: { remote: 'E:', isLocal: true },
  } as FileBrowserItem;
  const cloudFile = { ...file, meta: { ...file.meta, remote: 'Drive', isLocal: false } };
  const launch = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const preview = vi.fn();
  const getFullDisplayPath = vi.fn().mockReturnValue('E:\\Downloads\\Bộ cài & thử.EXE');
  const showError = vi.fn();
  const ctx = Object.assign(Object.create(NautilusActionsService.prototype) as object, {
    openWithWindows: launch,
    openFilePreview: preview,
    tabSvc: { activeRemote: signal(null) },
    pathSvc: { getFullDisplayPath },
    notificationService: { showError },
    translate: { instant: (key: string): string => key },
  }) as unknown as NautilusActionsService;

  expect(ctx.isWindowsLaunchable(file)).toBe(true);
  expect(ctx.isWindowsLaunchable(cloudFile)).toBe(false);
  await ctx.openFile(file, [file]);
  expect(getFullDisplayPath).toHaveBeenCalledWith({ name: 'E:', isLocal: true }, file.entry.Path);
  expect(launch).toHaveBeenCalledWith('E:\\Downloads\\Bộ cài & thử.EXE');
  expect(preview).not.toHaveBeenCalled();

  await ctx.openFile(file, [file]);
  expect(showError).toHaveBeenCalledWith('fileBrowser.fileViewer.errorOpenNative');
  expect(preview).not.toHaveBeenCalled();

  await ctx.openFile(cloudFile, [cloudFile]);
  expect(preview).toHaveBeenCalledWith(cloudFile, [cloudFile]);
  expect(launch).toHaveBeenCalledTimes(2);
});

describe('Nautilus action refresh destination', () => {
  let service: NautilusActionsService;
  const tab = {
    activeRemote: signal<ExplorerRoot | null>(remote),
    activePath: signal('original'),
    activeStarredMode: signal(false),
    activeFiles: signal([]),
    refreshPath: vi.fn(),
  };
  const bookmarks = { isSaved: vi.fn(() => false), toggleItem: vi.fn() };
  const viewer = { open: vi.fn() };
  const fileOps = {
    removeEmptyDirs: vi.fn(),
    openNewFolderDialog: vi.fn(),
    openCopyUrlDialog: vi.fn(),
  };
  const modal = { openPreferences: vi.fn() };

  it('cleans the current folder only on explicit request, excluding roots', async () => {
    await service.removeEmptyDirs(true);
    expect(fileOps.removeEmptyDirs).toHaveBeenCalledWith(
      remote,
      expect.objectContaining({ entry: expect.objectContaining({ Path: 'original', IsDir: true }) })
    );
    tab.activePath.set('');
    await service.removeEmptyDirs(true);
    await service.removeEmptyDirs();
    expect(fileOps.removeEmptyDirs).toHaveBeenCalledOnce();
  });
  beforeEach(() => {
    tab.activeRemote.set(remote);
    tab.activePath.set('original');
    tab.activeStarredMode.set(false);
    bookmarks.isSaved.mockReturnValue(false);
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [
        NautilusActionsService,
        {
          provide: JobManagementService,
          useValue: {
            refreshJobs: async (): Promise<{ jobid: number; status: string }[]> => [
              { jobid: 123, status: 'Completed' },
            ],
          },
        },
        { provide: NautilusTabService, useValue: tab },
        { provide: NautilusFileOperationsService, useValue: fileOps },
        { provide: FileViewerService, useValue: viewer },
        { provide: NautilusService, useValue: bookmarks },
        { provide: ModalService, useValue: modal },
        {
          provide: PathService,
          useValue: {
            normalizeRemoteForRclone: (name: string): string =>
              name === 'drive' ? 'drive:' : name,
            extractName: (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? '',
          },
        },
        ...[
          NautilusSelectionService,
          TranslateService,
          NotificationService,
          RemoteFileOperationsService,
          RemoteFacadeService,
          RemoteManagementService,
          DownloadService,
          Clipboard,
        ].map(provide => ({ provide, useValue: {} })),
      ],
    });
    service = TestBed.inject(NautilusActionsService);
  });

  it('shares a local path without uploading to Drive', async () => {
    const request = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ url: 'https://example.com/test' }) });
    vi.stubGlobal('fetch', request);
    try {
      Object.assign(TestBed.inject(PathService), { getFullDisplayPath: () => 'C:/test.txt' });
      const item = {
        entry: { Name: 'test.txt', Path: 'test.txt' },
        meta: { remote: 'C:/', isLocal: true },
      } as FileBrowserItem;
      expect(await service.createShareLink(item)).toBe('https://example.com/test');
      expect(request).toHaveBeenCalledWith(
        '/tree/share',
        expect.objectContaining({ body: JSON.stringify({ path: 'C:/test.txt' }) })
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('uses a single share request for a selected local folder and file', async () => {
    const request = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ url: 'https://example.com/multi' }),
    });
    vi.stubGlobal('fetch', request);
    try {
      Object.assign(TestBed.inject(PathService), {
        getFullDisplayPath: (_root: unknown, path: string): string => 'C:/' + path,
      });
      const first = {
        entry: { Path: 'a-folder', IsDir: true },
        meta: { remote: 'C:/', isLocal: true },
      } as FileBrowserItem;
      const second = { ...first, entry: { ...first.entry, Path: 'Việt & 2.txt', IsDir: false } };
      expect(await service.createShareLink(first, undefined, [second])).toBe(
        'https://example.com/multi'
      );
      expect(request).toHaveBeenCalledExactlyOnceWith(
        '/tree/share',
        expect.objectContaining({
          body: JSON.stringify({ paths: ['C:/a-folder', 'C:/Việt & 2.txt'] }),
        })
      );
      await expect(
        service.createShareLink(first, undefined, [
          {
            ...second,
            meta: { ...second.meta, isLocal: false },
          },
        ])
      ).rejects.toThrow('Select local files');
      expect(request).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it.each(['photos/旅行 & family', 'Documents', 'photos/'])(
    'bookmarks the current folder %s',
    path => {
      tab.activePath.set(path);
      service.toggleCurrentPathBookmark();
      expect(bookmarks.toggleItem).toHaveBeenCalledExactlyOnceWith('bookmarks', {
        entry: {
          ID: '',
          Name: path.split('/').filter(Boolean).pop(),
          Path: path,
          IsDir: true,
          Size: -1,
          ModTime: '',
          MimeType: '',
        },
        meta: { remote: 'drive', isLocal: false, remoteType: 'drive' },
      });
    }
  );

  it('uses the root label for an empty path and preserves local metadata', () => {
    tab.activeRemote.set({ name: 'C:\\', label: 'Windows', isLocal: true, type: 'local' });
    tab.activePath.set('');
    service.toggleCurrentPathBookmark();
    expect(bookmarks.toggleItem).toHaveBeenCalledWith(
      'bookmarks',
      expect.objectContaining({
        entry: expect.objectContaining({ Name: 'Windows', Path: '' }),
        meta: { remote: 'C:\\', isLocal: true, remoteType: 'local' },
      })
    );
  });

  it('does not bookmark a missing remote or the starred view', () => {
    tab.activeRemote.set(null);
    service.toggleCurrentPathBookmark();
    tab.activeRemote.set(remote);
    tab.activeStarredMode.set(true);
    service.toggleCurrentPathBookmark();
    expect(bookmarks.toggleItem).not.toHaveBeenCalled();
  });

  it('checks the current location for the add/remove menu label', () => {
    bookmarks.isSaved.mockReturnValue(true);
    expect(service.isCurrentPathBookmarked()).toBe(true);
    expect(bookmarks.isSaved).toHaveBeenCalledWith('bookmarks', 'drive', 'original');
    tab.activeRemote.set(null);
    expect(service.isCurrentPathBookmarked()).toBe(false);
  });

  it.each(['openNewFolder', 'openCopyUrlDialog'] as const)(
    '%s refreshes the original location after navigation changes',
    async action => {
      let resolve!: (result: boolean) => void;
      const operation =
        action === 'openNewFolder' ? fileOps.openNewFolderDialog : fileOps.openCopyUrlDialog;
      operation.mockImplementationOnce(
        () =>
          new Promise<boolean>(done => {
            resolve = done;
          })
      );
      const pending = service[action]();
      tab.activeRemote.set({ ...remote, name: 'other' });
      tab.activePath.set('elsewhere');
      resolve(true);
      await pending;
      expect(tab.refreshPath).toHaveBeenCalledExactlyOnceWith('drive', 'original');
    }
  );

  it("opens the file browser's own preferences", () => {
    service.openPreferencesModal();
    expect(modal.openPreferences).toHaveBeenCalledExactlyOnceWith('nautilus');
  });

  it('does not refresh a cancelled operation', async () => {
    fileOps.openNewFolderDialog.mockResolvedValueOnce(false);
    await service.openNewFolder();
    expect(tab.refreshPath).not.toHaveBeenCalled();
  });
  it('keeps preview navigation within the selected root and matches the full item identity', async () => {
    tab.activeRemote.set(null);
    const file = (root: string, id = ''): FileBrowserItem => ({
      entry: {
        ID: id,
        Name: 'photo.jpg',
        Path: 'photos/photo.jpg',
        IsDir: false,
        Size: 1,
        ModTime: '',
        MimeType: 'image/jpeg',
      },
      meta: { remote: root, isLocal: false },
    });
    const otherRoot = file('other');
    const first = file('drive', 'first');
    const selected = file('drive', 'selected');
    const next = {
      ...file('drive', 'next'),
      entry: { ...file('drive', 'next').entry, Path: 'photos/next.jpg' },
    };
    await service.openFilePreview(selected, [otherRoot, first, selected, next]);
    expect(viewer.open).toHaveBeenCalledExactlyOnceWith(
      [first.entry, selected.entry, next.entry],
      1,
      'drive',
      false
    );
  });

  it('does not preview a stale item absent from the pane', async () => {
    const selected: FileBrowserItem = {
      entry: {
        ID: '',
        Name: 'photo.jpg',
        Path: 'photo.jpg',
        IsDir: false,
        Size: 1,
        ModTime: '',
        MimeType: '',
      },
      meta: { remote: '/', isLocal: true },
    };
    await service.openFilePreview(selected, []);
    expect(viewer.open).not.toHaveBeenCalled();
  });
});

it('routes an unknown-size Drive spreadsheet and installer through the desktop bridge', async () => {
  const drive = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(false);
  const showError = vi.fn();
  const ctx = Object.assign(Object.create(NautilusActionsService.prototype) as object, {
    drive,
    openWithWindows: vi.fn(),
    notificationService: { showError },
    translate: { instant: (key: string) => key },
  }) as unknown as NautilusActionsService;
  for (const name of ['Thử.xlsx', 'setup.exe', 'second.exe']) {
    const item = {
      entry: { Name: name, Path: '/' + name, Size: -1 },
      meta: { isLocal: false, remote: 'Drive A', remoteType: 'drive' },
    } as FileBrowserItem;
    await ctx.openFile(item, []);
    expect(drive).toHaveBeenLastCalledWith(
      expect.objectContaining({ remote: 'Drive A', path: name, runFile: name.endsWith('.exe') })
    );
  }
  expect(showError).toHaveBeenCalledTimes(1);
});
