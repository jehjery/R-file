import { signal } from '@angular/core';
import { describe, it, expect, vi } from 'vitest';
import { NautilusComponent } from './nautilus.component';
describe('Search results', () => {
  const row = {
    name: 'ảnh #1.txt',
    folder: 'Drive:/a',
    dir: false,
    path: 'a',
    root: { label: 'Drive', name: 'Drive', isLocal: false, type: 'drive' },
  };
  function setup(): NautilusComponent {
    const ctx = Object.assign(Object.create(NautilusComponent.prototype) as NautilusComponent, {
      matches: signal([row]),
      selectedMatch: signal(null),
      runningAction: signal(false),
      browsingMatch: signal(false),
      activeResults: () => true,
      isPickerMode: () => false,
      navigate: vi.fn(),
      actions: { openFile: vi.fn() },
      fileOps: { copyItems: vi.fn() },
      searchOps: { getStat: vi.fn().mockResolvedValue({ item: { IsDir: false } }) },
      pathService: {
        getParentPath: () => 'a',
        pathStyleForRemote: () => 'posix',
        normalizeExplorerRoot: () => 'Drive:',
        normalizeRemoteName: () => 'Drive',
      },
    });
    return ctx;
  }
  it('selects without opening and preserves results after visiting the parent', async () => {
    const c = setup();
    c['selectMatch'](row);
    expect(c['navigate']).not.toHaveBeenCalled();
    await c['useMatch'](row, 'location');
    expect(c['navigate']).toHaveBeenCalledWith(row.root, 'a', true);
    c.handleGoBack();
    expect(c['browsingMatch']()).toBe(false);
    expect(c['selectedMatch']()).toBe(row);
    expect(c['matches']()).toEqual([row]);
  });
  it('copies the exact remote path and ignores stale rows', async () => {
    const c = setup();
    await c['useMatch']({ ...row }, 'copy');
    expect(c['fileOps'].copyItems).not.toHaveBeenCalled();
    await c['useMatch'](row, 'copy');
    expect(c['fileOps'].copyItems).toHaveBeenCalledWith([
      expect.objectContaining({ entry: expect.objectContaining({ Path: 'a/ảnh #1.txt' }) }),
    ]);
  });
  it('uses the same default open action for a selected search result', async () => {
    const c = setup();
    await c['useMatch'](row, 'open');
    expect(c['actions'].openFile).toHaveBeenCalledWith(
      expect.objectContaining({ entry: expect.objectContaining({ Path: 'a/ảnh #1.txt' }) }),
      [expect.objectContaining({ entry: expect.objectContaining({ Name: 'ảnh #1.txt' }) })]
    );
    expect(c['matches']()).toEqual([row]);
  });
  it('moves the search selection and focus without opening the result', () => {
    const ctx = setup();
    const next = { ...row, name: 'next.txt' };
    ctx['matches'].set([row, next]);
    const group = document.createElement('div');
    const first = document.createElement('button');
    const second = document.createElement('button');
    group.append(first, second);
    document.body.append(group);
    try {
      first.addEventListener('keydown', event => ctx['moveMatchSelection'](event, row, 1));
      first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
      expect(ctx['selectedMatch']()).toBe(next);
      expect(document.activeElement).toBe(second);
      expect(ctx['actions'].openFile).not.toHaveBeenCalled();
    } finally {
      group.remove();
    }
  });
  it('ignores a late stat after selection changes', async () => {
    const c = setup();
    const work = c['useMatch'](row, 'copy');
    c['selectedMatch'].set(null);
    await work;
    expect(c['fileOps'].copyItems).not.toHaveBeenCalled();
    expect(c['runningAction']()).toBe(false);
  });
});

it.each([
  ['C:\\Users\\Test\\R-File Sync\\rfile-1234', 'C:\\Users\\Test'],
  ['/home/test/R-File Sync/rfile-1234', '/home/test'],
])('opens a known sync directory directly on %s', (path, home) => {
  const remote = { name: home, type: 'home', label: 'Home', isLocal: true };
  const executeNavigate = vi.fn();
  const ctx = Object.assign(Object.create(NautilusComponent.prototype) as object, {
    allRemotesLookup: (): (typeof remote)[] => [remote],
    isEditingPath: signal(true),
    scanning: (): boolean => false,
    tabSvc: { executeNavigate },
  }) as unknown as NautilusComponent;
  ctx['navigateToSyncFolder'](path);
  expect(executeNavigate).toHaveBeenCalledWith(remote, 'R-File Sync/rfile-1234', true);
  ctx['navigateToSyncFolder']('drive:unrelated');
  expect(executeNavigate).toHaveBeenCalledOnce();
});
