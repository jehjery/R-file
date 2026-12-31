import type { PhoneLocation } from 'src/app/services/ui/nautilus-file-operations.service';
import { folderSizeVisibility } from '../folder-size-visibility';
import { Injector } from '@angular/core';
import { RemoteFileOperationsService } from 'src/app/services/remote/remote-file-operations.service';
import { JobManagementService } from 'src/app/services/operations/job-management.service';
import { PathService } from 'src/app/services/infrastructure/platform/path.service';
import {
  Component,
  input,
  output,
  inject,
  TemplateRef,
  computed,
  signal,
  viewChild,
  ElementRef,
  OnDestroy,
  ChangeDetectionStrategy,
  effect,
  afterRenderEffect,
  afterNextRender,
  untracked,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { CdkMenuModule } from '@angular/cdk/menu';
import { MatTableModule } from '@angular/material/table';
import { TranslatePipe } from '@ngx-translate/core';
import { FormatFileSizePipe, FormatRelativeDatePipe } from '@app/pipes';
import { IconService } from 'src/app/services/ui/icon.service';
import { NautilusService } from 'src/app/services/ui/nautilus.service';
import { NautilusDragDropService } from 'src/app/services/ui/nautilus-drag-drop.service';
import { Entry, FileBrowserItem, fileBrowserItemKey } from '@app/types';
import { generatePrefixedId, getShareInfo } from 'src/app/shared/utils';

import { HoldSelectDirective } from '../hold-select.directive';
import { PillDirective } from '../../../shared/directives/pill.directive';
export function shouldDragOutside(
  event: Pick<PointerEvent, 'buttons' | 'altKey' | 'clientX' | 'clientY'>,
  width: number,
  height: number
): boolean {
  return (
    (event.buttons & 1) !== 0 &&
    (event.altKey ||
      event.clientX < 0 ||
      event.clientY < 0 ||
      event.clientX >= width ||
      event.clientY >= height)
  );
}

@Component({
  selector: 'app-nautilus-view-pane',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    HoldSelectDirective,
    NgTemplateOutlet,
    MatIconModule,
    MatButtonModule,
    CdkMenuModule,
    MatTableModule,
    TranslatePipe,
    FormatFileSizePipe,
    FormatRelativeDatePipe,
    PillDirective,
  ],
  templateUrl: './nautilus-view-pane.component.html',
  styleUrl: './nautilus-view-pane.component.scss',
})
export class NautilusViewPaneComponent implements OnDestroy {
  readonly gridContainer = viewChild<ElementRef<HTMLElement>>('gridContainer');
  readonly listContainer = viewChild<ElementRef<HTMLElement>>('listContainer');

  private readonly nautilusService = inject(NautilusService);
  protected readonly dragDrop = inject(NautilusDragDropService);
  protected readonly iconService = inject(IconService);
  protected readonly getShareInfo = getShareInfo;

  // --- Inputs ---
  readonly phoneSource = input<PhoneLocation>();
  readonly externalVolume = input(false);
  public readonly files = input.required<FileBrowserItem[]>();
  public readonly selection = input.required<Set<string>>();
  public readonly paneIndex = input.required<0 | 1>();
  public readonly isSplitEnabled = input.required<boolean>();
  public readonly loading = input.required<boolean>();
  public readonly error = input<string | null>(null);

  public readonly layout = input.required<'grid' | 'list'>();
  public readonly iconSize = input.required<number>();
  public readonly listRowHeight = input.required<number>();
  public readonly isDragging = input.required<boolean>();
  public readonly hoveredFolder = input<FileBrowserItem | null>(null);
  public readonly hoveredFolderPaneIndex = input<number | null>(null);
  public readonly cutItemPaths = input.required<Set<string>>();
  public readonly starredMode = input.required<boolean>();
  public readonly sortKey = input.required<string>();
  public readonly sortDirection = input.required<'asc' | 'desc'>();
  public readonly activePaneIndex = input.required<0 | 1>();
  public readonly isItemSelectable = input.required<(entry: Entry) => boolean>();
  public readonly fileMenu = input<TemplateRef<unknown> | null | undefined>(undefined);
  public readonly isMultiSelectEnabled = input<boolean>(true);
  public readonly isMobile = input<boolean>(false);
  public readonly directoryKey = input<string>('');

  // --- Outputs ---
  public readonly switchPane = output<0 | 1>();
  public readonly clearSelection = output<0 | 1>();
  public readonly setContextItem = output<FileBrowserItem | null>();
  public readonly dropToCurrentDirectory = output<{ event: DragEvent; paneIndex: 0 | 1 }>();
  public readonly dragStarted = output<{ event: DragEvent; item: FileBrowserItem }>();
  public readonly dragEnded = output<void>();
  public readonly itemClick = output<{ item: FileBrowserItem; event: Event; index: number }>();
  public readonly itemNavigation = output<{
    item: FileBrowserItem;
    event: KeyboardEvent;
    index: number;
  }>();
  public readonly itemKeydown = output<{ item: FileBrowserItem; event: KeyboardEvent }>();
  public readonly navigateTo = output<FileBrowserItem>();
  public readonly toggleStar = output<FileBrowserItem>();
  public readonly toggleSort = output<string>();
  public readonly refresh = output<void>();
  public readonly cancelLoad = output<0 | 1>();
  public readonly updateSelection = output<Set<string>>();

  // --- State ---
  protected readonly lassoActive = signal(false);
  protected readonly lassoRect = signal({ left: 0, top: 0, width: 0, height: 0 });
  private _lassoStart = { x: 0, y: 0 };
  private _isLassoing = false;
  private _lassoJustFinished = false;
  private _lastMoveEvent?: MouseEvent;
  private _autoScrollRafId: number | null = null;
  private _lassoRafId: number | null = null;
  private _removeLassoListeners?: () => void;

  private readonly _renderLimit = signal(200);
  private static readonly GRID_RENDER_BATCH = 200;
  protected readonly largeFolder = computed(
    () => this.files().length > NautilusViewPaneComponent.GRID_RENDER_BATCH
  );
  // undefined until the first measurement, null when layout is unavailable.
  private readonly geometry = signal<
    { columns: number; pitch: number; page: number } | null | undefined
  >(undefined);
  private readonly pageIndex = signal(0);
  private _lastResetKey = '';

  // --- Computeds ---
  protected readonly gridColumns = computed(() => `repeat(auto-fill, ${this.iconSize() + 40}px)`);
  protected readonly displayedColumns = computed((): string[] =>
    this.starredMode() ? ['name', 'size', 'modified', 'star'] : ['name', 'size', 'modified']
  );

  // Keep a buffer on both sides. Recycle whole rows so grid columns never shift.
  protected readonly range = computed(() => {
    const count = this.files().length;
    const geometry = this.largeFolder() && this.geometry();
    if (!geometry) {
      // Two entries give us the row pitch without constructing a full batch first.
      const limit = geometry === undefined ? 2 : this._renderLimit();
      return { start: 0, end: Math.min(count, limit), above: 0, below: 0 };
    }
    const { columns, pitch, page } = geometry;
    const rows = Math.ceil(count / columns);
    const windowRows = 4 * page;
    const first = Math.max(0, Math.min((this.pageIndex() - 1) * page, rows - windowRows));
    const last = Math.min(rows, first + windowRows);
    return {
      start: first * columns,
      end: Math.min(last * columns, count),
      above: first * pitch,
      below: (rows - last) * pitch,
    };
  });
  protected readonly renderedFiles = computed(() => {
    const { start, end } = this.range();
    return this.files().slice(start, end);
  });

  /** True when there are more items to render than currently shown. */
  protected readonly hasMore = computed(
    () => !this.geometry() && this._renderLimit() < this.files().length
  );

  private readonly injector = inject(Injector);
  private readonly measured = new WeakMap<FileBrowserItem, number | null>();
  protected readonly sizeRevision = signal(0);
  protected folderBytes(item: FileBrowserItem): number | null | undefined {
    if (this.externalVolume()) return null;
    this.sizeRevision();
    return this.measured.get(item);
  }
  private readonly pageVisible = folderSizeVisibility();
  constructor() {
    afterRenderEffect(cleanup => {
      const container = this._activeContainer;
      this.iconSize();
      this.listRowHeight();
      if (!this.largeFolder() || !container || typeof ResizeObserver === 'undefined') {
        this.geometry.set(this.largeFolder() ? null : undefined);
        return;
      }
      const measure = (): void => {
        if (!container.clientHeight) return;
        const grid = container.querySelector<HTMLElement>('.grid');
        const columns = grid
          ? getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length
          : 1;
        const items = container.querySelectorAll<HTMLElement>('[data-item-key]');
        if (!items[0]?.offsetHeight || (!grid && !items[1])) return;
        const first = items[0].getBoundingClientRect();
        const pitch = grid
          ? first.height + parseFloat(getComputedStyle(grid).rowGap)
          : items[1].getBoundingClientRect().top - first.top;
        if (!(pitch > 0)) return;
        const page = Math.max(2, Math.ceil(container.clientHeight / (2 * pitch)));
        const previous = this.geometry();
        if (previous?.columns === columns && previous.pitch === pitch && previous.page === page)
          return;
        let top = container.scrollTop;
        if (previous && top > 0 && (previous.columns !== columns || previous.pitch !== pitch)) {
          const atEnd =
            top + container.clientHeight >=
            Math.ceil(this.files().length / previous.columns) * previous.pitch;
          const anchor = atEnd
            ? this.files().length
            : Math.floor(top / previous.pitch) * previous.columns;
          top = Math.floor(anchor / columns) * pitch;
        }
        this.geometry.set({ columns, pitch, page });
        this.pageIndex.set(Math.floor(top / (pitch * page)));
        if (top !== container.scrollTop) {
          afterNextRender(
            {
              write: () => {
                container.scrollTop = top;
              },
            },
            { injector: this.injector }
          );
        }
      };
      untracked(measure);
      if (untracked(this.geometry) === undefined) this.geometry.set(null);
      const observer = new ResizeObserver(measure);
      observer.observe(container);
      cleanup(() => observer.disconnect());
    });

    afterRenderEffect(cleanup => {
      const container = this.listContainer()?.nativeElement;
      if (
        this.externalVolume() ||
        !this.pageVisible() ||
        !container ||
        this.layout() !== 'list' ||
        this.loading() ||
        typeof IntersectionObserver === 'undefined'
      )
        return;
      const folders = new Map(
        this.renderedFiles()
          .filter(i => i.entry.IsDir && !this.measured.has(i))
          .map(i => [this.getItemKey(i), i])
      );
      if (!folders.size) return;
      const visible = new Set<FileBrowserItem>();
      const controller = new AbortController();
      let disposed = false,
        running = false,
        group = '',
        timer: ReturnType<typeof setTimeout>;
      const schedule = (): void => {
        clearTimeout(timer);
        if (!disposed && !running && visible.size) timer = setTimeout(next, 300);
      };
      const next = async (): Promise<void> => {
        const item = visible.values().next().value;
        if (disposed || running || !item) return;
        visible.delete(item);
        running = true;
        group = generatePrefixedId('folder-size');
        let bytes: number | null = null;
        try {
          const remote = item.meta.isLocal
            ? item.meta.remote
            : this.injector.get(PathService).normalizeRemoteForRclone(item.meta.remote);
          const size = await this.injector
            .get(RemoteFileOperationsService)
            .getSize(
              remote,
              item.entry.Path,
              'filemanager',
              group,
              item.meta.isLocal ? controller.signal : undefined
            );
          if (Number.isFinite(size.bytes) && size.bytes >= 0) bytes = size.bytes;
        } catch {
          /* Missing access must not be presented as zero bytes. */
        }
        running = false;
        if (disposed) return;
        this.measured.set(item, bytes);
        visible.delete(item);
        this.sizeRevision.update(v => v + 1);
        schedule();
      };
      const observer = new IntersectionObserver(
        entries => {
          for (const entry of entries) {
            const item = folders.get(entry.target.getAttribute('data-folder-key') ?? '');
            if (!item || this.measured.has(item)) continue;
            if (entry.isIntersecting) visible.add(item);
            else visible.delete(item);
          }
          schedule();
        },
        { root: container }
      );
      container.querySelectorAll('[data-folder-key]').forEach(row => observer.observe(row));
      const jobs = this.injector.get(JobManagementService);
      cleanup(() => {
        disposed = true;
        controller.abort();
        clearTimeout(timer);
        observer.disconnect();
        if (running) void jobs.stopJobsByGroup(group).catch(() => undefined);
      });
    });

    afterRenderEffect(() => {
      this.renderedFiles();
      this.layout();
      this.iconSize();
      this.listRowHeight();
      if (!this.lassoActive()) return;

      // Newly rendered batches must participate in the ongoing gesture, even
      // when the pointer stays still while the pane scrolls.
      untracked(() => {
        this._cacheItemRects();
        this._scheduleLassoFrame();
      });
    });
    effect(() => {
      this.directoryKey();
      this.choosing.set(false);
    });
    effect(() => {
      if (!this.selection().size) this.choosing.set(false);
    });
    effect(() => {
      const dirKey = this.directoryKey();
      const sort = `${this.sortKey()}:${this.sortDirection()}`;
      const resetKey = `${dirKey}|${sort}|${this.layout()}`;
      if (resetKey !== this._lastResetKey) {
        this._lastResetKey = resetKey;
        untracked(() => this._onMouseUp(true));
        this._renderLimit.set(NautilusViewPaneComponent.GRID_RENDER_BATCH);
        this.pageIndex.set(0);
        this._resetScroll();
      }
    });
  }

  private _resetScroll(): void {
    const grid = this.gridContainer()?.nativeElement;
    if (grid) {
      grid.scrollTop = 0;
      grid.scrollLeft = 0;
    }
    const list = this.listContainer()?.nativeElement;
    if (list) {
      list.scrollTop = 0;
      list.scrollLeft = 0;
    }
  }

  // ---------------------------------------------------------------------------
  // Drag — ghost + self-hover fix
  // ---------------------------------------------------------------------------

  protected readonly nativeFiles = (
    window as Window & { treeFiles?: { drag: (paths: string[]) => void } }
  ).treeFiles;
  protected readonly _draggedItemPath = signal<string | null>(null);

  private _pendingPointerDrag: {
    item: FileBrowserItem;
    items: FileBrowserItem[];
    pointerId: number;
    startX: number;
    startY: number;
    started: boolean;
    svgIcon: SVGElement | null;

    targetEl: HTMLElement;
  } | null = null;
  private _ignoreNextItemClick = false;

  private readonly _onWindowPointerMove = (event: PointerEvent): void => {
    if (!this._pendingPointerDrag || event.pointerId !== this._pendingPointerDrag.pointerId) return;

    const dx = Math.abs(event.clientX - this._pendingPointerDrag.startX);
    const dy = Math.abs(event.clientY - this._pendingPointerDrag.startY);

    if (!this._pendingPointerDrag.started && dx < 8 && dy < 8) return;
    const bridge = (window as Window & { treeFiles?: { drag: (paths: string[]) => void } })
      .treeFiles;
    if (
      bridge &&
      event.isTrusted &&
      shouldDragOutside(event, window.innerWidth, window.innerHeight) &&
      this._pendingPointerDrag.items.every(i => i.meta.isLocal)
    ) {
      const paths = this._pendingPointerDrag.items.map(i =>
        this.injector
          .get(PathService)
          .getFullDisplayPath({ name: i.meta.remote, isLocal: true }, i.entry.Path)
      );
      const target = this._pendingPointerDrag.targetEl;
      if (target.hasPointerCapture?.(event.pointerId))
        target.releasePointerCapture(event.pointerId);
      this._onWindowPointerCancel();
      event.preventDefault();
      bridge.drag(paths);
      return;
    }
    if (!this._pendingPointerDrag.started) {
      this._pendingPointerDrag.started = true;
      this._pendingPointerDrag.targetEl.setPointerCapture?.(event.pointerId);
      this._draggedItemPath.set(this._pendingPointerDrag.item.entry.Path);
      this.dragDrop.beginInternalPointerDrag(
        this._pendingPointerDrag.items,
        this.paneIndex(),
        { x: event.clientX, y: event.clientY },
        this._pendingPointerDrag.svgIcon,
        this.phoneSource()
      );
      event.preventDefault();
      return;
    }

    this.dragDrop.updateInternalPointerDrag({ x: event.clientX, y: event.clientY });
    event.preventDefault();
  };

  private readonly _onWindowPointerUp = async (event: PointerEvent): Promise<void> => {
    if (!this._pendingPointerDrag || event.pointerId !== this._pendingPointerDrag.pointerId) return;

    const wasDragging = this._pendingPointerDrag.started;
    this._pendingPointerDrag = null;
    this._removePointerListeners();

    if (wasDragging) {
      this._ignoreNextItemClick = true;
      setTimeout(() => {
        this._ignoreNextItemClick = false;
      }, 0);
      try {
        await this.dragDrop.commitInternalPointerDrag({ x: event.clientX, y: event.clientY });
      } catch (err) {
        console.error('[NautilusViewPane] Error committing internal pointer drag:', err);
      } finally {
        this._draggedItemPath.set(null);
      }
    } else {
      this._draggedItemPath.set(null);
    }
  };

  private readonly _onWindowPointerCancel = (): void => {
    if (!this._pendingPointerDrag) return;
    this._pendingPointerDrag = null;
    this._draggedItemPath.set(null);
    this.dragDrop.cancelInternalPointerDrag();
    this._removePointerListeners();
  };

  private _removePointerListeners(): void {
    window.removeEventListener('pointermove', this._onWindowPointerMove);
    window.removeEventListener('pointerup', this._onWindowPointerUp);
    window.removeEventListener('pointercancel', this._onWindowPointerCancel);
    window.removeEventListener('blur', this._onWindowPointerCancel);
  }

  private get _activeContainer(): HTMLElement | undefined {
    const ref = this.layout() === 'grid' ? this.gridContainer() : this.listContainer();
    return ref?.nativeElement;
  }

  // ---------------------------------------------------------------------------
  // Pointer / item interaction
  // ---------------------------------------------------------------------------

  protected onItemPointerDown(event: PointerEvent, item: FileBrowserItem): void {
    if (
      this.isMobile() ||
      (this.externalVolume() && !this.phoneSource()) ||
      (event.pointerType && event.pointerType !== 'mouse') ||
      event.button !== 0 ||
      !this.isMultiSelectEnabled()
    ) {
      return;
    }

    const target = event.target as HTMLElement;
    if (target.closest('button') || target.closest('a')) return;

    event.preventDefault();
    event.stopPropagation();

    const itemKey = this.getItemKey(item);
    const selection = this.selection();
    const items =
      selection.size > 1 && selection.has(itemKey)
        ? this.files().filter(f => selection.has(this.getItemKey(f)))
        : [item];

    const itemEl = event.currentTarget as HTMLElement;
    const svgIcon = itemEl.querySelector<SVGElement>('mat-icon:not(.cut-icon) svg') ?? null;

    this._pendingPointerDrag = {
      item,
      items,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      started: false,
      svgIcon,
      targetEl: itemEl,
    };

    window.addEventListener('pointermove', this._onWindowPointerMove);
    window.addEventListener('pointerup', this._onWindowPointerUp);
    window.addEventListener('pointercancel', this._onWindowPointerCancel);
    window.addEventListener('blur', this._onWindowPointerCancel);
  }

  protected readonly choosing = signal(false);
  protected readonly firstSelected = computed(() =>
    this.choosing() && this.isMobile()
      ? this.files().find(item => this.selection().has(this.getItemKey(item)))
      : undefined
  );

  protected selectMobilePage(): void {
    this.updateSelection.emit(new Set(this.files().map(item => this.getItemKey(item))));
  }

  protected toggleMobileItem(item: FileBrowserItem): void {
    const next = new Set(this.firstSelected() ? this.selection() : []);
    const key = this.getItemKey(item);
    if (!next.delete(key)) next.add(key);
    this.choosing.set(next.size > 0);
    this.switchPane.emit(this.paneIndex());
    this.updateSelection.emit(next);
  }

  protected onItemClick(event: MouseEvent, item: FileBrowserItem, index: number): void {
    if (this.firstSelected()) {
      event.stopPropagation();
      this.toggleMobileItem(item);
      return;
    }
    if (this._ignoreNextItemClick) {
      event.stopPropagation();
      event.preventDefault();
      return;
    }

    if (event.currentTarget instanceof HTMLElement)
      event.currentTarget.focus({ preventScroll: true });
    this.itemClick.emit({ item, event, index });
    event.stopPropagation();
  }

  protected onItemPointerUp(event: PointerEvent): void {
    if (!this._pendingPointerDrag || event.pointerId !== this._pendingPointerDrag.pointerId) return;

    if (!this._pendingPointerDrag.started) {
      this._pendingPointerDrag = null;
      this._removePointerListeners();
    }
  }

  protected onItemKeydown(event: Event, item: FileBrowserItem): void {
    if (event.target !== event.currentTarget) return;
    this.itemKeydown.emit({ item, event: event as KeyboardEvent });
  }

  protected navigateItems(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey || !(event.target instanceof HTMLElement))
      return;
    const container = event.currentTarget as HTMLElement;
    const target = event.target;
    const key = target.dataset['itemKey'];
    if (!key && target !== container) return;
    const page = event.key === 'PageUp' || event.key === 'PageDown';
    const boundary = event.key === 'Home' || event.key === 'End';
    const direction = ['ArrowUp', 'ArrowLeft', 'PageUp', 'End'].includes(event.key)
      ? -1
      : ['ArrowDown', 'ArrowRight', 'PageDown', 'Home'].includes(event.key)
        ? 1
        : 0;
    if (!direction) return;
    const files = this.files();
    const selected = this.selection();
    const current =
      key === undefined
        ? files.findIndex(item => selected.has(fileBrowserItemKey(item)))
        : Number(target.dataset['itemIndex']);
    const grid = this.layout() === 'grid' && container.querySelector<HTMLElement>('.grid');
    const vertical = page || event.key === 'ArrowUp' || event.key === 'ArrowDown';
    const columns =
      grid && vertical ? getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length : 1;
    const stride = direction * columns;
    let index = boundary || current < 0 ? (direction > 0 ? 0 : files.length - 1) : current + stride;
    if (page && current >= 0) {
      const height =
        this.geometry()?.pitch ||
        container.querySelector<HTMLElement>('[data-item-key]')?.offsetHeight ||
        container.clientHeight ||
        1;
      const count = Math.max(1, Math.floor(container.clientHeight / height));
      index = Math.min(files.length - 1, Math.max(0, current + stride * count));
    }
    while (files[index] && !this.isItemSelectable()(files[index].entry)) index += stride;
    const item = files[index];
    event.preventDefault();
    event.stopPropagation();
    if (!item) return;

    this.itemNavigation.emit({ item, event, index });
    const focus = (): void => {
      const row = container.querySelector<HTMLElement>(`[data-item-index="${index}"]`);
      if (!row || row.dataset['itemKey'] !== fileBrowserItemKey(item)) return;
      row.focus({ preventScroll: true });
      if (index === 0) container.scrollTop = 0;
      else {
        const bounds = container.getBoundingClientRect();
        const top = bounds.top + (container.querySelector('thead')?.offsetHeight ?? 0);
        const rect = row.getBoundingClientRect();
        if (rect.top < top) container.scrollTop += rect.top - top;
        else if (rect.bottom > bounds.bottom) container.scrollTop += rect.bottom - bounds.bottom;
      }
    };
    const { start, end } = this.range();
    if (index >= start && index < end) {
      focus();
    } else {
      const geometry = this.geometry();
      if (geometry) this.pageIndex.set(Math.floor(index / (geometry.page * geometry.columns)));
      else this._renderLimit.set(index + NautilusViewPaneComponent.GRID_RENDER_BATCH);
      afterNextRender({ write: focus }, { injector: this.injector });
    }
  }

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------

  protected isStarred(item: FileBrowserItem): boolean {
    return this.nautilusService.isSaved('starred', item.meta.remote || '', item.entry.Path);
  }

  protected readonly getItemKey = fileBrowserItemKey;

  // ---------------------------------------------------------------------------
  // Lasso Selection
  // ---------------------------------------------------------------------------

  private _cachedItemRects: {
    key: string;
    left: number;
    top: number;
    right: number;
    bottom: number;
  }[] = [];
  private _containerRect: DOMRect | null = null;

  protected onMouseDown(event: MouseEvent): void {
    // Emit pane switch on any left-click before any early returns.
    if (event.button === 0) {
      this.switchPane.emit(this.paneIndex());
    }
    if (this.isMobile() || event.button !== 0 || !this.isMultiSelectEnabled()) return;

    const target = event.target as HTMLElement;
    const container = this._activeContainer;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    const isScrollbar =
      event.clientX > rect.left + container.clientWidth ||
      event.clientY > rect.top + container.clientHeight;
    if (isScrollbar) return;

    if (
      target.closest('.grid-item') ||
      target.closest('tr.mat-mdc-row') ||
      target.closest('button') ||
      target.closest('a')
    ) {
      return;
    }

    event.preventDefault();
    this._onMouseUp(true);
    this._containerRect = rect;

    this._lassoStart = {
      x: event.clientX - rect.left + container.scrollLeft,
      y: event.clientY - rect.top + container.scrollTop,
    };

    this._cacheItemRects();

    this._isLassoing = false;
    this._lassoJustFinished = false;

    this.lassoActive.set(true);
    this.lassoRect.set({ left: this._lassoStart.x, top: this._lassoStart.y, width: 0, height: 0 });

    const moveHandler = (e: MouseEvent): void => {
      this._lastMoveEvent = e;
      this._scheduleLassoFrame();
    };
    const scrollHandler = (): void => {
      if (this._lastMoveEvent) this._scheduleLassoFrame();
      else this._updateLassoSelection();
    };
    const resizeObserver = new ResizeObserver(() => {
      if (!this.lassoActive()) return;
      this._cacheItemRects();
      this._scheduleLassoFrame();
    });
    resizeObserver.observe(container);
    const upHandler = (): void => this._onMouseUp();
    const cancelHandler = (): void => this._onMouseUp(true);
    this._removeLassoListeners = (): void => {
      resizeObserver.disconnect();
      window.removeEventListener('mousemove', moveHandler);
      window.removeEventListener('mouseup', upHandler);
      window.removeEventListener('blur', cancelHandler);
      container.removeEventListener('scroll', scrollHandler);
    };

    window.addEventListener('mousemove', moveHandler);
    window.addEventListener('mouseup', upHandler);
    window.addEventListener('blur', cancelHandler);
    container.addEventListener('scroll', scrollHandler);
  }

  private _cacheItemRects(): void {
    const container = this._activeContainer;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    this._containerRect = rect;

    // Read geometry only when rendered content changes, not on every mouse move.
    const selector = this.layout() === 'grid' ? '.grid-item' : 'tr.mat-mdc-row';
    const items = Array.from(container.querySelectorAll(selector));
    const geometry = this.geometry();
    // One row is sufficient to hit-test even items scrolled out of the DOM.
    this._cachedItemRects = (geometry ? items.slice(0, geometry.columns) : items).map(itemEl => {
      const key = (itemEl as HTMLElement).getAttribute('data-item-key') || '';
      const r = itemEl.getBoundingClientRect();
      return {
        key,
        left: r.left - rect.left + container.scrollLeft,
        top: r.top - rect.top + container.scrollTop - this.range().above,
        right: r.right - rect.left + container.scrollLeft,
        bottom: r.bottom - rect.top + container.scrollTop - this.range().above,
      };
    });
  }

  private _scheduleLassoFrame(): void {
    if (this._lassoRafId !== null) return;
    this._lassoRafId = requestAnimationFrame(() => {
      this._lassoRafId = null;
      if (this._lastMoveEvent) this._onMouseMove(this._lastMoveEvent);
    });
  }

  private _onMouseMove(event: MouseEvent): void {
    if (!this.lassoActive()) return;

    const container = this._activeContainer;
    if (!container) return;

    const rect = this._containerRect ?? container.getBoundingClientRect();
    let currentX = event.clientX - rect.left + container.scrollLeft;
    let currentY = event.clientY - rect.top + container.scrollTop;

    currentX = Math.max(0, Math.min(currentX, container.scrollWidth));
    currentY = Math.max(0, Math.min(currentY, container.scrollHeight));

    const width = Math.abs(this._lassoStart.x - currentX);
    const height = Math.abs(this._lassoStart.y - currentY);
    const left = Math.min(this._lassoStart.x, currentX);
    const top = Math.min(this._lassoStart.y, currentY);

    if (width > 5 || height > 5) {
      this._isLassoing = true;
    }

    this.lassoRect.set({ left, top, width, height });
    this._handleAutoScroll(event, container);
    this._updateLassoSelection();
  }

  private _onMouseUp(cancelled = false): void {
    if (!cancelled && this._lastMoveEvent) this._onMouseMove(this._lastMoveEvent);
    this._removeLassoListeners?.();
    this._removeLassoListeners = undefined;
    if (!cancelled && this._isLassoing) {
      this._lassoJustFinished = true;
      setTimeout(() => (this._lassoJustFinished = false), 150);
    }
    this._isLassoing = false;
    this.lassoActive.set(false);
    this._lastMoveEvent = undefined;
    this._cachedItemRects = [];
    this._containerRect = null;
    this._stopAutoScroll();

    if (this._lassoRafId !== null) {
      cancelAnimationFrame(this._lassoRafId);
      this._lassoRafId = null;
    }
  }

  protected onContainerClick(event: MouseEvent): void {
    if (this._lassoJustFinished) {
      event.stopPropagation();
      return;
    }
    this.clearSelection.emit(this.paneIndex());
  }

  private _handleAutoScroll(event: MouseEvent, container: HTMLElement): void {
    const rect = this._containerRect ?? container.getBoundingClientRect();
    const threshold = 40;
    let scrollY = 0;

    if (event.clientY < rect.top + threshold) scrollY = -15;
    else if (event.clientY > rect.bottom - threshold) scrollY = 15;

    this._stopAutoScroll();
    if (scrollY !== 0) {
      const tick = (): void => {
        container.scrollBy(0, scrollY);
        this._updateLassoSelection();
        this._autoScrollRafId = requestAnimationFrame(tick);
      };
      this._autoScrollRafId = requestAnimationFrame(tick);
    }
  }

  private _stopAutoScroll(): void {
    if (this._autoScrollRafId !== null) {
      cancelAnimationFrame(this._autoScrollRafId);
      this._autoScrollRafId = null;
    }
  }

  private _updateLassoSelection(): void {
    if (!this._isLassoing) return;
    const lasso = this.lassoRect();
    const lassoRight = lasso.left + lasso.width;
    const lassoBottom = lasso.top + lasso.height;

    const newSelection = new Set<string>();

    const geometry = this.geometry();
    for (const [column, item] of this._cachedItemRects.entries()) {
      if (!item.key) continue;
      if (lasso.left > item.right || lassoRight < item.left) continue;
      if (!geometry) {
        if (lasso.top <= item.bottom && lassoBottom >= item.top) newSelection.add(item.key);
        continue;
      }
      const first = Math.max(0, Math.ceil((lasso.top - item.bottom) / geometry.pitch));
      const last = Math.floor((lassoBottom - item.top) / geometry.pitch);
      const files = this.files();
      for (let row = first; row <= last; row++) {
        const file = files[row * geometry.columns + column];
        if (file) newSelection.add(this.getItemKey(file));
      }
    }

    const current = this.selection();
    const isDifferent =
      newSelection.size !== current.size || [...newSelection].some(k => !current.has(k));

    if (isDifferent) {
      this.updateSelection.emit(newSelection);
    }
  }

  ngOnDestroy(): void {
    this._onMouseUp(true);
    this._onWindowPointerCancel();
    this._removePointerListeners();
  }

  protected onGridScroll(event: Event): void {
    if (this._pendingPointerDrag && !this._pendingPointerDrag.started) {
      this._onWindowPointerCancel();
    }
    const el = event.target as HTMLElement;
    const geometry = this.geometry();
    if (geometry) {
      this.pageIndex.set(Math.floor(el.scrollTop / (geometry.pitch * geometry.page)));
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && el.contains(focused)) {
        const index = Number(focused.dataset['itemIndex']);
        const { start, end } = this.range();
        if (index < start || index >= end) el.focus({ preventScroll: true });
      }
      return;
    }
    const nearBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 200;
    if (nearBottom && this.hasMore()) {
      this._renderLimit.update(v => v + NautilusViewPaneComponent.GRID_RENDER_BATCH);
    }
  }
}
