import { comboLine, formatINR, pickCombo, toggleComboOption, type MenuItem } from '@dinepos/shared';
import { Check, Minus, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Modal } from '../components/Modal.js';
import type { SheetResult } from './ModifierSheet.js';

/**
 * A combo on the billing screen: what always comes with it, and a choice per group ("Starter: choose 1"), with any
 * extra for a premium choice. Enter adds it when every group has its choice.
 */
export function ComboSheet({ item, initialQty, onAdd, onClose }: { item: MenuItem; initialQty: number; onAdd: (r: SheetResult) => void; onClose: () => void }) {
  const groups = item.combo ?? [];
  const [chosen, setChosen] = useState<string[]>([]);
  const [qty, setQty] = useState(initialQty);
  const [note, setNote] = useState('');
  const pick = pickCombo(groups, chosen);
  const problem = 'problem' in pick ? pick.problem : null;
  const each = item.pricePaise + ('problem' in pick ? 0 : pick.extraPaise);

  const submit = () => {
    if (problem === null) onAdd({ variantId: null, addonIds: [], qty, course: 1, note: note.trim() || null, combo: chosen });
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.shiftKey && (e.target as HTMLElement | null)?.tagName !== 'BUTTON') {
        e.preventDefault();
        submit();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <Modal title={item.name} onClose={onClose}>
      <div className="space-y-4" data-testid="combo-sheet">
        {groups.map((g) =>
          g.fixed ? (
            <section key={g.id} aria-label={g.name}>
              <p className="mb-1 text-xs font-bold uppercase text-muted-foreground">{g.name}</p>
              <ul className="space-y-0.5 text-sm">
                {g.options.map((o) => (
                  <li key={o.id} className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-ok" aria-hidden /> {comboLine(o.qty, o.name)}
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <section key={g.id} aria-label={g.name}>
              <p className="mb-1 text-xs font-bold uppercase text-muted-foreground">
                {g.name} · {g.minSelect === g.maxSelect ? `choose ${g.minSelect}` : g.minSelect === 0 ? `up to ${g.maxSelect}` : `choose ${g.minSelect} to ${g.maxSelect}`}
              </p>
              <div className="grid grid-cols-2 gap-2">
                {g.options.map((o) => {
                  const on = chosen.includes(o.id);
                  return (
                    <button
                      key={o.id}
                      type="button"
                      role={g.maxSelect === 1 ? 'radio' : 'checkbox'}
                      aria-checked={on}
                      onClick={() => setChosen((c) => toggleComboOption(groups, c, g.id, o.id))}
                      className={`flex min-h-12 items-center justify-between gap-2 rounded-lg border-2 px-3 py-2 text-left text-sm font-semibold ${on ? 'border-primary bg-primary/10' : 'border-border bg-card hover:bg-secondary'}`}
                    >
                      <span>{comboLine(o.qty, o.name)}</span>
                      {o.extraPaise ? <span className="shrink-0 text-xs tabular-nums text-muted-foreground">+{formatINR(o.extraPaise)}</span> : null}
                    </button>
                  );
                })}
              </div>
            </section>
          ),
        )}
        <label className="block text-sm font-semibold">
          Note for the kitchen
          <input className="input mt-1" maxLength={140} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Less spicy, no onion…" />
        </label>
      </div>
      <div className="mt-5 flex items-center gap-3">
        <div className="flex items-center gap-2">
          <button type="button" className="btn btn-outline h-10 w-10 px-0" onClick={() => setQty((q) => Math.max(1, q - 1))} aria-label="Less">
            <Minus className="h-4 w-4" />
          </button>
          <span className="w-8 text-center text-lg font-bold tabular-nums">{qty}</span>
          <button type="button" className="btn btn-outline h-10 w-10 px-0" onClick={() => setQty((q) => Math.min(999, q + 1))} aria-label="More">
            <Plus className="h-4 w-4" />
          </button>
        </div>
        <span className="flex-1 text-sm text-muted-foreground">{problem ?? `${formatINR(each)} each`}</span>
        <button type="button" className="btn btn-primary" disabled={problem !== null} onClick={submit}>
          Add {formatINR(each * qty)}
        </button>
      </div>
    </Modal>
  );
}
