import { ChangeDetectionStrategy, Component, inject, OnDestroy, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { FormatFileSizePipe } from '@app/pipes';

export interface MobileLibrary {
  browseStorage(kind: string, page: number): number;
  storageResult(ticket: number): string;
  cleanStorage(ticket: number): void;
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
  imports: [MatButtonModule, MatIconModule, TranslatePipe, FormatFileSizePipe],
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
    this.dialog.disableClose = true;
    this.applying.set(true);
    this.result.set(null);
    try {
      this.bridge.cleanStorage(this.ticket);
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
