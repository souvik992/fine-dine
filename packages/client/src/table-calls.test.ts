import { describe, expect, it } from 'vitest';
import { tableCalls } from './table-calls.js';

describe('guest calls on a table tile', () => {
  it('waiter and water from an add-on, then the bill; each says how it is marked served', () => {
    const calls = tableCalls({
      id: 'T1',
      orderId: 'O1',
      billRequest: { at: '2026-12-02T10:00:00Z' },
      badges: [
        { addonId: 'tableqr', key: 'order', label: 'QR order', tone: 'alert' },
        { addonId: 'tableqr', key: 'waiter', label: 'Waiter called', tone: 'alert', icon: 'waiter' },
        { addonId: 'tableqr', key: 'water', label: 'Water asked', tone: 'alert', icon: 'water' },
      ],
    });
    expect(calls.map((c) => [c.id, c.icon, c.alert])).toEqual([
      ['tableqr:waiter', 'waiter', true],
      ['tableqr:water', 'water', true],
      ['bill', 'bill', false],
    ]);
    expect(calls[1]!.clear).toEqual({ kind: 'addon', path: '/v1/addons/tableqr/badges/water/clear', body: { tableId: 'T1' } });
    expect(calls[2]!.clear).toEqual({ kind: 'command', type: 'ClearBillRequest', payload: { orderId: 'O1' } });
  });

  it('nothing to show without calls', () => {
    expect(tableCalls({ id: 'T1', badges: [{ addonId: 'x', key: 'k', label: 'Note', tone: 'info' }] })).toEqual([]);
  });
});
