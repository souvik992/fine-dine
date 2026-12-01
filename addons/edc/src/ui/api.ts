// What the payment machine screens get from DinePOS (window.__DINEPOS__ add-on host) and send to this add-on's
// server code (/v1/addons/edc).

export type Provider = 'paytm' | 'pinelabs';
export type Connection = 'cloud' | 'wired';
export type TxnStatus = 'PENDING' | 'APPROVED' | 'FAILED' | 'CANCELLED' | 'UNKNOWN';

export interface Host {
  api: {
    get<T>(path: string): Promise<T>;
    post<T>(path: string, body?: unknown): Promise<T>;
    command<R = unknown>(type: string, payload: unknown): Promise<{ result: R }>;
  };
  can(right: string, withPin?: boolean): boolean;
  back: () => void;
}

export interface Machine {
  id: string;
  name: string;
  provider: Provider;
  providerName: string;
  connection: Connection;
  modes: Array<'CARD' | 'UPI'>;
  config: Record<string, string | number>;
  hasSecret: boolean;
  needsSecret: boolean;
  isDefault: boolean;
  active: boolean;
}

export interface Txn {
  id: string;
  kind: 'SALE' | 'VOID';
  machineId: string;
  machineName: string;
  provider: Provider;
  connection: Connection;
  billId: string;
  orderId: string;
  billNo: string | null;
  mode: 'CARD' | 'UPI' | 'ANY';
  amountPaise: number;
  status: TxnStatus;
  message: string | null;
  result: { approvalCode?: string | null; rrn?: string | null; cardLast4?: string | null; cardType?: string | null; paidBy?: string } | null;
  settled: boolean;
  canCancel: boolean;
  createdAt: string;
}

export interface MatchRow {
  id: string;
  at: number;
  machine: string;
  kind: 'SALE' | 'VOID';
  what: string;
  status: string;
  amountPaise: number;
  billNo: string;
  message: string;
  approval: string;
  match: string;
  canReverse: boolean;
}

export const message = (e: unknown): string => (e instanceof Error ? e.message : 'Could not reach the outlet server.');

/** "₹1,240.50" from paise, without floating point. */
export function rupees(paise: number): string {
  const neg = paise < 0;
  const p = Math.abs(paise);
  const r = Math.floor(p / 100);
  const f = p % 100;
  return `${neg ? '−' : ''}₹${r.toLocaleString('en-IN')}${f ? `.${String(f).padStart(2, '0')}` : ''}`;
}

/** The machines, kept here so the Settle box lists them at once (refreshed by the overlay every minute). */
let machines: Machine[] = [];
export function setMachines(list: Machine[]): void {
  machines = list.filter((m) => m.active);
}
export const activeMachines = (): Machine[] => machines;
export function loadMachines(host: Host): Promise<void> {
  return host.api.get<Machine[]>('/machines').then(setMachines, () => undefined);
}
