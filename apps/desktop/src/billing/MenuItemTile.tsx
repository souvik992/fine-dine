import { formatINR, sellsOn, type MenuItem } from '@dinepos/shared';
import { Image, List } from 'lucide-react';
import { useState } from 'react';
import { DishPhoto } from '../components/DishPhoto.js';
import { VegMark } from '../components/VegMark.js';

export type MenuView = 'list' | 'photos';
const KEY = 'dinepos.menuView';

/** How the billing screen shows dishes, remembered on this terminal: the compact list (default) or with photos. */
export function useMenuView(): [MenuView, (v: MenuView) => void] {
  const [view, setView] = useState<MenuView>(() => {
    try {
      return localStorage.getItem(KEY) === 'photos' ? 'photos' : 'list';
    } catch {
      return 'list';
    }
  });
  const set = (v: MenuView) => {
    setView(v);
    try {
      localStorage.setItem(KEY, v);
    } catch {
      // not remembered (private profile): the choice still applies until the screen closes
    }
  };
  return [view, set];
}

/** `iconsOnly` (phones): the names stay for screen readers only, so the search box keeps its width. */
export function MenuViewSwitch({ view, onChange, iconsOnly = false }: { view: MenuView; onChange: (v: MenuView) => void; iconsOnly?: boolean }) {
  return (
    <div className="flex shrink-0 rounded-lg border border-border bg-card p-0.5" role="radiogroup" aria-label="Menu view">
      {(
        [
          ['list', List, 'List'],
          ['photos', Image, 'Photos'],
        ] as const
      ).map(([v, Icon, label]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={view === v}
          onClick={() => onChange(v)}
          className={`flex h-9 items-center gap-1.5 rounded-md px-3 text-sm font-semibold ${iconsOnly ? 'gap-0 px-2.5 text-[0px]' : ''} ${view === v ? 'bg-primary-strong text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'}`}
        >
          <Icon className="h-4 w-4" /> {label}
        </button>
      ))}
    </div>
  );
}

const priceText = (it: MenuItem) => (it.variants.length ? `from ${formatINR(Math.min(...it.variants.map((v) => v.pricePaise)))}` : formatINR(it.pricePaise));

/**
 * One dish on the billing screen: click adds it; right-click marks it sold out (when allowed). `offTime`: outside its
 * menu timings, when it is served ("07:00–11:00"); it is greyed out like a sold-out dish until its time comes.
 */
export function MenuItemTile({ item: it, view, onChoose, onToggleSoldOut, canMarkSoldOut, offTime = null, notFor = null }: { item: MenuItem; view: MenuView; onChoose: () => void; onToggleSoldOut: () => void; canMarkSoldOut: boolean; offTime?: string | null; notFor?: 'takeaway' | 'delivery' | null }) {
  const onHere = sellsOn(it, 'pos') && offTime === null && notFor === null;
  const common = {
    onClick: onChoose,
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      onToggleSoldOut();
    },
    title: it.stockOut ? `Out of stock: ${it.stockOut.join(', ')}` : !it.available ? 'Sold out' : notFor !== null ? `Not sold for ${notFor} (Settings › Menu or Menu on/off)` : offTime !== null ? `Served ${offTime}` : onHere ? (canMarkSoldOut ? 'Right-click: mark sold out' : undefined) : 'Switched off at the POS (Menu on/off)',
  };
  const soldOut =
    it.available && offTime !== null && notFor === null ? (
      <span className="rounded bg-secondary px-1.5 font-semibold text-foreground" data-testid="off-time">
        {offTime}
      </span>
    ) : (
      <span className="rounded bg-danger px-1.5 font-bold uppercase text-white">{!it.available ? (it.stockOut ? 'Out of stock' : 'Sold out') : notFor !== null && sellsOn(it, 'pos') ? `Not for ${notFor}` : 'Off at POS'}</span>
    );
  if (view === 'photos') {
    return (
      <button {...common} className={`flex flex-col overflow-hidden rounded-xl border border-border bg-card text-left hover:border-ring ${onHere ? '' : 'opacity-50'}`}>
        <span className="relative block aspect-[4/3] w-full shrink-0">
          <DishPhoto name={it.image} label={it.name} className="absolute inset-0 h-full w-full text-4xl" />
          {!onHere ? <span className="absolute left-2 top-2 text-xs">{soldOut}</span> : null}
        </span>
        <span className="flex flex-1 flex-col justify-between gap-1 p-2.5">
          <span className="flex items-start gap-2 text-sm font-semibold leading-snug">
            <VegMark veg={it.veg} egg={it.egg} />
            {it.name}
            {it.combo ? <span className="ml-auto rounded bg-primary/10 px-1 text-[10px] font-bold uppercase text-primary">Combo</span> : null}
          </span>
          <span className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="font-mono">{it.shortCode}</span>
            <span className="font-semibold tabular-nums text-foreground">{priceText(it)}</span>
          </span>
        </span>
      </button>
    );
  }
  return (
    <button {...common} className={`flex min-h-20 flex-col justify-between rounded-xl border border-border bg-card p-3 text-left hover:border-ring ${onHere ? '' : 'opacity-50'}`}>
      <span className="flex items-start gap-2 text-sm font-semibold">
        <VegMark veg={it.veg} egg={it.egg} />
        {it.name}
        {it.combo ? <span className="ml-auto rounded bg-primary/10 px-1 text-[10px] font-bold uppercase text-primary">Combo</span> : null}
      </span>
      <span className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
        {onHere ? <span className="font-mono">{it.shortCode}</span> : soldOut}
        <span className="font-semibold tabular-nums text-foreground">{priceText(it)}</span>
      </span>
    </button>
  );
}
