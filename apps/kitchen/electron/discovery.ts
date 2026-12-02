// P2-15: asks the shop network "where is the DinePOS server?" (format and pure helpers: packages/shared/src/discovery.ts).
// One probe to every local network's broadcast address (and this PC itself); each server answers this socket alone,
// which the Windows firewall lets in as the reply to our own question. The address is where the answer came from.
// The DinePOS terminal has the same socket code (apps/desktop/electron/discovery.ts).
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { broadcastOf, DISCOVERY_PORT, DISCOVERY_PROBE, parseDiscoveryReply, pickServer, probeTargets as targetsOf, type FoundServer } from '@dinepos/shared';

export { broadcastOf, pickServer, type FoundServer };

/** Where to send the probe (this PC's networks by default). */
export function probeTargets(ifaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): string[] {
  return targetsOf(ifaces);
}

/** Every DinePOS server that answered within `timeoutMs` (one entry per address). */
export async function discoverServers(opts: { timeoutMs?: number; targets?: string[]; port?: number } = {}): Promise<FoundServer[]> {
  const { timeoutMs = 1500, targets = probeTargets(), port = DISCOVERY_PORT } = opts;
  const socket = createSocket('udp4');
  const found = new Map<string, FoundServer>();
  socket.on('message', (msg, rinfo) => {
    const r = parseDiscoveryReply(msg.toString('utf8'));
    if (!r) return;
    const url = `http://${rinfo.address}:${r.port}`;
    found.set(url, { url, serverId: r.serverId, name: r.name, host: r.host });
  });
  socket.on('error', () => undefined); // a network that refuses broadcast: whatever did answer is kept
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject);
      socket.bind(0, () => {
        socket.off('error', reject);
        resolve();
      });
    });
    socket.setBroadcast(true);
    for (const t of targets) socket.send(DISCOVERY_PROBE, port, t, () => undefined);
    await new Promise((r) => setTimeout(r, timeoutMs));
  } catch {
    // no network at all
  } finally {
    try {
      socket.close();
    } catch {
      // already closed
    }
  }
  return [...found.values()];
}
