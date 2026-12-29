import {
  Component,
  ChangeDetectionStrategy,
  ElementRef,
  OnChanges,
  SimpleChanges,
  OnDestroy,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { createMinimalEntry, FileBrowserItem, fileBrowserItemKey } from '@app/types';
import { NautilusSettingsService } from 'src/app/services/ui/nautilus-settings.service';
import { NautilusViewPaneComponent } from './view-pane/nautilus-view-pane.component';
import { portable, PortableVolume } from './sidebar/portable.component';

interface Row {
  name: string;
  dir: boolean;
  size?: number;
  time?: number;
}
interface CablePhone {
  serial: string;
  name: string;
}
interface Offer {
  manual: boolean;
  name: string;
  control: boolean;
  folder: string;
}
export function editablePhoneFile(name: string): boolean {
  return /^[^\\/:*?"<>|]+\.(txt|md|json|csv|log|docx|xlsx|pptx|odt|ods)$/i.test(name);
}
interface Wire {
  (action: 'edit' | 'save', value: string[]): Promise<boolean>;
  (action: 'devices'): Promise<CablePhone[]>;
  (action: 'screen', enable: boolean): Promise<void>;
  (action: 'usb', value: { serial: string; screen: boolean }): Promise<{ usb: true } | null>;
  (action: 'open', value?: string): Promise<{ qr: string; addresses: string[] } | null>;
  (action: 'frame'): Promise<{ time: number; key: boolean; data: Uint8Array<ArrayBuffer> } | null>;
  (action: 'wait'): Promise<Offer | null>;
  (action: 'list', value: string[]): Promise<Row[]>;
  (action: 'rename' | 'delete' | 'mkdir', value: string[]): Promise<void>;
  (action: 'sync' | 'tick', value: string[]): Promise<{ dir: string; conflict: boolean } | null>;
  (action: 'status'): Promise<false | { control: boolean }>;
  (
    action: 'close' | 'gesture' | 'upload' | 'download' | 'stopSync',
    value?: string | string[] | number[]
  ): Promise<void>;
}

export function sameCable(volume: PortableVolume, phone: CablePhone): boolean {
  return !!volume.serial && volume.serial.toLowerCase() === phone.serial.toLowerCase();
}

export function screenPoint(
  video: HTMLCanvasElement,
  event: PointerEvent
): [number, number] | null {
  const box = video.getBoundingClientRect();
  if (!video.width || !video.height || !box.width || !box.height) return null;
  const scale = Math.min(box.width / video.width, box.height / video.height);
  const x = (event.clientX - box.left - box.width / 2) / (scale * video.width) + 0.5;
  const y = (event.clientY - box.top - box.height / 2) / (scale * video.height) + 0.5;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [x, y] : null;
}

@Component({
  selector: 'app-phone-workspace',
  imports: [MatIconModule, TranslatePipe, NautilusViewPaneComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './phone-workspace.component.html',
  styleUrl: './phone-workspace.component.scss',
})
export class PhoneWorkspaceComponent implements OnChanges, OnDestroy {
  readonly device = input.required<PortableVolume | 'wireless'>();
  readonly session = input.required<string>();
  readonly visible = input(true);
  readonly leave = output<void>();
  readonly connection = output<{
    name: string;
    connected: boolean;
    transport?: 'usb' | 'qr';
    serial?: string;
  }>();
  readonly volumes = input<PortableVolume[]>([]);
  readonly openVolume = output<PortableVolume>();
  readonly mirror = output<PortableVolume>();
  readonly mirroring = signal(false);
  readonly panel = signal(true);
  readonly requesting = signal(false);
  readonly displayError = signal(false);
  private displayVersion = 0;
  private firstFrame?: ReturnType<typeof setTimeout>;
  readonly matched = computed(() => {
    const volume = this.volume();
    return volume && this.phones().find(phone => sameCable(volume, phone));
  });
  readonly standalone = computed(() =>
    this.phones().filter(phone => !this.volumes().some(v => sameCable(v, phone)))
  );
  togglePanel(): void {
    if (this.panel()) {
      if (this.mirroring()) this.toggleMirror();
      if (this.requesting() || this.active()) this.stopScreen();
    }
    this.panel.update(shown => !shown);
  }
  connectScreen(): void {
    if (this.offer()) void this.showScreen(false);
    else if (this.matched()) void this.connect(undefined, this.matched() ?? undefined, true);
    else this.toggleMirror();
  }

  readonly phones = signal<CablePhone[]>([]);
  readonly mode = signal<'choose' | 'usb' | 'qr'>('choose');
  readonly waiting = signal('');
  readonly scanning = signal(false);
  readonly volume = computed(() => {
    const v = this.device();
    return v === 'wireless' ? null : v;
  });
  toggleMirror(): void {
    const device = this.volume();
    if (!device) return;
    this.mirroring.update(v => !v);
    if (this.mirroring()) this.mirror.emit(device);
    else this.bridge?.closePhone();
  }
  async cableDevices(): Promise<void> {
    if (!this.volume()) this.end();
    const ticket = this.generation;
    this.mode.set('usb');
    this.scanning.set(true);
    try {
      const found = await this.bridge?.wire('devices');
      if (ticket !== this.generation) return;
      this.phones.set(found ?? []);
      if (this.volume() && this.matched() && !this.offer()) {
        void this.connect(undefined, this.matched() ?? undefined);
        return;
      }
      if (!this.volume() && this.volumes().length === 1 && !this.standalone().length)
        this.openVolume.emit(this.volumes()[0]);
    } catch {
      if (ticket === this.generation) this.failed.set(true);
    } finally {
      if (ticket === this.generation) this.scanning.set(false);
    }
  }
  choose(): void {
    this.end();
    this.mode.set('choose');
  }
  readonly settings = inject(NautilusSettingsService);
  private readonly nativeBridge = (
    globalThis as typeof globalThis & {
      treeFiles?: {
        wire: (action: string, value?: unknown, session?: string) => Promise<unknown>;
        closePhone: () => void;
      };
    }
  ).treeFiles;
  private readonly bridge = this.nativeBridge
    ? {
        wire: ((action: string, value?: unknown) =>
          this.nativeBridge?.wire(action, value, this.session()) ??
          Promise.reject(Error('Unavailable'))) as Wire,
        closePhone: this.nativeBridge.closePhone,
      }
    : undefined;
  private readonly video = viewChild<ElementRef<HTMLCanvasElement>>('screen');
  private decoder?: VideoDecoder;
  private timer?: ReturnType<typeof setInterval>;
  private start?: { point: [number, number]; time: number; id: number };
  private generation = 0;
  readonly qr = signal('');
  readonly addresses = signal<string[]>([]);
  readonly address = signal('');
  readonly offer = signal<Offer | null>(null);
  readonly failed = signal(false);
  readonly active = signal(false);
  readonly busy = signal(false);
  readonly fileError = signal(false);
  readonly parts = signal<string[]>([]);
  readonly folder = signal('');
  readonly local = signal('');
  readonly conflict = signal(false);
  readonly draft = signal<string[] | null>(null);
  readonly canEdit = computed(() => {
    const row = this.selected();
    return !!row && !row.entry.IsDir && editablePhoneFile(row.entry.Name);
  });
  readonly editing = signal<'rename' | 'mkdir' | 'delete' | null>(null);
  readonly selection = signal(new Set<string>());
  readonly cut = new Set<string>();
  readonly selectable = (): boolean => true;
  private readonly rows = signal<Row[]>([]);
  readonly files = computed<FileBrowserItem[]>(() => {
    const col = this.settings.sortColumn(),
      sign = this.settings.sortAscending() ? 1 : -1;
    const order = new Intl.Collator(undefined, { numeric: true });
    return [...this.rows()]
      .sort(
        (a, b) =>
          Number(b.dir) - Number(a.dir) ||
          sign *
            (col === 'size'
              ? (a.size ?? 0) - (b.size ?? 0)
              : col === 'modified'
                ? (a.time ?? 0) - (b.time ?? 0)
                : order.compare(a.name, b.name))
      )
      .map(row => ({
        entry: {
          ...createMinimalEntry([...this.parts(), row.name].join('/'), row.name, row.size ?? -1),
          IsDir: row.dir,
          ModTime:
            row.time && row.time > 0 && row.time < 8640000000000000
              ? new Date(row.time).toISOString()
              : '',
        },
        meta: { remote: 'USB/Wireless', isLocal: false },
      }));
  });
  readonly selected = computed(() =>
    this.files().find(item => this.selection().has(fileBrowserItemKey(item)))
  );
  ngOnChanges(changes: SimpleChanges): void {
    if (changes['visible'] && !this.visible()) {
      if (this.mirroring()) this.toggleMirror();
      if (this.active() || this.requesting()) this.stopScreen();
    }
    if (!changes['device']) {
      if (changes['visible'] && this.visible() && this.folder() && !this.busy()) void this.load();
      if (
        changes['volumes'] &&
        !this.volume() &&
        this.mode() === 'usb' &&
        !this.offer() &&
        !this.waiting() &&
        !this.scanning()
      )
        void this.cableDevices();
      return;
    }
    if (!changes['device'].firstChange) {
      this.end();
      if (this.mirroring()) this.bridge?.closePhone();
      this.mirroring.set(false);
    }
    const device = this.device();
    if (device === 'wireless') {
      this.mode.set('choose');
      return;
    }
    this.panel.set(true);
    this.phones.set([]);
    this.folder.set(device.volume || device.name);
    void this.cableDevices();
    if (this.visible()) void this.load([]);
  }
  ngOnDestroy(): void {
    this.end();
    if (this.mirroring()) this.bridge?.closePhone();
  }
  private end(error = false, preserveFiles = false): void {
    this.generation++;
    this.busy.set(false);
    this.scanning.set(false);
    this.waiting.set('');
    clearInterval(this.timer);
    this.stopScreen(false);
    this.draft.set(null);
    this.offer.set(null);
    this.qr.set('');
    this.failed.set(error);
    if (error) this.connection.emit({ name: '', connected: false });
    void this.bridge?.wire('close').catch(() => undefined);
    if (preserveFiles) return;
    this.fileError.set(false);
    this.conflict.set(false);
    this.local.set('');
    this.folder.set('');
    this.parts.set([]);
    this.rows.set([]);
    this.selection.set(new Set());
  }
  stopScreen(notify = true, error = false): void {
    this.displayVersion++;
    clearTimeout(this.firstFrame);
    clearTimeout(this.scrollTimer);
    this.requesting.set(false);
    this.displayError.set(error);
    if (notify && this.offer()) void this.bridge?.wire('screen', false).catch(() => undefined);
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.decoder = undefined;
    this.start = undefined;
    const screen = this.video()?.nativeElement;
    if (screen) screen.width = 0;
    this.active.set(false);
  }
  async connect(address?: string, phone?: CablePhone, screenOnConnect = false): Promise<void> {
    const pendingMtp = this.busy() && !!this.volume() && !this.offer();
    if (pendingMtp) {
      this.failed.set(false);
    } else this.end(false, !!this.volume());
    this.panel.set(true);
    this.mode.set(phone ? 'usb' : 'qr');
    if (phone) this.waiting.set(phone.name);
    const ticket = this.generation;
    try {
      const wire = this.bridge?.wire;
      if (!wire) return;
      if (phone) {
        const link = await wire('usb', { serial: phone.serial, screen: screenOnConnect });
        if (ticket !== this.generation) return;
        if (!link) throw Error();
      } else {
        const [session, { default: qrCode }] = await Promise.all([
          wire('open', address),
          import('qrcode-generator'),
        ]);
        if (ticket !== this.generation) return;
        if (!session) throw Error();
        const qr = qrCode(0, 'M');
        qr.addData(session.qr);
        qr.make();
        this.addresses.set(session.addresses);
        this.address.set(session.qr.split('|')[1]);
        this.qr.set(qr.createDataURL(5, 20));
      }
      const offer = await wire('wait');

      if (ticket !== this.generation) return;
      this.qr.set('');
      if (!offer) throw Error();
      this.waiting.set('');
      this.offer.set(offer);
      this.connection.emit({
        name: offer.name,
        connected: true,
        transport: phone ? 'usb' : 'qr',
        serial: phone?.serial,
      });
      this.timer = setInterval(async () => {
        const live = await wire('status').catch(() => false);
        if (ticket !== this.generation) return;
        if (!live) this.end(true, !!this.volume());
        else if (typeof live === 'object') {
          const current = this.offer();
          if (current && live.control !== current.control)
            this.offer.set({ ...current, control: live.control });
          if (this.local() && !this.busy()) void this.transfer('tick');
        }
      }, 3000);
      if (offer.folder) {
        this.listRevision++;
        this.busy.set(false);
        this.folder.set(offer.folder === '/' ? offer.name : offer.folder);
        if (this.visible() && this.volume()) void this.load();
      }
      if (screenOnConnect) await this.showScreen(true);
    } catch {
      if (this.generation === ticket) this.end(true, !!this.volume());
    }
  }
  private async showScreen(alreadyRequested: boolean): Promise<void> {
    const wire = this.bridge?.wire;
    if (!wire || !this.offer() || this.active() || this.requesting()) return;
    this.stopScreen(false);
    const ticket = this.displayVersion;
    this.requesting.set(true);
    this.firstFrame = setTimeout(() => {
      if (ticket === this.displayVersion) this.stopScreen(true, true);
    }, 120000);
    try {
      if (!alreadyRequested) await wire('screen', true);
      if (ticket !== this.displayVersion) return;
      const screen = this.video()?.nativeElement;
      const ctx = screen?.getContext('2d', { alpha: false });
      if (!ctx || !screen) throw Error();
      const decoder = new VideoDecoder({
        output: (frame): void => {
          try {
            if (ticket !== this.displayVersion) return;
            if (screen.width !== frame.displayWidth || screen.height !== frame.displayHeight) {
              screen.width = frame.displayWidth;
              screen.height = frame.displayHeight;
            }
            ctx.drawImage(frame, 0, 0);
            if (!this.active()) {
              clearTimeout(this.firstFrame);
              this.requesting.set(false);
              this.active.set(true);
            }
          } finally {
            frame.close();
          }
        },
        error: (): void => {
          if (ticket === this.displayVersion) this.stopScreen(true, true);
        },
      });
      this.decoder = decoder;
      decoder.configure({ codec: 'avc1.42E01F', optimizeForLatency: true });
      while (ticket === this.displayVersion) {
        const frame = await wire('frame');
        if (ticket !== this.displayVersion) return;
        if (!frame) {
          this.stopScreen(false);
          return;
        }
        decoder.decode(
          new EncodedVideoChunk({
            timestamp: frame.time,
            type: frame.key ? 'key' : 'delta',
            data: frame.data,
          })
        );
        while (ticket === this.displayVersion && decoder.decodeQueueSize > 4)
          await new Promise(resolve => setTimeout(resolve, 20));
      }
    } catch {
      if (this.displayVersion === ticket) this.stopScreen(true, true);
    }
  }
  pointer(event: PointerEvent): void {
    if (!this.offer()?.control || !this.active() || !event.isPrimary) return;
    const video = this.video()?.nativeElement;
    if (!video) return;
    event.preventDefault();
    const point = screenPoint(video, event);
    const start = this.start;
    this.start = undefined;
    if (!point) return;
    if (event.type === 'pointerdown' && event.button === 0) {
      video.setPointerCapture(event.pointerId);
      this.start = { point, time: event.timeStamp, id: event.pointerId };
    } else if (event.type === 'pointerup' && start?.id === event.pointerId) {
      const end =
        Math.hypot(point[0] - start.point[0], point[1] - start.point[1]) < 0.012
          ? start.point
          : point;
      void this.bridge
        ?.wire('gesture', [...start.point, ...end, Math.round(event.timeStamp - start.time)])
        .catch(() => this.stopScreen(true, true));
    }
  }
  wheel(event: WheelEvent): void {
    if (!this.offer()?.control || !this.active() || !event.deltaY) return;
    event.preventDefault();
    clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => {
      if (this.active())
        void this.bridge
          ?.wire(
            'gesture',
            event.deltaY > 0 ? [0.5, 0.72, 0.5, 0.29, 270] : [0.5, 0.29, 0.5, 0.72, 270]
          )
          .catch(() => this.displayError.set(true));
    }, 65);
  }
  private scrollTimer?: ReturnType<typeof setTimeout>;
  private listRevision = 0;
  async load(parts = this.parts(), explore = false): Promise<void> {
    if (this.busy()) return;
    const ticket = this.generation;
    const revision = ++this.listRevision;
    this.busy.set(true);
    this.fileError.set(false);
    try {
      let rows: Row[];
      const device = this.device();
      if (device === 'wireless' || this.offer()?.folder) {
        if (!this.bridge) throw Error();
        rows = await this.bridge.wire('list', parts);
      } else {
        const usb = portable();
        if (!usb) throw Error();
        const path = device.volume ? [device.volume, ...parts] : parts;
        if (explore) {
          await usb('explore', device.id, path);
          return;
        }
        rows = await usb('list', device.id, path);
      }
      if (ticket !== this.generation || revision !== this.listRevision) return;
      const same = parts.join('/') === this.parts().join('/');
      if (
        same &&
        rows.length === this.rows().length &&
        rows.every((row, index) => {
          const old = this.rows()[index];
          return (
            old.name === row.name &&
            old.dir === row.dir &&
            old.size === row.size &&
            old.time === row.time
          );
        })
      )
        return;
      this.rows.set(rows);
      this.parts.set(parts);
      if (!same || !this.selected()) this.selection.set(new Set());
    } catch {
      if (ticket === this.generation && revision === this.listRevision) this.fileError.set(true);
    } finally {
      if (ticket === this.generation && revision === this.listRevision) this.busy.set(false);
    }
  }
  select(item: FileBrowserItem): void {
    this.selection.set(new Set([fileBrowserItemKey(item)]));
  }
  activate(item: FileBrowserItem): void {
    this.select(item);
    if (item.entry.IsDir) void this.load([...this.parts(), item.entry.Name]);
    else if (this.device() === 'wireless' || this.offer()?.folder)
      void this.transfer(!this.draft() && this.canEdit() ? 'edit' : 'download');
    else void this.load(this.parts(), true);
  }
  key(item: FileBrowserItem, event: KeyboardEvent): void {
    if (event.key === 'Enter') this.activate(item);
    else if (event.key === 'Backspace') void this.load(this.parts().slice(0, -1));
  }
  async mutate(action: 'rename' | 'mkdir' | 'delete', name = ''): Promise<void> {
    const wire = this.bridge?.wire;
    const item = this.selected();
    const valid = (value: string): boolean =>
      !!value &&
      !/^[.]|[ .]$/.test(value) &&
      !Array.from(value).some(char => char.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(char));
    if (!wire || this.busy() || (action !== 'mkdir' && !item)) return;
    if (action !== 'delete' && !valid(name)) return;
    const path = [...this.parts()];
    if (action !== 'mkdir' && item) path.push(item.entry.Name);
    if (action !== 'delete') path.push(name);
    this.busy.set(true);
    this.fileError.set(false);
    try {
      await wire(action, path);
      this.editing.set(null);
      this.selection.set(new Set());
    } catch {
      this.fileError.set(true);
      return;
    } finally {
      this.busy.set(false);
    }
    await this.load();
  }
  async transfer(
    action: 'edit' | 'save' | 'download' | 'upload' | 'sync' | 'tick' | 'stopSync'
  ): Promise<void> {
    const wire = this.bridge?.wire;
    if (!wire) return;
    const ticket = this.generation;
    if (action === 'stopSync') {
      this.local.set('');
      this.conflict.set(false);
      await wire('stopSync');
      return;
    }
    if (this.busy()) return;
    this.busy.set(true);
    this.fileError.set(false);
    try {
      if (action === 'edit') {
        const row = this.selected();
        if (!row || !this.canEdit() || this.draft()) return;
        const path = [...this.parts(), row.entry.Name];
        if ((await wire('edit', path)) && ticket === this.generation) this.draft.set(path);
      } else if (action === 'save') {
        const path = this.draft();
        if (path && (await wire('save', path)) && ticket === this.generation) this.draft.set(null);
      } else if (action === 'sync' || action === 'tick') {
        const result = await wire(action, this.parts());
        if (ticket !== this.generation || !result || (action === 'tick' && !this.local())) return;
        this.local.set(result.dir);
        this.conflict.set(result.conflict);
      } else if (action === 'download') {
        const row = this.selected();
        if (!row || row.entry.IsDir) return;
        await wire(action, [...this.parts(), row.entry.Name]);
      } else await wire(action, this.parts());
    } catch {
      if (action === 'sync' || action === 'tick') this.local.set('');
      this.fileError.set(true);
      return;
    } finally {
      this.busy.set(false);
    }
    if (ticket === this.generation && action !== 'download') await this.load();
  }
}
