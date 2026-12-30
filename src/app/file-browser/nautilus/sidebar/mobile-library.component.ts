import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnDestroy,
  output,
  signal,
} from '@angular/core';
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
  imports: [MatButtonModule, MatCheckboxModule, MatIconModule, TranslatePipe, FormatFileSizePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './mobile-library.component.html',
  styleUrls: ['../../../styles/_shared-modal.scss', './mobile-library.component.scss'],
})
export class MobileLibraryComponent implements OnDestroy {
  readonly dialog = inject(MatDialogRef<MobileLibraryComponent, string>);
  private readonly bridge = inject<MobileLibrary>(MAT_DIALOG_DATA);
  readonly categories = [
    ['documents', 'file-lines', 'yellow'],
    ['photos', 'library-photo', 'purple'],
    ['videos', 'library-video', 'purple'],
    ['music', 'library-music', 'warn'],
    ['archives', 'folder_zip', 'accent'],
    ['apk', 'library-android', 'primary'],
  ] as const;
  readonly links = [
    ['downloads', 'download', 'mobileLibrary.downloads'],
    ['recent', 'clock', 'mobileLibrary.recent'],
    ['starred', 'star', 'nautilus.titles.starred'],
    ['clean', 'broom', 'mobileLibrary.clean'],
  ] as const;
  readonly kind = signal('');
  readonly result = signal<Page | null>(null);
  readonly error = signal(false);
  readonly cleared = signal<number | null>(null);
  readonly applying = signal(false);
  readonly openFile = output<string>();
  readonly selected = signal(new Set<number>());
  readonly previews = signal(false);
  readonly filter = signal('');
  readonly matches = computed(() => {
    const query = this.filter().trim().toLowerCase();
    return (this.result()?.rows ?? [])
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => row.path.toLowerCase().includes(query));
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

  show(kind: string, page = 0): void {
    if (this.applying()) return;
    if (kind === 'downloads' || kind === 'starred') {
      this.dialog.close(kind);
      return;
    }
    this.stop();
    this.filter.set('');
    this.selected.set(new Set());
    this.previews.set(false);
    this.kind.set(kind);
    this.result.set(null);
    this.error.set(false);
    this.cleared.set(null);
    this.page = page;
    if (!kind) return;
    try {
      this.ticket = this.bridge.browseStorage(kind, page);
      this.poll();
    } catch {
      this.error.set(true);
    }
  }

  clean(): void {
    if (this.kind() !== 'clean' || !this.result() || this.applying()) return;
    if (!this.previews() && !this.selected().size) return;
    this.dialog.disableClose = true;
    this.applying.set(true);
    this.result.set(null);
    try {
      this.bridge.cleanSelection(this.ticket, [...this.selected()].join(','), this.previews());
      this.poll();
    } catch {
      this.fail();
    }
  }

  private poll(): void {
    try {
      const value = this.bridge.storageResult(this.ticket);
      if (!value) {
        this.timer = setTimeout(() => this.poll(), 200);
        return;
      }
      const response = JSON.parse(value);
      if (this.applying() && Number.isFinite(response.cleared)) {
        this.cleared.set(response.cleared);
        this.dialog.disableClose = false;
        this.applying.set(false);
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
    if (this.ticket >= 0) this.bridge.cancelStorage();
    this.ticket = -1;
  }

  ngOnDestroy(): void {
    this.stop();
  }
}
