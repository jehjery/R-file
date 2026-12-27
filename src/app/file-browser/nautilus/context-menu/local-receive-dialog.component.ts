import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal,
  Injectable,
  InjectionToken,
  OnDestroy,
} from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialog } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { TranslatePipe } from '@ngx-translate/core';
import { FormatFileSizePipe } from '@app/pipes';
import { localSender, type Action, type LanState } from './lan-bridge';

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
export class LocalReceiveDialogComponent {
  readonly inbox = inject<LocalInbox>(MAT_DIALOG_DATA);
}

export const LAN_RECEIVER = new InjectionToken('LAN_RECEIVER', {
  providedIn: 'root',
  factory: (): typeof localSender => localSender,
});
@Injectable({ providedIn: 'root' })
export class LocalInbox implements OnDestroy {
  private readonly bridge = inject(LAN_RECEIVER);
  private readonly dialogs = inject(MatDialog);
  private enabled = false;
  private timer?: ReturnType<typeof setTimeout>;
  private sequence = 0;
  private showing = false;
  private incoming = false;
  readonly state = signal<LanState>({ phase: 'starting' });
  readonly answered = signal(false);

  setEnabled(enabled: boolean): void {
    if (!this.bridge?.receive || this.enabled === enabled) return;
    this.enabled = enabled;
    if (enabled) {
      this.state.set({ phase: 'starting' });
      void this.run('receive');
    } else {
      clearTimeout(this.timer);
      ++this.sequence;
      this.incoming = false;
      void this.bridge.receive('stop').catch(() => undefined);
      this.dialogs.getDialogById('rfile-receive')?.close();
      this.state.set({ phase: 'idle' });
    }
  }
  ngOnDestroy(): void {
    this.setEnabled(false);
  }
  open(): void {
    if (!this.enabled || this.showing) return;
    this.showing = true;
    const ref = this.dialogs.open(LocalReceiveDialogComponent, {
      id: 'rfile-receive',
      width: '36rem',
      maxWidth: '94vw',
      maxHeight: '90vh',
      autoFocus: 'dialog',
      data: this,
    });
    ref.afterClosed().subscribe(() => {
      this.showing = false;
      if (!this.enabled) return;
      const phase = this.state().phase;
      if (phase === 'pending' && !this.answered()) {
        void this.run('reject');
      } else if (phase === 'receiving' || phase === 'pending') {
        void this.run('stop');
      } else if (['done', 'declined', 'failed'].includes(phase)) {
        this.state.set({ phase: 'starting' });
      }
    });
  }
  async run(action: Action): Promise<void> {
    if (!this.enabled || !this.bridge?.receive) return;
    if (action === 'accept' || action === 'reject') {
      if (this.answered() || this.state().phase !== 'pending') return;
      this.answered.set(true);
    }
    clearTimeout(this.timer);
    const request = ++this.sequence;
    const next: LanState = await this.bridge.receive(action).catch(() => ({ phase: 'failed' }));
    if (request !== this.sequence) return;
    const phase = next.phase;
    const terminal = ['done', 'declined', 'failed', 'idle'].includes(phase);
    const keepResult =
      this.showing &&
      ['done', 'declined', 'failed'].includes(this.state().phase) &&
      ['starting', 'listening'].includes(phase);
    if (!keepResult) this.state.set(next);
    if (phase === 'pending' && !this.incoming) {
      this.incoming = true;
      this.answered.set(false);
      this.open();
    }
    if (terminal) this.incoming = false;
    this.timer = setTimeout(
      () => void this.run(terminal ? 'receive' : 'status'),
      phase === 'failed' ? 5000 : phase === 'listening' ? 850 : 250
    );
  }
}
