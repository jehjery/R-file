import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { OverlayContainer } from '@angular/cdk/overlay';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { describe, expect, it, vi } from 'vitest';
import { ExplorerRoot, FileBrowserItem } from '@app/types';
import { DeviceSyncService, SyncPanel } from 'src/app/services/ui/device-sync.service';
import { NautilusActionsService } from 'src/app/services/ui/nautilus-actions.service';
import { NautilusTabService } from 'src/app/services/ui/nautilus-tab.service';
import { NautilusFileOperationsService } from 'src/app/services/ui/nautilus-file-operations.service';
import { NautilusSettingsService } from 'src/app/services/ui/nautilus-settings.service';
import { NautilusSelectionService } from 'src/app/services/ui/nautilus-selection.service';
import { PathService } from 'src/app/services/infrastructure/platform/path.service';
import { NautilusContextMenuComponent } from './nautilus-context-menu.component';

it('opens an individual folder and shows only its timestamps, operations and files', async () => {
  const first = { id: 'rfile-1111111111111111', label: 'First folder', connected: true };
  const second = { id: 'rfile-2222222222222222', label: 'Second folder', connected: false };
  const time = '2026-12-26T10:24:37.000Z';
  const data: SyncPanel = {
    folders: [first, second],
    history: [
      { folder: first.id, kind: 'finished', operation: 'delete', item: 'first.txt', time },
      { folder: second.id, kind: 'local', operation: 'create', item: 'second.txt', time },
    ],
  };
  await TestBed.configureTestingModule({
    imports: [NautilusContextMenuComponent],
    providers: [
      provideTranslateService(),
      { provide: DeviceSyncService, useValue: { request: vi.fn().mockResolvedValue(data) } },
      { provide: NautilusActionsService, useValue: { supportsPublicLink: signal(false) } },
      ...[
        NautilusTabService,
        NautilusFileOperationsService,
        NautilusSettingsService,
        NautilusSelectionService,
        PathService,
      ].map(provide => ({ provide, useValue: {} })),
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(NautilusContextMenuComponent);
  fixture.detectChanges();
  fixture.componentInstance.openSync();
  const dialog = TestBed.inject(MatDialog);
  const overlay = TestBed.inject(OverlayContainer).getContainerElement();
  const click = (label: string): void => {
    const button = [...overlay.querySelectorAll('button')].find(button =>
      button.textContent?.includes(label)
    );
    expect(button).toBeDefined();
    button?.click();
    fixture.detectChanges();
  };
  try {
    await fixture.whenStable();
    expect(overlay.textContent).not.toContain('first.txt');
    click(first.label);
    expect(overlay.querySelector('time')?.getAttribute('datetime')).toBe(time);
    expect(overlay.textContent).toContain('treeSync.operation.delete');
    expect(overlay.textContent).toContain('first.txt');
    expect(overlay.textContent).not.toContain('second.txt');
    click('common.back');
    click(second.label);
    expect(overlay.textContent).toContain('treeSync.operation.create');
    expect(overlay.textContent).toContain('second.txt');
    expect(overlay.textContent).not.toContain('first.txt');
  } finally {
    dialog.closeAll();
  }
});

describe('Nautilus context menu paths', () => {
  it.each(['/', '/mnt/data', 'C:\\', 'drive'])(
    'formats the item root %s instead of the panel root',
    remote => {
      const item: FileBrowserItem = {
        entry: {
          ID: '',
          Name: 'file.txt',
          Path: 'folder/file.txt',
          IsDir: false,
          Size: 1,
          ModTime: '',
          MimeType: '',
        },
        meta: { remote, isLocal: remote !== 'drive', remoteType: 'test' },
      };
      const format = vi.fn(
        (_root: Pick<ExplorerRoot, 'name' | 'isLocal'>, _path: string): string => 'full path'
      );
      const context = { pathService: { getFullDisplayPath: format } };
      expect(
        NautilusContextMenuComponent.prototype['getFormattedPath'].call(
          context as unknown as NautilusContextMenuComponent,
          item
        )
      ).toBe('full path');
      expect(format).toHaveBeenCalledExactlyOnceWith(
        { name: remote, isLocal: item.meta.isLocal },
        item.entry.Path
      );
    }
  );
  it('requires explicit creation and never creates or copies on open or reopen', async () => {
    const item = {
      entry: { Name: 'test.txt', Path: 'test.txt' },
      meta: { isLocal: true, remote: 'E:' },
    };
    const ctx = {
      actions: {
        contextMenuItem: (): typeof item => item,
        createShareLink: vi.fn().mockResolvedValue('https://example.com/test'),
      },
      busy: signal(false),
      emailOptions: signal(false),
      sharing: signal<unknown>(null),
      sharedFiles: signal<FileBrowserItem[]>([]),
      link: signal(''),
      status: signal(''),
      dialog: { open: vi.fn(), openDialogs: [] },
      shareTemplate: (): null => null,
      createLink: NautilusContextMenuComponent.prototype.createLink,
      copyLink: vi.fn(),
      expiresAt: 0,
    };
    const open = (): void =>
      NautilusContextMenuComponent.prototype.openShare.call(
        ctx as unknown as NautilusContextMenuComponent
      );
    open();
    expect(ctx.dialog.open).toHaveBeenCalledOnce();
    expect(ctx.actions.createShareLink).not.toHaveBeenCalled();
    expect(ctx.copyLink).not.toHaveBeenCalled();
    expect(ctx.link()).toBe('');
    const create = (): Promise<void> =>
      NautilusContextMenuComponent.prototype.createLink.call(
        ctx as unknown as NautilusContextMenuComponent
      );
    await Promise.all([create(), create()]);
    expect(ctx.actions.createShareLink).toHaveBeenCalledOnce();
    expect(ctx.link()).toBe('https://example.com/test');
    open();
    expect(ctx.link()).toBe('');
    expect(ctx.copyLink).not.toHaveBeenCalled();
    await create();
    expect(ctx.actions.createShareLink).toHaveBeenCalledOnce();
    ctx.expiresAt = 0;
    open();
    expect(ctx.link()).toBe('');
    expect(ctx.actions.createShareLink).toHaveBeenCalledOnce();
  });
  it.each(['gmail', 'system'] as const)('prepares %s email without a recipient', provider => {
    const url = 'https://example.com/a?x=2&test=1#link';
    const ctx = {
      link: signal(''),
      sharing: (): { entry: { Name: string } } => ({ entry: { Name: 'Thử & #1.7z' } }),
    };
    const compose = (): string =>
      NautilusContextMenuComponent.prototype.emailUrl.call(
        ctx as unknown as NautilusContextMenuComponent,
        provider
      );
    expect(compose()).toBe('');
    ctx.link.set(url);
    const parsed = new URL(compose());
    expect(parsed.searchParams.get('body')).toBe(url);
    expect(parsed.searchParams.get(provider === 'gmail' ? 'su' : 'subject')).toBe('Thử & #1.7z');
    expect(parsed.searchParams.has('to')).toBe(false);
    expect(parsed.protocol).toBe(provider === 'system' ? 'mailto:' : 'https:');
  });
  it('passes existing selections with the code and preserves them when the destination conflicts', async () => {
    const ctx = {
      canInviteSync: true,
      syncFiles: signal(['a', 'b']),
      getFormattedPath: (item: string): string => 'E:/test/' + item,
      sync: vi.fn().mockResolvedValue({ error: 'treeSync.conflict' }),
      syncBusy: signal(false),
      syncStatus: signal(''),
      syncInput: signal(' RFILE2.example '),
    };
    await NautilusContextMenuComponent.prototype.syncDevice.call(
      ctx as unknown as NautilusContextMenuComponent,
      'join'
    );
    expect(ctx.sync).toHaveBeenCalledWith('join', ['RFILE2.example', 'E:/test/a', 'E:/test/b']);
    expect(ctx.syncStatus()).toBe('treeSync.conflict');
    expect(ctx.syncFiles()).toEqual(['a', 'b']);
  });
  it('trims the invitation and reports a successful pairing', async () => {
    const ctx = {
      sync: vi.fn().mockResolvedValue(true),
      syncBusy: signal(false),
      syncInput: signal('  RFILE1.example  '),
      syncCode: signal(''),
      syncStatus: signal(''),
      refreshSyncPanel: vi.fn(),
    };
    await NautilusContextMenuComponent.prototype.syncDevice.call(
      ctx as unknown as NautilusContextMenuComponent,
      'join'
    );
    expect(ctx.sync).toHaveBeenCalledWith('join', 'RFILE1.example');
    expect(ctx.syncStatus()).toBe('treeSync.paired');
    expect(ctx.syncInput()).toBe('');
    expect(ctx.syncBusy()).toBe(false);
    expect(ctx.refreshSyncPanel).toHaveBeenCalledOnce();
  });
  it('refreshes the folder list after the requested folder is disconnected', async () => {
    const ctx = {
      sync: vi.fn().mockResolvedValue(true),
      syncBusy: signal(false),
      syncStatus: signal(''),
      pendingDisconnect: signal('rfile-aaaabbbbccccdddd'),
      refreshSyncPanel: vi.fn(),
    };
    await NautilusContextMenuComponent.prototype.syncDevice.call(
      ctx as unknown as NautilusContextMenuComponent,
      'disconnect',
      'rfile-aaaabbbbccccdddd'
    );
    expect(ctx.sync).toHaveBeenCalledWith('disconnect', 'rfile-aaaabbbbccccdddd');
    expect(ctx.pendingDisconnect()).toBe('');
    expect(ctx.refreshSyncPanel).toHaveBeenCalledOnce();
  });
  it('includes the selected local items when creating an invitation', async () => {
    const items = [
      { entry: { Path: 'ảnh QA.txt' } },
      { entry: { Path: 'Thư mục 1', IsDir: true } },
    ] as FileBrowserItem[];
    const ctx = {
      sync: vi.fn().mockResolvedValue('RFILE1.example'),
      syncBusy: signal(false),
      syncFiles: signal(items),
      syncCode: signal(''),
      syncStatus: signal(''),
      getFormattedPath: (item: FileBrowserItem): string => 'E:/test/' + item.entry.Path,
    };
    await NautilusContextMenuComponent.prototype.syncDevice.call(
      ctx as unknown as NautilusContextMenuComponent,
      'invite'
    );
    expect(ctx.sync).toHaveBeenCalledExactlyOnceWith('invite', [
      'E:/test/ảnh QA.txt',
      'E:/test/Thư mục 1',
    ]);
    expect(ctx.syncCode()).toBe('RFILE1.example');
  });
  it('starts discovery directly from Share and keeps link actions available', () => {
    const file = { entry: { Name: 'a.txt' }, meta: { isLocal: true } };
    const ctx = {
      isServer: true,
      hasLocalSend: true,
      canSendLocal: (): boolean => true,
      openLocalSend: vi.fn(),
      shareTemplate: (): string => 'actions',
      busy: signal(false),
      sharedFiles: signal([]),
      sharing: signal(null),
      emailOptions: signal(false),
      link: signal(''),
      status: signal(''),
      expiresAt: 0,
    };
    NautilusContextMenuComponent.prototype.openShare.call(
      ctx as unknown as NautilusContextMenuComponent,
      file as FileBrowserItem
    );
    expect(ctx.openLocalSend).toHaveBeenCalledWith('actions');
    expect(ctx.sharedFiles()).toEqual([file]);
    expect(ctx.link()).toBe('');
  });
  it('opens a dedicated LocalSend dialog with the exact selection and no public link', () => {
    const ctx = {
      sharedFiles: signal([
        { entry: { Name: 'á.txt', Path: '/home/á.txt' } },
        { entry: { Name: 'folder', Path: '/home/folder', IsDir: true } },
      ]),
      canSendLocal: (): boolean => true,
      dialog: { getDialogById: vi.fn(), open: vi.fn() },
      getFormattedPath: (file: FileBrowserItem): string => file.entry.Path,
      actions: { createShareLink: vi.fn() },
    };
    const open = (): void =>
      NautilusContextMenuComponent.prototype.openLocalSend.call(
        ctx as unknown as NautilusContextMenuComponent
      );
    open();
    expect(
      ctx.dialog.open.mock.calls[0][1].data.files.map((f: { path: string }) => f.path)
    ).toEqual(['/home/á.txt', '/home/folder']);
    ctx.dialog.getDialogById.mockReturnValue({});
    open();
    expect(ctx.dialog.open).toHaveBeenCalledTimes(1);
    expect(ctx.actions.createShareLink).not.toHaveBeenCalled();
  });
  it('copies the current location when no item is selected', () => {
    const context = { fullPathInput: (): string => '/home/test' };
    expect(
      NautilusContextMenuComponent.prototype['getFormattedPath'].call(
        context as unknown as NautilusContextMenuComponent,
        null
      )
    ).toBe('/home/test');
  });
});
