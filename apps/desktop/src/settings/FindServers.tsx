import type { FoundServer } from '@dinepos/shared';
import { Monitor, Radar } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { desktopBridge } from '../desktop-bridge.js';

/**
 * P2-17 "Find the main PC": asks the shop network which PCs run a DinePOS server (the same probe DinePOS Kitchen uses)
 * and lists them, so nobody types an IP address. Only in the DinePOS app (a browser cannot send the probe).
 */
export function FindServers({ onPick, current, auto = false, compact = false }: { onPick: (url: string) => void; current?: string; auto?: boolean; compact?: boolean }) {
  const bridge = desktopBridge();
  const [state, setState] = useState<{ kind: 'idle' | 'searching' } | { kind: 'done'; found: FoundServer[] } | { kind: 'error' }>({ kind: 'idle' });

  const search = useCallback(async () => {
    if (!bridge) return;
    setState({ kind: 'searching' });
    try {
      setState({ kind: 'done', found: await bridge.findServers() });
    } catch {
      setState({ kind: 'error' });
    }
  }, [bridge]);

  useEffect(() => {
    if (auto) void search();
  }, [auto, search]);

  if (!bridge) return null;
  return (
    <section aria-label="Find the main PC" className={compact ? 'text-left' : 'rounded-xl border border-border bg-card p-5'}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">Find the main PC</h3>
          {compact ? null : <p className="text-xs text-muted-foreground">Looks on this shop network for the PC that runs DinePOS as the main computer.</p>}
        </div>
        <button type="button" className="btn" onClick={() => void search()} disabled={state.kind === 'searching'}>
          <Radar className="h-4 w-4" /> {state.kind === 'searching' ? 'Searching…' : state.kind === 'done' ? 'Search again' : 'Search the network'}
        </button>
      </div>
      <div aria-live="polite" className="mt-3 space-y-2">
        {state.kind === 'done' && state.found.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No main PC answered. Check that the main PC is switched on with DinePOS running there (its icon by the clock) and that this PC is on the same
            network. You can still type its address.
          </p>
        ) : null}
        {state.kind === 'error' ? <p className="text-sm font-semibold text-danger">The search could not run on this PC. Type the main PC&apos;s address instead.</p> : null}
        {state.kind === 'done'
          ? state.found.map((f) => {
              const here = f.url === current;
              return (
                <div key={f.url} className="flex items-center gap-3 rounded-lg border border-border px-3 py-2" data-testid="found-server">
                  <Monitor className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">
                      {f.name || 'DinePOS'}
                      {f.host ? <span className="font-normal text-muted-foreground"> · {f.host.toUpperCase()}</span> : null}
                    </p>
                    <p className="font-mono text-xs text-muted-foreground">{f.url}</p>
                  </div>
                  {here ? (
                    <span className="text-xs font-semibold text-ok">Connected</span>
                  ) : (
                    <button type="button" className="btn btn-primary h-9" onClick={() => onPick(f.url)}>
                      Connect
                    </button>
                  )}
                </div>
              );
            })
          : null}
      </div>
    </section>
  );
}
