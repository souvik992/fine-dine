// Payment machines: the pure rules (tested), used by the server code. Amounts are integer paise.
import type { Connection, PaidBy, Provider, TerminalResult } from './types.js';

export const PROVIDER_NAME: Record<Provider, string> = { paytm: 'Paytm', pinelabs: 'Pine Labs' };

/** What each kind of machine needs. "secret" is the merchant key (Paytm) or security token (Pine Labs). */
export const FIELDS: Record<string, { required: string[]; optional: string[]; secret: boolean }> = {
  'paytm/cloud': { required: ['mid', 'tid', 'channelId', 'env'], optional: ['liveUrl'], secret: true },
  'paytm/wired': { required: ['mid', 'comPort', 'libFolder'], optional: ['baud'], secret: false },
  'pinelabs/cloud': { required: ['merchantId', 'storeId', 'env'], optional: ['clientId'], secret: true },
  'pinelabs/wired': { required: ['host'], optional: ['port'], secret: false },
};

export interface MachineInput {
  name: string;
  provider: Provider;
  connection: Connection;
  modes: Array<'CARD' | 'UPI'>;
  config: Record<string, string | number>;
}

/** A shop-friendly refusal: `field` names the box to fix. */
export class InputProblem extends Error {
  field: string | undefined;
  constructor(message: string, field?: string) {
    super(message);
    this.field = field;
  }
}

/** Checks a machine's details; returns the cleaned name, modes and settings (only the fields its kind uses). */
export function cleanMachine(input: MachineInput): { name: string; modes: Array<'CARD' | 'UPI'>; config: Record<string, string | number> } {
  const name = (input.name ?? '').trim();
  if (!name || name.length > 40) throw new InputProblem('Name the machine (for example "Counter Paytm").', 'name');
  const modes = [...new Set(input.modes)].filter((m): m is 'CARD' | 'UPI' => m === 'CARD' || m === 'UPI');
  if (!modes.length) throw new InputProblem('Choose Card, UPI or both.', 'modes');
  if (input.provider === 'pinelabs' && input.connection === 'wired' && modes.includes('UPI')) throw new InputProblem('Pine Labs over a cable takes cards only here. Untick UPI, or use the internet connection.', 'modes');
  const spec = FIELDS[`${input.provider}/${input.connection}`];
  if (!spec) throw new InputProblem('Choose Paytm or Pine Labs, and a wireless or wired connection.');
  const out: Record<string, string | number> = {};
  for (const k of [...spec.required, ...spec.optional]) {
    const v = input.config?.[k];
    if (v === undefined || v === null || String(v).trim() === '') {
      if (spec.required.includes(k)) throw new InputProblem(`Fill in "${k}".`, k);
      continue;
    }
    out[k] = typeof v === 'number' ? v : String(v).trim().slice(0, 300);
  }
  if ('env' in out && out.env !== 'test' && out.env !== 'live') throw new InputProblem('Choose Test or Live.', 'env');
  if (out.env === 'live' && input.provider === 'paytm' && !/^https:\/\//.test(String(out.liveUrl ?? ''))) throw new InputProblem('For Live, enter the https server address Paytm gave you.', 'liveUrl');
  if ('port' in out && !(Number(out.port) >= 1 && Number(out.port) <= 65535)) throw new InputProblem('The port must be a number from 1 to 65535.', 'port');
  if ('port' in out) out.port = Number(out.port);
  if ('baud' in out && ![9600, 19200, 38400, 57600, 115200].includes(Number(out.baud))) throw new InputProblem('Choose a speed (baud) of 9600 to 115200.', 'baud');
  if ('baud' in out) out.baud = Number(out.baud);
  if ('comPort' in out && !/^COM\d{1,3}$/i.test(String(out.comPort))) throw new InputProblem('The COM port looks like COM3.', 'comPort');
  for (const k of ['merchantId', 'storeId', 'clientId']) if (k in out && !/^\d{1,12}$/.test(String(out[k]))) throw new InputProblem(`"${k}" is a number from Pine Labs.`, k);
  return { name, modes, config: out };
}

/** What the machine said a payment was, as DinePOS records it (Settle's tender modes). */
export function tenderModeOf(paidBy: PaidBy | undefined, asked: 'CARD' | 'UPI' | 'ANY'): 'card' | 'upi' | 'other' {
  const p = paidBy && paidBy !== 'OTHER' ? paidBy : asked === 'UPI' ? 'UPI' : 'CARD';
  return p === 'UPI' ? 'upi' : p === 'CARD' ? 'card' : 'other'; // a wallet: other
}

/** The payment reference kept on the bill (60 characters at most): company, approval code, RRN, card's last 4. */
export function referenceOf(provider: Provider, r: Partial<TerminalResult> | null): string {
  const parts = [PROVIDER_NAME[provider], r?.approvalCode ? `Auth ${r.approvalCode}` : null, r?.rrn ? `RRN ${r.rrn}` : null, r?.cardLast4 ? `*${r.cardLast4}` : null].filter(Boolean);
  return parts.join(' ').slice(0, 60);
}

/** Our id for an attempt, sent to the company (8-25 letters and digits). */
export function merchantTxnId(prefix: 'TP' | 'TV', nowMs: number, id: string): string {
  return `${prefix}${nowMs.toString(36).toUpperCase()}${id.replace(/[^A-Za-z0-9]/g, '').slice(-10).toUpperCase()}`.slice(0, 25);
}

/** The day in India (YYYY-MM-DD). */
export const istDay = (ms: number): string => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** A ULID-shaped id that is always the same for the same seed (a SHA-256 hex digest): a retry never settles twice. */
export function stableId(hexDigest: string): string {
  let out = CROCKFORD[parseInt(hexDigest.slice(0, 2), 16) % 8]!;
  for (let i = 1; i < 26; i++) out += CROCKFORD[parseInt(hexDigest.slice(i * 2, i * 2 + 2), 16) % 32]!;
  return out;
}

export const STATUS_TEXT: Record<string, string> = { APPROVED: 'Approved', FAILED: 'Not approved', CANCELLED: 'Cancelled', PENDING: 'Waiting', UNKNOWN: 'Unclear: check the machine' };
