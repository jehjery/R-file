import { localSender } from './lan-bridge';
import { LocalInbox } from './local-receive-dialog.component';
import { LocalSendDialogComponent } from './local-send-dialog.component';
import {
  Component,
  signal,
  inject,
  computed,
  viewChild,
  TemplateRef,
  input,
  output,
  ElementRef,
  ChangeDetectionStrategy,
} from '@angular/core';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { TranslatePipe } from '@ngx-translate/core';
import { MatIconModule } from '@angular/material/icon';
import { MatDividerModule } from '@angular/material/divider';
import { CdkMenuModule } from '@angular/cdk/menu';
import { DatePipe } from '@angular/common';

import { NautilusTabService } from 'src/app/services/ui/nautilus-tab.service';
import { NautilusActionsService } from 'src/app/services/ui/nautilus-actions.service';
import { NautilusFileOperationsService } from 'src/app/services/ui/nautilus-file-operations.service';
import { NautilusSettingsService } from 'src/app/services/ui/nautilus-settings.service';
import { NautilusSelectionService } from 'src/app/services/ui/nautilus-selection.service';
import { PathService } from 'src/app/services/infrastructure/platform/path.service';
import { isServerMode } from 'src/app/services/infrastructure/platform/api-client.service';
import { CopyToClipboardDirective } from '../../../shared/directives/copy-to-clipboard.directive';
import { FileBrowserItem, FilePickerConfig, DEFAULT_PICKER_OPTIONS } from '@app/types';
import { SlideMenuController } from 'src/app/shared/utils';
import { PersistentMenuItemDirective } from 'src/app/shared/directives/persistent-menu-item.directive';
import { SlidingMenuDirective } from 'src/app/shared/directives/sliding-menu.directive';
import { DeviceSyncService, SyncPanel } from 'src/app/services/ui/device-sync.service';

@Component({
  selector: 'app-nautilus-context-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogModule,
    TranslatePipe,
    MatIconModule,
    MatDividerModule,
    CdkMenuModule,
    CopyToClipboardDirective,
    PersistentMenuItemDirective,
    SlidingMenuDirective,
    DatePipe,
  ],
  templateUrl: './nautilus-context-menu.component.html',
  styles: [
    `
      .share-panel {
        padding: 24px;
        display: grid;
        gap: 14px;
        color: var(--window-fg-color);
        overflow-wrap: anywhere;
      }
      .share-panel h2,
      .share-panel p {
        margin: 0;
      }
      .share-panel p {
        line-height: 1.5;
        color: var(--dim-color);
      }
      .share-panel input {
        min-width: 0;
        background: transparent;
        color: inherit;
        border: 1px solid var(--border-color);
        padding: 10px;
        border-radius: 8px;
      }
      .share-options {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-xs);
      }
      .share-files {
        max-block-size: 30vh;
        overflow: auto;
      }
      .sync-folders button {
        display: flex;
        align-items: baseline;
        text-align: start;
        white-space: normal;
        width: 100%;
        justify-content: space-between;
        gap: var(--space-xs);
      }
      .sync-folders {
        gap: var(--space-xs);
      }
      .sync-path {
        user-select: text;
      }
      .share-panel button,
      .share-panel a {
        cursor: pointer;
        font: inherit;
        text-align: center;
        text-decoration: none;
        background: var(--hover-bg-color);
        color: inherit;
        border: 1px solid var(--border-color);
        padding: 9px 14px;
        border-radius: 8px;
      }
      .share-panel button[data-variant='solid'] {
        color: var(--tone-on);
        background: var(--tone);
      }
      .share-options [inert],
      .share-panel button:disabled {
        opacity: 0.6;
        cursor: wait;
      }
      .share-panel :is(a, button):hover {
        border-color: var(--accent-color);
      }
    `,
  ],
  styleUrls: ['../../../styles/_slide-menu.scss'],
})
export class NautilusContextMenuComponent {
  private readonly dialog = inject(MatDialog);
  readonly shareTemplate = viewChild.required<TemplateRef<unknown>>('shareTemplate');
  readonly sharing = signal<FileBrowserItem | null>(null);
  readonly link = signal('');
  readonly busy = signal(false);
  readonly status = signal('');
  readonly syncTemplate = viewChild.required<TemplateRef<unknown>>('syncTemplate');
  private readonly deviceSync = inject(DeviceSyncService);
  readonly sync = this.deviceSync.request;
  readonly canInviteSync = this.deviceSync.canInvite;
  readonly openSyncLocation = output<string>();
  readonly syncPanel = signal<SyncPanel>({ folders: [], history: [] });
  readonly lastDisconnect = computed(() =>
    this.syncPanel().history.find(e => e.kind === 'disconnected' && e.actor && e.item)
  );
  readonly selectedSyncFolderId = signal('');
  readonly selectedSyncFolder = computed(() =>
    this.syncPanel().folders.find(folder => folder.id === this.selectedSyncFolderId())
  );
  readonly selectedSyncHistory = computed(() =>
    this.syncPanel().history.filter(entry => entry.folder === this.selectedSyncFolderId())
  );
  readonly pendingDisconnect = signal('');
  readonly syncBusy = signal(false);
  readonly syncInput = signal('');
  readonly syncCode = signal('');
  readonly syncStatus = signal('');
  readonly syncFiles = signal<FileBrowserItem[]>([]);
  readonly sharedFiles = signal<FileBrowserItem[]>([]);
  readonly canSendLocal = computed(() => {
    const files = this.sharedFiles();
    return !!localSender?.localSend && files.length > 0 && files.every(file => file.meta.isLocal);
  });

  readonly hasLocalSend = !!localSender?.localSend;
  readonly canReceive = !!localSender?.receive;
  readonly inbox = inject(LocalInbox);
  openLocalSend(shareActions?: TemplateRef<unknown>): void {
    if (!this.canSendLocal() || this.dialog.getDialogById('rfile-local-send')) return;
    const files = this.sharedFiles().map(file => ({
      name: file.entry.Name,
      path: this.getFormattedPath(file),
      folder: file.entry.IsDir,
      size: file.entry.Size,
    }));
    this.dialog.open(LocalSendDialogComponent, {
      id: 'rfile-local-send',
      width: '36rem',
      maxWidth: '94vw',
      maxHeight: '90vh',
      autoFocus: 'dialog',
      ariaLabelledBy: 'rfile-local-title',
      data: { sender: localSender, files, shareActions },
    });
  }
  openSync(
    items: (FileBrowserItem | null)[] = this.canInviteSync ? this.shareableSelection() : []
  ): void {
    if (!this.sync || this.syncBusy() || this.dialog.getDialogById('rfile-device-sync')) return;
    this.syncFiles.set(items.filter((item): item is FileBrowserItem => !!item?.meta.isLocal));
    this.syncInput.set('');
    this.syncCode.set('');
    this.syncStatus.set('');
    this.pendingDisconnect.set('');
    this.selectedSyncFolderId.set('');
    this.syncPanel.set({ folders: [], history: [] });
    const dialog = this.dialog.open(this.syncTemplate(), {
      id: 'rfile-device-sync',
      autoFocus: 'dialog',
      width: '560px',
      maxWidth: '94vw',
    });
    void this.refreshSyncPanel();
    const timer = setInterval(() => {
      const check = this.syncCode() && this.sync?.('status');
      if (check) {
        void check
          .then(paired => {
            if (paired === true) {
              this.syncCode.set('');
              this.syncStatus.set('treeSync.paired');
              void this.refreshSyncPanel();
            }
          })
          .catch(() => {
            // The invitation can still be redeemed if the status check fails.
          });
      }
    }, 2000);
    const refresh = setInterval(() => void this.refreshSyncPanel(), 5000);
    dialog.afterClosed().subscribe(() => {
      clearInterval(timer);
      clearInterval(refresh);
    });
  }

  async refreshSyncPanel(): Promise<void> {
    const selection = this.selectedSyncFolderId();
    const result = await this.sync?.('panel', selection || undefined).catch(() => null);
    if (selection !== this.selectedSyncFolderId()) return;
    if (result && typeof result === 'object' && 'folders' in result) this.syncPanel.set(result);
  }

  async syncDevice(
    action: 'invite' | 'join' | 'open' | 'disconnect',
    folder?: string
  ): Promise<void> {
    if (!this.sync || this.syncBusy()) return;
    this.syncBusy.set(true);
    this.syncStatus.set('');
    if (action === 'invite') this.syncCode.set('');
    try {
      const payload =
        action === 'invite'
          ? this.syncFiles().map(item => this.getFormattedPath(item))
          : action === 'join'
            ? this.canInviteSync && this.syncFiles().length
              ? [
                  this.syncInput().trim(),
                  ...this.syncFiles().map(item => this.getFormattedPath(item)),
                ]
              : this.syncInput().trim()
            : folder;
      const result = await this.sync(action, payload);
      if (result && typeof result === 'object' && 'error' in result)
        this.syncStatus.set(result.error);
      else if (action === 'invite' && typeof result === 'string') this.syncCode.set(result);
      else if (action === 'join' && result === true) {
        this.syncInput.set('');
        this.syncStatus.set('treeSync.paired');
        void this.refreshSyncPanel();
      } else if (action === 'disconnect' && result === true) {
        this.pendingDisconnect.set('');
        void this.refreshSyncPanel();
      } else if (action === 'open' && typeof result === 'string') {
        this.dialog.getDialogById('rfile-device-sync')?.close();
        this.openSyncLocation.emit(result);
      } else if (!result) this.syncStatus.set('treeSync.failed');
    } catch {
      this.syncStatus.set('treeSync.failed');
    } finally {
      this.syncBusy.set(false);
    }
  }

  async copySyncCode(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.syncCode());
      this.syncStatus.set('common.copied');
    } catch {
      this.syncStatus.set('common.copyFailed');
    }
  }

  readonly emailOptions = signal(false);
  emailUrl(provider: 'gmail' | 'system'): string {
    const link = this.link();
    if (!link) return '';
    const subject = encodeURIComponent((this.sharing()?.entry.Name ?? '').replace(/[\r\n]/g, ' '));
    const body = encodeURIComponent(link);
    if (provider === 'gmail')
      return 'https://mail.google.com/mail/?view=cm&fs=1&su=' + subject + '&body=' + body;
    const prefix = 'mailto:?';
    return prefix + 'subject=' + subject + '&body=' + body;
  }
  readonly encoded = computed(() => encodeURIComponent(this.link()));
  readonly isArchive = computed(() => {
    const entry = this.actions.contextMenuItem()?.entry;
    return (
      !!entry &&
      !entry.IsDir &&
      (!entry.Name.includes('.') ||
        /\.(7z|rar|zip|tgz|tar(\.(gz|bz2|xz|zst|lz4|lz|br|sz|mz))?)$/i.test(entry.Name))
    );
  });

  private expiresAt = 0;
  private liveLink = '';

  readonly shareableSelection = computed(() => {
    const selected = this.selectionSvc.getSelectedItemsList(this.getActiveFiles());
    return selected.length > 0 &&
      selected.length <= 100 &&
      selected.every(item => item.meta.isLocal)
      ? selected
      : [];
  });

  openSelectedShare(): void {
    const files = this.shareableSelection();
    if (files.length) this.openShare(files[0], files.slice(1));
  }

  openShare(
    item: FileBrowserItem | null = this.actions.contextMenuItem(),
    extra: FileBrowserItem[] = []
  ): void {
    if (!item || (item.entry.IsDir && !item.meta.isLocal) || this.busy()) return;
    if (!this.isServer && this.hasLocalSend && item.meta.isLocal) {
      this.sharedFiles.set([item, ...extra]);
      this.openLocalSend();
      return;
    }
    if (
      extra.length > 0 ||
      this.sharedFiles().length > 1 ||
      Date.now() >= this.expiresAt ||
      this.sharing()?.meta.isLocal !== item.meta.isLocal ||
      this.sharing()?.entry.ModTime !== item.entry.ModTime ||
      this.sharing()?.meta.remote !== item.meta.remote ||
      this.sharing()?.entry.Path !== item.entry.Path
    )
      this.liveLink = '';
    this.link.set('');
    this.emailOptions.set(false);
    this.sharing.set(item);
    this.sharedFiles.set([item, ...extra]);
    this.status.set('');
    if (this.hasLocalSend && this.canSendLocal()) {
      this.openLocalSend(this.shareTemplate());
      return;
    }
    this.dialog.open(this.shareTemplate(), {
      width: '470px',
      maxWidth: '94vw',
      ariaLabel: item.entry.Name,
    });
  }

  async createLink(): Promise<void> {
    const item = this.sharing();
    if (!item || this.busy() || this.link()) return;
    if (this.liveLink && Date.now() < this.expiresAt) {
      this.link.set(this.liveLink);
      return;
    }
    this.busy.set(true);
    this.status.set('');
    const dialog = this.dialog.openDialogs.at(-1);
    const cancel = new AbortController();
    const closing = dialog?.beforeClosed().subscribe(() => cancel.abort());
    try {
      const url = await this.actions.createShareLink(
        item,
        cancel.signal,
        this.sharedFiles().slice(1)
      );
      if (cancel.signal.aborted) return;
      if (!url || new URL(url).protocol !== 'https:') throw new Error('Invalid URL');
      this.expiresAt = item.meta.isLocal ? Date.now() + 3595000 : 0;
      this.liveLink = item.meta.isLocal ? url : '';
      this.link.set(url);
    } catch {
      this.status.set('fileBrowser.properties.failGetLink');
    } finally {
      this.busy.set(false);
      closing?.unsubscribe();
    }
  }

  async revokeLocal(): Promise<void> {
    const key = new URL(this.link()).pathname.slice(1);
    const res = await fetch('/tree/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    });
    if (res.ok) {
      this.link.set('');
      this.liveLink = '';
      this.emailOptions.set(false);
      this.status.set('treeShare.revoked');
    }
  }
  async copyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.link());
      this.status.set('common.copied');
    } catch {
      this.status.set('common.copyFailed');
    }
  }

  private readonly elementRef = inject(ElementRef);

  // Services
  public readonly tabSvc = inject(NautilusTabService);
  public readonly actions = inject(NautilusActionsService);
  public readonly fileOps = inject(NautilusFileOperationsService);
  public readonly settings = inject(NautilusSettingsService);
  protected readonly selectionSvc = inject(NautilusSelectionService);
  protected readonly pathService = inject(PathService);

  protected readonly isServer = isServerMode();

  // Inputs
  readonly files = input<FileBrowserItem[]>([]);
  readonly filesRight = input<FileBrowserItem[]>([]);
  readonly isPickerMode = input<boolean>(false);
  readonly pickerOptions = input<FilePickerConfig>(DEFAULT_PICKER_OPTIONS);
  readonly isCurrentPathRegistered = input<boolean>(false);

  // Outputs
  readonly navigateTo = output<FileBrowserItem>();
  readonly uploadFiles = output<void>();
  readonly uploadFolder = output<void>();
  readonly pasteItems = output<void>();
  readonly selectAll = output<void>();
  readonly toggleSendTo = output<void>();

  // Template references for parent integration
  readonly fileMenuTemplate = viewChild<TemplateRef<unknown>>('fileMenuTemplate');
  readonly pathOptionsMenuTemplate = viewChild<TemplateRef<unknown>>('pathOptionsMenuTemplate');

  // Slide animation controller
  readonly menuCtrl = new SlideMenuController(
    '.nautilus-sliding-container',
    () => this.elementRef.nativeElement
  );

  // Computeds
  protected readonly activeSelectionCount = computed(() => this.tabSvc.activeSelection().size);

  protected readonly supportsPublicLink = this.actions.supportsPublicLink;

  protected readonly fullPathInput = computed(() => {
    if (this.tabSvc.activeStarredMode()) return '';
    return this.pathService.getFullDisplayPath(
      this.tabSvc.activeRemote(),
      this.tabSvc.activePath()
    );
  });

  reset(): void {
    this.menuCtrl.reset();
    this.fileOps.checkSystemClipboard();
  }

  protected copyItems(): void {
    this.fileOps.copyItems(this.selectionSvc.getSelectedItemsList(this.getActiveFiles()));
  }

  protected cutItems(): void {
    this.fileOps.cutItems(this.selectionSvc.getSelectedItemsList(this.getActiveFiles()));
  }

  protected openContextMenuOpen(): void {
    const item = this.actions.contextMenuItem();
    if (item) {
      this.navigateTo.emit(item);
    }
  }

  private getActiveFiles(): FileBrowserItem[] {
    return this.tabSvc.activePaneIndex() === 0 ? this.files() : this.filesRight();
  }

  protected getFormattedPath(item: FileBrowserItem | null): string {
    if (!item) return this.fullPathInput();
    return this.pathService.getFullDisplayPath(
      {
        name: item.meta.remote,
        isLocal: item.meta.isLocal,
      },
      item.entry.Path
    );
  }
}
