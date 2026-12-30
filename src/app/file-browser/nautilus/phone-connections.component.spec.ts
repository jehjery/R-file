import { TestBed } from '@angular/core/testing';
import { PhoneConnectionsComponent, samePhone } from './phone-connections.component';
import { PortableVolume } from './sidebar/portable.component';

describe('phone connections', () => {
  const phone: PortableVolume = {
    id: 'a',
    serial: '123',
    volume: 'Internal',
    name: 'Redmi',
    total: 0,
    free: null,
  };
  const other: PortableVolume = { ...phone, id: 'b', serial: '456' };

  it('matches USB volumes by identity rather than model name', () => {
    expect(samePhone(phone, { ...phone, name: 'Renamed' })).toBe(true);
    expect(samePhone(phone, other)).toBe(false);
    expect(samePhone(phone, { ...phone, volume: 'SD' })).toBe(false);
  });

  it('keeps separate connections and removes only the selected session', () => {
    TestBed.configureTestingModule({ imports: [PhoneConnectionsComponent] });
    TestBed.overrideComponent(PhoneConnectionsComponent, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(PhoneConnectionsComponent);
    fixture.componentRef.setInput('volumes', [phone, other]);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    component.openVolume(phone);
    component.openVolume(other);
    component.openVolume(phone);
    expect(component.connections().length).toBe(2);
    const first = component.selected();
    if (!first) throw Error('No selected phone');
    component.update(first, { name: 'Redmi', connected: true, transport: 'usb' });
    fixture.componentRef.setInput('volumes', [other]);
    fixture.detectChanges();
    expect(component.linked().length).toBe(2);
    component.remove(first);
    expect(component.connections().length).toBe(1);
    expect(component.selected()).toBeNull();
    expect(component.connected(component.connections()[0])).toBe(true);
    fixture.componentRef.setInput('volumes', []);
    fixture.detectChanges();
    expect(component.connections().length).toBe(0);
  });

  it('reuses a pending pairing and keeps a completed Wi-Fi session when adding another', () => {
    TestBed.configureTestingModule({ imports: [PhoneConnectionsComponent] });
    TestBed.overrideComponent(PhoneConnectionsComponent, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(PhoneConnectionsComponent);
    const component = fixture.componentInstance;
    component.add();
    component.add();
    expect(component.connections().length).toBe(1);
    const id = component.selected();
    if (!id) throw Error('No selected phone');
    component.update(id, { name: 'Phone A', connected: true, transport: 'qr' });
    expect(component.selected()).toBeNull();
    expect(component.linked()[0].name).toBe('Phone A');
    fixture.componentRef.setInput('request', { session: id });
    fixture.detectChanges();
    expect(component.selected()).toBe(id);
    fixture.componentRef.setInput('request', 'wireless');
    fixture.detectChanges();
    expect(component.selected()).toBeNull();
    component.add();
    expect(component.connections().length).toBe(2);
    expect(component.connections()[0].linked).toBe(true);
  });

  it('starts one background USB session per cable and honors manual disconnect until unplug', () => {
    TestBed.configureTestingModule({ imports: [PhoneConnectionsComponent] });
    TestBed.overrideComponent(PhoneConnectionsComponent, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(PhoneConnectionsComponent);
    const component = fixture.componentInstance;
    const cables = [{ name: 'Redmi', serial: 'ABC123' }];
    const update = (rows: typeof cables): void => {
      fixture.componentRef.setInput('cables', [...rows]);
      fixture.detectChanges();
    };
    update(cables);
    const [session] = component.connections();
    expect(session.cable).toEqual(cables[0]);
    expect(component.selected()).toBeNull();
    update(cables);
    expect(component.connections().map(c => c.id)).toEqual([session.id]);
    component.remove(session.id);
    update(cables);
    expect(component.connections().length).toBe(0);
    update([]);
    update(cables);
    expect(component.connections().length).toBe(1);
    expect(component.connections()[0].id).not.toBe(session.id);
    update([]);
    expect(component.connections().length).toBe(0);
  });
});
