import { editablePhoneFile } from './phone-workspace.component';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi } from 'vitest';
import { NautilusSettingsService } from 'src/app/services/ui/nautilus-settings.service';
import { sameCable, screenPoint, PhoneWorkspaceComponent } from './phone-workspace.component';

describe('phone controls', () => {
  it('sends only one swipe for a wheel burst and cancels queued touches when hidden', () => {
    vi.useFakeTimers();
    const wire = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('treeFiles', { wire });
    try {
      TestBed.configureTestingModule({
        providers: [{ provide: NautilusSettingsService, useValue: {} }],
      });
      TestBed.overrideComponent(PhoneWorkspaceComponent, { set: { template: '', imports: [] } });
      const fixture = TestBed.createComponent(PhoneWorkspaceComponent);
      fixture.componentRef.setInput('session', 'wheel');
      const component = fixture.componentInstance;
      component.active.set(true);
      const wheel = new WheelEvent('wheel', { deltaY: 80 });
      component.wheel(wheel);
      vi.advanceTimersByTime(100);
      expect(wire).not.toHaveBeenCalled();
      component.offer.set({ name: 'Redmi', manual: true, control: true, folder: '/' });
      component.wheel(wheel);
      component.wheel(wheel);
      vi.advanceTimersByTime(100);
      expect(wire).toHaveBeenCalledExactlyOnceWith('gesture', [0.5, 0.72, 0.5, 0.29, 270], 'wheel');
      component.wheel(wheel);
      component.stopScreen(false);
      vi.advanceTimersByTime(100);
      expect(wire).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
describe('R-file Wireless touch mapping', () => {
  const video = {
    width: 480,
    height: 960,
    getBoundingClientRect: () => ({ left: 20, top: 60, width: 600, height: 800 }),
  } as HTMLCanvasElement;
  const point = (clientX: number, clientY: number): PointerEvent =>
    ({ clientX, clientY }) as PointerEvent;
  it('clips side margins and maps the visible screen', () => {
    expect(screenPoint(video, point(320, 460))).toEqual([0.5, 0.5]);
    expect(screenPoint(video, point(120, 60))).toEqual([0, 0]);
    expect(screenPoint(video, point(100, 60))).toBeNull();
  });
  it('ignores a missing frame, rotated letterboxing and invalid positions', () => {
    expect(screenPoint({ ...video, width: 0 } as HTMLCanvasElement, point(400, 200))).toBeNull();
    expect(screenPoint({ ...video, width: 1920 } as HTMLCanvasElement, point(200, 61))).toBeNull();
    expect(screenPoint(video, point(NaN, 0))).toBeNull();
  });
});

describe('matching a phone to its USB volume', () => {
  const volume = {
    id: 'id',
    name: 'Redmi',
    serial: 'ABC123',
    volume: 'storage',
    total: 0,
    free: null,
  };
  it('matches the Windows USB parent ID regardless of case or renamed model', () => {
    expect(sameCable(volume, { serial: 'abc123', name: 'Phone' })).toBe(true);
  });
  it('does not guess from duplicate names or missing serial numbers', () => {
    expect(sameCable(volume, { serial: 'abc122', name: 'Redmi' })).toBe(false);
    expect(sameCable({ ...volume, serial: null }, { serial: '', name: 'Redmi' })).toBe(false);
  });
});

it('limits phone editing to documents', () => {
  expect(editablePhoneFile('Tân.XLSX')).toBe(true);
  for (const name of ['', 'file.txt.exe', '../a.txt', 'a:foo.txt'])
    expect(editablePhoneFile(name)).toBe(false);
});
