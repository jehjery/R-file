import {
  Component,
  ChangeDetectionStrategy,
  ElementRef,
  Injector,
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
import { CdkMenuModule } from '@angular/cdk/menu';
import {
  NautilusFileOperationsService,
  PhoneLocation,
} from 'src/app/services/ui/nautilus-file-operations.service';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { createMinimalEntry, FileBrowserItem, fileBrowserItemKey } from '@app/types';
import { NautilusSettingsService } from 'src/app/services/ui/nautilus-settings.service';
import { FileViewerService } from 'src/app/services/ui/file-viewer.service';
import { NautilusViewPaneComponent } from './view-pane/nautilus-view-pane.component';
import { portable, PortableVolume } from './sidebar/portable.component';

interface Row {
  name: string;
  dir: boolean;
  size?: number;
  time?: number;
}
export interface CablePhone {
  serial: string;
  name: string;
}
interface Offer {
  appOnly?: boolean;
  liveFiles?: boolean;
  sizes?: boolean;
  localPaste?: boolean;
  manual: boolean;
  name: string;
  control: boolean;
  folder: string;
}
export function editablePhoneFile(name: string): boolean {
  return /^[^\\/:*?"<>|]+\.(txt|md|json|csv|log|docx|xlsx|pptx|odt|ods)$/i.test(name);
}
export function batchPhoneNames(
  items: FileBrowserItem[],
  files: FileBrowserItem[],
  base: string
): string[][] {
  const names = new Set(files.map(f => f.entry.Name.toLowerCase()));
  let index = 1;
  return items.map(({ entry }) => {
    const old = entry.Name;
    const dot = old.lastIndexOf('.');
    const ext = !entry.IsDir && dot > 0 ? old.slice(dot) : '';
    let next: string;
    do {
      next = base + ' (' + index++ + ')' + ext;
    } while (names.has(next.toLowerCase()));
    names.add(next.toLowerCase());
    return [old, next];
  });
}
interface Wire {
  (action: 'preview', value: string[]): Promise<string>;
  (action: 'edit' | 'save', value: string[]): Promise<boolean>;
  (action: 'devices'): Promise<CablePhone[]>;
  (action: 'screen', enable: boolean): Promise<void>;
  (
    action: 'usb',
    value: { serial: string; screen: boolean; automatic: boolean }
  ): Promise<{ usb: true } | null>;
  (action: 'open', value?: string): Promise<{ qr: string; addresses: string[] } | null>;
  (action: 'frame'): Promise<{ time: number; key: boolean; data: Uint8Array<ArrayBuffer> } | null>;
  (action: 'wait'): Promise<Offer | null>;
  (action: 'list' | 'browse', value: string[]): Promise<Row[]>;
  (action: 'rename' | 'delete' | 'mkdir', value: string[]): Promise<void>;
  (action: 'sync' | 'tick', value: string[]): Promise<{ dir: string; conflict: boolean } | null>;
  (
    action: 'status',
    consume: boolean
  ): Promise<
    | false
    | {
        control: boolean;
        appOnly?: boolean;
        listing?: { path: string; rows?: Row[]; error?: boolean };
      }
  >;
  (action: 'unwatch'): Promise<void>;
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
  // Pointer capture keeps delivering releases outside the scaled image. A swipe
  // that starts inside must reach the edge, even if the mouse overshoots it.
  if (event.type === 'pointerup' && Number.isFinite(x) && Number.isFinite(y))
    return [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))];
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [x, y] : null;
}

@Component({
  selector: 'app-phone-workspace',
  host: { '(window:keydown)': 'shortcut($event)' },
  imports: [CdkMenuModule, MatIconModule, TranslatePipe, NautilusViewPaneComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './phone-workspace.component.html',
  styleUrl: './phone-workspace.component.scss',
})
export class PhoneWorkspaceComponent implements OnChanges, OnDestroy {
  readonly device = input.required<PortableVolume | 'wireless'>();
  readonly session = input.required<string>();
  readonly autoCable = input<CablePhone>();
  readonly visible = input(true);
  readonly listing = output<{ location: PhoneLocation; folders: string[] }>();
  readonly requestedParts = input<string[]>();
  readonly dragSource = computed(() => this.location());

  readonly connection = output<{
    name: string;
    connected: boolean;
    storage?: string;
    sizes?: boolean;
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
      clearTimeout(this.scrollTimer);
      this.start = undefined;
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
    else this.bridge?.closePhone?.();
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
  readonly ops = inject(NautilusFileOperationsService);
  readonly settings = inject(NautilusSettingsService);
  private readonly injector = inject(Injector);
  private readonly nativeBridge = (
    globalThis as typeof globalThis & {
      treeFiles?: {
        wire: (action: string, value?: unknown, session?: string) => Promise<unknown>;
        closePhone?: () => void;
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
  readonly readingMtp = signal(false);
  readonly fileError = signal(false);
  readonly parts = signal<string[]>([]);
  readonly folder = signal('');
  readonly local = signal('');
  readonly conflict = signal(false);
  private usbDraft = false;
  readonly draft = signal<string[] | null>(null);
  readonly canEdit = computed(() => {
    const row = this.selected();
    return !!row && !row.entry.IsDir && editablePhoneFile(row.entry.Name);
  });
  readonly editing = signal<'rename' | 'mkdir' | 'delete' | null>(null);
  readonly selection = signal(new Set<string>());
  readonly empty = new Set<string>();
  readonly selectionNames = computed(() =>
    this.chosen()
      .map(i => i.entry.Name)
      .join(', ')
  );
  private selectedIndex = -1;
  readonly chosen = computed(() => {
    const keys = this.selection();
    if (!keys.size) return [];
    const files = this.files();
    const row = files[this.selectedIndex];
    if (keys.size === 1 && row && keys.has(fileBrowserItemKey(row))) return [row];
    return files.filter(item => keys.has(fileBrowserItemKey(item)));
  });
  readonly cut = computed(() =>
    this.ops.phoneSource()?.session === this.session() ? this.ops.cutItemPaths() : new Set<string>()
  );
  readonly canCut = computed(
    () => !!this.offer()?.localPaste || !this.chosen().some(i => i.entry.IsDir)
  );
  private anchor = '';
  private location(parts = this.parts()): PhoneLocation {
    const volume = this.volume();
    return {
      session: this.session(),
      parts,
      ...(volume && !this.offer()?.folder ? { id: volume.id, volume: volume.volume } : {}),
    };
  }
  copy(move = false): void {
    const items = this.chosen();
    if (!items.length || this.busy() || (move && !this.canCut())) return;
    if (move) this.ops.cutItems(items);
    else this.ops.copyItems(items);
    this.ops.phoneSource.set(this.location());
  }
  async paste(folder?: FileBrowserItem): Promise<void> {
    if (this.busy() || this.ops.phoneBusy()) return;
    const target = this.location(
      folder?.entry.IsDir ? [...this.parts(), folder.entry.Name] : this.parts()
    );
    this.busy.set(true);
    try {
      await this.ops.pastePhone({ phone: target });
    } finally {
      this.busy.set(false);
      await this.afterChange();
    }
  }
  context(item: FileBrowserItem | null): void {
    if (!item) this.selection.set(new Set());
    else if (!this.selection().has(fileBrowserItemKey(item))) this.select(item);
  }
  shortcut(event: KeyboardEvent): void {
    if (
      !this.visible() ||
      !this.folder() ||
      this.busy() ||
      this.editing() ||
      event.defaultPrevented ||
      event.altKey ||
      event.target instanceof HTMLInputElement
    )
      return;
    const k = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (k === 'a') this.selection.set(new Set(this.files().map(i => fileBrowserItemKey(i))));
      else if (k === 'c' || k === 'x') this.copy(k === 'x');
      else if (k === 'v') void this.paste();
      else if (k === 'n' && event.shiftKey) this.editing.set('mkdir');
      else return;
    } else if (k === 'f2' && this.chosen().length) this.editing.set('rename');
    else if (k === 'delete' && this.chosen().length) this.editing.set('delete');
    else if (k === 'backspace') void this.load(this.parts().slice(0, -1));
    else if (k === 'f5') void this.load();
    else if (k === 'escape') this.selection.set(new Set());
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  readonly selectable = (): boolean => true;
  private readonly rows = signal<Row[]>([]);
  private readonly nameOrder = new Intl.Collator(undefined, { numeric: true });
  readonly files = computed<FileBrowserItem[]>(() => {
    const col = this.settings.sortColumn(),
      sign = this.settings.sortAscending() ? 1 : -1;
    return [...this.rows()]
      .sort(
        (a, b) =>
          Number(b.dir) - Number(a.dir) ||
          sign *
            (col === 'size'
              ? (a.size ?? 0) - (b.size ?? 0)
              : col === 'modified'
                ? (a.time ?? 0) - (b.time ?? 0)
                : this.nameOrder.compare(a.name, b.name))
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
  readonly selected = computed<FileBrowserItem | undefined>(() => this.chosen()[0]);
  ngOnChanges(changes: SimpleChanges): void {
    if (changes['visible'] && !this.visible()) {
      if (this.offer()?.liveFiles) void this.bridge?.wire('unwatch').catch(() => undefined);
      if (this.mirroring()) this.toggleMirror();
      clearTimeout(this.scrollTimer);
      this.start = undefined;
    }
    const cable = this.autoCable();
    if (changes['autoCable'] && cable && !this.offer() && !this.waiting()) {
      void this.connect(undefined, cable, false, true);
      return;
    }
    if (!changes['device']) {
      if ((changes['visible'] || changes['requestedParts']) && this.visible() && this.folder())
        void this.load(this.requestedParts() ?? this.parts());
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
      if (this.mirroring()) this.bridge?.closePhone?.();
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
    if (this.visible()) void this.load(this.requestedParts() ?? []);
  }
  ngOnDestroy(): void {
    this.end();
    if (this.mirroring()) this.bridge?.closePhone?.();
  }
  private end(error = false, preserveFiles = false): void {
    this.generation++;
    this.queuedPath = undefined;
    this.readingMtp.set(false);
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
  async connect(
    address?: string,
    phone?: CablePhone,
    screenOnConnect = false,
    automatic = false
  ): Promise<void> {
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
        const link = await wire('usb', {
          serial: phone.serial,
          screen: screenOnConnect,
          automatic,
        });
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
        storage: offer.folder,
        sizes: offer.sizes,
        transport: phone ? 'usb' : 'qr',
        serial: phone?.serial,
      });
      let nextSync = 0;
      this.timer = setInterval(
        async () => {
          const revision = this.listRevision;
          const live = await wire(
            'status',
            !!offer.liveFiles && this.visible() && !this.busy() && !this.editing()
          ).catch(() => false);
          if (ticket !== this.generation) return;
          if (!live) this.end(true, !!this.volume());
          else if (typeof live === 'object') {
            const current = this.offer();
            if (current && (live.control !== current.control || live.appOnly !== current.appOnly))
              this.offer.set({ ...current, control: live.control, appOnly: live.appOnly });
            const update = live.listing;
            if (
              update &&
              this.visible() &&
              revision === this.listRevision &&
              update.path === this.parts().join('/')
            ) {
              if (update.error) this.fileError.set(true);
              else if (update.rows) {
                this.fileError.set(false);
                this.showRows(this.parts(), update.rows);
              }
            }
            if (this.local() && !this.busy() && Date.now() >= nextSync) {
              nextSync = Date.now() + 3000;
              void this.transfer('tick');
            }
          }
        },
        offer.liveFiles ? 1000 : 3000
      );
      if (offer.folder) {
        this.listRevision++;
        this.readingMtp.set(false);
        this.busy.set(false);
        this.folder.set(offer.folder === '/' ? offer.name : offer.folder);
        if (this.visible() && this.volume())
          void this.load(offer.folder === '/' ? this.parts() : []);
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
    }, 300000);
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
    if (!event.isPrimary) return;
    if (event.type === 'pointercancel' || !this.offer()?.control || !this.active()) {
      this.start = undefined;
      return;
    }
    const video = this.video()?.nativeElement;
    if (!video) return;
    event.preventDefault();
    const point = screenPoint(video, event);
    const start = this.start;
    this.start = undefined;
    if (!point) return;
    if (event.type === 'pointerdown' && event.button === 0) {
      clearTimeout(this.scrollTimer);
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
      if (this.active() && this.offer()?.control && !this.start)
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
  private queuedPath?: string[];
  async load(parts = this.parts()): Promise<void> {
    if (this.busy() && !this.readingMtp()) {
      this.queuedPath = parts;
      return;
    }
    const ticket = this.generation;
    const revision = ++this.listRevision;
    this.busy.set(true);
    this.fileError.set(false);
    try {
      let rows: Row[];
      const device = this.device();
      if (device === 'wireless' || this.offer()?.folder) {
        if (!this.bridge) throw Error();
        rows = await this.bridge.wire(
          this.offer()?.liveFiles && this.visible() ? 'browse' : 'list',
          parts
        );
      } else {
        const usb = portable();
        if (!usb) throw Error();
        this.readingMtp.set(true);
        const path = device.volume ? [device.volume, ...parts] : parts;
        rows = await usb('list', device.id, path);
      }
      if (ticket !== this.generation || revision !== this.listRevision) return;
      this.showRows(parts, rows);
    } catch {
      if (ticket === this.generation && revision === this.listRevision) this.fileError.set(true);
    } finally {
      if (ticket === this.generation && revision === this.listRevision) {
        this.readingMtp.set(false);
        this.busy.set(false);
        const queued = this.queuedPath;
        this.queuedPath = undefined;
        if (queued) void this.load(queued);
      }
    }
  }
  private showRows(parts: string[], rows: Row[]): void {
    if (this.visible())
      this.listing.emit({
        location: this.location(parts),
        folders: rows
          .filter(r => r.dir)
          .map(r => r.name)
          .sort(this.nameOrder.compare),
      });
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
    if (!same) this.selection.set(new Set());
    else if (this.selection().size)
      this.selection.set(new Set(this.chosen().map(fileBrowserItemKey)));
  }
  select(item: FileBrowserItem, event?: Event, index = -1): void {
    const key = fileBrowserItemKey(item);
    const e = event as MouseEvent | KeyboardEvent | undefined;
    const toggle = e?.ctrlKey || e?.metaKey;
    this.selectedIndex = index;
    const next = toggle ? new Set(this.selection()) : new Set<string>();
    if (e?.shiftKey && this.selection().has(this.anchor)) {
      const files = this.files();
      const start = files.findIndex(row => fileBrowserItemKey(row) === this.anchor);
      const end =
        files[index] === item ? index : files.findIndex(row => fileBrowserItemKey(row) === key);
      if (start >= 0 && end >= 0) {
        for (let i = Math.min(start, end); i <= Math.max(start, end); i++) {
          next.add(fileBrowserItemKey(files[i]));
        }
        this.selection.set(next);
        return;
      }
    }
    this.anchor = key;
    if (toggle && next.has(key)) next.delete(key);
    else next.add(key);
    this.selection.set(next);
  }
  activate(item: FileBrowserItem): void {
    this.select(item);
    if (item.entry.IsDir) void this.load([...this.parts(), item.entry.Name]);
    else void this.preview(item);
  }
  private async preview(item: FileBrowserItem): Promise<void> {
    if (this.busy()) return;
    const ticket = this.generation;
    const parts = this.parts();
    this.fileError.set(false);
    try {
      const volume = this.volume();
      const path = [...parts, item.entry.Name];
      const url =
        volume && !this.offer()?.folder
          ? await portable()?.(
              'preview',
              volume.id,
              volume.volume ? [volume.volume, ...path] : path
            )
          : await this.bridge?.wire('preview', path);
      if (!url) throw Error();
      const selected = this.selected();
      if (
        ticket !== this.generation ||
        parts.join('/') !== this.parts().join('/') ||
        !selected ||
        fileBrowserItemKey(selected) !== fileBrowserItemKey(item)
      )
        return;
      await this.injector.get(FileViewerService).openDirectUrl(url, item.entry.Name, item.entry);
    } catch {
      if (ticket === this.generation) this.fileError.set(true);
    }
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
      const volume = this.volume();
      const paths =
        action === 'delete'
          ? this.chosen().map(i => [...this.parts(), i.entry.Name])
          : action === 'rename' && this.chosen().length > 1
            ? batchPhoneNames(this.chosen(), this.files(), name).map(([old, next]) => [
                ...this.parts(),
                old,
                next,
              ])
            : [path];
      const useUsb = volume && !this.offer()?.folder;
      for (const target of paths) {
        if (useUsb && volume) {
          const usb = portable();
          if (!usb || !volume.volume) throw Error();
          await usb(action, volume.id, [volume.volume, ...target]);
        } else await wire(action, target);
      }
      this.editing.set(null);
      this.selection.set(new Set());
    } catch {
      this.fileError.set(true);
      return;
    } finally {
      this.busy.set(false);
    }
    await this.afterChange();
  }
  private async afterChange(): Promise<void> {
    // A live directory already sends one snapshot for a burst of changes.
    // Navigation queued during a transfer still takes priority.
    const queued = this.queuedPath;
    this.queuedPath = undefined;
    if (queued || !this.offer()?.liveFiles) await this.load(queued ?? this.parts());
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
      const volume = this.volume();
      if (volume && !this.offer()?.folder && (action === 'download' || action === 'upload')) {
        const usb = portable();
        if (!usb || !volume.volume) throw Error();
        const path = [volume.volume, ...this.parts()];
        if (action === 'download') {
          const row = this.selected();
          if (!row) return;
          path.push(row.entry.Name);
        }
        await usb(action, volume.id, path);
      } else if (action === 'edit') {
        const row = this.selected();
        if (!row || !this.canEdit() || this.draft()) return;
        const path = [...this.parts(), row.entry.Name];
        this.usbDraft = !!volume && !this.offer()?.folder;
        const opened =
          this.usbDraft && volume
            ? await portable()?.('edit', volume.id, [volume.volume, ...path])
            : await wire('edit', path);
        if (opened && ticket === this.generation) this.draft.set(path);
      } else if (action === 'save') {
        const path = this.draft();
        if (!path) return;
        const saved =
          this.usbDraft && volume
            ? await portable()?.('save', volume.id, [volume.volume, ...path])
            : await wire('save', path);
        if (saved && ticket === this.generation) this.draft.set(null);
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
    if (
      ticket === this.generation &&
      (this.queuedPath || (action !== 'download' && action !== 'edit'))
    )
      await this.afterChange();
  }
}
