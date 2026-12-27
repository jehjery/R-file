import { Component, inject, signal, OnInit } from '@angular/core';
import { DatePipe } from '@angular/common';
import { MatDialogModule, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { TrashBridge, TrashEntry } from '../../../services/ui/desktop-trash';

@Component({
  selector: 'app-rfile-trash',
  imports: [DatePipe, MatDialogModule, MatButtonModule, TranslatePipe],
  styleUrls: ['../../../styles/_shared-modal.scss'],
  template: ` <header>
      <h2>{{ 'rfileBin.title' | translate }}</h2>
      <a href="https://drive.google.com/drive/trash" target="_blank" rel="noopener noreferrer"
        >Google Drive</a
      >
    </header>
    <main>
      @if (error()) {
        <p role="alert">{{ error() | translate }}</p>
      }
      @if (busy()) {
        <div class="loading-container">{{ 'common.loading' | translate }}</div>
      } @else {
        @for (row of rows(); track row.id) {
          <div class="detail-section">
            <div class="truncate" [title]="row.path">{{ row.path }}</div>
            <div class="card-row-item">
              {{ row.time | date: 'short' }}
              <button
                matButton
                class="ml-auto"
                [disabled]="confirming()"
                (click)="update('restore', [row.id])"
              >
                {{ 'rfileBin.restore' | translate }}
              </button>
            </div>
          </div>
        } @empty {
          @if (!error()) {
            <div class="empty-state">
              <span>{{ 'rfileBin.empty' | translate }}</span>
            </div>
          }
        }
      }
    </main>
    <footer>
      @if (confirming()) {
        <span role="alert">{{ 'rfileBin.confirm' | translate }}</span>
        <button matButton (click)="confirming.set(false)">{{ 'common.cancel' | translate }}</button>
        <button matButton="filled" data-tone="warn" (click)="clean()">
          {{ 'common.confirm' | translate }}
        </button>
      } @else {
        <button
          matButton
          data-tone="warn"
          [disabled]="busy() || !rows().length"
          (click)="confirming.set(true)"
        >
          {{ 'rfileBin.clean' | translate }}
        </button>
        <button matButton mat-dialog-close>{{ 'common.close' | translate }}</button>
      }
    </footer>`,
})
export class RfileTrashComponent implements OnInit {
  private readonly bridge = inject<TrashBridge>(MAT_DIALOG_DATA);
  readonly rows = signal<TrashEntry[]>([]);
  readonly busy = signal(false);
  readonly confirming = signal(false);
  readonly error = signal('');
  ngOnInit(): void {
    void this.update('list');
  }
  clean(): void {
    if (this.confirming())
      void this.update(
        'clean',
        this.rows().map(row => row.id)
      );
  }
  async update(action: 'list' | 'restore' | 'clean', ids?: string[]): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.confirming.set(false);
    this.error.set('');
    try {
      if (action !== 'list' && (await this.bridge(action, ids)) !== true)
        this.error.set(action === 'restore' ? 'rfileBin.conflict' : 'common.error');
      const data = await this.bridge('list');
      if (!Array.isArray(data)) throw Error('list failed');
      this.rows.set(data);
    } catch {
      this.rows.set([]);
      this.error.set('common.error');
    } finally {
      this.busy.set(false);
    }
  }
}
