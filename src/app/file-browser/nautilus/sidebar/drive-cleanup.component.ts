import { ChangeDetectionStrategy, Component, inject, OnDestroy, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { TranslatePipe } from '@ngx-translate/core';

type Mode = 'empty' | 'duplicates';
interface CleanupRow {
  id: number;
  path: string;
  keep?: string;
}
interface Preview {
  id: string;
  limited: boolean;
  rows: CleanupRow[];
}
interface Summary {
  removed: number;
  skipped: number;
}
interface CleanupBridge {
  (action: 'scan', value: { root: string; mode: Mode }): Promise<Preview | null>;
  (action: 'apply', value: { id: string; rows: number[] }): Promise<Summary | null>;
  (action: 'cancel'): Promise<boolean>;
}

export function desktopDriveCleanup(): CleanupBridge | undefined {
  return (globalThis as typeof globalThis & { treeFiles?: { driveCleanup?: CleanupBridge } })
    .treeFiles?.driveCleanup;
}

@Component({
  selector: 'app-drive-cleanup',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatCheckboxModule, TranslatePipe],
  styleUrl: '../../../styles/_shared-modal.scss',
  templateUrl: './drive-cleanup.component.html',
})
export class DriveCleanupComponent implements OnDestroy {
  readonly root = inject<string>(MAT_DIALOG_DATA);
  private readonly dialog = inject(MatDialogRef<DriveCleanupComponent, boolean>);
  private readonly bridge = desktopDriveCleanup();
  private changed = false;
  readonly preview = signal<Preview | null>(null);
  readonly selected = signal(new Set<number>());
  readonly mode = signal<Mode | null>(null);
  readonly work = signal<'scan' | 'apply' | null>(null);
  readonly error = signal(false);
  readonly summary = signal<Summary | null>(null);

  async scan(mode: Mode): Promise<void> {
    if (!this.bridge || this.work()) return;
    this.work.set('scan');
    this.mode.set(mode);
    this.preview.set(null);
    this.summary.set(null);
    this.selected.set(new Set());
    this.error.set(false);
    try {
      const result = await this.bridge('scan', { root: this.root, mode });
      this.preview.set(result);
      this.error.set(!result);
    } catch {
      this.error.set(true);
    } finally {
      this.work.set(null);
    }
  }

  select(id: number, checked: boolean): void {
    this.selected.update(current => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  toggleAll(rows: CleanupRow[]): void {
    this.selected.set(
      rows.length === this.selected().size ? new Set() : new Set(rows.map(row => row.id))
    );
  }

  async remove(): Promise<void> {
    const preview = this.preview();
    if (!this.bridge || !preview || this.work() || !this.selected().size) return;
    this.work.set('apply');
    this.error.set(false);
    try {
      const result = await this.bridge('apply', { id: preview.id, rows: [...this.selected()] });
      this.summary.set(result);
      this.changed ||= !!result?.removed;
      this.error.set(!result);
    } catch {
      this.error.set(true);
    } finally {
      this.preview.set(null);
      this.work.set(null);
    }
  }

  close(): void {
    this.dialog.close(this.changed);
  }

  ngOnDestroy(): void {
    void this.bridge?.('cancel').catch(() => false);
  }
}
