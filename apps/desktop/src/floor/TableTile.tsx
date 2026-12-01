import { initials, tableCalls, type TableCall } from '@dinepos/client';
import { formatINR, kitchenLevel, type FloorTable, type TableBadgeIcon } from '@dinepos/shared';
import { Ban, BellRing, CalendarClock, CheckCheck, ChefHat, Circle, ConciergeBell, Flame, GlassWater, Hourglass, Printer, ReceiptText, Users, CreditCard } from 'lucide-react';
import { bookingTime } from './SeatDialog.js';
import { forwardRef, type ComponentType, type CSSProperties, type ReactNode } from 'react';
import { formatElapsed, elapsedMinutes, stateMeta, type StateMeta } from './floor-model.js';

const ICONS: Record<StateMeta['icon'], ComponentType<{ className?: string }>> = {
  circle: Circle,
  users: Users,
  flame: Flame,
  bell: BellRing,
  check: CheckCheck,
  receipt: ReceiptText,
  calendar: CalendarClock,
  ban: Ban,
};

/** Guest calls in the tile's top-right corner. */
const CALL_ICONS: Record<TableBadgeIcon, ComponentType<{ className?: string }>> = { waiter: ConciergeBell, water: GlassWater, bill: ReceiptText };

/** States with food sent: the bill can be printed (or printed again). */
const PRINTABLE = new Set<FloorTable['state']>(['KOT_RUNNING', 'FOOD_READY', 'SERVED', 'BILL_PRINTED']);

interface Props {
  table: FloorTable;
  now: Date;
  focused: boolean;
  onOpen: (t: FloorTable) => void;
  onFocus: () => void;
  /** Position and size in the saved floor layout (layout view). */
  style?: CSSProperties;
  /** Kitchen screens (KDS) on: a fired order reads "KOT running"; off: "Order placed". */
  kitchenScreens?: boolean;
  /** Print the bill straight from the floor (the small printer button); absent without the right. */
  onPrint?: (t: FloorTable) => void;
  /** Settle a printed bill straight from the floor (the small Pay (cash) button); absent without the right. */
  onSettle?: (t: FloorTable) => void;
  /** A waiter / water / bill icon tapped: the call is served and goes from every screen. */
  onServeCall?: (call: TableCall) => void;
}

export const TableTile = forwardRef<HTMLButtonElement, Props>(function TableTile({ table, now, focused, onOpen, onFocus, style, kitchenScreens = true, onPrint, onSettle, onServeCall }, ref) {
  const meta = stateMeta(table.state, kitchenScreens);
  /** Floor-plan view: the tile is positioned and sized by the saved layout. */
  const fixed = style !== undefined;
  const Icon = ICONS[meta.icon];
  const elapsed = formatElapsed(elapsedMinutes(table.since, now));
  const amount = table.amountPaise ? formatINR(table.amountPaise) : '';
  // the kitchen screens' view of this table's food: the wait counts on here, like the table's own time
  const k = table.kitchen;
  const waiting = k?.cookingSince ? elapsedMinutes(k.cookingSince, now) : null;
  const level = k ? kitchenLevel(waiting, k) : 'ok';
  const kitchenText = k ? [k.cooking ? `${k.cooking} cooking${waiting !== null ? ` for ${waiting} min` : ''}` : '', k.ready ? `${k.ready} ready to serve` : ''].filter(Boolean).join(', ') : '';
  const label = [table.label, meta.label, table.covers ? `${table.covers} covers` : '', elapsed, amount, table.captainName ? `captain ${table.captainName}` : '', table.billRequest ? 'bill asked' : '', kitchenText, table.booking ? `booked ${bookingTime(table.booking.startsAt)} for ${table.booking.guestName}` : '', table.waitlist ? `next from the waitlist: ${table.waitlist.guestName} (${table.waitlist.partySize})` : '', ...(table.badges ?? []).map((b) => b.label)].filter(Boolean).join(', ');

  // waiter, water and bill calls: small round icons on the tile's top-right corner; other add-on marks stay text
  // (tapping one marks it served: onServeCall)
  const calls = tableCalls(table);
  const textBadges = (table.badges ?? []).filter((b) => !b.icon);
  const canPrint = onPrint && table.orderId && PRINTABLE.has(table.state);
  const canSettle = onSettle && table.orderId && table.state === 'BILL_PRINTED';
  const actions = canPrint || canSettle;

  const extras = (
    <>
      {table.booking && !table.orderId ? (
        <div className="flex items-center gap-1 text-xs font-semibold" data-testid="booking">
          <CalendarClock className="h-3.5 w-3.5" aria-hidden /> {bookingTime(table.booking.startsAt)} · {table.booking.guestName} ({table.booking.partySize})
        </div>
      ) : null}
      {table.waitlist ? (
        <div className="flex items-center gap-1 text-xs font-semibold" data-testid="waitlist" title="Waitlist: waiting for this table">
          <Hourglass className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="truncate">
            Next: {table.waitlist.guestName} ({table.waitlist.partySize}){table.waitlist.expectedAt ? ` · ${bookingTime(table.waitlist.expectedAt)}` : ''}
          </span>
        </div>
      ) : null}
      {textBadges.length ? (
        <div className="flex flex-wrap items-center gap-1" data-testid="table-badges">
          {textBadges.map((b) => (
            <span key={`${b.addonId}:${b.key}`} className={`rounded px-1.5 text-xs font-bold ${b.tone === 'alert' ? 'animate-pulse bg-danger text-white' : b.tone === 'warn' ? 'bg-warn text-black' : 'bg-black/10'}`} data-badge={`${b.addonId}:${b.key}`}>
              {b.label}
            </span>
          ))}
        </div>
      ) : null}
      {k ? (
        <div className="flex flex-wrap items-center gap-1" data-testid="kitchen-status">
          {k.cooking ? (
            <span
              className={`flex items-center gap-1 rounded px-1.5 text-xs font-bold ${level === 'red' ? 'bg-danger text-white' : level === 'amber' ? 'bg-warn text-black' : 'bg-black/10'}`}
              title={`Kitchen: ${k.cooking} ticket${k.cooking === 1 ? '' : 's'} cooking${waiting !== null ? `, oldest ${waiting} min` : ''}`}
              data-testid="kitchen-cooking"
            >
              <ChefHat className="h-3.5 w-3.5" aria-hidden /> Cooking {k.cooking}
              {waiting !== null ? <span className="tabular-nums">· {waiting}m</span> : null}
            </span>
          ) : null}
          {k.ready ? (
            <span className="flex items-center gap-1 rounded bg-ok px-1.5 text-xs font-bold text-white" title="Food is ready at the pass: serve it" data-testid="kitchen-ready">
              <BellRing className="h-3.5 w-3.5" aria-hidden /> Ready {k.ready}
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  );

  return (
    // the wrapper carries the table's marks for tests and screen readers; the corner icons and the Print / Settle
    // buttons sit on it, outside the tile button (a button cannot hold buttons, and the layout tile clips its edges)
    <div className={`relative ${fixed ? '' : 'flex py-[22px]'}`} style={style} data-table={table.label} data-state={table.state}>
      <button
        ref={ref}
        type="button"
        className={`tile ${meta.className} w-full${fixed ? ` h-full overflow-hidden !p-2${actions ? ' !pb-4' : ''}${calls.length ? ' !pt-4' : ''}` : ''}${actions && !fixed ? ' pb-8' : ''}${calls.length && !fixed ? ' pt-8' : ''}`}
        title={fixed ? label : undefined}
        aria-label={label}
        tabIndex={focused ? 0 : -1}
        onFocus={onFocus}
        onClick={() => onOpen(table)}
        style={fixed ? { minHeight: 0 } : undefined}
      >
        {fixed ? (
          // floor-plan view: the tile has the table's fixed size (TILE_W × TILE_H, scaled), so everything stays on
          // three single lines and is cut short rather than spilling out of the tile; the full detail is in the tooltip
          <>
            <span className="flex min-w-0 items-start justify-between gap-1">
              <span className="truncate font-display text-xl font-semibold leading-none">{table.label}</span>
              {table.orderId ? (
                <span className="shrink-0 text-xs font-semibold tabular-nums">{amount}</span>
              ) : table.seats ? (
                <span className="shrink-0 text-xs opacity-70">{table.seats} seats</span>
              ) : null}
            </span>
            <span className="flex min-w-0 items-center gap-1 text-xs font-semibold">
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="truncate">{meta.label}</span>
            </span>
            {table.orderId || k || table.booking || table.waitlist ? (
              <span className={`flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap text-[11px]`}>
                {k?.cooking ? (
                  <span className={`flex shrink-0 items-center gap-0.5 rounded px-1 font-bold ${level === 'red' ? 'bg-danger text-white' : level === 'amber' ? 'bg-warn text-black' : 'bg-black/10'}`} data-testid="kitchen-cooking">
                    <ChefHat className="h-3 w-3" aria-hidden /> {k.cooking}
                    {waiting !== null ? <span className="tabular-nums">· {formatElapsed(waiting)}</span> : null}
                  </span>
                ) : null}
                {k?.ready ? (
                  <span className="flex shrink-0 items-center gap-0.5 rounded bg-ok px-1 font-bold text-white" data-testid="kitchen-ready">
                    <BellRing className="h-3 w-3" aria-hidden /> {k.ready}
                  </span>
                ) : null}
                {/* covers and time give way to the kitchen chips (which carry their own wait) when both would not fit */}
                {table.orderId && !k?.cooking && !k?.ready ? (
                  <span className="flex min-w-0 items-center gap-0.5 opacity-80">
                    <Users className="h-3 w-3 shrink-0" aria-hidden /> {table.covers ?? 0}
                    {elapsed ? <span className="truncate">· {elapsed}</span> : null}
                  </span>
                ) : table.booking ? (
                  <span className="flex min-w-0 items-center gap-0.5 font-semibold" data-testid="booking">
                    <CalendarClock className="h-3 w-3 shrink-0" aria-hidden />
                    <span className="truncate">{bookingTime(table.booking.startsAt)} · {table.booking.guestName}</span>
                  </span>
                ) : table.waitlist ? (
                  <span className="flex min-w-0 items-center gap-0.5 font-semibold" data-testid="waitlist">
                    <Hourglass className="h-3 w-3 shrink-0" aria-hidden />
                    <span className="truncate">{table.waitlist.guestName} ({table.waitlist.partySize})</span>
                  </span>
                ) : null}
              </span>
            ) : null}
          </>
        ) : (
          <>
            <div className="flex items-start justify-between gap-2">
              <span className="font-display text-2xl font-semibold leading-none">{table.label}</span>
              <span className="flex items-center gap-1">
                {table.captainName ? (
                  <span className="rounded-full bg-black/10 px-1.5 py-0.5 text-[11px] font-bold" title={`Captain: ${table.captainName}`} data-testid="captain-initials">
                    {initials(table.captainName)}
                  </span>
                ) : null}
                {table.seats && !table.captainName ? <span className="text-xs opacity-70">{table.seats} seats</span> : null}
              </span>
            </div>
            <div className="mt-2 space-y-1 text-sm">
              <div className="flex items-center gap-1.5 font-semibold">
                <Icon className="h-4 w-4" aria-hidden />
                <span>{meta.label}</span>
              </div>
              {extras}
              {table.orderId ? (
                <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs opacity-80">
                  {/* covers and time stay on one line (a long time used to break as "1h" over "54m"); a narrow tile puts the amount on its own line */}
                  <span className="flex items-center gap-1 whitespace-nowrap">
                    <Users className="h-3.5 w-3.5" aria-hidden /> {table.covers ?? 0}
                    {elapsed ? <span className="ml-2">{elapsed}</span> : null}
                  </span>
                  <span className="font-semibold tabular-nums">{amount}</span>
                </div>
              ) : null}
            </div>
          </>
        )}
      </button>

      {calls.length ? (
        <span className={`absolute z-10 flex gap-4 left-1/2 -translate-x-1/2 ${fixed ? '-top-4' : 'top-0'}`}>
          {calls.map((c) => {
            const CallIcon = CALL_ICONS[c.icon];
            const serve = onServeCall && c.clear;
            return (
              <button
                type="button"
                key={c.id}
                title={serve ? `${c.title}: tap when served` : c.title}
                aria-label={serve ? `${table.label}: ${c.title}. Mark served` : c.title}
                disabled={!serve}
                tabIndex={-1}
                onClick={() => serve && onServeCall(c)}
                data-badge={c.id === 'bill' ? undefined : c.id}
                data-call={c.icon}
                data-testid={c.id === 'bill' ? 'bill-asked' : undefined}
                className={`flex items-center justify-center rounded-lg border border-black/10 bg-white text-neutral-700 shadow-sm hover:bg-neutral-50 hover:text-neutral-900 disabled:cursor-default ${fixed ? 'h-8 w-8' : 'h-11 w-11'} ${c.alert ? 'animate-pulse' : ''}`}
              >
                <CallIcon className={fixed ? 'h-5 w-5' : 'h-6 w-6'} aria-hidden />
              </button>
            );
          })}
        </span>
      ) : null}

      {actions ? (
        // small white square buttons across the tile's bottom edge (as Petpooja): print and settle; each opens a pop-up
        <span className={`absolute z-10 flex gap-4 left-1/2 -translate-x-1/2 ${fixed ? '-bottom-4' : 'bottom-0'}`}>
          {canPrint ? (
            <TileButton fixed={fixed} label={table.state === 'BILL_PRINTED' ? `Print ${table.label}'s bill again` : `Print ${table.label}'s bill`} action="print" onClick={() => onPrint?.(table)}>
              <Printer className={fixed ? 'h-5 w-5' : 'h-6 w-6'} aria-hidden />
            </TileButton>
          ) : null}
          {canSettle ? (
            <TileButton fixed={fixed} label={`Pay ${table.label}`} action="settle" onClick={() => onSettle?.(table)}>
              <CreditCard className={fixed ? 'h-5 w-5' : 'h-6 w-6'} aria-hidden />
            </TileButton>
          ) : null}
        </span>
      ) : null}
    </div>
  );
});

/** One of the tile's small white square buttons. */
function TileButton({ fixed, label, action, onClick, children }: { fixed: boolean; label: string; action: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className={`flex items-center justify-center rounded-lg border border-black/10 bg-white text-neutral-700 shadow-sm hover:bg-neutral-50 hover:text-neutral-900 ${fixed ? 'h-8 w-8' : 'h-11 w-11'}`}
      title={label}
      aria-label={label}
      tabIndex={-1}
      onClick={onClick}
      data-action={action}
    >
      {children}
    </button>
  );
}
