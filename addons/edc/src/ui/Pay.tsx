// Card or UPI on a payment machine, from the Settle box: sends the printed bill's total, waits for the guest,
// settles the bill when the machine approves. Nothing unclear is ever called "failed": the cashier is told to look at
// the machine.
import { CheckCircle2, CreditCard, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { activeMachines, message, rupees, type Host, type Txn } from './api.js';
import { Modal } from './Modal.js';

const newId = (): string => {
  // a ULID-shaped id for the command (time + randomness), so a double tap never charges twice
  const C = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  let t = Date.now();
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = C[t % 32]! + time;
    t = Math.floor(t / 32);
  }
  const rnd = crypto.getRandomValues(new Uint8Array(16));
  return time + [...rnd].map((b) => C[b % 32]).join('');
};

export interface PayProps {
  host: Host;
  /** "<machineId>:<CARD|UPI>" from the Settle box's button. */
  optionId: string;
  bill: { id: string; orderId: string; billNo: string; totalPaise: number };
  onPaid: () => void;
  onClose: () => void;
}

export function Pay({ host, optionId, bill, onPaid, onClose }: PayProps) {
  const [machineId, modeRaw] = optionId.split(':');
  const mode = modeRaw === 'UPI' ? 'UPI' : 'CARD';
  const machine = activeMachines().find((m) => m.id === machineId);
  const [txn, setTxn] = useState<Txn | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const startKey = useRef(newId());
  const completing = useRef(false);

  const start = useCallback(async () => {
    setError('');
    setTxn(null);
    try {
      setTxn(await host.api.post<Txn>('/charges', { billId: bill.id, mode, machineId: machineId ?? null, commandId: startKey.current }));
    } catch (e) {
      startKey.current = newId();
      setError(message(e));
    }
  }, [host, bill.id, mode, machineId]);

  // first: a payment still waiting (or approved, not settled) for this bill after a reload; else send it
  const began = useRef(false);
  useEffect(() => {
    if (began.current) return;
    began.current = true;
    host.api
      .get<{ charge: Txn | null }>(`/bills/${bill.id}/charge`)
      .then((r) => (r.charge ? setTxn(r.charge) : start()))
      .catch(() => start());
  }, [host, bill.id, start]);

  // waiting: ask DinePOS every second
  useEffect(() => {
    if (!txn || txn.status !== 'PENDING') return;
    const t = setInterval(() => {
      host.api.get<Txn>(`/charges/${txn.id}`).then(setTxn, () => undefined);
    }, 1000);
    return () => clearInterval(t);
  }, [host, txn]);

  // approved: settle the bill
  useEffect(() => {
    if (!txn || txn.status !== 'APPROVED' || txn.settled || completing.current) return;
    completing.current = true;
    host.api.post(`/charges/${txn.id}/complete`).then(
      () => onPaid(),
      (e: unknown) => {
        setError(message(e));
        completing.current = false;
      },
    );
  }, [host, txn, onPaid]);

  const run = async (path: string) => {
    if (!txn) return;
    setBusy(true);
    setError('');
    try {
      setTxn(await host.api.post<Txn>(`/charges/${txn.id}/${path}`));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const reverse = async () => {
    if (!txn) return;
    setBusy(true);
    setError('');
    try {
      const r = await host.api.command<{ txnId: string }>('EdcStartVoid', { txnId: txn.id });
      await host.api.post(`/charges/${r.result.txnId}/drive`);
      onClose();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const again = () => {
    startKey.current = newId();
    completing.current = false;
    void start();
  };

  const st = txn?.status;
  const name = txn?.machineName ?? machine?.name ?? 'the machine';
  return (
    <Modal title={`${mode === 'UPI' ? 'UPI' : 'Card'} on ${name}`} onClose={st === 'PENDING' ? undefined : onClose}>
      <p className="edc:text-center edc:text-sm edc:text-muted-foreground">Bill {bill.billNo}</p>
      <p className="edc:text-center edc:text-3xl edc:font-bold edc:tabular-nums" data-edc-amount>
        {rupees(txn?.amountPaise ?? bill.totalPaise)}
      </p>
      <div className="edc:mt-4 edc:min-h-24 edc:rounded-xl edc:border edc:border-border edc:p-4 edc:text-center edc:text-sm" role="status" data-edc-status={st ?? 'SENDING'}>
        {!txn && !error ? <p className="edc:text-muted-foreground">Sending to the machine…</p> : null}
        {st === 'PENDING' ? (
          <>
            <CreditCard className="edc:mx-auto edc:h-8 edc:w-8 edc:animate-pulse edc:text-primary" />
            <p className="edc:mt-2 edc:font-semibold">Waiting for the guest on the machine</p>
            <p className="edc:text-muted-foreground">{mode === 'UPI' ? 'The guest scans the QR on the machine.' : 'Tap, insert or swipe the card on the machine.'}</p>
          </>
        ) : null}
        {st === 'APPROVED' ? (
          <>
            <CheckCircle2 className="edc:mx-auto edc:h-8 edc:w-8 edc:text-ok" />
            <p className="edc:mt-2 edc:font-semibold">
              Approved{txn?.result?.approvalCode ? ` · ${txn.result.approvalCode}` : ''}
            </p>
            <p className="edc:text-muted-foreground">{error ? '' : 'Settling the bill…'}</p>
          </>
        ) : null}
        {st === 'FAILED' || st === 'CANCELLED' ? (
          <>
            <TriangleAlert className="edc:mx-auto edc:h-8 edc:w-8 edc:text-danger" />
            <p className="edc:mt-2 edc:font-semibold">{st === 'CANCELLED' ? 'Cancelled' : 'Not approved'}</p>
            <p className="edc:text-muted-foreground">{txn?.message}</p>
          </>
        ) : null}
        {st === 'UNKNOWN' ? (
          <>
            <TriangleAlert className="edc:mx-auto edc:h-8 edc:w-8 edc:text-warn" />
            <p className="edc:mt-2 edc:font-semibold">Check the machine</p>
            <p className="edc:text-muted-foreground">{txn?.message} If the machine shows approved, close this and settle by hand (Card or UPI) with the slip’s approval code.</p>
          </>
        ) : null}
        {error ? (
          <p className="edc:mt-2 edc:font-semibold edc:text-danger" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="edc:mt-4 edc:flex edc:flex-wrap edc:items-center edc:justify-end edc:gap-2">
        {st === 'PENDING' ? (
          txn?.canCancel ? (
            <button className="btn" disabled={busy} onClick={() => void run('cancel')}>
              {busy ? 'Cancelling…' : 'Cancel payment'}
            </button>
          ) : (
            <p className="edc:text-xs edc:text-muted-foreground">To stop, press Cancel on the machine.</p>
          )
        ) : null}
        {st === 'UNKNOWN' && txn?.connection === 'cloud' ? (
          <button className="btn" disabled={busy} onClick={() => void run('recheck')}>
            Check again
          </button>
        ) : null}
        {st === 'APPROVED' && error ? (
          <button className="btn edc:text-danger" disabled={busy} onClick={() => void reverse()}>
            Reverse on the machine
          </button>
        ) : null}
        {st === 'FAILED' || st === 'CANCELLED' || (!txn && error) ? (
          <button className="btn btn-primary" onClick={again}>
            Try again
          </button>
        ) : null}
        {st !== 'PENDING' ? (
          <button className="btn" onClick={onClose}>
            Close
          </button>
        ) : null}
      </div>
    </Modal>
  );
}
