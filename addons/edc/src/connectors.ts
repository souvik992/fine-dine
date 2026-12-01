// Which code talks to a machine. Its own module so the tests can put stand-in machines here (they bundle the add-on
// with this file swapped for src/testing/connectors.ts); nothing else changes between a test and the shop.
import { PaytmCloud, PaytmWired, type PaytmCloudConfig, type PaytmWiredConfig } from './paytm.js';
import { PineCloud, PineWired, type PineCloudConfig, type PineWiredConfig } from './pinelabs.js';
import { runPowerShell } from './powershell.js';
import type { Connection, Connector, Provider } from './types.js';

export interface MachineRow {
  id: string;
  provider: Provider;
  connection: Connection;
  config_json: string;
}

export function connectorFor(m: MachineRow, secret: string): Connector {
  const c = JSON.parse(m.config_json) as Record<string, unknown>;
  if (m.provider === 'paytm' && m.connection === 'cloud') return new PaytmCloud(c as unknown as PaytmCloudConfig, secret);
  if (m.provider === 'paytm') return new PaytmWired(c as unknown as PaytmWiredConfig, runPowerShell);
  if (m.connection === 'cloud') return new PineCloud(c as unknown as PineCloudConfig, secret);
  return new PineWired(c as unknown as PineWiredConfig);
}

/** Ask an internet machine every 3 s; give up after 6 min (Pine Labs cancels unanswered requests after 5). */
export const TIMING = { pollMs: 3000, waitMs: 6 * 60_000 };
