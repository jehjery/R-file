import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal,
  OnInit,
  OnDestroy,
} from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { TranslatePipe } from '@ngx-translate/core';
import { FormatFileSizePipe } from '@app/pipes';
import type { Action, LanState, Sender } from './lan-bridge';

@Component({
  selector: 'app-local-receive-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatProgressBarModule,
    TranslatePipe,
    FormatFileSizePipe,
  ],
  templateUrl: './local-receive-dialog.component.html',
  styleUrls: ['../../../styles/_shared-modal.scss', './local-send-dialog.component.scss'],
})
export class LocalReceiveDialogComponent implements OnInit, OnDestroy {
  private readonly bridge = inject<Required<Pick<Sender, 'receive'>>>(MAT_DIALOG_DATA);
  readonly state = signal<LanState>({ phase: 'starting' });
  readonly answered = signal(false);
  private timer?: ReturnType<typeof setTimeout>;
  private sequence = 0;
  ngOnInit(): void {
    void this.run('receive');
  }
  ngOnDestroy(): void {
    ++this.sequence;
    clearTimeout(this.timer);
    void this.bridge.receive('stop').catch(() => undefined);
  }
  async run(action: Action): Promise<void> {
    if (action === 'accept' || action === 'reject') {
      if (this.answered() || this.state().phase !== 'pending') return;
      this.answered.set(true);
    }
    if (action === 'receive') {
      this.answered.set(false);
      this.state.set({ phase: 'starting' });
    }
    clearTimeout(this.timer);
    const request = ++this.sequence;
    try {
      const next = await this.bridge.receive(action);
      if (request !== this.sequence) return;
      this.state.set(next);
      if (['starting', 'listening', 'pending', 'receiving'].includes(next.phase)) {
        this.timer = setTimeout(
          () => void this.run('status'),
          next.phase === 'listening' ? 500 : 250
        );
      }
    } catch {
      if (request === this.sequence) {
        this.state.set({ phase: 'failed' });
        void this.bridge.receive('stop').catch(() => undefined);
      }
    }
  }
}
