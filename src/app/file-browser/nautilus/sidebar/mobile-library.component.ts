import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnDestroy,
  OnInit,
  output,
  signal,
} from '@angular/core';
import { CdkMenuModule } from '@angular/cdk/menu';
import { HoldSelectDirective } from '../hold-select.directive';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { FormatFileSizePipe } from '@app/pipes';

export interface MobileLibrary {
  browseStorage(kind: string, page: number): number;
  storageResult(ticket: number): string;
  cleanSelection(ticket: number, selection: string, previews: boolean): void;
  cancelStorage(): void;
}
export interface LibraryRequest {
  action: 'open' | 'location' | 'copy' | 'cut' | 'rename' | 'delete' | 'properties';
  paths: string[];
}
interface Row {
  path: string;
  size: number;
  keep?: string;
}
interface Page {
  rows: Row[];
  more: boolean;
}

@Component({
  selector: 'app-mobile-library',
  imports: [
    CdkMenuModule,
    HoldSelectDirective,
    MatButtonModule,
    MatCheckboxModule,
    MatIconModule,
    TranslatePipe,
    FormatFileSizePipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './mobile-library.component.html',
  styleUrls: ['../../../styles/_shared-modal.scss', './mobile-library.component.scss'],
})
export class MobileLibraryComponent implements OnInit, OnDestroy {
  readonly dialog = inject(MatDialogRef<MobileLibraryComponent>);
  readonly data = inject<{ bridge: MobileLibrary; kind: string }>(MAT_DIALOG_DATA);
  readonly result = signal<Page | null>(null);
  readonly error = signal(false);
  readonly cleared = signal<number | null>(null);
  readonly applying = signal(false);
  readonly openFile = output<LibraryRequest>();
  readonly grid = signal(false);
  readonly sort = signal<'name' | 'size' | ''>('');
  readonly sortOptions = [
    ['', 'lastModified'],
    ['name', 'az'],
    ['size', 'sizeLargest'],
  ] as const;
  readonly actions = [
    ['open', 'file', 'nautilus.contextMenu.open'],
    ['location', 'folder', 'treeSearch.location'],
    ['copy', 'copy', 'nautilus.contextMenu.copy'],
    ['cut', 'scissors', 'nautilus.contextMenu.cut'],
    ['rename', 'pen', 'nautilus.contextMenu.rename'],
    ['properties', 'info', 'nautilus.contextMenu.properties'],
    ['delete', 'trash', 'nautilus.contextMenu.delete'],
  ] as const;

  activate(index: number): void {
    if (this.selected().size) this.toggle(!this.selected().has(index), index);
    else this.run('open', index);
  }

  run(action: LibraryRequest['action'], index?: number): void {
    const paths = this.matches()
      .filter(m => (index === undefined ? this.selected().has(m.index) : index === m.index))
      .map(m => m.row.path);
    if (!paths.length || (paths.length > 1 && !['copy', 'cut', 'delete'].includes(action))) return;
    this.openFile.emit({ action, paths });
    if (action !== 'open' && action !== 'properties') this.dialog.close();
  }
  readonly cleaned = output<void>();
  readonly selected = signal(new Set<number>());
  readonly previews = signal(false);
  readonly filter = signal('');
  private readonly indexedRows = computed(() =>
    (this.result()?.rows ?? []).map((row, index) => ({ row, index }))
  );
  readonly matches = computed(() => {
    const query = this.filter().trim().toLowerCase();
    const rows = this.indexedRows();
    const visible = query ? rows.filter(({ row }) => row.path.toLowerCase().includes(query)) : rows;
    if (this.sort() === 'size') return [...visible].sort((a, b) => b.row.size - a.row.size);
    if (this.sort() === 'name')
      return [...visible].sort((a, b) =>
        a.row.path
          .slice(a.row.path.lastIndexOf('/') + 1)
          .localeCompare(b.row.path.slice(b.row.path.lastIndexOf('/') + 1))
      );
    return visible;
  });
  readonly allSelected = computed(
    () =>
      this.matches().length > 0 && this.matches().every(({ index }) => this.selected().has(index))
  );

  filterFiles(value: string): void {
    // Never submit hidden selections from a previous search.
    this.selected.set(new Set());
    this.filter.set(value);
  }

  toggle(checked: boolean, index?: number): void {
    const next = new Set(this.selected());
    for (const item of index === undefined ? this.matches().map(m => m.index) : [index]) {
      if (checked) next.add(item);
      else next.delete(item);
    }
    this.selected.set(next);
  }
  page = 0;
  private ticket = -1;
  private timer?: ReturnType<typeof setTimeout>;

  ngOnInit(): void {
    this.show();
  }

  show(page = 0): void {
    if (this.applying()) return;
    this.stop();
    this.filter.set('');
    this.selected.set(new Set());
    this.previews.set(false);
    this.result.set(null);
    this.error.set(false);
    this.cleared.set(null);
    this.page = page;
    try {
      this.ticket = this.data.bridge.browseStorage(this.data.kind, page);
      this.poll();
    } catch {
      this.error.set(true);
    }
  }

  clean(): void {
    if (this.data.kind !== 'clean' || !this.result() || this.applying()) return;
    if (!this.previews() && !this.selected().size) return;
    this.dialog.disableClose = true;
    this.applying.set(true);
    this.result.set(null);
    try {
      this.data.bridge.cleanSelection(this.ticket, [...this.selected()].join(','), this.previews());
      this.poll();
    } catch {
      this.fail();
    }
  }

  private poll(delay = 40): void {
    try {
      const value = this.data.bridge.storageResult(this.ticket);
      if (!value) {
        // Show fast MediaStore results promptly, then back off during scans or confirmation.
        this.timer = setTimeout(() => this.poll(Math.min(delay * 2, 500)), delay);
        return;
      }
      const response = JSON.parse(value);
      if (this.applying() && Number.isFinite(response.cleared)) {
        this.cleared.set(response.cleared);
        this.dialog.disableClose = false;
        this.applying.set(false);
        this.cleaned.emit();
      } else if (!this.applying() && Array.isArray(response.rows)) {
        this.result.set(response);
      } else this.fail();
    } catch {
      this.fail();
    }
  }

  private fail(): void {
    this.error.set(true);
    this.dialog.disableClose = false;
    this.applying.set(false);
  }

  private stop(): void {
    clearTimeout(this.timer);
    if (this.ticket >= 0) this.data.bridge.cancelStorage();
    this.ticket = -1;
  }

  ngOnDestroy(): void {
    this.stop();
  }
}
