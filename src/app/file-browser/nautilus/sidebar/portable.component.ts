import { Component, inject, signal, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogClose } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';

export interface PortableVolume {
  serial?: string | null;
  id: string;
  name: string;
  volume: string;
  total: number;
  free: number | null;
}
interface Entry {
  name: string;
  dir: boolean;
}
interface Portable {
  (action: 'devices'): Promise<PortableVolume[]>;
  (action: 'list', id: string, parts: string[]): Promise<Entry[]>;
  (action: 'preview', id: string, parts: string[]): Promise<string>;
  (
    action: 'edit' | 'save' | 'upload' | 'download' | 'rename' | 'delete' | 'mkdir',
    id: string,
    parts: string[]
  ): Promise<boolean>;
}
export const portable = (): Portable | undefined =>
  (globalThis as typeof globalThis & { treeFiles?: { portable?: Portable } }).treeFiles?.portable;

@Component({
  selector: 'app-portable',
  imports: [MatDialogClose, MatButtonModule, MatIconModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['../../../styles/_shared-modal.scss'],
  templateUrl: './portable.component.html',
})
export class PortableComponent implements OnInit {
  readonly device = inject<PortableVolume>(MAT_DIALOG_DATA);
  readonly parts = signal<string[]>(this.device.volume ? [this.device.volume] : []);
  readonly entries = signal<Entry[]>([]);
  readonly busy = signal(false);
  readonly error = signal(false);
  ngOnInit(): void {
    void this.load();
  }
  async load(name?: string): Promise<void> {
    const request = portable();
    if (!request || this.busy()) return;
    const parts =
      name === undefined
        ? this.parts()
        : name
          ? [...this.parts(), name]
          : this.parts().slice(0, -1);
    this.busy.set(true);
    this.error.set(false);
    try {
      const rows = await request('list', this.device.id, parts);
      if (!parts.length && !rows.length) throw Error();
      const order = new Intl.Collator(undefined, { numeric: true });
      this.entries.set(
        [...rows].sort((a, b) => Number(b.dir) - Number(a.dir) || order.compare(a.name, b.name))
      );
      this.parts.set(parts);
    } catch {
      this.error.set(true);
    } finally {
      this.busy.set(false);
    }
  }
}
