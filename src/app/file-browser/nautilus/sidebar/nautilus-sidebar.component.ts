import type { PhoneLocation } from 'src/app/services/ui/nautilus-file-operations.service';
import { LocalSendDialogComponent } from '../context-menu/local-send-dialog.component';
import { localSender } from '../context-menu/lan-bridge';
import { portable, PortableComponent, PortableVolume } from './portable.component';
import { EventListenersService } from 'src/app/services/infrastructure/system/event-listeners.service';
import { toSignal } from '@angular/core/rxjs-interop';
import { folderSizeVisibility } from '../folder-size-visibility';
import type { CablePhone } from '../phone-workspace.component';
import { desktopTrash } from '../../../services/ui/desktop-trash';
import { RfileTrashComponent } from './rfile-trash.component';
import { desktopDriveCleanup, DriveCleanupComponent } from './drive-cleanup.component';
import type { LibraryRequest, MobileLibrary } from './mobile-library.component';
import { ModalService } from 'src/app/services/ui/modal.service';
import { JobManagementService } from 'src/app/services/operations/job-management.service';
import {
  ChangeDetectionStrategy,
  afterRenderEffect,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  OnDestroy,
  output,
  signal,
  untracked,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { MatIconModule } from '@angular/material/icon';
import { MatToolbarModule } from '@angular/material/toolbar';
import { MatDividerModule } from '@angular/material/divider';
import { CdkMenuModule } from '@angular/cdk/menu';

import { MatDialog } from '@angular/material/dialog';
import { IconService } from 'src/app/services/ui/icon.service';
import { PathService } from 'src/app/services/infrastructure/platform/path.service';
import { RemoteManagementService } from 'src/app/services/remote/remote-management.service';
import { FileBrowserItem, ExplorerRoot, STANDARD_MODAL_SIZE, fileBrowserItemKey } from '@app/types';
import { NautilusSettingsService } from 'src/app/services/ui/nautilus-settings.service';
import {
  ItemOrderVisibilityModalComponent,
  ItemOrderVisibilityConfigItem,
  ItemOrderVisibilityResult,
} from 'src/app/features/modals/item-order-visibility-modal/item-order-visibility-modal.component';
import { generatePrefixedId, SlideMenuController } from 'src/app/shared/utils';
import { MatButtonModule } from '@angular/material/button';
import { PersistentMenuItemDirective } from 'src/app/shared/directives/persistent-menu-item.directive';
import { SlidingMenuDirective } from 'src/app/shared/directives/sliding-menu.directive';

import { LocalStorageService } from 'src/app/services/ui/state/local-storage.service';
import { RemoteFileOperationsService } from 'src/app/services/remote/remote-file-operations.service';

interface StorageDevice {
  id: string;
  bus: string;
  model: string;
  size: number;
  letters: string[];
}
interface TransferRow {
  id: string;
  type: string;
  label: string;
  name: string;
  percent: number | null;
  amount: string;
  speed: string;
}
interface Branch {
  folders: FileBrowserItem[];
  state: 'loading' | 'ready' | 'error';
}

function sortAndFilterRoots(
  roots: ExplorerRoot[],
  hidden: Set<string>,
  orderMap: Map<string, number>
): ExplorerRoot[] {
  const visible = roots.filter(r => !hidden.has(r.name));
  if (orderMap.size === 0) return visible;

  return visible.sort((a, b) => (orderMap.get(a.name) ?? 9999) - (orderMap.get(b.name) ?? 9999));
}

@Component({
  selector: 'app-nautilus-sidebar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    TranslatePipe,
    MatIconModule,
    MatButtonModule,
    MatToolbarModule,
    MatDividerModule,
    CdkMenuModule,
    PersistentMenuItemDirective,
    SlidingMenuDirective,
  ],
  templateUrl: './nautilus-sidebar.component.html',
  styleUrl: './nautilus-sidebar.component.scss',
})
export class NautilusSidebarComponent implements OnDestroy {
  private readonly elementRef = inject(ElementRef);
  readonly iconService = inject(IconService);
  private readonly pathService = inject(PathService);
  private readonly remoteMetadata = inject(RemoteManagementService);
  protected readonly settings = inject(NautilusSettingsService);
  private readonly dialog = inject(MatDialog);

  readonly language = inject(TranslateService);
  toggleVietnamese(): void {
    const enable = this.language.getCurrentLang() !== 'vi-VN';
    this.storage.set('tree.language.vi', enable);
    this.language.use(enable ? 'vi-VN' : 'en-US');
  }

  private readonly storage = inject(LocalStorageService);
  private readonly folderOrder = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: 'base',
  });
  private showFolders(root: ExplorerRoot, path: string, items: FileBrowserItem[]): void {
    const key = this.branchKey(root, path);
    const branch: Branch = { state: 'ready', folders: this.sortedFolders(items) };
    this.setBranch(key, branch);
  }

  private readonly operations = inject(RemoteFileOperationsService);
  private readonly branches = signal(new Map<string, Branch>());
  readonly activeListing = input<FileBrowserItem[] | null>(null);
  readonly showHidden = input(false);
  readonly folderSelected = output<{ root: ExplorerRoot; path: string }>();
  readonly dropFolders = computed(() =>
    Array.from(this.branches().values()).flatMap(b => b.folders)
  );

  branchKey(root: ExplorerRoot, path: string): string {
    return JSON.stringify([root.isLocal, root.name, path]);
  }

  branch(root: ExplorerRoot, path: string): Branch | undefined {
    return this.branches().get(this.branchKey(root, path));
  }

  private setBranch(key: string, value?: Branch): void {
    this.branches.update(previous => {
      const next = new Map(previous);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  }

  private sortedFolders(items: FileBrowserItem[]): FileBrowserItem[] {
    return items
      .filter(item => item.entry.IsDir)
      .sort((a, b) => this.folderOrder.compare(a.entry.Name, b.entry.Name));
  }

  async toggleFolder(root: ExplorerRoot, path: string, reload = false): Promise<void> {
    const key = this.branchKey(root, path);
    if (this.branches().has(key) && !reload) {
      this.setBranch(key);
      return;
    }
    const listing = this.activeListing();
    if (listing && this.nautilusRemote()?.name === root.name && this.currentPath() === path) {
      this.showFolders(root, path, listing);
      return;
    }
    const pending: Branch = { state: 'loading', folders: [] };
    this.setBranch(key, pending);
    try {
      const fs = root.isLocal ? root.name : this.pathService.normalizeRemoteForRclone(root.name);
      const { list } = await this.operations.getRemotePaths(
        fs,
        path,
        { dirsOnly: true },
        'filemanager'
      );
      if (this.branches().get(key) !== pending) return;
      const meta = {
        remote: this.pathService.normalizeRemoteName(fs),
        isLocal: root.isLocal,
        remoteType: root.type,
      };
      const items = (list ?? []).map(entry => ({ entry, meta }));
      this.showFolders(root, path, items);
    } catch {
      if (this.branches().get(key) === pending)
        this.setBranch(key, { state: 'error', folders: [] });
    }
  }

  visibleFolders(branch: Branch): FileBrowserItem[] {
    return this.showHidden()
      ? branch.folders
      : branch.folders.filter(f => !f.entry.Name.startsWith('.'));
  }

  focusRow(event: Event): void {
    const toggle = event.currentTarget as HTMLElement;
    toggle.parentElement?.querySelector<HTMLElement>('.tree-name')?.focus();
  }

  treeKey(event: KeyboardEvent, root: ExplorerRoot, path: string): void {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = event.currentTarget as HTMLElement;
    const nodes = Array.from(
      this.elementRef.nativeElement.querySelectorAll('.tree-name')
    ) as HTMLElement[];
    const index = nodes.indexOf(row);
    let target: HTMLElement | undefined;
    switch (event.key) {
      case 'ArrowRight':
        if (!this.branch(root, path)) void this.toggleFolder(root, path);
        else
          target =
            row
              .closest('.tree-node')
              ?.querySelector<HTMLElement>(':scope > .tree-node > .tree-row > .tree-name') ??
            undefined;
        break;
      case 'ArrowLeft':
        if (this.branch(root, path)) void this.toggleFolder(root, path);
        else
          target =
            row
              .closest('.tree-node')
              ?.parentElement?.closest('.tree-node')
              ?.querySelector<HTMLElement>('.tree-name') ?? undefined;
        break;
      case 'ArrowDown':
        target = nodes[index + 1];
        break;
      case 'ArrowUp':
        target = nodes[index - 1];
        break;
      case 'Home':
        target = nodes[0];
        break;
      case 'End':
        target = nodes[nodes.length - 1];
        break;
      case 'F5':
        void this.toggleFolder(root, path, true);
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    target?.focus();
  }

  // Inputs
  readonly isMobile = input.required<boolean>();
  readonly nautilusRemote = input.required<ExplorerRoot | null>();
  readonly starredMode = input.required<boolean>();
  readonly localDrives = input.required<ExplorerRoot[]>();
  readonly cloudRemotes = input.required<ExplorerRoot[]>();
  readonly title = input.required<string>();
  readonly isDragging = input.required<boolean>();

  readonly currentPath = input('');
  readonly isPickerMode = input(false);
  readonly showDeviceSync = input(false);
  readonly hoveredSidebarItem = input<string | null>(null);
  readonly isSearchMode = input(false);

  // Outputs
  readonly remoteSelected = output<ExplorerRoot>();
  readonly remoteOpenedInNewTab = output<ExplorerRoot>();
  readonly remoteOpenedInNewWindow = output<ExplorerRoot>();
  readonly bookmarkOpenedInNewTab = output<FileBrowserItem>();
  readonly starredSelected = output<void>();
  readonly toggleSearch = output<void>();
  protected readonly modals = inject(ModalService);
  readonly trash = desktopTrash;
  readonly filesRestored = output<void>();
  canCleanDrive(root: ExplorerRoot): boolean {
    return (
      !!desktopDriveCleanup() &&
      !this.isPickerMode() &&
      !!root.isLocal &&
      !root.mtpId &&
      (root.name === '/' || /^[a-z]:[\\/]*$/i.test(root.name) || this.isLinuxDataMount(root.name))
    );
  }

  openDriveCleanup(root: ExplorerRoot): void {
    if (!this.canCleanDrive(root)) return;
    const ref = this.dialog.open(DriveCleanupComponent, {
      id: 'drive-cleanup',
      ariaLabelledBy: 'drive-cleanup-title',
      data: root.name,
      width: '42rem',
      maxWidth: '94vw',
      maxHeight: '90vh',
      disableClose: true,
    });
    ref.afterClosed().subscribe(changed => {
      if (changed) this.filesRestored.emit();
    });
  }

  openTrash(): void {
    this.dialog
      .open(RfileTrashComponent, {
        data: this.trash,
        width: '40rem',
        maxWidth: '94vw',
        maxHeight: '90vh',
      })
      .afterClosed()
      .subscribe(() => this.filesRestored.emit());
  }
  readonly showSyncFolders = output<void>();
  readonly requestShortcuts = output<void>();
  readonly requestPreferences = output<void>();
  readonly sidenavAction = output<'close' | 'toggle'>();

  readonly requestAbout = output<ExplorerRoot>();
  readonly requestCleanup = output<ExplorerRoot>();
  readonly requestIndex = output<ExplorerRoot>();
  readonly requestProperties = output<FileBrowserItem>();

  readonly droppedToStarred = output<DragEvent>();
  readonly droppedToRemote = output<{ event: DragEvent; target: ExplorerRoot }>();

  // Context menu sliding controller
  protected readonly menuCtrl = new SlideMenuController(
    '.sidebar-sliding-container',
    () => this.elementRef.nativeElement
  );

  // Computed
  protected readonly getItemKey = fileBrowserItemKey;

  private readonly _orderMap = computed(
    () => new Map<string, number>(this.settings.sidebarDriveOrder().map((name, i) => [name, i]))
  );

  private readonly internalStorage = '/storage/emulated/0';
  readonly displayLocalDrives = computed<ExplorerRoot[]>(() => {
    const serials = this.linkedPhones().flatMap(c =>
      c.transport === 'usb' && c.linked && c.storage === '/' && c.serial
        ? [c.serial.toLowerCase()]
        : []
    );
    const roots = this.localDrives().filter(root => {
      const id = root.mtpId?.toLowerCase();
      return !id || !serials.some(serial => id === serial || id.endsWith('_' + serial));
    });
    const visible = roots.some(root => root.name === this.internalStorage)
      ? roots.filter(root => root.name !== '/')
      : roots;
    return sortAndFilterRoots(visible, this.settings.sidebarHiddenDrives(), this._orderMap());
  });

  readonly localGroups = computed(() => {
    const roots = this.displayLocalDrives();
    return [true, false].map(disk => ({
      disk,
      title: disk ? 'treeSidebar.drives' : 'treeSidebar.folders',
      entries: roots.filter(root => this.isDriveRoot(root.name) === disk),
    }));
  });

  private isDriveRoot(name: string): boolean {
    return (
      name === this.internalStorage ||
      name === '/' ||
      /^[a-z]:[\\/]*$/i.test(name) ||
      this.isLinuxDataMount(name) ||
      this.localDrives().some(root => root.name === name && !!root.mtpId)
    );
  }

  private isLinuxDataMount(name: string): boolean {
    const path = name.replace(/\/$/, '');
    return (
      path.startsWith('/') &&
      !/^\/(?:boot|efi|usr|var)(?:\/|$)/.test(path) &&
      this.deviceRows().some(device => device.letters.includes(path))
    );
  }

  localLabel(root: ExplorerRoot): string {
    const letter = root.name.match(/^[a-z]:/i)?.[0].toUpperCase();
    if (!this.isDriveRoot(root.name) || !letter) return root.label;
    if (root.label === 'nautilus.titles.fileSystem')
      return letter + ' ' + this.language.instant('treeSidebar.system');
    const label = root.label?.trim();
    return !label || label.toUpperCase().includes(letter) ? label || letter : letter + ' ' + label;
  }

  readonly displayCloudRemotes = computed<ExplorerRoot[]>(() =>
    sortAndFilterRoots(this.cloudRemotes(), this.settings.sidebarHiddenDrives(), this._orderMap())
  );

  readonly usage = signal(
    new Map<
      string,
      { text: string; detail: string; at: number; capacity?: { percent: number; free: string } }
    >()
  );
  private activeFolderProbe?: { group: string; key: string; controller: AbortController };
  private readonly pendingSizes = new Set<string>();
  private readonly visibleSizes = new Set<string>();
  private readonly sizeWorkers = new Set<string>();
  private readonly sizeQueue = new Map<string, string>();
  private stopped = false;
  ngOnDestroy(): void {
    this.stopped = true;
  }

  sizeLabel(bytes: number, binaryUnits = false): string {
    const units = binaryUnits
      ? ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
      : ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    const index = bytes > 0 ? Math.min(5, Math.floor(Math.log(bytes) / Math.log(1024))) : 0;
    return (
      (bytes / 1024 ** index).toLocaleString(this.language.getCurrentLang() ?? undefined, {
        maximumFractionDigits: 1,
      }) +
      ' ' +
      units[index]
    );
  }

  private async updateSize(key: string): Promise<void> {
    const [local, name, path] = JSON.parse(key) as [boolean | 'phone', string, string];
    if (local === 'phone') {
      const bridge = (
        globalThis as typeof globalThis & {
          treeFiles?: {
            wire?: (action: 'size', parts: string[], session: string) => Promise<number>;
          };
        }
      ).treeFiles;
      const bytes = await bridge?.wire?.('size', path.split('/'), name).catch(() => undefined);
      if (!this.stopped && this.linkedPhones().some(c => c.id === name)) {
        const text =
          typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes >= 0
            ? this.sizeLabel(bytes)
            : '—';
        this.usage.update(m => new Map(m).set(key, { text, detail: '', at: Date.now() }));
      }
      return;
    }
    const fs = local ? name : this.pathService.normalizeRemoteForRclone(name);
    const volume = !path && (local ? this.isDriveRoot(name) : name !== 'SharedWithMe');
    let capacity: { percent: number; free: string } | undefined;
    let text = '—',
      detail = '';
    try {
      if (volume) {
        const { used, total, free } = await this.operations.getDiskUsage(
          fs,
          undefined,
          'filemanager'
        );
        if (total > 0) {
          const occupied = used >= 0 ? used : total - free;
          const phone = local && name === this.internalStorage;
          const taken = this.sizeLabel(occupied, phone);
          if (phone && free >= 0 && free <= total && occupied >= 0 && occupied <= total) {
            capacity = {
              percent: Math.round((100 * occupied) / total),
              free: this.sizeLabel(free, true),
            };
          }
          text = taken + ' / ' + this.sizeLabel(total, phone);
          detail =
            this.language.getCurrentLang() === 'vi-VN'
              ? 'Đã dùng / tổng dung lượng · Còn trống ' + this.sizeLabel(free)
              : 'Used / total · Free ' + this.sizeLabel(free);
        } else if (used > 0) text = this.sizeLabel(used);
      } else {
        const probe = {
          group: generatePrefixedId('sidebar-size'),
          key,
          controller: new AbortController(),
        };
        this.activeFolderProbe = probe;
        try {
          const { bytes } = await this.operations.getSize(
            fs,
            path,
            'filemanager',
            probe.group,
            local ? probe.controller.signal : undefined
          );
          if (this.activeFolderProbe !== probe) return;
          if (Number.isFinite(bytes) && bytes >= 0) text = this.sizeLabel(bytes);
        } catch {
          if (this.activeFolderProbe !== probe) return;
        } finally {
          if (this.activeFolderProbe === probe) this.activeFolderProbe = undefined;
        }
      }
    } catch {
      /* Inaccessible folders have no reliable size. */
    }
    if (!this.stopped)
      this.usage.update(old => {
        const next = new Map(old);
        next.set(key, { text, detail, at: Date.now(), capacity });
        if (next.size > 500) {
          const oldest = next.keys().next();
          if (!oldest.done) next.delete(oldest.value);
        }
        return next;
      });
  }
  private async drainSizes(lane: string): Promise<void> {
    if (this.sizeWorkers.has(lane)) return;
    this.sizeWorkers.add(lane);
    try {
      while (!this.stopped) {
        const job = [...this.sizeQueue].find(([, type]) => type === lane);
        if (!job) break;
        const key = job[0];
        this.sizeQueue.delete(key);
        if (!this.visibleSizes.has(key)) continue;
        this.pendingSizes.add(key);
        try {
          await this.updateSize(key);
        } finally {
          this.pendingSizes.delete(key);
        }
      }
    } finally {
      this.sizeWorkers.delete(lane);
    }
  }

  private readonly jobs = inject(JobManagementService);
  readonly deviceRows = signal<StorageDevice[]>([]);
  private readonly driveSignature = computed(() =>
    JSON.stringify(this.localGroups()[0].entries.map(d => [d.name, d.label, d.totalSpace]))
  );
  readonly transfers = computed(() => {
    const jobs = this.jobs
      .activeJobs()
      .filter(j => !['list', 'about', 'size', 'info', 'stat'].includes(j.job_type));
    const rows = jobs.map(j => {
      const stats = j.stats;
      const source = [j.source].flat().filter(Boolean);
      const name = stats?.transferring?.[0]?.name || source[0] || j.destination || j.remote_name;
      return this.transferRow(
        'job-' + j.jobid,
        j.job_type,
        name,
        stats?.bytes || 0,
        stats?.totalBytes || 0,
        stats?.speed || 0
      );
    });
    for (const upload of this.operations.pendingWebUploads?.() ?? []) {
      if (!jobs.some(j => j.group === upload.group))
        rows.push(
          this.transferRow(
            'upload-' + upload.group,
            'upload',
            upload.path || upload.remote,
            upload.sent,
            upload.total,
            0
          )
        );
    }
    return rows;
  });

  private transferRow(
    id: string,
    type: string,
    name: string,
    bytes: number,
    total: number,
    speed: number
  ): TransferRow {
    const percent = total > 0 ? Math.min(100, Math.floor((100 * bytes) / total)) : null;
    const parts = name.split(/[\\/]/).filter(Boolean);
    return {
      id,
      type,
      label: parts.at(-1) || name,
      name,
      percent,
      amount:
        total > 0
          ? this.sizeLabel(bytes) + ' / ' + this.sizeLabel(total)
          : bytes > 0
            ? this.sizeLabel(bytes)
            : '',
      speed: speed > 0 ? this.sizeLabel(speed) + '/s' : '',
    };
  }

  readonly portableVolumes = signal<PortableVolume[]>([]);
  readonly cablePhones = signal<CablePhone[]>([]);
  readonly supportsPortable = !!portable();
  readonly supportsPhoneConnections =
    typeof (globalThis as { treeFiles?: { wire?: unknown } }).treeFiles?.wire === 'function';
  readonly refreshStorage = signal(0);
  private readonly deviceChange =
    this.supportsPhoneConnections || this.supportsPortable
      ? toSignal(inject(EventListenersService).windowsDevicesChanged(), { equal: () => false })
      : null;
  readonly linkedPhones = input<
    {
      id: string;
      name: string;
      transport: string;
      serial?: string;
      device?: PortableVolume | 'wireless';
      linked?: boolean;
      storage?: string;
      sizes?: boolean;
    }[]
  >([]);
  readonly availableVolumes = computed(() =>
    this.portableVolumes().filter(
      v =>
        !this.linkedPhones().some(
          c =>
            c.transport === 'usb' &&
            ((c.device &&
              c.device !== 'wireless' &&
              v.id === c.device.id &&
              v.volume === c.device.volume) ||
              (c.storage === '/' && c.serial && v.serial?.toLowerCase() === c.serial.toLowerCase()))
        )
    )
  );

  readonly phoneSelected = output<
    (PortableVolume & { parts?: string[] }) | 'wireless' | { session: string; parts?: string[] }
  >();
  readonly phoneRoots = computed(() => [
    ...this.linkedPhones().map(c => ({
      name: c.name,
      transport: c.transport === 'usb' ? 'USB' : 'Wi-Fi',
      session: c.id,
      storage: c.storage,
      sizes: c.sizes,
      device: !c.linked && c.device && c.device !== 'wireless' ? c.device : null,
    })),
    ...this.availableVolumes().map(device => ({
      name: device.name,
      transport: 'USB',
      session: '',
      storage: undefined,
      sizes: false,
      device,
    })),
  ]);
  readonly usbPhoneRoots = computed(() =>
    this.phoneRoots().filter(root => root.transport === 'USB')
  );
  readonly wifiPhoneRoots = computed(() =>
    this.phoneRoots().filter(root => root.transport === 'Wi-Fi')
  );
  readonly phoneBranches = signal(new Map<string, { folders?: string[]; error?: boolean }>());
  phoneKey(session: string, device: PortableVolume | null, parts: string[]): string {
    const location: PhoneLocation = {
      session: device ? '' : session,
      parts,
      ...(device ? { id: device.id, volume: device.volume } : {}),
    };
    return JSON.stringify(location);
  }
  readonly activePhoneKey = signal('');
  updatePhoneBranch({ location, folders }: { location: PhoneLocation; folders: string[] }): void {
    const key = JSON.stringify({ ...location, session: location.id ? '' : location.session });
    const opening = this.activePhoneKey() !== key;
    this.activePhoneKey.set(key);
    const previous = this.phoneBranches().get(key)?.folders;
    if (
      !opening &&
      (!previous ||
        (previous.length === folders.length && previous.every((name, i) => name === folders[i])))
    )
      return;
    this.phoneBranches.update(m => new Map(m).set(key, { folders }));
  }
  phoneSizeKey(session: string, parts: string[]): string {
    return JSON.stringify(['phone', session, parts.join('/')]);
  }
  async togglePhone(key: string): Promise<void> {
    const branches = new Map(this.phoneBranches());
    if (branches.delete(key)) {
      this.phoneBranches.set(branches);
      return;
    }
    const pending = {};
    branches.set(key, pending);
    this.phoneBranches.set(branches);
    const { id, volume, session, parts } = JSON.parse(key) as PhoneLocation;
    try {
      const bridge = (
        globalThis as typeof globalThis & {
          treeFiles?: {
            wire?: (
              action: 'list',
              parts: string[],
              session: string
            ) => Promise<{ dir: boolean; name: string }[]>;
          };
        }
      ).treeFiles;
      const rows = id
        ? await portable()?.('list', id, volume ? [volume, ...parts] : parts)
        : await bridge?.wire?.('list', parts, session);
      if (!rows) throw Error();
      const order = new Intl.Collator(undefined, { numeric: true });
      const folders = rows
        .filter(r => r.dir)
        .map(r => r.name)
        .sort(order.compare);
      this.phoneBranches.update(m =>
        m.get(key) === pending ? new Map(m).set(key, { folders }) : m
      );
    } catch {
      this.phoneBranches.update(m =>
        m.get(key) === pending ? new Map(m).set(key, { error: true }) : m
      );
    }
  }

  readonly mobileWireless = (
    globalThis as typeof globalThis & {
      __rclone__?: MobileLibrary & { openWireless?: () => void; wirelessStatus?: () => string };
    }
  ).__rclone__;
  readonly libraryFile = output<LibraryRequest & { root: ExplorerRoot }>();
  readonly libraryItems = [
    ['documents', 'file-lines', 'yellow'],
    ['photos', 'library-photo', 'purple'],
    ['videos', 'library-video', 'purple'],
    ['music', 'library-music', 'warn'],
    ['archives', 'folder_zip', 'accent'],
    ['apk', 'library-android', 'primary'],
    ['downloads', 'download', 'accent'],
    ['recent', 'clock', 'orange'],
  ] as const;
  private openingLibrary = false;

  async openLibrary(kind: (typeof this.libraryItems)[number][0] | 'clean'): Promise<void> {
    const bridge = this.mobileWireless;
    if (!bridge?.browseStorage || this.isPickerMode() || this.openingLibrary) return;
    if (kind === 'downloads') {
      const root = this.localDrives().find(r => r.name === this.internalStorage);
      if (root) this.selectFolder(root, 'Download');
      return;
    }
    this.openingLibrary = true;
    try {
      const { MobileLibraryComponent } = await import('./mobile-library.component');
      if (this.stopped || this.isPickerMode()) return;
      const ref = this.dialog.open(MobileLibraryComponent, {
        data: { bridge, kind },
        ariaLabelledBy: 'library-title',
        width: '100vw',
        maxWidth: '100vw',
        height: '100dvh',
        maxHeight: '100dvh',
        autoFocus: false,
      });
      ref.componentInstance.cleaned.subscribe(() => this.filesRestored.emit());
      ref.componentInstance.openFile.subscribe(request => {
        const root = this.localDrives().find(r => r.name === this.internalStorage);
        if (root) this.libraryFile.emit({ root, ...request });
      });
    } finally {
      this.openingLibrary = false;
    }
  }
  async openPortable(device?: PortableVolume): Promise<void> {
    if (!device && this.mobileWireless?.openWireless) {
      this.mobileWireless.openWireless();
      return;
    }
    this.phoneSelected.emit(device ?? 'wireless');
  }
  async mirror(device: PortableVolume): Promise<void> {
    const labels = {
      syncHelp: 'treeSidebar.phoneSync',
      conflict: 'treeSidebar.bothKept',
      sync: 'treeSync.title',
      stop: 'treeSync.disconnect',
      connected: 'treeSync.connected',
      connect: 'treeSync.connect',
      waiting: 'treeSync.waiting',
      upload: 'nautilus.contextMenu.uploadFiles',
      download: 'fileBrowser.fileViewer.download',
      error: 'common.error',
      loading: 'common.loading',
      done: 'treeSync.upToDate',
      refresh: 'common.refresh',
    };
    const ui = Object.fromEntries(
      Object.entries(labels).map(([key, value]) => [key, this.language.instant(value)])
    );
    const bridge = (
      globalThis as typeof globalThis & {
        treeFiles?: {
          dockPhone?: (
            id: string,
            volume: string,
            help: string,
            open: string,
            send: string,
            labels: Record<string, string>
          ) => Promise<boolean | { name: string; path: string; size: number; folder: boolean }[]>;
        };
      }
    ).treeFiles;
    const result = await bridge
      ?.dockPhone?.(
        device.id,
        device.volume,
        'ADB · USB — ' + this.language.instant('treeSidebar.usbHelp'),
        this.language.instant('nautilus.contextMenu.open') + ' R-file',
        this.language.instant('treeShare.localSend'),
        ui
      )
      .catch(() => false);
    if (Array.isArray(result) && result.length && localSender) {
      this.dialog.open(LocalSendDialogComponent, {
        id: 'rfile-local-send',
        width: '36rem',
        maxWidth: '94vw',
        maxHeight: '90vh',
        autoFocus: 'dialog',
        ariaLabelledBy: 'rfile-local-title',
        data: { sender: localSender, files: result },
      });
    }
    if (result) return;
    this.dialog.open(PortableComponent, {
      data: device,
      width: '40rem',
      maxWidth: '94vw',
      maxHeight: '85vh',
      ariaLabel: device.name,
    });
  }
  private readonly pageVisible = folderSizeVisibility();
  readonly mobileLink = signal('offline');
  constructor() {
    effect(cleanup => {
      this.deviceChange?.();
      this.refreshStorage();
      if (!this.supportsPhoneConnections || this.isPickerMode()) return;
      const bridge = (
        globalThis as {
          treeFiles?: { wire?: (action: 'devices') => Promise<CablePhone[]> };
        }
      ).treeFiles;
      let live = true;
      let timer: ReturnType<typeof setTimeout>;
      const scan = async (attempt: number): Promise<void> => {
        const phones = await bridge?.wire?.('devices').catch(() => undefined);
        if (!live) return;
        if (phones) this.cablePhones.set(phones);
        if (attempt < 3)
          timer = setTimeout(() => void scan(attempt + 1), [1600, 4500, 10000][attempt]);
      };
      void scan(0);
      cleanup(() => {
        live = false;
        clearTimeout(timer);
      });
    });
    effect(cleanup => {
      const bridge = this.mobileWireless;
      if (!bridge?.wirelessStatus || !this.pageVisible()) return;
      const update = (): void => this.mobileLink.set(bridge.wirelessStatus?.() ?? 'offline');
      update();
      const timer = setInterval(update, 1500);
      cleanup(() => clearInterval(timer));
    });
    effect(cleanup => {
      this.deviceChange?.();
      this.refreshStorage();
      const request = portable();
      if (!request || this.isPickerMode() || !this.pageVisible()) return;
      let live = true;
      void request('devices')
        .then(volumes => {
          if (live) this.portableVolumes.set(volumes);
        })
        .catch(() => {
          if (live) this.portableVolumes.set([]);
        });
      cleanup(() => {
        live = false;
      });
    });
    effect(cleanup => {
      this.deviceChange?.();
      this.refreshStorage();
      const signature = this.driveSignature();
      if (
        this.isPickerMode() ||
        location.origin !== 'http://127.0.0.1:19763' ||
        signature === '[]'
      ) {
        this.deviceRows.set([]);
        return;
      }
      const controller = new AbortController();
      const timer = setTimeout(async () => {
        try {
          const response = await fetch('/tree-devices.json', {
            signal: controller.signal,
            cache: 'no-store',
          });
          if (!response.ok) return;
          const data: StorageDevice[] = await response.json();
          const letters = new Set(
            this.localGroups()[0].entries.map(d => d.name.slice(0, 2).toUpperCase())
          );
          if (!controller.signal.aborted)
            this.deviceRows.set(
              data
                .map(d => ({
                  ...d,
                  letters: d.letters.filter(l => l.startsWith('/') || letters.has(l)),
                }))
                .filter(d => d.letters.length)
            );
        } catch {
          /* Navigation remains available when Windows cannot enumerate disks. */
        }
      }, 450);
      cleanup(() => {
        clearTimeout(timer);
        controller.abort();
      });
    });

    afterRenderEffect(cleanup => {
      this.displayLocalDrives();
      this.displayCloudRemotes();
      this.branches();
      this.phoneBranches();
      this.phoneRoots();
      this.showHidden();
      if (
        !this.pageVisible() ||
        !this.activeListing() ||
        typeof IntersectionObserver === 'undefined'
      )
        return;
      const observer = new IntersectionObserver(entries => {
        for (const row of entries) {
          const key = row.target.getAttribute('data-size-key');
          if (!key) continue;
          if (!row.isIntersecting) {
            this.visibleSizes.delete(key);
            this.sizeQueue.delete(key);
            continue;
          }
          this.visibleSizes.add(key);
          const cached = this.usage().get(key);
          const [local, name, path] = JSON.parse(key);
          const ttl = local ? 60000 : 600000;
          if (this.pendingSizes.has(key) || (cached && Date.now() - cached.at < ttl)) continue;
          // Keep cheap volume queries independent. Serialize recursive scans, including Home and cloud folders.
          const lane =
            local === 'phone'
              ? 'phone'
              : !path && (local ? this.isDriveRoot(name) : name !== 'SharedWithMe')
                ? 'disk'
                : 'folder';
          this.sizeQueue.set(key, lane);
          void this.drainSizes(lane);
        }
      });
      const timer = setTimeout(
        () =>
          this.elementRef.nativeElement
            .querySelectorAll('[data-size-key]')
            .forEach((row: Element) => observer.observe(row)),
        650
      );
      cleanup(() => {
        clearTimeout(timer);
        observer.disconnect();
        this.visibleSizes.clear();
        this.sizeQueue.clear();
        if (this.activeFolderProbe && (this.stopped || document.hidden)) {
          const { group, key, controller } = this.activeFolderProbe;
          this.activeFolderProbe = undefined;
          this.pendingSizes.delete(key);
          controller.abort();
          void this.jobs.stopJobsByGroup(group).catch(() => undefined);
        }
      });
    });

    effect(() => {
      const roots = this.phoneRoots();
      untracked(() => {
        const connected = (key: string): boolean => {
          const { session, id, volume } = JSON.parse(key) as PhoneLocation;
          return roots.some(root =>
            id
              ? root.device?.id === id && root.device.volume === volume
              : !root.device && root.session === session
          );
        };
        const active = this.activePhoneKey();
        if (active && !connected(active)) this.activePhoneKey.set('');
        const branches = this.phoneBranches();
        if (!branches.size) return;
        const kept = new Map([...branches].filter(([key]) => connected(key)));
        if (kept.size !== branches.size) this.phoneBranches.set(kept);
      });
    });
    effect(() => {
      const roots = [...this.displayLocalDrives(), ...this.displayCloudRemotes()];
      const phones = this.linkedPhones();
      untracked(() => {
        const keys = new Set(roots.map(root => JSON.stringify([root.isLocal, root.name])));
        for (const phone of phones) keys.add(JSON.stringify(['phone', phone.id]));
        const sizes = this.usage();
        const retained = new Map(
          [...sizes].filter(([key]) => keys.has(JSON.stringify(JSON.parse(key).slice(0, 2))))
        );
        if (retained.size !== sizes.size) this.usage.set(retained);
        const current = this.branches();
        const kept = new Map(
          [...current].filter(([key]) => keys.has(JSON.stringify(JSON.parse(key).slice(0, 2))))
        );
        if (kept.size !== current.size) this.branches.set(kept);
      });
    });
    effect(() => {
      const listing = this.activeListing();
      const root = this.nautilusRemote();
      const path = this.currentPath();
      if (!root || !listing) return;
      const key = this.branchKey(root, path);
      if (untracked(() => this.branches().has(key))) {
        untracked(() => this.showFolders(root, path, listing));
      }
    });
  }

  hasFeature(remote: ExplorerRoot, feature: string): boolean {
    return this.remoteMetadata.hasFeature(remote.name, feature);
  }

  readonly driveTooltips = computed<Map<string, string>>(() => {
    const map = new Map<string, string>();
    for (const drive of [...this.displayLocalDrives(), ...this.displayCloudRemotes()]) {
      const pathInfo = drive.name ? `${drive.name}\n` : '';
      if (drive.totalSpace === undefined || drive.totalSpace === 0) {
        map.set(drive.name, pathInfo);
        continue;
      }
      const fs = drive.fileSystem ? ` [${drive.fileSystem}]` : '';
      map.set(drive.name, `${pathInfo}${fs}`);
    }
    return map;
  });

  onConfigureSidebar(): void {
    const all = [...this.localDrives(), ...this.cloudRemotes()];
    const hidden = this.settings.sidebarHiddenDrives();
    const orderMap = this._orderMap();

    const sortedAll = [...all].sort(
      (a, b) => (orderMap.get(a.name) ?? 9999) - (orderMap.get(b.name) ?? 9999)
    );

    const items = sortedAll.map(root => this._toConfigItem(root, !hidden.has(root.name)));
    const defaultItems = all.map(root => this._toConfigItem(root, true));

    this.dialog
      .open(ItemOrderVisibilityModalComponent, {
        ...STANDARD_MODAL_SIZE,
        disableClose: true,
        data: {
          title: 'nautilus.sidebar.configureTitle',
          description: 'nautilus.sidebar.configureDescription',
          mode: 'visibility',
          iconHeader: 'tune',
          items,
          defaultItems,
        },
        panelClass: 'mobile-sheet-dialog',
      })
      .afterClosed()
      .subscribe((result: ItemOrderVisibilityResult | undefined) => {
        if (result) {
          if (result.isReset) {
            this.settings.saveSidebarConfig([], []);
          } else {
            const newOrder = result.items.map(i => i.id);
            const newHidden = result.hiddenIds;
            this.settings.saveSidebarConfig(newOrder, newHidden);
          }
        }
      });
  }

  // Handlers
  onToggleSearch(): void {
    this.toggleSearch.emit();
  }

  selectFolder(root: ExplorerRoot, path: string): void {
    this.folderSelected.emit({ root, path });
    this._closeSidenavOnMobile();
  }

  selectStarred(): void {
    this.starredSelected.emit();
    this._closeSidenavOnMobile();
  }

  onSelectRemote(remote: ExplorerRoot): void {
    this.remoteSelected.emit(remote);
    this._closeSidenavOnMobile();
  }

  onOpenRemoteInNewTab(remote: ExplorerRoot): void {
    this.remoteOpenedInNewTab.emit(remote);
    this._closeSidenavOnMobile();
  }

  onOpenRemoteInNewWindow(remote: ExplorerRoot): void {
    this.remoteOpenedInNewWindow.emit(remote);
    this._closeSidenavOnMobile();
  }

  private _toConfigItem(root: ExplorerRoot, isVisible: boolean): ItemOrderVisibilityConfigItem {
    return {
      id: root.name,
      label: root.label || root.name,
      icon: root.isLocal ? 'hard-drive' : this.iconService.getIconName(root.type),
      isVisible,
    };
  }

  private _closeSidenavOnMobile(): void {
    if (this.isMobile()) this.sidenavAction.emit('close');
  }
}
