import * as pathUtils from 'src/app/shared/utils/path.utils';
import { RemoteManagementService } from '../remote/remote-management.service';
import { inject, Injectable, signal, computed } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { PathService } from 'src/app/services/infrastructure/platform/path.service';
import { RemoteFileOperationsService } from 'src/app/services/remote/remote-file-operations.service';
import { RemoteFacadeService } from 'src/app/services/facade/remote-facade.service';
import { NotificationService } from 'src/app/services/ui/notification.service';
import { ModalService } from 'src/app/services/ui/modal.service';
import { ExplorerRoot, FileBrowserItem, fileBrowserItemKey, RemoteFeatures } from '@app/types';
import { NautilusService } from 'src/app/services/ui/nautilus.service';
import { NautilusFileOperationsService } from './nautilus-file-operations.service';
import { NautilusTabService } from './nautilus-tab.service';
import { NautilusSelectionService } from './nautilus-selection.service';
import { Clipboard } from '@angular/cdk/clipboard';
import { firstValueFrom } from 'rxjs';
import { FileViewerService } from './file-viewer.service';
import { DownloadService } from 'src/app/services/operations/download.service';

@Injectable()
export class NautilusActionsService {
  private readonly tabSvc = inject(NautilusTabService);
  private readonly selectionSvc = inject(NautilusSelectionService);
  private readonly fileOps = inject(NautilusFileOperationsService);
  private readonly translate = inject(TranslateService);
  private readonly notificationService = inject(NotificationService);
  private readonly remoteOps = inject(RemoteFileOperationsService);
  private readonly pathSvc = inject(PathService);
  private readonly remoteMetadata = inject(RemoteManagementService);
  private readonly remoteFacadeSvc = inject(RemoteFacadeService);
  private readonly fileViewerSvc = inject(FileViewerService);
  private readonly nautilusService = inject(NautilusService);
  private readonly modalService = inject(ModalService);
  private readonly downloadService = inject(DownloadService);
  private readonly clipboard = inject(Clipboard);
  private readonly openWithWindows = (
    globalThis as typeof globalThis & {
      treeFiles?: { openFile?: (path: string) => Promise<boolean> };
    }
  ).treeFiles?.openFile;

  private readonly drive = (
    globalThis as typeof globalThis & {
      treeFiles?: { drive?: (file: object) => Promise<boolean | null> };
    }
  ).treeFiles?.drive;

  private isDrive(item: FileBrowserItem): boolean {
    return (
      !item.meta.isLocal &&
      (item.meta.remoteType === 'drive' ||
        item.meta.remote === 'SharedWithMe' ||
        item.meta.remote === 'GoogleDrive' ||
        this.nautilusService?.lookupRemoteByName(item.meta.remote)?.type === 'drive')
    );
  }

  isWindowsLaunchable(item: FileBrowserItem | null): boolean {
    return (
      !!this.openWithWindows &&
      !!item &&
      (item.meta.isLocal ||
        (!!this.drive && this.isDrive(item) && /\.(exe|msi)$/i.test(item.entry.Name))) &&
      !item.entry.IsDir &&
      /\.(exe|com|bat|cmd|msi|msp|scr|cpl)$/i.test(item.entry.Name)
    );
  }

  async openFile(item: FileBrowserItem, siblings: FileBrowserItem[]): Promise<void> {
    if (
      this.drive &&
      this.isDrive(item) &&
      !item.entry.IsDir &&
      (item.entry.Size < 0 ||
        /\.(xlsx?|docx?|pptx?|ods|odp|odt)$/i.test(item.entry.Name) ||
        this.isWindowsLaunchable(item))
    ) {
      const result = await this.drive({
        id: item.entry.ID,
        remote: item.meta.remote.replace(/:$/, ''),
        path: item.entry.Path.replace(/^\/+/, ''),
        runFile: this.isWindowsLaunchable(item),
        warning: this.translate.instant('rfileBin.runWarning'),
        cancel: this.translate.instant('common.cancel'),
        run: this.translate.instant('nautilus.contextMenu.runFile'),
      }).catch(() => false);
      if (result === false)
        this.notificationService.showError(
          this.translate.instant('fileBrowser.fileViewer.errorOpenNative')
        );
      return;
    }
    if (this.openWithWindows && item.meta.isLocal) {
      await this.openNativeContextItem(item);
    } else {
      await this.openFilePreview(item, siblings);
    }
  }

  isFavorite(item: FileBrowserItem): boolean {
    return this.nautilusService.isSaved('starred', item.meta.remote, item.entry.Path);
  }
  favorite(item: FileBrowserItem): void {
    this.nautilusService.toggleItem('starred', item);
  }
  readonly contextMenuItem = signal<FileBrowserItem | null>(null);

  readonly isCurrentPathBookmarked = computed(() => {
    const remote = this.tabSvc.activeRemote();
    return (
      !!remote && this.nautilusService.isSaved('bookmarks', remote.name, this.tabSvc.activePath())
    );
  });

  toggleCurrentPathBookmark(): void {
    const remote = this.tabSvc.activeRemote();
    if (!remote || this.tabSvc.activeStarredMode()) return;
    const path = this.tabSvc.activePath();
    this.nautilusService.toggleItem('bookmarks', {
      entry: {
        ID: '',
        Name: path ? pathUtils.extractName(path) : remote.label || remote.name,
        Path: path,
        IsDir: true,
        Size: -1,
        ModTime: '',
        MimeType: '',
      },
      meta: { remote: remote.name, isLocal: remote.isLocal, remoteType: remote.type },
    });
  }

  private _resolveItemRemoteInfo(itemOverride?: FileBrowserItem | null): {
    item: FileBrowserItem | null;
    remoteName: string;
    isLocal: boolean;
    path: string;
    remoteType?: string;
  } {
    const item = itemOverride ?? this.contextMenuItem();
    const activeRemote = this.tabSvc.activeRemote();
    const isLocal = item?.meta.isLocal ?? activeRemote?.isLocal ?? true;
    let remoteName = item?.meta.remote ?? activeRemote?.name ?? '';
    if (remoteName && !isLocal) {
      remoteName = this.pathSvc.normalizeRemoteForRclone(remoteName);
    }
    const path = item?.entry.Path ?? this.tabSvc.activePath();
    const remoteType = item?.meta.remoteType ?? activeRemote?.type;
    return { item, remoteName, isLocal, path, remoteType };
  }

  async shareContextItem(itemOverride?: FileBrowserItem): Promise<void> {
    const { item, remoteName, isLocal } = this._resolveItemRemoteInfo(itemOverride);
    if (!item || item.entry.IsDir) return;

    try {
      await this.downloadService.shareFileNatively(
        remoteName,
        item.entry.Path,
        item.entry.Name,
        isLocal
      );
    } catch (err) {
      console.error('Failed to share context menu item:', err);
    }
  }

  async openNativeContextItem(itemOverride?: FileBrowserItem): Promise<void> {
    const { item, remoteName, isLocal, path } = this._resolveItemRemoteInfo(itemOverride);
    if (!item || item.entry.IsDir) return;

    if (isLocal && this.openWithWindows) {
      const fullPath = this.pathSvc.getFullDisplayPath({ name: remoteName, isLocal }, path);
      if (!(await this.openWithWindows(fullPath).catch(() => false))) {
        this.notificationService.showError(
          this.translate.instant('fileBrowser.fileViewer.errorOpenNative')
        );
      }
      return;
    }
    try {
      await this.downloadService.openFileNatively(
        remoteName,
        item.entry.Path,
        item.entry.Name,
        isLocal
      );
    } catch (err) {
      console.error('Failed to open native context menu item:', err);
    }
  }

  openPropertiesDialog(source: 'contextMenu' | 'bookmark', itemOverride?: FileBrowserItem): void {
    const { item, remoteName, isLocal, path, remoteType } =
      this._resolveItemRemoteInfo(itemOverride);
    if (source === 'bookmark' && !item) return;

    const baseName = this.pathSvc.normalizeRemoteName(
      item?.meta.remote ?? this.tabSvc.activeRemote()?.name ?? ''
    );
    const features = this.remoteMetadata.getFeaturesSignal(baseName)() as RemoteFeatures;

    this.modalService.openProperties({
      remoteName,
      path,
      isLocal,
      item: item?.entry,
      remoteType,
      features,
    });
  }

  openShortcutsModal(): void {
    this.modalService.openKeyboardShortcuts({ context: 'nautilus' });
  }

  /** The file browser's preferences, which the app's preferences do not hold. */
  openPreferencesModal(): void {
    this.modalService.openPreferences('nautilus');
  }

  openAboutModal(remote: ExplorerRoot): void {
    this.modalService.openRemoteAbout(remote);
  }

  async confirmAndCleanup(r: ExplorerRoot): Promise<void> {
    await this.remoteFacadeSvc.emptyTrash(r, 'filemanager');
  }

  async openFilePreview(item: FileBrowserItem, activePaneFiles: FileBrowserItem[]): Promise<void> {
    const currentRemote = this.tabSvc.activeRemote();
    const actualRemoteName = item.meta.remote ?? currentRemote?.name;
    if (!actualRemoteName) {
      this.notificationService.showError(this.translate.instant('nautilus.errors.openFileFailed'));
      return;
    }

    const isLocal = item.meta.isLocal;
    // The viewer has one root for its entire playlist. Starred items can span roots.
    const files = activePaneFiles.filter(
      f => f.meta.remote === actualRemoteName && f.meta.isLocal === isLocal
    );
    const idx = files.findIndex(f => fileBrowserItemKey(f) === fileBrowserItemKey(item));
    if (idx === -1) return;

    this.fileViewerSvc.open(
      files.map(f => f.entry),
      idx,
      actualRemoteName,
      isLocal
    );
  }

  async openNewFolder(): Promise<void> {
    const remote = this.tabSvc.activeRemote();
    const path = this.tabSvc.activePath();
    if (!remote) return;

    const existingNames = this.tabSvc.activeFiles().map(f => f.entry.Name);
    const created = await this.fileOps.openNewFolderDialog(remote, path, existingNames);
    if (created) this._refresh(remote, path);
  }

  async openCopyUrlDialog(): Promise<void> {
    const remote = this.tabSvc.activeRemote();
    const path = this.tabSvc.activePath();
    if (!remote) return;

    const changed = await this.fileOps.openCopyUrlDialog(remote, path);
    if (changed) this._refresh(remote, path);
  }

  async openRename(): Promise<void> {
    const item = this.contextMenuItem();
    const remote = this.tabSvc.activeRemote();
    const path = this.tabSvc.activePath();
    if (!item || !remote) return;

    const existingNames = this.tabSvc
      .activeFiles()
      .filter(f => f.entry.Name !== item.entry.Name)
      .map(f => f.entry.Name);

    const changed = await this.fileOps.openRenameDialog(remote, item, existingNames);
    if (changed) this._refresh(remote, path);
  }

  getSelectedOrContextItems(): FileBrowserItem[] {
    const selection = this.tabSvc.activeSelection();
    const selected = this.tabSvc.activeFiles().filter(f => selection.has(fileBrowserItemKey(f)));
    if (selected.length > 0) return selected;
    const ctx = this.contextMenuItem();
    return ctx ? [ctx] : [];
  }

  async deleteSelectedItems(): Promise<void> {
    const remote = this.tabSvc.activeRemote();
    const path = this.tabSvc.activePath();
    if (!remote) return;

    const itemsToDelete = this.getSelectedOrContextItems();
    if (itemsToDelete.length === 0) return;

    const refreshNeeded = await this.fileOps.deleteItems(remote, itemsToDelete);
    if (refreshNeeded) {
      if (this.tabSvc.activeRemote()?.name === remote.name && this.tabSvc.activePath() === path) {
        this.tabSvc.syncSelection(new Set(), this.tabSvc.activePaneIndex());
      }
      this._refresh(remote, path);
    }
  }

  async removeEmptyDirs(current = false): Promise<void> {
    const remote = this.tabSvc.activeRemote();
    const path = this.tabSvc.activePath();
    if (!remote) return;

    if (this.tabSvc.activeStarredMode() || (current && (!path || path === '/'))) return;
    const item = current
      ? {
          entry: {
            ID: '',
            Name: pathUtils.extractName(path),
            Path: path,
            IsDir: true,
            Size: -1,
            ModTime: '',
            MimeType: '',
          },
          meta: { remote: remote.name, isLocal: remote.isLocal, remoteType: remote.type },
        }
      : this.contextMenuItem();
    if (!item?.entry.IsDir) return;

    const changed = await this.fileOps.removeEmptyDirs(remote, item);
    if (changed) this._refresh(remote, path);
  }

  /** Writes directory listings for `path` of `remote`, the open folder by default. */
  async openIndex(
    remote = this.tabSvc.activeRemote(),
    path = this.tabSvc.activePath()
  ): Promise<void> {
    if (!remote) return;

    const changed = await this.remoteFacadeSvc.generateIndex(
      this.pathSvc.normalizeExplorerRoot(remote),
      path,
      'filemanager'
    );
    if (changed) this._refresh(remote, path);
  }

  async createShareLink(
    item: FileBrowserItem,
    cancel?: AbortSignal,
    extra: FileBrowserItem[] = []
  ): Promise<string> {
    const { remoteName, isLocal, path } = this._resolveItemRemoteInfo(item);
    if (extra.length && (!isLocal || extra.length >= 100 || extra.some(file => !file.meta.isLocal)))
      throw Error('Select local files');
    if (!isLocal) return (await this.remoteOps.getPublicLink(remoteName, path)).url;
    const source = this.pathSvc.getFullDisplayPath({ name: remoteName, isLocal }, path);
    const response = await fetch('/tree/share', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        extra.length
          ? {
              paths: [
                source,
                ...extra.map(file => {
                  const info = this._resolveItemRemoteInfo(file);
                  return this.pathSvc.getFullDisplayPath(
                    { name: info.remoteName, isLocal: true },
                    info.path
                  );
                }),
              ],
            }
          : { path: source }
      ),
      signal: cancel,
    });
    if (!response.ok) throw Error('Tunnel unavailable');
    return (await response.json()).url;
  }

  async extractToFolder(): Promise<void> {
    const item = this.contextMenuItem();
    if (!item || item.entry.IsDir) return;
    const source = this.pathSvc.getFullDisplayPath(
      { name: item.meta.remote, isLocal: item.meta.isLocal },
      item.entry.Path
    );
    if (item.meta.isLocal) {
      try {
        const r = await fetch('/tree/extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: source }),
        });
        if (!r.ok) throw Error();
        this.tabSvc.refreshPath(item.meta.remote, this.tabSvc.activePath());
      } catch {
        this.notificationService.showError(
          this.translate.instant('fileBrowser.fileViewer.errorExtract')
        );
      }
      return;
    }
    const choice = firstValueFrom(this.nautilusService.filePickerResult$);
    await this.nautilusService.openFilePicker({ selection: 'folders', mode: 'both', multi: false });
    const result = await choice;
    if (result.cancelled || !result.paths.length) return;
    try {
      await this.remoteOps.archiveExtract(source, result.paths[0]);
    } catch {
      this.notificationService.showError(
        this.translate.instant('fileBrowser.fileViewer.errorExtract')
      );
    }
  }

  async openArchiveCreate(): Promise<void> {
    const remote = this.tabSvc.activeRemote();
    const path = this.tabSvc.activePath();
    if (!remote) return;

    const selectedFiles = this.getSelectedOrContextItems();
    if (selectedFiles.length === 0) return;

    const changed = await this.fileOps.openArchiveCreateDialog(remote, selectedFiles, path);
    if (changed) this._refresh(remote, path);
  }

  openContextMenuOpenInNewTab(): void {
    const item = this.contextMenuItem();
    if (!item?.entry.IsDir) return;

    let root: ExplorerRoot | null = null;
    if (item.meta?.remote) {
      root = this.nautilusService.lookupRemoteByName(item.meta.remote);
    }
    if (!root) {
      root = this.tabSvc.activeRemote();
    }

    if (root) {
      this.tabSvc.createTab(root, item.entry.Path);
    } else {
      console.warn('Could not resolve ExplorerRoot for item', item);
      this.notificationService.showError(this.translate.instant('fileBrowser.resolveRemoteFailed'));
    }
  }

  openContextMenuOpenInNewWindow(): void {
    const item = this.contextMenuItem();
    if (!item?.entry.IsDir) return;
    void this.nautilusService.openStandaloneWindow(item.meta.remote, item.entry.Path);
  }

  openBookmarkInNewTab(bookmark: FileBrowserItem): void {
    const remote = this._resolveBookmarkRemote(bookmark);
    if (remote) this.tabSvc.createTab(remote, bookmark.entry.Path);
  }

  openBookmarkInNewWindow(bookmark: FileBrowserItem): void {
    const remote = this._resolveBookmarkRemote(bookmark);
    if (remote) void this.nautilusService.openStandaloneWindow(remote.name, bookmark.entry.Path);
  }

  readonly supportsPublicLink = computed(() => {
    const item = this.contextMenuItem();
    const remote = this.tabSvc.activeRemote();
    const activeRemoteName = item?.meta.remote ?? remote?.name;
    if (!activeRemoteName) return false;
    const isLocal = item?.meta.isLocal ?? remote?.isLocal ?? true;
    if (isLocal) return false;
    const baseName = this.pathSvc.normalizeRemoteName(activeRemoteName);
    const features = this.remoteMetadata.getFeaturesSignal(baseName)() as RemoteFeatures;
    return !!features?.PublicLink;
  });

  async copyPublicLink(): Promise<void> {
    const { item, remoteName } = this._resolveItemRemoteInfo();
    if (!item || !remoteName) return;

    try {
      const result = await this.remoteOps.getPublicLink(remoteName, item.entry.Path);
      if (result && result.url) {
        const success = this.clipboard.copy(result.url);
        if (success) {
          this.notificationService.showSuccess(this.translate.instant('common.copied'));
        } else {
          this.notificationService.showError(this.translate.instant('common.copyFailed'));
        }
      } else {
        this.notificationService.showError(
          this.translate.instant('fileBrowser.properties.failGetLink')
        );
      }
    } catch (err) {
      console.error('Failed to get public link:', err);
      this.notificationService.showError(
        this.translate.instant('fileBrowser.properties.failGetLink')
      );
    }
  }

  async createFolderWithSelectedItems(): Promise<void> {
    const remote = this.tabSvc.activeRemote();
    const path = this.tabSvc.activePath();
    if (!remote) return;

    const items = this.selectionSvc.getSelectedItemsList(this.tabSvc.activeFiles());
    if (items.length === 0) return;

    const existingNames = this.tabSvc.activeFiles().map(f => f.entry.Name);
    const ref = await this.notificationService.openInput<string>({
      title: this.translate.instant('nautilus.modals.newFolder.title'),
      label: this.translate.instant('nautilus.modals.newFolder.label'),
      icon: 'folder',
      placeholder: this.translate.instant('nautilus.modals.newFolder.placeholder'),
      existingNames,
    });

    let folderName: string | undefined;
    try {
      folderName = await firstValueFrom(ref.afterClosed());
      if (!folderName) return;

      const newPath = pathUtils.joinPath(path, folderName);
      const normalizedRemote = this.pathSvc.normalizeExplorerRoot(remote);

      await this.remoteOps.makeDirectory(normalizedRemote, newPath, 'filemanager');
      await this.fileOps.performFileOperations(items, remote, newPath, 'move');

      if (this.tabSvc.activeRemote()?.name === remote.name && this.tabSvc.activePath() === path) {
        this.tabSvc.syncSelection(new Set(), this.tabSvc.activePaneIndex());
      }
      this._refresh(remote, path);
    } catch (err) {
      console.error('Failed to create folder with selected items', err);
      this.notificationService.showError(
        this.translate.instant('nautilus.errors.createFolderFailed', {
          name: folderName || 'selection',
          error: (err as Error)?.message || String(err),
        })
      );
    }
  }

  async openMultiRename(): Promise<void> {
    const remote = this.tabSvc.activeRemote();
    const path = this.tabSvc.activePath();
    if (!remote) return;

    const items = this.selectionSvc.getSelectedItemsList(this.tabSvc.activeFiles());
    if (items.length === 0) return;

    const ref = this.modalService.openMultiRename({ items, remote });

    const changed = await firstValueFrom(ref.afterClosed());
    if (changed) {
      if (this.tabSvc.activeRemote()?.name === remote.name && this.tabSvc.activePath() === path) {
        this.tabSvc.syncSelection(new Set(), this.tabSvc.activePaneIndex());
      }
      this._refresh(remote, path);
    }
  }

  private _refresh(remote: ExplorerRoot, path: string): void {
    this.tabSvc.refreshPath(remote.name, path);
  }

  private _resolveBookmarkRemote(bookmark: FileBrowserItem): ExplorerRoot | null {
    const remote = this.nautilusService.lookupRemoteByName(bookmark.meta.remote);

    if (!remote) {
      this.notificationService.showError(
        this.translate.instant('nautilus.errors.bookmarkRemoteNotFound', {
          remote: bookmark.meta.remote,
        })
      );
    }
    return remote;
  }
}
