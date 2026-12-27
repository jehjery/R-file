import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  TemplateRef,
  OnInit,
  OnDestroy,
} from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { TranslatePipe } from '@ngx-translate/core';
import { FormatFileSizePipe } from '@app/pipes';
import { PillDirective } from '../../../shared/directives/pill.directive';

import type { Sender, Peer, Progress } from './lan-bridge';
@Component({
  selector: 'app-local-send-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatProgressBarModule,
    TranslatePipe,
    FormatFileSizePipe,
    PillDirective,
  ],
  templateUrl: './local-send-dialog.component.html',
  styleUrls: ['../../../styles/_shared-modal.scss', './local-send-dialog.component.scss'],
})
export class LocalSendDialogComponent implements OnInit, OnDestroy {
  private retry?: ReturnType<typeof setTimeout>;
  private closed = false;
  private rounds = 0;
  ngOnDestroy(): void {
    this.closed = true;
    clearTimeout(this.retry);
    this.data.sender.closeScan?.();
  }
  readonly data = inject<{
    sender: Sender;
    shareActions?: TemplateRef<unknown>;
    files: { name: string; path: string; folder: boolean; size: number }[];
  }>(MAT_DIALOG_DATA);
  readonly dialog = inject(MatDialogRef<LocalSendDialogComponent>);
  readonly peers = signal<Peer[]>([]);
  readonly scanning = signal(false);
  readonly sending = signal(false);
  readonly receiver = signal<Peer | null>(null);
  readonly status = signal('');
  readonly progress = signal<Progress | null>(null);
  readonly percent = computed(() => {
    if (this.status() === 'treeShare.sent') return 100;
    const p = this.progress();
    return p?.total ? Math.min(99, Math.floor((p.bytes * 100) / p.total)) : 0;
  });
  private cancelled = false;
  ngOnInit(): void {
    void this.refresh();
  }
  pauseSearch(): void {
    clearTimeout(this.retry);
    this.rounds = 10;
  }
  async refresh(address = '', automatic = false): Promise<void> {
    clearTimeout(this.retry);
    if (!automatic) this.rounds = 0;
    if (this.sending() || this.scanning()) return;
    this.scanning.set(true);
    this.status.set('');
    this.progress.set(null);
    this.receiver.set(null);
    this.peers.set([]);
    try {
      const result = await this.data.sender.localSend(
        undefined,
        undefined,
        undefined,
        undefined,
        address.trim()
      );
      if (!Array.isArray(result)) throw Error();
      this.peers.set(
        [...result].sort(
          (a, b) => Number(b.recent) - Number(a.recent) || a.alias.localeCompare(b.alias)
        )
      );
    } catch {
      this.status.set('treeShare.scanFailed');
    } finally {
      this.scanning.set(false);
      if (
        !this.closed &&
        !address &&
        !this.peers().length &&
        !this.status() &&
        ++this.rounds < 10
      ) {
        this.retry = setTimeout(() => void this.refresh('', true), 4000);
      }
    }
  }
  async send(peer: Peer, pin: string): Promise<void> {
    if (this.scanning() || this.sending()) return;
    this.dialog.disableClose = true;
    this.cancelled = false;
    this.sending.set(true);
    this.receiver.set(peer);
    this.progress.set(null);
    this.status.set('treeShare.approval');
    try {
      const done = await this.data.sender.localSend(
        peer.id,
        this.data.files.map(f => f.path),
        pin,
        value => {
          this.progress.set(value);
          this.status.set('treeShare.transferring');
        }
      );
      this.status.set(done === true ? 'treeShare.sent' : 'treeShare.localFailed');
    } catch {
      if (this.data.sender.closeScan) this.peers.set([]);
      this.status.set(this.cancelled ? 'treeShare.stopped' : 'treeShare.localFailed');
    } finally {
      this.sending.set(false);
      this.dialog.disableClose = false;
    }
  }
  cancel(): void {
    if (!this.sending() || this.cancelled) return;
    this.cancelled = true;
    this.data.sender.cancelLocalSend();
  }
}
