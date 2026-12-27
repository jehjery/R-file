import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  OnInit,
} from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { TranslatePipe } from '@ngx-translate/core';
import { FormatFileSizePipe } from '@app/pipes';
import { PillDirective } from '../../../shared/directives/pill.directive';

interface Peer {
  id: string;
  alias: string;
  address: string;
  mobile: boolean;
  recent: boolean;
}
interface Progress {
  bytes: number;
  total: number;
  name: string;
  index: number;
  count: number;
}
interface Sender {
  localSend: (
    id?: string,
    paths?: string[],
    pin?: string,
    progress?: (value: Progress) => void
  ) => Promise<Peer[] | boolean>;
  cancelLocalSend: () => void;
}
export const localSender = (globalThis as unknown as { treeFiles?: Sender }).treeFiles;

@Component({
  selector: 'app-local-send-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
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
export class LocalSendDialogComponent implements OnInit {
  readonly data = inject<{
    sender: Sender;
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
  async refresh(): Promise<void> {
    if (this.sending() || this.scanning()) return;
    this.scanning.set(true);
    this.status.set('');
    this.progress.set(null);
    this.receiver.set(null);
    this.peers.set([]);
    try {
      const result = await this.data.sender.localSend();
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
