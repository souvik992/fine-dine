import { formatINR, type BillSnapshot, type OutletConfig } from '@dinepos/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CreditCard, CheckCircle2, ExternalLink, Printer } from 'lucide-react';
import { useState } from 'react';
import { ApiError } from '../api/client.js';
import { useApp } from '../app-context.js';
import { AddonTenderView, addonTenderOptions, useAddonRegistrations } from '../addons/runtime.js';
import { PrintBillDialog } from '../billing/PrintBillDialog.js';
import { SettleDialog } from '../billing/SettleDialog.js';
import { useOrderSession } from '../billing/useOrderSession.js';
import { Modal } from '../components/Modal.js';

export type TableBillStep = 'view' | 'bill' | 'settle';

/**
 * The table tile's small buttons (eye, printer, ₹): view the bill, print it, settle it, in pop-ups over the floor
 * (no trip to the order screen). The same boxes as the order screen: Print bill (discount, coupon, service charge),
 * Settle (split payment, change, card machines from add-ons), one split part after another.
 */
export function TableBillDialog({ orderId, start, onClose, onOpenOrder }: { orderId: string; start: TableBillStep; onClose: () => void; onOpenOrder: (orderId: string) => void }) {
  const { api, can } = useApp();
  const qc = useQueryClient();
  const { session, order, error } = useOrderSession(orderId);
  const config = useQuery({ queryKey: ['config'], queryFn: () => api.get<OutletConfig>('/v1/config'), staleTime: 60_000 });
  const [step, setStep] = useState<TableBillStep | 'printed' | 'paid'>(start);
  const [printed, setPrinted] = useState<{ billNo: string; warning?: string } | null>(null);
  const [change, setChange] = useState(0);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const regs = useAddonRegistrations();
  const tenders = addonTenderOptions(regs, can);
  const [addonPay, setAddonPay] = useState<{ addonId: string; optionId: string } | null>(null);

  const done = async () => {
    await Promise.all(['floor', 'order'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    onClose();
  };

  if (error && !order) {
    return (
      <Modal title="Bill" onClose={onClose}>
        <p className="text-danger">{error instanceof ApiError ? error.message : 'Could not load this order.'}</p>
      </Modal>
    );
  }
  if (!order || !config.data) {
    return (
      <Modal title="Bill" onClose={onClose}>
        <p className="text-muted-foreground">Loading…</p>
      </Modal>
    );
  }

  const title = order.table ? `Table ${order.table.label}` : 'Order';
  const held = order.items.filter((i) => i.status === 'held');
  const fired = order.items.filter((i) => i.status === 'fired');
  const printedBill = order.state === 'billed' ? order.bills.find((b) => b.state === 'printed') : undefined;
  const parts = order.bills.filter((b) => b.state === 'printed' || b.state === 'settled');
  const unpaid = parts.filter((b) => b.state === 'printed').length;
  const canPrint = order.state === 'open' && held.length === 0 && fired.length > 0;
  const kdsOn = config.data['kds.enabled'] === true;
  const partLabel = (b: BillSnapshot) => `${b.billNoText ?? 'bill'}${parts.length > 1 ? ` (part ${parts.indexOf(b) + 1} of ${parts.length})` : ''}`;
  const why = held.length ? (kdsOn ? 'Send the new items to the kitchen first.' : 'Place the new items first (Order).') : fired.length === 0 ? 'Nothing has been ordered yet.' : null;

  const reprint = async () => {
    if (!printedBill) return;
    setBusy(true);
    setNote(null);
    try {
      const r = await api.command<{ billNo: string }>('ReprintBill', { billId: printedBill.id });
      setNote({ text: `Bill ${r.result.billNo} printed again (DUPLICATE).` });
    } catch (e) {
      setNote({ text: e instanceof ApiError ? e.message : 'Could not print. Try again.', error: true });
    } finally {
      setBusy(false);
    }
  };

  // ---- a card machine (add-on) taking the whole bill
  const reg = addonPay ? regs.find(([id]) => id === addonPay.addonId)?.[1] : undefined;
  if (addonPay && reg && printedBill) {
    return (
      <AddonTenderView
        id={addonPay.addonId}
        reg={reg}
        optionId={addonPay.optionId}
        bill={{ id: printedBill.id, orderId: order.id, billNo: printedBill.billNoText ?? 'bill', totalPaise: printedBill.totalPaise }}
        nav={{ openOrder: onOpenOrder, back: onClose }}
        onClose={() => setAddonPay(null)}
        onPaid={() => {
          setAddonPay(null);
          void qc.invalidateQueries({ queryKey: ['order', orderId] });
          if (unpaid - 1 > 0) {
            setChange(0);
            setStep('paid');
          } else void done();
        }}
      />
    );
  }

  // ---- Print bill
  if (step === 'bill' && canPrint && can('bill.print')) {
    return (
      <PrintBillDialog
        order={order}
        config={config.data}
        session={session}
        onClose={onClose}
        onDone={(billNo, warning) => {
          if (!warning) return void done();
          setPrinted({ billNo, warning });
          setStep('printed');
        }}
      />
    );
  }
  if (step === 'printed' && printed) {
    return (
      <Modal title={`${title}: bill printed`} onClose={() => void done()}>
        <p className="flex items-center gap-2 font-semibold">
          <CheckCircle2 className="h-5 w-5 text-ok" /> Bill {printed.billNo} printed.
        </p>
        {printed.warning ? <p className="mt-2 text-sm font-semibold text-danger">{printed.warning}</p> : null}
        <div className="mt-5 flex justify-end gap-2">
          <button className="btn" onClick={() => void done()}>
            Close
          </button>
          {printedBill && can('bill.settle') ? (
            <button data-autofocus className="btn btn-primary" onClick={() => setStep('settle')}>
              <CreditCard className="h-4 w-4" /> Pay now
            </button>
          ) : null}
        </div>
      </Modal>
    );
  }

  // ---- Settle (one part after another for a split bill)
  if (step === 'settle' && printedBill && can('bill.settle')) {
    return (
      <SettleDialog
        title={`${title}: pay ${partLabel(printedBill)}`}
        billNo={partLabel(printedBill)}
        totalPaise={printedBill.totalPaise}
        settle={async (t) => (await session.run<{ changePaise: number }>('Settle', { billId: printedBill.id, tenders: t })).result.changePaise}
        onClose={onClose}
        onDone={(c) => {
          if (c === 0 && unpaid - 1 <= 0) return void done();
          setChange(c);
          setStep('paid');
        }}
        others={tenders.map((o) => ({ key: `${o.addonId}:${o.id}`, label: o.label, onPick: () => setAddonPay({ addonId: o.addonId, optionId: o.id }) }))}
      />
    );
  }
  if (step === 'paid') {
    const more = unpaid > 0 && order.state === 'billed';
    return (
      <Modal title={more ? 'Part paid' : 'Bill paid'} onClose={() => void done()}>
        <div className="text-center">
          {change > 0 ? (
            <>
              <p className="text-sm text-muted-foreground">Change to return</p>
              <p className="my-2 text-4xl font-bold tabular-nums" data-testid="change-due">
                {formatINR(change)}
              </p>
            </>
          ) : (
            <p className="my-2 text-lg font-semibold">{more ? 'Paid in full.' : `Paid in full. ${order.table ? 'The table is free.' : ''}`}</p>
          )}
          {more ? (
            <>
              <p className="text-sm text-muted-foreground">
                {unpaid} more part{unpaid === 1 ? '' : 's'} to pay.
              </p>
              <button data-autofocus className="btn btn-primary mt-4 w-full" onClick={() => setStep('settle')}>
                Pay next part
              </button>
            </>
          ) : (
            <button data-autofocus className="btn btn-primary mt-4 w-full" onClick={() => void done()}>
              Close
            </button>
          )}
        </div>
      </Modal>
    );
  }

  // ---- View (and what Print / Settle say when they cannot open)
  const lines = order.items.filter((i) => i.status !== 'cancelled');
  return (
    <Modal title={`${title}: bill`} onClose={onClose}>
      <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border" aria-label="Items">
        {lines.map((i) => (
          <li key={i.id} className="flex items-start gap-2 px-3 py-2 text-sm">
            <span className="w-8 shrink-0 font-semibold tabular-nums">{i.qty} ×</span>
            <span className="min-w-0 flex-1">
              {i.name}
              {i.addons.length ? <span className="block text-xs text-muted-foreground">+ {i.addons.map((a) => a.name).join(', ')}</span> : null}
              {i.comboItems?.length ? <span className="block text-xs text-muted-foreground">{i.comboItems.map((c) => `${c.qty} × ${c.name}`).join(', ')}</span> : null}
            </span>
            {i.status === 'held' ? <span className="shrink-0 rounded bg-warn px-1.5 text-xs font-bold text-black">not sent</span> : null}
          </li>
        ))}
        {lines.length === 0 ? <li className="px-3 py-4 text-center text-sm text-muted-foreground">Nothing ordered yet.</li> : null}
      </ul>
      <div className="mt-3 flex items-baseline justify-between">
        <span className="text-sm text-muted-foreground">{printedBill ? `Bill ${partLabel(printedBill)}` : 'Running total'}</span>
        <span className="text-2xl font-bold tabular-nums">{formatINR(printedBill ? printedBill.totalPaise : order.totals.totalPaise)}</span>
      </div>
      {step === 'bill' && !canPrint && !printedBill && why ? <p className="mt-2 text-sm font-semibold text-danger">{why}</p> : null}
      {note ? <p className={`mt-2 text-sm font-semibold ${note.error ? 'text-danger' : 'text-ok'}`}>{note.text}</p> : null}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button className="btn" onClick={() => onOpenOrder(orderId)}>
          <ExternalLink className="h-4 w-4" /> Open order
        </button>
        {can('bill.print') && (canPrint || printedBill) ? (
          <button className="btn" disabled={busy} onClick={() => (printedBill ? void reprint() : setStep('bill'))}>
            <Printer className="h-4 w-4" /> {printedBill ? 'Print again' : 'Print bill'}
          </button>
        ) : null}
        {can('bill.settle') && printedBill ? (
          <button className="btn btn-primary" onClick={() => setStep('settle')}>
            <CreditCard className="h-4 w-4" /> Pay
          </button>
        ) : null}
      </div>
    </Modal>
  );
}
