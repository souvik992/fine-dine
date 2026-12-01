// Tests only: bundled in place of ../connectors.ts (backend.test.ts), so a test chooses the machine each payment talks
// to (a real connector pointed at a stand-in server, or a stub) and short waits.
import type { Connection, Connector, Provider } from '../types.js';

export interface MachineRow {
  id: string;
  provider: Provider;
  connection: Connection;
  config_json: string;
}

type Factory = (m: MachineRow, secret: string) => Connector;

export function connectorFor(m: MachineRow, secret: string): Connector {
  const f = (globalThis as { __edcTestConnector?: Factory }).__edcTestConnector;
  if (!f) throw new Error('No test machine set (globalThis.__edcTestConnector).');
  return f(m, secret);
}

export const TIMING = { pollMs: 10, waitMs: 1500 };
