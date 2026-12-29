import type { PhoneLocation } from 'src/app/services/ui/nautilus-file-operations.service';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  OnChanges,
  output,
  signal,
  SimpleChanges,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { generatePrefixedId } from 'src/app/shared/utils/id.util';
import { PhoneWorkspaceComponent } from './phone-workspace.component';
import { PortableVolume } from './sidebar/portable.component';

interface Connection {
  id: string;
  device: PortableVolume | 'wireless';
  name: string;
  transport: 'usb' | 'qr' | 'new';
  serial?: string;
  linked: boolean;
  storage?: string;
  sizes?: boolean;
}

export function samePhone(a: PortableVolume, b: PortableVolume): boolean {
  return a.id === b.id && a.volume === b.volume && a.serial === b.serial;
}

@Component({
  selector: 'app-phone-connections',
  imports: [MatIconModule, TranslatePipe, PhoneWorkspaceComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './phone-connections.component.html',
  styleUrl: './phone-connections.component.scss',
})
export class PhoneConnectionsComponent implements OnChanges {
  readonly request = input<
    | (PortableVolume & { parts?: string[] })
    | 'wireless'
    | { session: string; parts?: string[] }
    | null
  >(null);
  readonly requestedParts = computed(() => {
    const r = this.request();
    return r && r !== 'wireless' ? r.parts : undefined;
  });
  readonly volumes = input<PortableVolume[]>([]);
  readonly listing = output<{ location: PhoneLocation; folders: string[] }>();
  readonly leave = output<void>();
  readonly mirror = output<PortableVolume>();
  readonly connections = signal<Connection[]>([]);
  readonly selected = signal<string | null>(null);

  readonly linked = computed(() => this.connections().filter(c => this.connected(c)));
  readonly available = computed(() =>
    this.volumes().filter(
      v => !this.linked().some(c => c.device !== 'wireless' && samePhone(c.device, v))
    )
  );
  ngOnChanges(changes: SimpleChanges): void {
    if (changes['volumes']) {
      for (const c of this.connections())
        if (c.device !== 'wireless' && !c.linked && !this.connected(c)) this.remove(c.id);
    }
    const request = this.request();
    if (!changes['request']) return;
    if (!request || request === 'wireless') {
      this.selected.set(null);
      return;
    }
    if ('session' in request) {
      this.selected.set(this.linked().find(c => c.id === request.session)?.id ?? null);
      return;
    }
    this.openVolume(request);
  }

  add(): void {
    const draft = this.connections().find(c => c.transport === 'new');
    if (draft) {
      this.selected.set(draft.id);
      return;
    }
    this.append('wireless', '', 'new');
  }

  openVolume(device: PortableVolume, draftId?: string): void {
    const existing = this.connections().find(
      c => c.device !== 'wireless' && samePhone(c.device, device)
    );
    if (draftId && draftId !== existing?.id) this.remove(draftId);
    if (existing) this.selected.set(existing.id);
    else this.append(device, device.name, 'usb', device.serial ?? undefined);
    if (draftId) this.selected.set(null);
  }

  update(
    id: string,
    event: {
      name: string;
      connected: boolean;
      storage?: string;
      sizes?: boolean;
      transport?: 'usb' | 'qr';
      serial?: string;
    }
  ): void {
    if (
      this.selected() === id &&
      this.connections().some(c => c.id === id && c.device === 'wireless')
    ) {
      if (event.connected || this.connections().some(c => c.id === id && c.linked))
        this.selected.set(null);
    }
    const duplicate =
      event.serial && this.connections().find(c => c.id !== id && c.serial === event.serial);
    if (duplicate) {
      this.remove(id);
      this.selected.set(null);
      return;
    }
    this.connections.update(rows =>
      rows.map(c =>
        c.id === id
          ? {
              ...c,
              name: event.name || c.name,
              linked: event.connected,
              storage: event.storage,
              sizes: event.sizes,
              transport: event.transport ?? c.transport,
              serial: event.serial ?? c.serial,
            }
          : c
      )
    );
  }

  connected(c: Connection): boolean {
    const device = c.device;
    return c.linked || (device !== 'wireless' && this.volumes().some(v => samePhone(v, device)));
  }

  remove(id: string): void {
    this.connections.update(rows => rows.filter(c => c.id !== id));
    if (this.selected() === id) this.selected.set(null);
  }

  private append(
    device: PortableVolume | 'wireless',
    name: string,
    transport: Connection['transport'],
    serial?: string
  ): void {
    const id = generatePrefixedId('phone');
    this.connections.update(rows => [
      ...rows,
      { id, device, name, transport, serial, linked: false },
    ]);
    this.selected.set(id);
  }
}
