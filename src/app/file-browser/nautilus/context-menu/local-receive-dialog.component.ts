import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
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
import { DatePipe } from '@angular/common';
import { LocalStorageService } from '../../../services/ui/state/local-storage.service';
import { TranslatePipe } from '@ngx-translate/core';
import { FormatFileSizePipe } from '@app/pipes';
import { localSender, type Action, type LanState, type Peer } from './lan-bridge';

type InboxMode = 'foreground' | 'standby' | 'suspended';

interface Receipt {
  sender: string;
  destination: string;
  names: string[];
  time: number;
  total: number;
}

@Component({
  selector: 'app-local-receive-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatProgressBarModule,
    TranslatePipe,
    DatePipe,
    FormatFileSizePipe,
  ],
  templateUrl: './local-receive-dialog.component.html',
  styleUrls: ['../../../styles/_shared-modal.scss', './local-send-dialog.component.scss'],
})
export class LocalReceiveDialogComponent {
  readonly inbox = inject<LocalInbox>(MAT_DIALOG_DATA);
  readonly pin = signal('');
  constructor() {
    effect(() => {
      if (this.inbox.state().phase !== 'pending') this.pin.set('');
    });
  }
  readonly validPin = computed(() => /^[0-9]{1,12}$/.test(this.pin()));
  accept(): void {
    if (this.inbox.state().pinRequired && !this.validPin()) return;
    void this.inbox.run('accept', undefined, this.pin());
    this.pin.set('');
  }
  readonly draft = signal<string | null>(null);
  readonly name = computed(() => {
    const value = this.draft()?.trim() ?? '';
    return Array.from(value).length <= 32 && !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(value)
      ? value
      : '';
  });
  async save(): Promise<void> {
    if (!this.name() || this.inbox.state().phase !== 'listening') return;
    await this.inbox.run('rename', this.name());
    this.draft.set(null);
  }
}

export const LAN_RECEIVER = new InjectionToken('LAN_RECEIVER', {
  providedIn: 'root',
  factory: (): typeof localSender => localSender,
});
@Injectable({ providedIn: 'root' })
export class LocalInbox implements OnDestroy {
  private readonly bridge = inject(LAN_RECEIVER);
  private readonly dialogs = inject(MatDialog);
  private readonly storage = inject(LocalStorageService);
  private readonly receipts = signal<Receipt[]>([]);
  private readonly previous = signal<{ destination: string; names: string[] }[]>([]);
  readonly nearby = signal<Peer[]>([]);
  readonly groups = computed(() => {
    const bySender = new Map<string, Receipt[]>();
    const known = new Set<string>();
    for (const receipt of this.receipts()) {
      known.add(receipt.destination);
      const list = bySender.get(receipt.sender) ?? [];
      list.push(receipt);
      bySender.set(receipt.sender, list);
    }
    const older = this.previous().filter(item => !known.has(item.destination));
    if (older.length)
      bySender.set(
        '',
        older.map(item => ({ ...item, sender: '', time: 0, total: 0 }))
      );
    return [...bySender.entries()];
  });
  private enabled = false;
  private mode: InboxMode = 'foreground';
  private paused = false;
  private timer?: ReturnType<typeof setTimeout>;
  private sequence = 0;
  private showing = false;
  private incoming = false;
  readonly state = signal<LanState>({ phase: 'starting' });
  readonly answered = signal(false);

  setMode(mode: InboxMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    if (!this.enabled) return;
    if (mode === 'suspended') {
      this.pauseIfIdle();
    } else if (this.paused) {
      this.paused = false;
      void this.run('receive');
    } else if (
      mode === 'foreground' &&
      this.timer !== undefined &&
      this.state().phase === 'listening'
    ) {
      // Check for offers immediately without superseding an in-flight command.
      void this.run('status');
    }
  }

  // Never interrupt a pending offer or a transfer the user has accepted.
  private pauseIfIdle(): boolean {
    if (this.mode !== 'suspended' || this.incoming) return false;
    clearTimeout(this.timer);
    ++this.sequence;
    this.paused = true;
    void this.bridge?.receive?.('stop').catch(() => undefined);
    return true;
  }

  setEnabled(enabled: boolean): void {
    if (!this.bridge?.receive || this.enabled === enabled) return;
    this.enabled = enabled;
    if (enabled) {
      const saved = this.storage.get<Receipt[]>('lan.receipts', []);
      this.receipts.set(
        Array.isArray(saved)
          ? saved
              .filter(
                r =>
                  r &&
                  typeof r.sender === 'string' &&
                  typeof r.destination === 'string' &&
                  Number.isFinite(r.time) &&
                  Number.isFinite(r.total) &&
                  Array.isArray(r.names) &&
                  r.names.every(n => typeof n === 'string')
              )
              .slice(0, 50)
          : []
      );
      this.state.set({ phase: 'starting' });
      this.paused = this.mode === 'suspended';
      if (!this.paused) void this.run('receive');
    } else {
      this.receipts.set([]);
      this.previous.set([]);
      this.nearby.set([]);
      clearTimeout(this.timer);
      ++this.sequence;
      this.incoming = false;
      if (!this.paused) void this.bridge.receive('stop').catch(() => undefined);
      this.paused = false;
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
    if (this.bridge?.localSend && !this.incoming) {
      this.nearby.set([]);
      void this.bridge
        .inboxFiles?.()
        .then(files => {
          if (this.enabled && this.showing) this.previous.set(files);
        })
        .catch(() => undefined);
      void (this.bridge.nearbyDevices?.() ?? this.bridge.localSend())
        .then(peers => {
          if (this.enabled && this.showing && Array.isArray(peers)) this.nearby.set(peers);
        })
        .catch(() => undefined);
    }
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
      } else if (['done', 'wrongPin', 'declined', 'failed'].includes(phase)) {
        this.state.set({ phase: 'starting' });
      }
    });
  }
  async run(action: Action, alias?: string, pin?: string): Promise<void> {
    if (!this.enabled || this.paused || !this.bridge?.receive) return;
    if (action === 'accept' || action === 'reject') {
      if (this.answered() || this.state().phase !== 'pending') return;
      if (action === 'accept' && this.state().pinRequired && (!pin || !/^[0-9]{1,12}$/.test(pin)))
        return;
      this.answered.set(true);
    }
    clearTimeout(this.timer);
    this.timer = undefined;
    const request = ++this.sequence;
    if (action === 'receive') alias = this.storage.get<string | undefined>('lan.alias', undefined);
    const result =
      action === 'accept' && this.state().pinRequired
        ? this.bridge.receive(action, undefined, pin)
        : typeof alias === 'string' && alias
          ? this.bridge.receive(action, alias)
          : this.bridge.receive(action);
    const next: LanState = await result.catch(() => ({ phase: 'failed' }));
    if (action === 'rename' && next.alias && next.alias === alias)
      this.storage.set('lan.alias', next.alias);
    if (request !== this.sequence) return;
    const phase = next.phase;
    if (phase === 'done' && next.sender && next.destination && next.names?.length) {
      const receipt = {
        sender: next.sender,
        destination: next.destination,
        names: next.names,
        time: Date.now(),
        total: next.total ?? 0,
      };
      const recent = [
        receipt,
        ...this.receipts().filter(r => r.destination !== receipt.destination),
      ].slice(0, 50);
      this.receipts.set(recent);
      this.storage.set('lan.receipts', recent);
    }
    const terminal = ['done', 'wrongPin', 'declined', 'failed', 'idle'].includes(phase);
    const previous = this.state();
    if (phase === 'receiving' && !next.names && this.incoming && previous.sender === next.sender) {
      next.names = previous.names;
    }
    const keepResult =
      this.showing &&
      ['done', 'wrongPin', 'declined'].includes(previous.phase) &&
      ['starting', 'listening'].includes(phase);
    const sameListener =
      phase === 'listening' &&
      previous.phase === phase &&
      previous.alias === next.alias &&
      previous.addresses?.length === next.addresses?.length &&
      !next.addresses?.some((ip, i) => ip !== previous.addresses?.[i]);
    if (!keepResult && !sameListener) this.state.set(next);
    if (phase === 'pending' && !this.incoming) {
      this.incoming = true;
      this.answered.set(false);
      this.open();
    }
    if (phase === 'receiving') this.incoming = true;
    if (terminal) this.incoming = false;
    if (this.pauseIfIdle()) return;
    let delay = 250;
    if (phase === 'failed') delay = 5000;
    else if (phase === 'listening') delay = this.mode === 'standby' ? 3000 : 850;
    else if (phase === 'pending' && !this.answered()) delay = 1000;
    else if (phase === 'receiving' && this.mode !== 'foreground') delay = 1000;
    this.timer = setTimeout(() => void this.run(terminal ? 'receive' : 'status'), delay);
  }
}
