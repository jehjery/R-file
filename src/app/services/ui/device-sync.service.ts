import { Injectable } from '@angular/core';
import { TauriBaseService } from '../infrastructure/platform/tauri-base.service';

export interface SyncPanel {
  folders: {
    id: string;
    label: string;
    connected: boolean;
    path?: string;
    machines?: string[];
    selected?: string[];
    progress?: {
      receiving?: string[];
      sending?: string[];
      items: number;
      incoming: number;
      outgoing?: number;
    };
  }[];
  history: {
    kind: 'paired' | 'disconnected' | 'finished' | 'error' | 'local';
    folder: string;
    item?: string;
    actor?: string;
    target?: string;
    operation?: 'create' | 'update' | 'metadata' | 'delete';
    time: string;
  }[];
}

type SyncAction = 'invite' | 'join' | 'open' | 'status' | 'panel' | 'disconnect';
type SyncResult = string | boolean | SyncPanel | { error: string } | null;
type SyncRequest = (action: SyncAction, payload?: string | string[]) => Promise<SyncResult>;

@Injectable({ providedIn: 'root' })
export class DeviceSyncService extends TauriBaseService {
  private readonly desktop = (
    globalThis as typeof globalThis & {
      treeFiles?: { sync?: SyncRequest };
    }
  ).treeFiles?.sync;
  private readonly android = this.isTauri && /Android/i.test(navigator.userAgent);
  readonly canInvite = !!this.desktop;
  readonly request: SyncRequest | undefined =
    this.desktop ??
    (this.android
      ? (action, payload): Promise<SyncResult> =>
          this.invokeCommand('rfile_sync', { action, payload })
      : undefined);

  constructor() {
    super();
    if (this.android) {
      void this.invokeCommand('rfile_sync', { action: 'resume' }).catch(() => null);
    }
  }
}
