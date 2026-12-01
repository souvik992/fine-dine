import { newId, type ComboInput, type MenuComboGroup } from '@dinepos/shared';
import { Plus, Trash2 } from 'lucide-react';
import { paiseToInput, rupeesToPaise } from '../billing/money-input.js';
import type { AdminCatalog } from './common.js';

interface DraftOption {
  id: string;
  /** "<itemId>|<variantId or empty>"; empty while no dish is picked. */
  dish: string;
  qty: string;
  extra: string;
}
interface DraftGroup {
  id: string;
  name: string;
  fixed: boolean;
  minSelect: string;
  maxSelect: string;
  options: DraftOption[];
}
export type ComboDraft = DraftGroup[];

const row = (): DraftOption => ({ id: newId(), dish: '', qty: '1', extra: '' });

/** A new combo: what always comes with it, and one choice group to fill in. */
export const newComboDraft = (): ComboDraft => [
  { id: newId(), name: 'Comes with', fixed: true, minSelect: '0', maxSelect: '0', options: [row()] },
  { id: newId(), name: 'Choose a starter', fixed: false, minSelect: '1', maxSelect: '1', options: [row(), row()] },
];

/** The saved combo as the editor shows it. */
export function toComboDraft(groups: readonly MenuComboGroup[]): ComboDraft {
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    fixed: g.fixed,
    minSelect: String(g.fixed ? 0 : g.minSelect),
    maxSelect: String(g.fixed ? 0 : g.maxSelect),
    options: g.options.map((o) => ({ id: o.id, dish: `${o.itemId}|${o.variantId ?? ''}`, qty: String(o.qty), extra: o.extraPaise ? paiseToInput(o.extraPaise) : '' })),
  }));
}

/** What Settings sends (UpsertMenuItem.combo), or the problem in plain words. Empty rows are left out. */
export function fromComboDraft(draft: ComboDraft): ComboInput | { problem: string } {
  const groups: ComboInput['groups'] = [];
  for (const g of draft) {
    const options: ComboInput['groups'][number]['options'] = [];
    for (const o of g.options) {
      if (!o.dish) continue;
      const [itemId, variantId] = o.dish.split('|');
      const qty = Number(o.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > 20) return { problem: 'Each dish comes 1 to 20 times.' };
      const extraPaise = o.extra.trim() ? rupeesToPaise(o.extra) : 0;
      if (extraPaise === null) return { problem: 'Extra prices are in rupees, e.g. 50.' };
      options.push({ id: o.id, itemId: itemId!, variantId: variantId || null, qty, extraPaise: g.fixed ? 0 : extraPaise });
    }
    if (options.length === 0) {
      if (g.fixed) continue;
      return { problem: `${g.name.trim() || 'A choice group'}: add the dishes to choose from.` };
    }
    if (!g.name.trim()) return { problem: 'Every group needs a name, e.g. "Choose a starter".' };
    const minSelect = g.fixed ? 0 : Number(g.minSelect);
    const maxSelect = g.fixed ? 0 : Number(g.maxSelect);
    if (!g.fixed && (!Number.isInteger(minSelect) || !Number.isInteger(maxSelect) || minSelect < 0 || maxSelect < 1 || minSelect > maxSelect || minSelect > options.length)) {
      return { problem: `${g.name.trim()}: "choose" must be a number from 1 up to the number of dishes in it.` };
    }
    groups.push({ id: g.id, name: g.name.trim(), fixed: g.fixed, minSelect: g.fixed ? 0 : minSelect, maxSelect: g.fixed ? 1 : maxSelect, options });
  }
  if (groups.length === 0) return { problem: 'Add the dishes that come with the combo.' };
  return { groups };
}

/**
 * Settings › Menu › item › "This is a combo": the dishes that always come with it, and choice groups ("Choose a
 * starter": 1 of these, a premium choice may cost extra). The combo's own price and GST rate are the item's.
 */
export function ComboEditor({ value, onChange, catalog, selfId }: { value: ComboDraft; onChange: (d: ComboDraft) => void; catalog: AdminCatalog; selfId: string | null }) {
  // ordinary dishes (not combos, not this one), each size on its own
  const dishes = catalog.items
    .filter((i) => i.active && i.id !== selfId && !i.combo)
    .flatMap((i) => (i.variants.length ? i.variants.map((v) => ({ key: `${i.id}|${v.id}`, label: `${i.name} (${v.name})` })) : [{ key: `${i.id}|`, label: i.name }]));
  const put = (gi: number, patch: Partial<DraftGroup>) => onChange(value.map((g, i) => (i === gi ? { ...g, ...patch } : g)));
  const putOpt = (gi: number, oi: number, patch: Partial<DraftOption>) => put(gi, { options: value[gi]!.options.map((o, i) => (i === oi ? { ...o, ...patch } : o)) });

  return (
    <div className="space-y-3" aria-label="Combo">
      {value.map((g, gi) => (
        <fieldset key={g.id} className="rounded-lg border border-border p-3" aria-label={g.fixed ? 'Comes with' : `Choice group ${gi}`}>
          {g.fixed ? (
            <legend className="px-1 text-sm font-semibold">Always comes with it</legend>
          ) : (
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <input className="input h-9 flex-1" value={g.name} maxLength={80} placeholder="Choose a starter" aria-label="Group name" onChange={(e) => put(gi, { name: e.target.value })} />
              <label className="flex items-center gap-1 text-sm">
                choose
                <input className="input h-9 w-14 text-center" inputMode="numeric" value={g.minSelect} aria-label="Choose at least" onChange={(e) => put(gi, { minSelect: e.target.value.replace(/\D/g, '') })} />
                to
                <input className="input h-9 w-14 text-center" inputMode="numeric" value={g.maxSelect} aria-label="Choose at most" onChange={(e) => put(gi, { maxSelect: e.target.value.replace(/\D/g, '') })} />
              </label>
              <button type="button" className="btn h-9 w-9 px-0" aria-label="Remove group" onClick={() => onChange(value.filter((_, i) => i !== gi))}>
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          )}
          <div className="space-y-1.5">
            {g.options.map((o, oi) => (
              <div key={o.id} className="flex gap-2">
                <select className="input h-9 flex-1" value={o.dish} aria-label="Dish" onChange={(e) => putOpt(gi, oi, { dish: e.target.value })}>
                  <option value="">Pick a dish…</option>
                  {dishes.map((d) => (
                    <option key={d.key} value={d.key}>
                      {d.label}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-1 text-sm">
                  ×
                  <input className="input h-9 w-14 text-center" inputMode="numeric" value={o.qty} aria-label="How many" onChange={(e) => putOpt(gi, oi, { qty: e.target.value.replace(/\D/g, '') })} />
                </label>
                {g.fixed ? null : <input className="input h-9 w-24 text-right" inputMode="decimal" placeholder="+₹ extra" value={o.extra} aria-label="Extra price" onChange={(e) => putOpt(gi, oi, { extra: e.target.value })} />}
                <button type="button" className="btn h-9 w-9 px-0" aria-label="Remove dish" onClick={() => put(gi, { options: g.options.filter((_, i) => i !== oi) })}>
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
          <button type="button" className="btn mt-2 h-8" onClick={() => put(gi, { options: [...g.options, row()] })}>
            <Plus className="h-4 w-4" /> Add dish
          </button>
        </fieldset>
      ))}
      {value.some((g) => g.fixed) ? null : (
        <button type="button" className="btn h-8" onClick={() => onChange([{ id: newId(), name: 'Comes with', fixed: true, minSelect: '0', maxSelect: '0', options: [row()] }, ...value])}>
          <Plus className="h-4 w-4" /> Dishes that always come with it
        </button>
      )}
      <button type="button" className="btn ml-2 h-8" onClick={() => onChange([...value, { id: newId(), name: '', fixed: false, minSelect: '1', maxSelect: '1', options: [row(), row()] }])}>
        <Plus className="h-4 w-4" /> Add a choice group
      </button>
      <p className="text-xs text-muted-foreground">
        The combo is billed at its own price and GST rate; each dish goes to its own kitchen and uses its own stock. Online, the choice groups show as options.
      </p>
    </div>
  );
}
