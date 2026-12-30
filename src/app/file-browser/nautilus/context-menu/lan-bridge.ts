export interface Peer {
  id: string;
  alias: string;
  address: string;
  mobile: boolean;
  recent: boolean;
}
export interface Progress {
  bytes: number;
  total: number;
  name: string;
  index: number;
  count: number;
}
export interface Sender {
  localSend: (
    id?: string,
    paths?: string[],
    pin?: string,
    progress?: (value: Progress) => void,
    address?: string
  ) => Promise<Peer[] | boolean>;
  inboxFiles?: () => Promise<{ destination: string; names: string[] }[]>;
  nearbyDevices?: () => Promise<Peer[]>;
  receive?: (action: Action, alias?: string, pin?: string) => Promise<LanState>;
  closeScan?: () => void;
  cancelLocalSend: () => void;
}
export type Action = 'rename' | 'receive' | 'accept' | 'reject' | 'stop' | 'status';
export interface LanState {
  phase: string;
  pinRequired?: boolean;
  alias?: string;
  addresses?: string[];
  sender?: string;
  destination?: string;
  names?: string[];
  count?: number;
  peers?: Peer[];
  bytes?: number;
  total?: number;
  index?: number;
  name?: string;
}
interface Port {
  onmessage: ((event: { data: string }) => void) | null;
  postMessage: (raw: string) => void;
}
export class AndroidLan implements Sender {
  private generation = 0;
  private senderInUse = false;
  private queue = Promise.resolve();
  constructor(
    private readonly port: Port,
    private readonly inbox: Port = port
  ) {}
  private command(action: string, details: object = {}, port = this.port): Promise<LanState> {
    const result = this.queue.then(
      () =>
        new Promise<LanState>((resolve, reject) => {
          const timeout = setTimeout(() => reject(Error()), 8000);
          port.onmessage = ({ data }): void => {
            clearTimeout(timeout);
            port.onmessage = null;
            try {
              resolve(JSON.parse(data));
            } catch {
              reject(Error());
            }
          };
          port.postMessage(JSON.stringify({ action, ...details }));
        })
    );
    this.queue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
  private alias?: string;
  async receive(action: Action, alias?: string, pin?: string): Promise<LanState> {
    const state = await this.command(action, { alias, pin }, this.inbox);
    if (state.alias) this.alias = state.alias;
    return state;
  }
  closeScan(): void {
    this.cancelLocalSend();
  }
  async nearbyDevices(): Promise<Peer[]> {
    // The send dialog needs its worker to keep the peer IDs until the user chooses one.
    if (this.senderInUse || this.port === this.inbox) return [];
    const scan = this.localSend();
    const owner = this.generation;
    try {
      const peers = await scan;
      return Array.isArray(peers) ? peers : [];
    } finally {
      if (owner === this.generation) this.cancelLocalSend();
    }
  }
  cancelLocalSend(): void {
    this.generation++;
    this.senderInUse = false;
    void this.command('stop').catch(() => undefined);
  }
  async localSend(
    id?: string,
    paths?: string[],
    pin?: string,
    progress?: (value: Progress) => void,
    address?: string
  ): Promise<boolean | Peer[]> {
    this.senderInUse = true;
    const current = ++this.generation;
    let state = await this.command(id ? 'send' : 'scan', {
      address,
      alias: this.alias,
      id,
      paths: paths?.map(path => path.replace(/\/+$/, '')),
      pin,
    });
    while (current === this.generation) {
      if (!id && state.phase === 'ready') return state.peers ?? [];
      if (id && (state.phase === 'sending' || state.phase === 'done')) {
        progress?.({
          name: state.name ?? '',
          bytes: state.bytes ?? 0,
          total: state.total ?? 0,
          index: state.index ?? 0,
          count: state.count ?? state.names?.length ?? 0,
        });
        if (state.phase === 'done') return true;
      } else if (!['scanning', 'waiting'].includes(state.phase)) break;
      await new Promise(resolve => setTimeout(resolve, 250));
      if (current !== this.generation) break;
      state = await this.command('status');
    }
    throw Error();
  }
}
const host = globalThis as unknown as { treeFiles?: Sender; rfileLan?: Port; rfileInbox?: Port };
export const localSender: Sender | undefined =
  host.treeFiles ?? (host.rfileLan ? new AndroidLan(host.rfileLan, host.rfileInbox) : undefined);
