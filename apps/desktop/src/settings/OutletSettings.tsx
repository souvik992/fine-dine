import { BILL_NUMBER_STYLE_LABEL, BILL_NUMBER_STYLES, billNumberProblem, DEFAULT_BILL_NUMBER_FORMAT, financialYearAt, formatBillNo, MAX_BILL_NO_LENGTH, type BillNumberStyle, type OutletConfig } from '@dinepos/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useApp } from '../app-context.js';
import { useDesktopInfo } from '../desktop-bridge.js';
import { bpToPercentText, percentToBp } from '../billing/money-input.js';
import { ErrorText, Field, SectionHeader, SwitchRow, useCatalog, useSave } from './common.js';
import { Keyboard } from 'lucide-react';
import { ShortcutsDialog } from '../keyboard/Shortcuts.js';

interface Form {
  name: string;
  address: string;
  phone: string;
  gstin: string;
  fssai: string;
  prefix: string;
  numberStyle: BillNumberStyle;
  numberDigits: number;
  roundOffStep: '0' | '50' | '100';
  roundOffTie: 'up' | 'down';
  serviceCharge: string;
  upiVpa: string;
  upiPayee: string;
  billPrinterId: string;
}

const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);
const orNull = (s: string) => (s.trim() ? s.trim() : null);

function toForm(c: OutletConfig): Form {
  return {
    name: c['outlet.name'],
    address: c['outlet.addressLines'].join('\n'),
    phone: c['outlet.phone'] ?? '',
    gstin: c['outlet.gstin'] ?? '',
    fssai: c['outlet.fssai'] ?? '',
    prefix: c['bill.prefix'],
    // a server from before the setting (2026-11-30) does not send it: the default, which is what it prints
    numberStyle: (c['bill.numberFormat'] ?? DEFAULT_BILL_NUMBER_FORMAT).style,
    numberDigits: (c['bill.numberFormat'] ?? DEFAULT_BILL_NUMBER_FORMAT).digits,
    roundOffStep: String(c['bill.roundOffStep']) as Form['roundOffStep'],
    roundOffTie: c['bill.roundOffTie'],
    serviceCharge: bpToPercentText(c['bill.serviceChargeBp']),
    upiVpa: c['bill.upiVpa'] ?? '',
    upiPayee: c['bill.upiPayeeName'] ?? '',
    billPrinterId: c['bill.printerId'] ?? '',
  };
}

/** Outlet & bills: what is printed on every bill, and how bills are numbered and rounded (docs/08). */
export function OutletSettings() {
  const { api } = useApp();
  const desktop = useDesktopInfo();
  const config = useQuery({ queryKey: ['config'], queryFn: () => api.get<OutletConfig>('/v1/config') });
  const catalog = useCatalog();
  const { save, busy, error, setError } = useSave();
  const [form, setForm] = useState<Form | null>(null);
  const [saved, setSaved] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);

  useEffect(() => {
    if (config.data && !form) setForm(toForm(config.data));
  }, [config.data, form]);
  if (!form || !config.data) return <p className="text-muted-foreground">Loading…</p>;

  const set = (patch: Partial<Form>) => {
    setForm({ ...form, ...patch });
    setSaved(false);
  };
  const scBp = percentToBp(form.serviceCharge);
  // what the next bills will look like (this financial year, outlet time zone)
  const prefixNow = form.prefix.trim().toUpperCase() || 'B';
  const fyNow = financialYearAt(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone);
  const numberFormat = { style: form.numberStyle, digits: form.numberDigits };
  // a server from before 2026-11-30 has no bill number format: it can only print the default, and refuses the setting
  const formatSupported = config.data['bill.numberFormat'] !== undefined;
  const numberProblem = billNumberProblem(prefixNow, numberFormat);
  const example = (style: BillNumberStyle, seq = 1) => {
    try {
      return formatBillNo(prefixNow, fyNow, seq, { style, digits: form.numberDigits });
    } catch {
      return null;
    }
  };

  const submit = async () => {
    if (scBp === null || scBp > 2000) {
      setError('Service charge must be between 0 and 20%.');
      return;
    }
    if (numberProblem) {
      setError(numberProblem);
      return;
    }
    const next: Partial<OutletConfig> = {
      'outlet.name': form.name.trim(),
      'outlet.addressLines': lines(form.address).slice(0, 4),
      'outlet.phone': orNull(form.phone),
      'outlet.gstin': orNull(form.gstin.toUpperCase()),
      'outlet.fssai': orNull(form.fssai),
      'bill.prefix': form.prefix.trim().toUpperCase(),
      ...(formatSupported ? { 'bill.numberFormat': numberFormat } : {}),
      'bill.roundOffStep': Number(form.roundOffStep) as 0 | 50 | 100,
      'bill.roundOffTie': form.roundOffTie,
      'bill.serviceChargeBp': scBp,
      'bill.upiVpa': orNull(form.upiVpa),
      'bill.upiPayeeName': orNull(form.upiPayee),
      'bill.printerId': orNull(form.billPrinterId),
    };
    const before: OutletConfig = { ...config.data, 'bill.numberFormat': config.data['bill.numberFormat'] ?? DEFAULT_BILL_NUMBER_FORMAT };
    const values = Object.fromEntries(Object.entries(next).filter(([k, v]) => JSON.stringify(before[k as keyof OutletConfig]) !== JSON.stringify(v)));
    if (Object.keys(values).length === 0) {
      setSaved(true);
      return;
    }
    if (await save('SetConfig', { values })) setSaved(true);
  };

  const printers = catalog.data?.printers.filter((p) => p.role !== 'kot') ?? [];
  return (
    <form
      className="max-w-3xl"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <SectionHeader title="Outlet & bills" subtitle="Printed on every bill. Ask your CA to check the GST details."
        action={desktop?.version ? <span className="self-start pt-1 text-xs tabular-nums text-muted-foreground" aria-label={`DinePOS version ${desktop.version}`}>v{desktop.version}</span> : null}
      />
      <fieldset className="grid grid-cols-2 gap-4 rounded-xl border border-border bg-card p-5">
        <legend className="px-1 text-sm font-bold">Outlet</legend>
        <Field label="Restaurant name">
          <input className="input" value={form.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="Phone">
          <input className="input" value={form.phone} maxLength={32} onChange={(e) => set({ phone: e.target.value })} />
        </Field>
        <Field label="GSTIN" hint="Checked before saving (typos are caught).">
          <input className="input uppercase" value={form.gstin} maxLength={15} onChange={(e) => set({ gstin: e.target.value })} />
        </Field>
        <Field label="FSSAI licence number" hint="14 digits, as on the licence.">
          <input className="input" value={form.fssai} maxLength={14} inputMode="numeric" onChange={(e) => set({ fssai: e.target.value })} />
        </Field>
        <div className="col-span-2">
          <Field label="Address" hint="Up to 4 lines, as printed.">
            <textarea className="input h-24 py-2" value={form.address} onChange={(e) => set({ address: e.target.value })} />
          </Field>
        </div>
      </fieldset>

      <fieldset className="mt-4 grid grid-cols-2 gap-4 rounded-xl border border-border bg-card p-5">
        <legend className="px-1 text-sm font-bold">Bills</legend>
        <Field label="Bill number prefix" hint="1–3 letters or digits.">
          <input className="input uppercase" value={form.prefix} maxLength={3} onChange={(e) => set({ prefix: e.target.value })} />
        </Field>
        <Field label="Number digits" hint="The count is padded with zeros to this many digits.">
          <select className="input" value={form.numberDigits} disabled={!formatSupported} onChange={(e) => set({ numberDigits: Number(e.target.value) })}>
            {[4, 5, 6, 7, 8].map((d) => (
              <option key={d} value={d}>
                {d} digits ({'0'.repeat(d - 1)}1)
              </option>
            ))}
          </select>
        </Field>
        <div className="col-span-2">
          <p className="mb-1.5 text-sm font-semibold">Bill number format (GST)</p>
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Bill number format">
            {BILL_NUMBER_STYLES.map((style) => {
              const ex = example(style);
              return (
                <label key={style} className={`flex cursor-pointer items-start gap-2 rounded-xl border p-3 ${form.numberStyle === style ? 'border-primary bg-primary/5' : 'border-border'}`}>
                  <input type="radio" name="numberStyle" className="mt-1" checked={form.numberStyle === style} disabled={!formatSupported} onChange={() => set({ numberStyle: style })} />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold">{BILL_NUMBER_STYLE_LABEL[style]}</span>
                    <span className="block font-mono text-sm">{ex ?? 'too long for GST'}</span>
                  </span>
                </label>
              );
            })}
          </div>
          {!formatSupported ? (
            <p className="mt-1.5 rounded-lg bg-secondary px-3 py-2 text-xs font-semibold" role="status">
              The DinePOS Server on this outlet is an older version: bills are numbered like {example('slash')}. Update or restart DinePOS Server to choose another format.
            </p>
          ) : null}
          <p className={`mt-1.5 text-xs ${numberProblem ? 'font-semibold text-danger' : 'text-muted-foreground'}`}>
            {numberProblem ??
              `Next bills look like ${example(form.numberStyle) ?? ''} (${example(form.numberStyle)?.length ?? 0} of ${MAX_BILL_NO_LENGTH} characters). The count starts again at 1 every 1 April and carries on if you change the format; bills already printed keep their number.${form.numberStyle === 'noyear' ? ' Without the year, numbers repeat each year: ask your CA.' : ''}`}
          </p>
        </div>
        <Field label="Service charge (%)" hint="Added only when the guest agrees, bill by bill. 0 turns it off.">
          <input className="input" value={form.serviceCharge} inputMode="decimal" onChange={(e) => set({ serviceCharge: e.target.value })} />
        </Field>
        <Field label="Round the total to">
          <select className="input" value={form.roundOffStep} onChange={(e) => set({ roundOffStep: e.target.value as Form['roundOffStep'] })}>
            <option value="100">Nearest ₹1</option>
            <option value="50">Nearest 50 paise</option>
            <option value="0">Do not round</option>
          </select>
        </Field>
        <Field label="Exactly half way (e.g. ₹101.50)">
          <select className="input" value={form.roundOffTie} onChange={(e) => set({ roundOffTie: e.target.value as Form['roundOffTie'] })} disabled={form.roundOffStep === '0'}>
            <option value="up">Round up</option>
            <option value="down">Round down</option>
          </select>
        </Field>
        <Field label="UPI id for the payment QR" hint="Leave empty to print no QR.">
          <input className="input" value={form.upiVpa} placeholder="restaurant@okbank" onChange={(e) => set({ upiVpa: e.target.value })} />
        </Field>
        <Field label="UPI payee name">
          <input className="input" value={form.upiPayee} maxLength={40} onChange={(e) => set({ upiPayee: e.target.value })} />
        </Field>
        <Field label="Bill printer" hint="Logo, footer and what the bill shows are in Bill design.">
          <select className="input" value={form.billPrinterId} onChange={(e) => set({ billPrinterId: e.target.value })}>
            <option value="">First printer set for bills</option>
            {printers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      </fieldset>

      <fieldset className="mt-5 rounded-xl border border-border bg-card px-5 py-1">
        <legend className="px-1 text-sm font-bold">Touch POS machine</legend>
        <SwitchRow
          checked={config.data['pos.touchKeyboard']}
          onChange={(on) => void save('SetConfig', { values: { 'pos.touchKeyboard': on } })}
          label="On-screen keyboard"
          hint={
            config.data['pos.touchKeyboard']
              ? 'On for every terminal: tapping a number box opens a number pad, any other box a full keyboard. A terminal with a real keyboard can turn it off in Settings › This terminal.'
              : 'Off: boxes are typed with a keyboard. Turn on for touch POS machines without a keyboard.'
          }
        />
        <div className="flex items-center gap-3 border-t border-border py-3">
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Keyboard shortcuts</p>
            <p className="text-sm text-muted-foreground">Keys for the main buttons, e.g. F2 Takeaway, F7 Cash, F10 Pay. F1 shows the list on any screen.</p>
          </div>
          <button type="button" className="btn h-10 shrink-0" onClick={() => setShortcuts(true)}>
            <Keyboard className="h-4 w-4" /> Show shortcuts
          </button>
        </div>
      </fieldset>
      {shortcuts ? <ShortcutsDialog onClose={() => setShortcuts(false)} /> : null}

      <ErrorText error={error} />
      <div className="mt-5 flex items-center gap-3">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        {saved ? <span className="text-sm font-semibold text-ok" role="status">Saved</span> : null}
      </div>
    </form>
  );
}
