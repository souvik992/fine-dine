// Guest calls on a table (waiter, water, bill): the small icons in a tile's top-right corner on the POS and the
// captain app. Tapping one means "served": it goes from every screen. Pure, so both apps show the same thing.
import type { FloorTable, TableBadgeIcon } from '@dinepos/shared';
import type { ApiClient } from './client.js';

export interface TableCall {
  /** Stable key: `<addon>:<key>` for an add-on's call, `bill` for the bill asked. */
  id: string;
  icon: TableBadgeIcon;
  /** What it is, for the tooltip and screen readers. */
  title: string;
  /** Flashes until served. */
  alert: boolean;
  /** How "served" is recorded. */
  clear: { kind: 'command'; type: 'ClearBillRequest'; payload: { orderId: string } } | { kind: 'addon'; path: string; body: { tableId: string } } | null;
}

/** The table's calls, waiter and water first, then the bill (from a captain, or the guest's own "Ask for bill"). */
export function tableCalls(t: Pick<FloorTable, 'id' | 'orderId' | 'badges' | 'billRequest'>): TableCall[] {
  const out: TableCall[] = (t.badges ?? [])
    .filter((b) => b.icon && !(b.icon === 'bill' && t.billRequest))
    .map((b) => ({
      id: `${b.addonId}:${b.key}`,
      icon: b.icon!,
      title: b.label,
      alert: b.tone === 'alert',
      // an add-on clears its own call: POST /v1/addons/<id>/badges/<key>/clear {tableId}
      clear: { kind: 'addon', path: `/v1/addons/${encodeURIComponent(b.addonId)}/badges/${encodeURIComponent(b.key)}/clear`, body: { tableId: t.id } },
    }));
  if (t.billRequest) {
    out.push({ id: 'bill', icon: 'bill', title: 'Bill asked', alert: false, clear: t.orderId ? { kind: 'command', type: 'ClearBillRequest', payload: { orderId: t.orderId } } : null });
  }
  return out;
}

/** Records a call as served (the floor refreshes from the event it sends). */
export async function clearTableCall(api: ApiClient, call: TableCall): Promise<void> {
  if (!call.clear) return;
  if (call.clear.kind === 'command') await api.command(call.clear.type, call.clear.payload);
  else await api.send('POST', call.clear.path, call.clear.body);
}
