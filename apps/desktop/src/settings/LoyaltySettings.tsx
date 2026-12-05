import { formatINR, type LoyaltySettings as Rules, type OutletConfig } from '@dinepos/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { bpToPercentText, paiseToInput, percentToBp, rupeesToPaise } from '../billing/money-input.js';
import { useApp } from '../app-context.js';
import { ErrorText, Field, SwitchRow, useSave } from './common.js';

interface Draft {
  enabled: boolean;
  earn: string;
  value: string;
  min: string;
  maxPct: string;
}

const toDraft = (s: Rules): Draft => ({
  enabled: s.enabled,
  earn: String(s.earnPointsPer100),
  value: paiseToInput(s.pointValuePaise),
  min: String(s.minRedeemPoints),
  maxPct: bpToPercentText(s.maxRedeemBp),
});

const whole = (s: string, min: number, max: number): number | null => (/^\d+$/.test(s.trim()) && +s >= min && +s <= max ? +s : null);

/** Settings › Coupons › Loyalty points: how guests earn points on paid bills and spend them in the bill dialog. */
export function LoyaltySettings() {
  const { api } = useApp();
  const config = useQuery({ queryKey: ['config'], queryFn: () => api.get<OutletConfig>('/v1/config') });
  const saved = config.data?.['loyalty.settings'];
  const [draft, setDraft] = useState<Draft | null>(null);
  const [done, setDone] = useState(false);
  const { save, busy, error } = useSave();
  useEffect(() => {
    if (saved && !draft) setDraft(toDraft(saved));
  }, [saved, draft]);
  if (!draft) return <p className="text-sm text-muted-foreground">{config.isError ? 'Could not load the settings.' : 'Loading…'}</p>;

  const set = (d: Partial<Draft>) => {
    setDraft({ ...draft, ...d });
    setDone(false);
  };
  const rules = {
    enabled: draft.enabled,
    earnPointsPer100: whole(draft.earn, 0, 1_000),
    pointValuePaise: rupeesToPaise(draft.value),
    minRedeemPoints: whole(draft.min, 1, 1_000_000),
    maxRedeemBp: percentToBp(draft.maxPct),
  };
  const valid =
    rules.earnPointsPer100 !== null &&
    rules.pointValuePaise !== null &&
    rules.pointValuePaise >= 1 &&
    rules.pointValuePaise <= 10_000 &&
    rules.minRedeemPoints !== null &&
    rules.maxRedeemBp !== null &&
    rules.maxRedeemBp >= 1;
  // what a guest gets back on a ₹1,000 bill, to make the numbers concrete
  const example = valid ? (rules.earnPointsPer100! * 10 * rules.pointValuePaise!) : null;

  return (
    <form
      className="max-w-2xl space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) void save('SetConfig', { values: { 'loyalty.settings': rules } }).then((ok) => setDone(ok));
      }}
    >
      <div className="rounded-xl border border-border bg-card px-4">
        <SwitchRow
          checked={draft.enabled}
          onChange={(on) => set({ enabled: on })}
          label="Loyalty points"
          hint="Guests earn points on every paid bill, by their mobile number, and spend them in the Print bill box (Points tab)."
        />
      </div>
      <fieldset disabled={!draft.enabled} className="grid grid-cols-2 gap-4 rounded-xl border border-border bg-card p-4 disabled:opacity-60">
        <Field label="Points earned per ₹100" hint="For each full ₹100 of the bill total paid. Complimentary amounts and online orders do not earn.">
          <input className="input w-full tabular-nums" inputMode="numeric" aria-label="Points earned per ₹100" value={draft.earn} onChange={(e) => set({ earn: e.target.value })} />
        </Field>
        <Field label="Value of 1 point (₹)" hint="What one point takes off a bill.">
          <input className="input w-full tabular-nums" inputMode="decimal" aria-label="Value of 1 point" value={draft.value} onChange={(e) => set({ value: e.target.value })} />
        </Field>
        <Field label="Fewest points to redeem" hint="A guest needs at least this many to use them.">
          <input className="input w-full tabular-nums" inputMode="numeric" aria-label="Fewest points to redeem" value={draft.min} onChange={(e) => set({ min: e.target.value })} />
        </Field>
        <Field label="Most of a bill points can pay (%)" hint="Of the bill subtotal, before GST.">
          <input className="input w-full tabular-nums" inputMode="decimal" aria-label="Most of a bill points can pay" value={draft.maxPct} onChange={(e) => set({ maxPct: e.target.value })} />
        </Field>
      </fieldset>
      <p className="text-sm text-muted-foreground">
        {example !== null
          ? `A ₹1,000 bill earns ${rules.earnPointsPer100! * 10} points, worth ${formatINR(example)} off a later bill. Points come off as a discount before GST, like a coupon; a bill uses a coupon, points or a discount, not two. A voided bill gives its points back.`
          : 'Check the numbers: whole points, a value from ₹0.01 to ₹100, and a share from 0.01% to 100%.'}
      </p>
      <ErrorText error={error} />
      <div className="flex items-center gap-3">
        <button type="submit" className="btn btn-primary" disabled={!valid || busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        {done ? <span className="text-sm font-semibold text-ok" role="status">Saved.</span> : null}
      </div>
    </form>
  );
}
