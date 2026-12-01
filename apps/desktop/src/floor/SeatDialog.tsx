import type { FloorTable } from '@dinepos/shared';
import { newId } from '@dinepos/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Hourglass, Minus, Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { ApiError } from '../api/client.js';
import { useApp } from '../app-context.js';
import { Modal } from '../components/Modal.js';

export const bookingTime = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });

/**
 * Seat guests at a free table (OpenTable), then open the order. One commandId per dialog, so a double click cannot open
 * twice. When a booking holds the table (P4-04): are these the booked guests (SeatReservation), or a walk-in seated
 * anyway (OpenTable with ignoreReservation, audited with whose booking it was)?
 */
export function SeatDialog({ table, onClose, onSeated }: { table: FloorTable; onClose: () => void; onSeated: (orderId: string) => void }) {
  const { api } = useApp();
  const qc = useQueryClient();
  const held = table.booking?.holding ? table.booking : null;
  // a waitlist guest waiting for this table (not while a booking holds it: that comes first)
  const next = !held && table.waitlist ? table.waitlist : null;
  const [who, setWho] = useState<'booking' | 'waitlist' | 'walkin'>(held ? 'booking' : next ? 'waitlist' : 'walkin');
  const [covers, setCovers] = useState(held ? held.partySize : next ? next.partySize : Math.min(table.seats ?? 2, 2));
  const commandId = useRef(newId());

  const seat = useMutation({
    mutationFn: () =>
      held && who === 'booking'
        ? api.command('SeatReservation', { reservationId: held.reservationId, tableId: table.id, covers }, { commandId: commandId.current })
        : next && who === 'waitlist'
          ? api.command('SeatFromWaitlist', { entryId: next.entryId, tableId: table.id, covers }, { commandId: commandId.current })
          : api.command('OpenTable', { tableId: table.id, covers, ...(held ? { ignoreReservation: true } : {}) }, { commandId: commandId.current }),
    onSuccess: async (res) => {
      await Promise.all(['floor', 'waitlist'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      onClose();
      if (res.order) onSeated(res.order.id); // straight into the order: seat, then punch
    },
  });
  const error = seat.error instanceof ApiError ? seat.error.message : seat.error ? 'Could not seat the table.' : null;
  const change = (d: number) => setCovers((c) => Math.min(99, Math.max(1, c + d)));

  return (
    <Modal title={`Seat table ${table.label}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          seat.mutate();
        }}
      >
        {held ? (
          <fieldset className="mb-4 rounded-lg border-2 border-[var(--reserved-ink)] p-3" data-testid="held-for">
            <legend className="flex items-center gap-1.5 px-1 text-sm font-semibold">
              <CalendarClock className="h-4 w-4" /> Held for {held.guestName} ({held.partySize}) at {bookingTime(held.startsAt)}
            </legend>
            <label className="flex items-center gap-2 py-1">
              <input
                type="radio"
                name="who"
                checked={who === 'booking'}
                onChange={() => {
                  setWho('booking');
                  setCovers(held.partySize);
                  commandId.current = newId();
                }}
              />
              These are {held.guestName}’s guests
            </label>
            <label className="flex items-center gap-2 py-1">
              <input
                type="radio"
                name="who"
                checked={who === 'walkin'}
                onChange={() => {
                  setWho('walkin');
                  commandId.current = newId();
                }}
              />
              A walk-in: seat anyway (the booking will need another table)
            </label>
          </fieldset>
        ) : null}
        {next ? (
          <fieldset className="mb-4 rounded-lg border-2 border-primary p-3" data-testid="waitlist-next">
            <legend className="flex items-center gap-1.5 px-1 text-sm font-semibold">
              <Hourglass className="h-4 w-4" /> Waitlist: {next.guestName} ({next.partySize}) waits for this table
              {next.expectedAt ? `, coming ${bookingTime(next.expectedAt)}` : ''}
            </legend>
            <label className="flex items-center gap-2 py-1">
              <input
                type="radio"
                name="who"
                checked={who === 'waitlist'}
                onChange={() => {
                  setWho('waitlist');
                  setCovers(next.partySize);
                  commandId.current = newId();
                }}
              />
              Seat {next.guestName} (off the waitlist)
            </label>
            <label className="flex items-center gap-2 py-1">
              <input
                type="radio"
                name="who"
                checked={who === 'walkin'}
                onChange={() => {
                  setWho('walkin');
                  commandId.current = newId();
                }}
              />
              Someone else ({next.guestName} keeps waiting)
            </label>
          </fieldset>
        ) : null}
        <label className="mb-2 block text-sm font-semibold" htmlFor="covers">
          Covers (guests)
        </label>
        <div className="flex items-center gap-2">
          <button type="button" className="btn h-12 w-12 px-0" onClick={() => change(-1)} aria-label="One fewer guest">
            <Minus className="h-5 w-5" />
          </button>
          <input
            id="covers"
            data-autofocus
            className="input h-12 text-center text-xl font-semibold tabular-nums"
            inputMode="numeric"
            value={covers}
            onChange={(e) => {
              const n = Number(e.target.value.replace(/\D/g, ''));
              setCovers(Number.isFinite(n) && n > 0 ? Math.min(99, n) : 1);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp') change(1);
              if (e.key === 'ArrowDown') change(-1);
            }}
          />
          <button type="button" className="btn h-12 w-12 px-0" onClick={() => change(1)} aria-label="One more guest">
            <Plus className="h-5 w-5" />
          </button>
        </div>
        {error ? (
          <p role="alert" className="mt-3 text-sm font-semibold text-danger">
            {error}
          </p>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={seat.isPending}>
            {seat.isPending ? 'Seating…' : held && who === 'booking' ? `Seat ${held.guestName}` : next && who === 'waitlist' ? `Seat ${next.guestName}` : 'Seat guests'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
