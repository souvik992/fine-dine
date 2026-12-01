import { formatINR, type FloorSnapshot, type FloorTable, type OutletConfig } from '@dinepos/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { clearTableCall, tableCalls, type TableCall } from '@dinepos/client';
import { BellRing, ChefHat, Clock, ConciergeBell, GlassWater, Lock, LogOut, Minus, Plus, ReceiptText, TriangleAlert, Users, WifiOff } from 'lucide-react';
import { BrandMark } from '@dinepos/web-shell';
import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../app-context.js';
import { Sheet } from '../components/Sheet.js';
import { floorWithPending, waitingByTable } from '../offline/pending-model.js';
import { useSync } from '../offline/sync-context.js';
import { elapsedText, initials, isMine, MINE, STATE_CLASS, stateCounts, stateLabel, tablesFor } from '../tables-model.js';
import { AttentionSheet } from './AttentionSheet.js';
import { OrderScreen } from './OrderScreen.js';

/**
 * My tables (docs/09 Captain): area tabs, live table states; a free table is seated, an occupied one opens its order.
 * Offline (P3-03): the last floor stays on screen, tables seated on this phone show as seated, and the header counts
 * what is waiting to be sent and what needs attention. P3-04: "My tables" (my section and the orders I look after)
 * comes first and opens by default when there are any; tiles show the order's captain and "Bill asked".
 */
export function TablesScreen() {
  const { session, signOut, lock, stream, can, api } = useApp();
  const qc = useQueryClient();
  const [callError, setCallError] = useState<string | null>(null);
  // a waiter / water / bill icon tapped: served, gone from every screen (needs the connection)
  const serve = (c: TableCall) => {
    setCallError(null);
    void clearTableCall(api, c).then(
      () => qc.invalidateQueries({ queryKey: ['floor'] }),
      () => setCallError(stream === 'live' ? 'Could not mark it served. Try again.' : 'Offline: mark it served when the connection is back.'),
    );
  };
  const sync = useSync();
  const floor = useQuery({ queryKey: ['floor'], queryFn: () => sync.cachedGet<FloorSnapshot>('/v1/floor'), refetchInterval: 60_000 });
  // kitchen screens (KDS) off: a sent order reads "Order placed" (nobody reports cooking)
  const config = useQuery({ queryKey: ['config'], queryFn: () => sync.cachedGet<OutletConfig>('/v1/config'), refetchInterval: 60_000 });
  const kitchenScreens = config.data?.['kds.enabled'] === true;
  const [areaId, setAreaId] = useState<string | null>(null);
  const [picked, setPicked] = useState<FloorTable | null>(null);
  const [open, setOpen] = useState<{ orderId: string; areaId: string | null } | null>(null);
  const [attentionOpen, setAttentionOpen] = useState(false);
  const data = useMemo(() => (floor.data ? floorWithPending(floor.data, sync.entries) : undefined), [floor.data, sync.entries]);
  const waiting = useMemo(() => waitingByTable(sync.entries), [sync.entries]);
  const me = session?.user.id;
  const mineCount = data ? data.tables.filter((t) => isMine(t, me)).length : 0;
  // Chosen once, when the floor first arrives; after that the captain's choice stays.
  useEffect(() => {
    if (areaId === null && data) setAreaId(mineCount ? MINE : (data.areas[0]?.id ?? null));
  }, [areaId, data, mineCount]);
  const area = areaId ?? data?.areas[0]?.id ?? null;
  const tables = data ? tablesFor(data, area, me) : [];
  const queued = sync.entries.filter((e) => e.status === 'queued').length;
  const attention = sync.entries.length - queued;

  const attentionSheet = attentionOpen ? <AttentionSheet floor={data} onClose={() => setAttentionOpen(false)} /> : null;
  if (open)
    return (
      <>
        <OrderScreen orderId={open.orderId} areaId={open.areaId} onBack={() => setOpen(null)} onAttention={() => setAttentionOpen(true)} />
        {attentionSheet}
      </>
    );

  const pick = (t: FloorTable) => (t.orderId ? setOpen({ orderId: t.orderId, areaId: t.areaId }) : setPicked(t));
  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-10 border-b border-border bg-card">
        <div className="appbar">
          <BrandMark size={34} inverse />
          <h1 className="font-display text-xl font-semibold">Tables</h1>
          <span className="ml-auto min-w-0 truncate text-right text-sm font-semibold leading-tight">
            {session?.user.name}
            <span className="block text-xs font-normal opacity-80">{session?.user.roleName}</span>
          </span>
          <button className="btn h-10 w-10 px-0" onClick={() => void lock().catch(() => undefined)} aria-label="Lock">
            <Lock className="h-5 w-5" />
          </button>
          <button className="btn h-10 w-10 px-0" onClick={signOut} aria-label="Sign out">
            <LogOut className="h-5 w-5" />
          </button>
        </div>
        <nav role="tablist" aria-label="Areas" className="no-scrollbar flex gap-1 overflow-x-auto px-3 py-2">
          {mineCount || area === MINE ? (
            <button role="tab" className="tab" aria-selected={area === MINE} onClick={() => setAreaId(MINE)}>
              My tables ({mineCount})
            </button>
          ) : null}
          {data?.areas.map((a) => (
            <button key={a.id} role="tab" className="tab" aria-selected={a.id === area} onClick={() => setAreaId(a.id)}>
              {a.name}
            </button>
          ))}
        </nav>
      </header>
      {stream !== 'live' ? (
        <p role="status" className="flex items-center gap-2 bg-warn/30 px-4 py-2 text-sm font-semibold">
          <WifiOff className="h-4 w-4 shrink-0" /> {stream === 'offline' ? 'Offline: orders are kept on this phone and sent when the connection is back.' : 'Connecting…'}
        </p>
      ) : null}
      {attention ? (
        <button className="flex items-center gap-2 bg-danger px-4 py-2 text-left font-semibold text-white" onClick={() => setAttentionOpen(true)}>
          <TriangleAlert className="h-5 w-5 shrink-0" /> {attention} need{attention === 1 ? 's' : ''} attention
        </button>
      ) : null}
      {queued ? (
        <p role="status" className="flex items-center gap-2 bg-secondary px-4 py-2 text-sm font-semibold" data-testid="waiting-count">
          <Clock className="h-4 w-4 shrink-0" /> {queued} change{queued === 1 ? '' : 's'} waiting to send
        </p>
      ) : null}
      {!sync.durable ? (
        <p role="status" className="bg-warn/30 px-4 py-2 text-sm">This browser does not let the app keep data. Do not close it while changes are waiting.</p>
      ) : null}

      <main className="flex-1 px-3 py-3">
        <div className="mb-3 flex flex-wrap gap-1.5">
          {stateCounts(tables).map(([s, n]) => (
            <span key={s} className="rounded-full border border-border bg-card px-2.5 py-0.5 text-xs font-semibold">
              {stateLabel(s, kitchenScreens)}: {n}
            </span>
          ))}
        </div>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="Tables">
          {tables.map((t) => {
            const w = waiting.get(t.id);
            const calls = tableCalls(t);
            return (
              <li key={t.id} className="relative pt-[22px]" data-table={t.label} data-state={t.state}>
                <button className={`tile w-full ${STATE_CLASS[t.state]} ${calls.length ? 'pt-8' : ''}`} disabled={t.state === 'BLOCKED'} onClick={() => pick(t)}>
                  <span className="flex items-start justify-between">
                    <span className="font-display text-2xl font-bold">{t.label}</span>
                    {t.covers ? (
                      <span className="flex items-center gap-1 text-sm">
                        <Users className="h-4 w-4" /> {t.covers}
                      </span>
                    ) : t.seats ? (
                      <span className="text-xs opacity-70">{t.seats} seats</span>
                    ) : null}
                  </span>
                  <span className="flex items-center justify-between gap-1 text-sm font-semibold">
                    {stateLabel(t.state, kitchenScreens)}
                    {t.captainName && t.captainId !== me ? (
                      <span className="rounded-full bg-black/10 px-1.5 text-xs" title={t.captainName}>
                        {initials(t.captainName)}
                      </span>
                    ) : null}
                  </span>
                  {t.badges?.some((b) => !b.icon) ? (
                    <span className="flex flex-wrap gap-1" data-testid="table-badges">
                      {t.badges.filter((b) => !b.icon).map((b) => (
                        <span key={`${b.addonId}:${b.key}`} className={`rounded px-1.5 text-xs font-bold ${b.tone === 'alert' ? 'animate-pulse bg-danger text-white' : b.tone === 'warn' ? 'bg-warn text-black' : 'bg-black/10'}`} data-badge={`${b.addonId}:${b.key}`}>
                          {b.label}
                        </span>
                      ))}
                    </span>
                  ) : null}
                  {t.kitchen ? (
                    <span className="flex flex-wrap gap-1" data-testid="kitchen-status">
                      {t.kitchen.ready ? (
                        <span className="flex items-center gap-1 rounded bg-ok px-1.5 text-xs font-bold text-white" data-testid="kitchen-ready">
                          <BellRing className="h-3 w-3" /> Ready {t.kitchen.ready}
                        </span>
                      ) : null}
                      {t.kitchen.cooking ? (
                        <span className={`flex items-center gap-1 rounded px-1.5 text-xs font-bold ${t.kitchen.level === 'red' ? 'bg-danger text-white' : t.kitchen.level === 'amber' ? 'bg-warn text-black' : 'bg-black/10'}`}>
                          <ChefHat className="h-3 w-3" /> Cooking {t.kitchen.cooking}
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                  {w ? (
                    <span className={`flex items-center gap-1 text-xs font-bold ${w.attention ? 'text-danger' : ''}`} data-testid="table-waiting">
                      {w.attention ? <TriangleAlert className="h-3 w-3" /> : <Clock className="h-3 w-3" />}
                      {w.attention ? 'needs attention' : `${w.waiting} waiting`}
                    </span>
                  ) : t.orderId ? (
                    <span className="flex justify-between text-xs">
                      <span>{elapsedText(t.elapsedMin)}</span>
                      <span className="tabular-nums">{t.amountPaise ? formatINR(t.amountPaise) : ''}</span>
                    </span>
                  ) : null}
                </button>
                <CallIcons calls={calls} label={t.label} onServe={serve} />
              </li>
            );
          })}
        </ul>
        {data && tables.length === 0 ? <p className="mt-10 text-center text-muted-foreground">{area === MINE ? 'No tables of yours right now.' : 'No tables in this area.'}</p> : null}
        {floor.error && !data ? <p className="mt-10 text-center text-muted-foreground">Cannot reach the outlet server, and no tables are saved on this phone yet.</p> : null}
      </main>

      {picked ? (
        can('order.create') ? (
          <SeatSheet
            table={picked}
            onClose={() => setPicked(null)}
            onSeat={(covers) => {
              const orderId = sync.openTable(picked, covers);
              setPicked(null);
              setOpen({ orderId, areaId: picked.areaId });
            }}
          />
        ) : (
          <Sheet title={`Table ${picked.label}`} onClose={() => setPicked(null)}>
            <p>Your role cannot seat tables.</p>
          </Sheet>
        )
      ) : null}
      {callError ? (
        <p role="alert" className="fixed inset-x-3 bottom-4 z-50 rounded-lg bg-danger px-4 py-3 text-center text-sm font-semibold text-white shadow" onClick={() => setCallError(null)}>
          {callError}
        </p>
      ) : null}
      {attentionSheet}
    </div>
  );
}

const CALL_ICON = { waiter: ConciergeBell, water: GlassWater, bill: ReceiptText } as const;

/** Waiter, water and bill calls on the tile's top-right corner; a tap marks one served. */
function CallIcons({ calls, label, onServe }: { calls: TableCall[]; label: string; onServe: (c: TableCall) => void }) {
  if (!calls.length) return null;
  return (
    <span className="absolute left-1/2 top-0 z-10 flex -translate-x-1/2 gap-4">
      {calls.map((c) => {
        const Icon = CALL_ICON[c.icon];
        return (
          <button
            key={c.id}
            type="button"
            className={`flex h-11 w-11 items-center justify-center rounded-lg border border-black/10 bg-white text-neutral-700 shadow-sm ${c.alert ? 'animate-pulse' : ''}`}
            aria-label={`${label}: ${c.title}. Mark served`}
            title={`${c.title}: tap when served`}
            disabled={!c.clear}
            onClick={() => onServe(c)}
            data-call={c.icon}
            data-badge={c.id === 'bill' ? undefined : c.id}
            data-testid={c.id === 'bill' ? 'bill-asked' : undefined}
          >
            <Icon className="h-6 w-6" aria-hidden />
          </button>
        );
      })}
    </span>
  );
}

function SeatSheet({ table, onClose, onSeat }: { table: FloorTable; onClose: () => void; onSeat: (covers: number) => void }) {
  const [covers, setCovers] = useState(Math.min(table.seats ?? 2, 2));
  return (
    <Sheet title={`Seat ${table.label}`} onClose={onClose}>
      <p className="mb-2 font-semibold">Guests</p>
      <div className="mb-5 flex items-center justify-center gap-6">
        <button className="btn h-16 w-16 px-0" onClick={() => setCovers(Math.max(1, covers - 1))} aria-label="One guest fewer" disabled={covers <= 1}>
          <Minus className="h-6 w-6" />
        </button>
        <span className="w-16 text-center text-5xl font-bold tabular-nums" data-testid="covers">
          {covers}
        </span>
        <button className="btn h-16 w-16 px-0" onClick={() => setCovers(Math.min(99, covers + 1))} aria-label="One more guest">
          <Plus className="h-6 w-6" />
        </button>
      </div>
      <button className="btn btn-primary w-full" onClick={() => onSeat(covers)}>
        Seat {covers} guest{covers === 1 ? '' : 's'}
      </button>
    </Sheet>
  );
}
