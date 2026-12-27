export interface TrashEntry {
  id: string;
  path: string;
  time: number;
}
export type TrashBridge = (
  action: 'list' | 'put' | 'restore' | 'clean',
  values?: string[]
) => Promise<boolean | TrashEntry[]>;
export const desktopTrash = (
  globalThis as typeof globalThis & { treeFiles?: { trash?: TrashBridge } }
).treeFiles?.trash;
