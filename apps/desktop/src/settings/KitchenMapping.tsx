import { ChefHat, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DishPhoto } from '../components/DishPhoto.js';
import { VegMark } from '../components/VegMark.js';
import { Empty, ErrorText, useSave, type AdminCatalog } from './common.js';

/** Settings › Menu › Kitchen mapping: which kitchen station cooks each dish; tick many and send them to one station. */
export function KitchenMapping({ catalog }: { catalog: AdminCatalog }) {
  const { save, busy, error } = useSave();
  const [categoryId, setCategoryId] = useState('');
  const [q, setQ] = useState('');
  const [onlyUnmapped, setOnlyUnmapped] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState(catalog.stations[0]?.id ?? '');
  const [note, setNote] = useState<string | null>(null);

  const stationName = (id: string | null) => (id ? catalog.stations.find((s) => s.id === id)?.name : undefined);
  const categoryOf = (id: string) => catalog.categories.find((c) => c.id === id);
  // the station that cooks a dish: its own, else its category's
  const effective = (i: AdminCatalog['items'][number]) => stationName(i.stationId) ?? stationName(categoryOf(i.categoryId)?.stationId ?? null);
  const unmapped = catalog.items.filter((i) => i.active && !effective(i)).length;

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    return catalog.items.filter((i) => (!categoryId || i.categoryId === categoryId) && (!term || i.name.toLowerCase().includes(term) || i.shortCode?.toLowerCase().startsWith(term)) && (!onlyUnmapped || !effective(i)));
  }, [catalog, categoryId, q, onlyUnmapped]);

  const allPicked = shown.length > 0 && shown.every((i) => picked.has(i.id));
  const toggle = (id: string, on: boolean) =>
    setPicked((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  const send = async (itemIds: string[], stationId: string | null) => {
    setNote(null);
    if (await save('SetItemStations', { itemIds, stationId })) {
      setNote(`${itemIds.length} ${itemIds.length === 1 ? 'dish' : 'dishes'} → ${stationName(stationId) ?? 'their category’s kitchen'}.`);
      setPicked(new Set());
    }
  };

  if (catalog.stations.length === 0) return <Empty>No kitchen stations yet. Add them in Settings › Kitchen (KDS), then map dishes here.</Empty>;
  if (catalog.items.length === 0) return <Empty>No dishes yet (Items tab).</Empty>;
  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">
        Each dish goes to its own kitchen, or else to its category’s. Tick dishes and send them to a kitchen in one go.
        {unmapped ? <span className="ml-1 font-semibold text-danger">{unmapped} on the menu have no kitchen.</span> : null}
      </p>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <select className="input w-48" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Category filter">
          <option value="">All categories</option>
          {catalog.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input className="input pl-9" placeholder="Search name or code" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search dishes" />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="h-4 w-4" checked={onlyUnmapped} onChange={(e) => setOnlyUnmapped(e.target.checked)} /> Only without a kitchen
        </label>
      </div>
      <div className="sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-2" aria-label="Send ticked dishes">
        <ChefHat className="ml-1 h-5 w-5 text-primary" />
        <span className="text-sm font-semibold">{picked.size} ticked</span>
        <span className="text-sm text-muted-foreground">→</span>
        <select className="input w-48" value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Kitchen for ticked dishes">
          {catalog.stations.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
          <option value="">Category’s kitchen</option>
        </select>
        <button className="btn btn-primary" disabled={busy || picked.size === 0} onClick={() => void send([...picked], target || null)}>
          Apply
        </button>
        {note ? (
          <span className="text-sm text-ok" role="status">
            {note}
          </span>
        ) : null}
      </div>
      <ErrorText error={error} />
      <table className="w-full rounded-xl border border-border bg-card text-sm" aria-label="Kitchen mapping">
        <thead>
          <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
            <th className="w-10 px-3 py-2">
              <input type="checkbox" className="h-4 w-4" aria-label="Tick all shown" checked={allPicked} onChange={(e) => setPicked((s) => { const n = new Set(s); for (const i of shown) if (e.target.checked) n.add(i.id); else n.delete(i.id); return n; })} />
            </th>
            <th className="px-3 py-2">Dish</th>
            <th className="px-3 py-2">Category</th>
            <th className="px-3 py-2">Kitchen</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {shown.map((i) => {
            const fromCategory = stationName(categoryOf(i.categoryId)?.stationId ?? null);
            return (
              <tr key={i.id} className={i.active ? '' : 'opacity-50'}>
                <td className="px-3 py-2">
                  <input type="checkbox" className="h-4 w-4" aria-label={`Tick ${i.name}`} checked={picked.has(i.id)} onChange={(e) => toggle(i.id, e.target.checked)} />
                </td>
                <td className="px-3 py-2">
                  <span className="flex items-center gap-2 font-semibold">
                    <DishPhoto name={i.image} label={i.name} className="h-8 w-8 shrink-0 rounded-md text-sm" />
                    <VegMark veg={i.veg} />
                    {i.name}
                  </span>
                </td>
                <td className="px-3 py-2 text-muted-foreground">{categoryOf(i.categoryId)?.name ?? '?'}</td>
                <td className="px-3 py-2">
                  <select
                    className={`input h-9 w-56 ${effective(i) ? '' : 'border-danger'}`}
                    value={i.stationId ?? ''}
                    disabled={busy}
                    aria-label={`Kitchen for ${i.name}`}
                    onChange={(e) => void send([i.id], e.target.value || null)}
                  >
                    <option value="">{fromCategory ? `Category’s (${fromCategory})` : 'Not set'}</option>
                    {catalog.stations.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {shown.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">No dishes match.</p> : null}
    </>
  );
}
