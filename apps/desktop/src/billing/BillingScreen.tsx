import { formatINR, isCounterOrderType, newId, offTimeText, sellsFor, sellsOn, type MenuItem, type MenuSnapshot, type OrderItemSnapshot, type OrderSnapshot, type OutletConfig } from '@dinepos/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, HandPlatter, CreditCard, ArrowRightLeft, Ban, TruckElectric, DoorOpen, Flame, Merge, MoveRight, Printer, ReceiptText, Search, Split, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useScreen } from '../components/use-screen.js';
import { ApiError } from '../api/client.js';
import { useApp } from '../app-context.js';
import { HealthDots } from '../components/HealthDots.js';
import { UserBadge } from '../components/UserBadge.js';
import { isCounterOrder, orderTitle } from '../floor/counter-model.js';
import { CaptainPicker } from './CaptainPicker.js';
import { Cart } from './Cart.js';
import { firedByKot, firedMessage, hasChoices, needsChoices, resolveQuickEntry, visibleItems } from './menu-model.js';
import { FiredItemDialog } from './FiredItemDialog.js';
import { ModifierSheet, type SheetResult } from './ModifierSheet.js';
import { addOrMerge, changeBy, type LineCommand } from './order-lines.js';
import { Modal } from '../components/Modal.js';
import { PrintBillDialog } from './PrintBillDialog.js';
import { SettleDialog } from './SettleDialog.js';
import { AddonTenderView, addonTenderOptions, useAddonRegistrations } from '../addons/runtime.js';
import { SplitDialog } from './SplitDialog.js';
import { MenuItemTile, MenuViewSwitch, useMenuView } from './MenuItemTile.js';
import { ComboSheet } from './ComboSheet.js';
import { ReleaseTableDialog } from './ReleaseTableDialog.js';
import { TableActionsDialog, type TableAction } from './TableActionsDialog.js';
import { useOrderSession } from './useOrderSession.js';

/** The terminal's time zone: menu timings are in outlet time, and a terminal runs in the outlet's zone. */
const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** What a refused command was, for the "Table changed by …" banner (docs/05). */
const NOT_DONE: Record<string, string> = {
  PrintBill: 'The bill was not printed.',
  SplitBill: 'The bill was not split.',
  Settle: 'The payment was not taken.',
  VoidBill: 'The bill was not voided.',
  MoveTable: 'The table was not moved.',
  MergeTables: 'The tables were not merged.',
  TransferItems: 'The items were not moved.',
  ModifyFiredItem: 'The item was not changed.',
  CancelFiredItem: 'The item was not cancelled.',
  ReleaseTable: 'The table was not released.',
};

interface Toast {
  kind: 'ok' | 'error';
  text: string;
}

/**
 * Order / billing screen (docs/09 §2). Keyboard: type a code + Enter (Shift+Enter for options), F8 Order / Kitchen,
 * Alt+↑/↓ pick a held line, + / − its quantity, Delete removes it, Esc clears the search or goes back.
 */
export function BillingScreen({ orderId, onBack }: { orderId: string; onBack: () => void }) {
  const { api, pinRequest, can } = useApp();
  const queryClient = useQueryClient();
  const { session, order, error, changedElsewhere, dismissChange, conflict, dismissConflict } = useOrderSession(orderId);
  const areaId = order?.table?.areaId;
  // takeaway and delivery: that order type's prices (a dish's own price there, else dine-in)
  const counterType = isCounterOrderType(order?.type) ? order.type : null;
  const menuQuery = useQuery({
    queryKey: ['menu', areaId ?? counterType ?? 'default'],
    queryFn: () => api.get<MenuSnapshot>(`/v1/menu${areaId ? `?areaId=${areaId}` : counterType ? `?orderType=${counterType}` : ''}`),
    enabled: order !== null,
    staleTime: 60_000,
  });
  const menu = menuQuery.data && 'items' in menuQuery.data ? menuQuery.data : null;
  const configQuery = useQuery({ queryKey: ['config'], queryFn: () => api.get<OutletConfig>('/v1/config'), staleTime: 60_000 });

  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [sheet, setSheet] = useState<{ item: MenuItem; qty: number } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // a phone shows the menu or the order (tabs); a tablet or PC shows both side by side
  const [pane, setPane] = useState<'menu' | 'order'>('menu');
  const { compact, width } = useScreen();
  const [pending, setPending] = useState(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const [dialog, setDialog] = useState<'bill' | 'settle' | null>(null);
  const [changing, setChanging] = useState<OrderItemSnapshot | null>(null);
  const [tableAction, setTableAction] = useState<TableAction | null>(null);
  const [releasing, setReleasing] = useState(false);
  const [menuView, setMenuView] = useMenuView();
  const [splitting, setSplitting] = useState(false);
  // While a decision dialog is open, its commands go out on the version shown when it opened (docs/05, P2-07).
  const deciding = dialog !== null || splitting || tableAction !== null || changing !== null || releasing;
  const orderVersion = order?.version ?? null;
  const decidingRef = useRef(false);
  useEffect(() => {
    if (deciding && !decidingRef.current) session.holdDecision(orderVersion);
    if (!deciding && decidingRef.current) session.holdDecision(null);
    decidingRef.current = deciding;
  }, [deciding, orderVersion, session]);
  const [settledChange, setSettledChange] = useState<number | null>(null);
  // add-ons' other ways to pay in Settle (e.g. a card machine), and the one being used
  const addonRegs = useAddonRegistrations();
  const addonReg = (id: string) => addonRegs.find(([x]) => x === id)?.[1];
  const tenderOptions = addonTenderOptions(addonRegs, can);
  const [addonPay, setAddonPay] = useState<{ addonId: string; optionId: string } | null>(null);
  const searchBox = useRef<HTMLInputElement>(null);

  const activeCategory = categoryId ?? menu?.categories[0]?.id ?? null;
  const items = useMemo(() => (menu ? visibleItems(menu, activeCategory, query) : []), [menu, activeCategory, query]);
  // menu timings: dishes outside their times are greyed out; the clock re-checks them as times start and end
  const [clock, setClock] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  const offTime = (item: MenuItem) => (menu ? offTimeText(item, menu.categories, clock, TIME_ZONE) : null);
  const held = useMemo(() => order?.items.filter((i) => i.status === 'held') ?? [], [order]);
  const selected = held.find((i) => i.id === selectedId) ?? held.at(-1);
  const firedCount = order?.items.filter((i) => i.status === 'fired').length ?? 0;
  const printedBill = order?.state === 'billed' ? order.bills.find((b) => b.state === 'printed') : undefined;
  /** Parts of a split bill (printed or paid), in bill-number order; one part when not split. */
  const parts = order?.bills.filter((b) => b.state === 'printed' || b.state === 'settled') ?? [];
  const unpaidParts = order?.state === 'billed' ? parts.filter((b) => b.state === 'printed').length : 0;
  const canPrint = order?.state === 'open' && held.length === 0 && firedCount > 0 && configQuery.data !== undefined;
  /** Settings › Kitchen › Kitchen display: on, F8 says Kitchen; off (the default), F8 says Order. */
  const kdsOn = configQuery.data?.['kds.enabled'] === true;

  /** F9 on a printed bill reprints it (DUPLICATE, same number; a manager PIN when the role needs one). */
  const reprintBill = () => {
    if (!printedBill) return;
    void api.command<{ billNo: string }>('ReprintBill', { billId: printedBill.id }).then(
      (r) => setToast({ kind: 'ok', text: `Bill ${r.result.billNo} printed again (DUPLICATE).` }),
      (e: unknown) => setToast({ kind: 'error', text: e instanceof ApiError ? e.message : 'Could not reprint. Try again.' }),
    );
  };
  const reprintKot = (kotId: string, kotNo: number) => {
    const seq = order ? firedByKot(order.items, order.kots).find((k) => k.kotId === kotId)?.seq : undefined;
    void api.command('ReprintKOT', { kotId }).then(
      () => setToast({ kind: 'ok', text: `KOT ${seq ?? String(kotNo).padStart(4, '0')} printed again (DUPLICATE).` }),
      (e: unknown) => setToast({ kind: 'error', text: e instanceof ApiError ? e.message : 'Could not reprint. Try again.' }),
    );
  };

  const openBill = () => {
    if (canPrint) setDialog('bill');
    else if (printedBill) reprintBill();
    else if (held.length) setToast({ kind: 'error', text: kdsOn ? 'Send the new items to the kitchen (Kitchen) before printing the bill.' : 'Place the order (Order) before printing the bill.' });
    else setToast({ kind: 'error', text: 'Nothing to bill yet. Add items and place the order first.' });
  };
  const openSettle = () => {
    if (printedBill) setDialog('settle');
    else if (held.length || !firedCount) setToast({ kind: 'error', text: kdsOn ? 'Send the items to the kitchen (Kitchen), then print the bill (Bill) before taking the payment.' : 'Place the order (Order), then print the bill (Bill) before taking the payment.' });
    else setToast({ kind: 'error', text: 'Print the bill first (Bill).' });
  };

  const closeDialog = () => setDialog(null);


  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.kind === 'error' ? 6_000 : 3_000);
    return () => clearTimeout(t);
  }, [toast]);

  const run = (type: string, payload: unknown, done?: string): Promise<boolean> => track(() => session.run(type, payload), done);
  /** Cart changes decided on the latest order when their turn comes (quick taps build on each other). */
  const runLatest = (build: (o: OrderSnapshot) => LineCommand | null): Promise<boolean> => track(() => session.runLatest(build));
  const track = async (send: () => Promise<unknown>, done?: string): Promise<boolean> => {
    setPending((n) => n + 1);
    try {
      await send();
      if (done) setToast({ kind: 'ok', text: done });
      return true;
    } catch (e) {
      setToast({ kind: 'error', text: e instanceof ApiError ? e.message : 'Something went wrong. Try again.' });
      return false;
    } finally {
      setPending((n) => n - 1);
    }
  };

  /** The same item again (same size, add-ons, note, course) raises its held line instead of adding a new one. */
  const addLine = (item: MenuItem, r: Omit<SheetResult, 'addonIds'> & { addonIds?: string[] }) => {
    const line = { id: newId(), itemId: item.id, variantId: r.variantId, qty: r.qty, addons: (r.addonIds ?? []).map((addonId) => ({ addonId, qty: 1 })), note: r.note, course: r.course, ...(item.combo ? { combo: r.combo ?? [] } : {}) };
    setSelectedId(line.id);
    void runLatest((o) => {
      const cmd = addOrMerge(o, line);
      if (cmd.type === 'UpdateHeldItem') setSelectedId(cmd.payload.orderItemId);
      return cmd;
    });
  };

  /** Right-click a tile (menu.stock right): sold out / back on, for every terminal at once. */
  const toggleSoldOut = (item: MenuItem) => {
    if (!can('menu.stock', true)) return;
    if (item.stockOut) {
      setToast({ kind: 'error', text: `${item.name} is out of stock (${item.stockOut.join(', ')}). It comes back on when stock is added in Stock.` });
      return;
    }
    api
      .command('SetItemAvailability', { itemId: item.id, available: !item.available })
      .then(() => {
        setToast({ kind: 'ok', text: item.available ? `${item.name} marked sold out.` : `${item.name} is back on.` });
        return queryClient.invalidateQueries({ queryKey: ['menu'] });
      })
      .catch((e: unknown) => setToast({ kind: 'error', text: e instanceof ApiError ? e.message : 'Could not change it. Try again.' }));
  };

  const choose = (item: MenuItem, qty: number, forceSheet: boolean) => {
    if (!menu) return;
    if (item.stockOut) {
      setToast({ kind: 'error', text: `${item.name} is out of stock: ${item.stockOut.join(', ')} ran out.` });
      return;
    }
    if (!item.available) {
      setToast({ kind: 'error', text: `${item.name} is sold out.${can('menu.stock', true) ? ' Right-click it to put it back on.' : ''}` });
      return;
    }
    const closed = offTimeText(item, menu.categories, new Date(), TIME_ZONE);
    if (closed !== null) {
      setToast({ kind: 'error', text: `${item.name} is served ${closed} only.` });
      return;
    }
    if (counterType && !sellsFor(item, counterType)) {
      setToast({ kind: 'error', text: `${item.name} is not sold for ${counterType}.${can('menu.stock', true) ? ' Switch it on in Menu on/off.' : ''}` });
      return;
    }
    if (!sellsOn(item, 'pos')) {
      setToast({ kind: 'error', text: `${item.name} is switched off at the POS.${can('menu.stock', true) ? ' Switch it back on in Menu on/off.' : ''}` });
      return;
    }
    if (needsChoices(menu, item) || (forceSheet && hasChoices(menu, item))) setSheet({ item, qty });
    else addLine(item, { variantId: null, qty, note: null, course: 1 });
  };

  const submitSearch = (shift: boolean) => {
    if (!menu) return;
    const quick = resolveQuickEntry(menu, query);
    const target = quick ?? (items.length === 1 ? { item: items[0]!, qty: 1 } : null);
    if (!target) {
      if (query.trim()) setToast({ kind: 'error', text: `No item for "${query.trim()}"` });
      return;
    }
    setQuery('');
    choose(target.item, target.qty, shift);
  };

  const fire = () => {
    if (held.length === 0) {
      setToast({ kind: 'error', text: kdsOn ? 'Nothing new to send to the kitchen.' : 'Nothing new to order. Add items first.' });
      return;
    }
    void session.run<{ kots: Array<{ kotNo: number }>; placed?: string[] }>('FireKOT', { all: true }).then(
      (r) => setToast({ kind: 'ok', text: firedMessage(r.result) }),
      (e: unknown) => setToast({ kind: 'error', text: e instanceof ApiError ? e.message : 'Could not send the KOT.' }),
    );
  };

  /** + / − apply to the line's quantity when sent, so quick presses add up. */
  const changeQty = (i: OrderItemSnapshot, qty: number) => {
    if (qty < 1) return;
    const delta = qty - i.qty;
    void runLatest((o) => changeBy(o, i.id, delta));
  };
  const remove = (i: OrderItemSnapshot) => void run('RemoveHeldItem', { orderItemId: i.id });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (sheet || dialog || changing || tableAction || releasing || splitting || settledChange !== null || pinRequest) return; // an open dialog owns the keyboard
      const inSearch = document.activeElement === searchBox.current;
      if (e.key === 'F8') {
        e.preventDefault();
        fire();
      } else if (e.key === 'F9') {
        e.preventDefault();
        openBill();
      } else if (e.key === 'F10') {
        e.preventDefault();
        openSettle();
      } else if (e.key === 'Escape') {
        if (query) setQuery('');
        else onBack();
      } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && held.length) {
        e.preventDefault();
        const idx = Math.max(0, held.findIndex((h) => h.id === selected?.id));
        const next = e.key === 'ArrowUp' ? Math.max(0, idx - 1) : Math.min(held.length - 1, idx + 1);
        setSelectedId(held[next]!.id);
      } else if (selected && (!inSearch || query === '') && (e.key === '+' || e.key === '-' || e.key === 'Delete')) {
        e.preventDefault();
        if (e.key === 'Delete') remove(selected);
        else changeQty(selected, selected.qty + (e.key === '+' ? 1 : -1));
      } else if (!inSearch && !e.ctrlKey && !e.altKey && !e.metaKey && /^[a-z0-9* ]$/i.test(e.key)) {
        searchBox.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Put the cursor in the search box once, when the order and menu have loaded.
  const ready = order !== null && menu !== null;
  const focusedOnce = useRef(false);
  useEffect(() => {
    if (ready && !focusedOnce.current) {
      focusedOnce.current = true;
      searchBox.current?.focus();
    }
  }, [ready]);

  if (error && !order) {
    return (
      <div className="mx-auto mt-24 max-w-md text-center">
        <p role="alert" className="font-semibold">
          {error instanceof ApiError ? error.message : 'Could not open this order.'}
        </p>
        <button className="btn mt-4" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" /> Back to floor
        </button>
      </div>
    );
  }
  if (!order || !menu) return <p className="mt-24 text-center text-muted-foreground">Opening order…</p>;

  const tableTitle = orderTitle(order);
  const counter = isCounterOrder(order); // takeaway / delivery from the floor: no table, no covers, nothing to move

  return (
    <div className="flex h-full flex-col">
      {/* the brand-coloured top bar, as on the floor; its buttons and the captain list stay light */}
      <header className="appbar flex-wrap gap-x-3 gap-y-2 py-2 short:min-h-12 short:py-1.5 lg:px-4 [&_.text-muted-foreground]:text-primary-foreground/80">
        {/* a phone: just the arrow (its name stays "Floor"), so the title and time fit on the first line */}
        <button className={`btn ${compact ? 'w-10 px-0' : ''}`} onClick={onBack} title="Back to the tables (Esc)" aria-label={compact ? 'Tables' : undefined}>
          <ArrowLeft className="h-5 w-5" /> {compact ? null : 'Tables'}
        </button>
        <h1 className="min-w-0 truncate font-display text-xl font-semibold" data-testid="order-title">
          {tableTitle}
        </h1>
        {/* a takeaway / delivery: who it is for (a table shows just its name) */}
        {counter ? <span className="min-w-0 truncate text-sm text-muted-foreground">{[order.customer?.name, order.customer?.phone].filter(Boolean).join(' · ') || 'Walk-in'}</span> : null}
        {order.customer?.address ? (
          <span className="flex max-w-xs items-center gap-1 truncate rounded-full bg-card px-3 py-1 text-xs font-semibold text-foreground" title={order.customer.address} data-testid="delivery-address">
            <TruckElectric className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">{order.customer.address}</span>
          </span>
        ) : null}
        {!counter && (order.state === 'open' || order.state === 'billed') ? <CaptainPicker order={order} disabled={!can('order.edit')} run={run} /> : null}
        {order.billRequest && order.state === 'open' ? (
          <span role="status" className="flex items-center gap-1 rounded-full bg-[var(--bill)] px-3 py-1 text-xs font-bold text-[var(--bill-ink)]" data-testid="bill-asked">
            <ReceiptText className="h-3.5 w-3.5" /> Bill asked{order.billRequest.byName ? ` by ${order.billRequest.byName}` : ''}
          </span>
        ) : null}
        {changedElsewhere ? (
          <button role="status" onClick={dismissChange} className="rounded-full bg-[var(--kot)] px-3 py-1 text-xs font-bold text-[var(--kot-ink)]">
            Updated on another terminal
          </button>
        ) : null}
        {order.state === 'open' || order.state === 'billed' ? (
          <div className={`flex flex-wrap gap-1 lg:ml-4 ${compact ? 'icon-only ml-auto [&_.btn]:h-10 max-[399px]:[&_.btn]:w-9' : ''}`} aria-label="Table actions">
            {!counter && can('table.move', true) ? (
              <button className="btn h-9" onClick={() => setTableAction('move')} data-shortcut="F2" title="Move to another table (F2)">
                <MoveRight className="h-4 w-4" /> Move
              </button>
            ) : null}
            {!counter && can('table.merge', true) ? (
              <button className="btn h-9" onClick={() => setTableAction('merge')} data-shortcut="F3" title="Merge tables (F3)">
                <Merge className="h-4 w-4" /> Merge
              </button>
            ) : null}
            {order.state === 'billed' && can('bill.split', true) && order.bills.every((b) => b.state !== 'settled' && b.paidPaise === 0) ? (
              <button className="btn h-9" onClick={() => setSplitting(true)} data-shortcut="F4" title="Split the bill (F4)">
                <Split className="h-4 w-4" /> Split bill
              </button>
            ) : null}
            {!counter && can('item.transfer', true) ? (
              <button className="btn h-9" onClick={() => setTableAction('items')} data-shortcut="F5" title="Move items to another table (F5)" disabled={order.items.every((i) => i.status === 'cancelled')}>
                <ArrowRightLeft className="h-4 w-4" /> Move items
              </button>
            ) : null}
            {order.state === 'open' && (order.table || counter) && order.bills.length === 0 && order.items.every((i) => i.status !== 'fired') && can('order.create', true) ? (
              <button className="btn h-9" onClick={() => setReleasing(true)} data-shortcut="F6" title={counter ? 'Nothing to bill: cancel this order (F6)' : 'Nothing to bill: free the table (F6)'}>
                {counter ? <Ban className="h-4 w-4" /> : <DoorOpen className="h-4 w-4" />} {counter ? 'Cancel order' : 'Release'}
              </button>
            ) : null}
          </div>
        ) : null}
        <div className={`ml-auto items-center gap-4 ${compact ? 'hidden' : 'flex'}`}>
          <HealthDots onBar />
          <UserBadge />
        </div>
      </header>
      {conflict ? (
        <div role="alert" data-testid="conflict-banner" className="flex items-start gap-3 border-b border-danger/40 bg-danger/10 px-5 py-3 text-sm">
          <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-danger" />
          <p className="flex-1">
            <span className="font-semibold">{NOT_DONE[conflict.type] ?? 'That was not done.'}</span> {conflict.message}
          </p>
          <button className="btn h-8 shrink-0" onClick={dismissConflict}>
            OK, I have checked
          </button>
        </div>
      ) : null}

      <div className={`border-b border-border bg-card ${compact ? 'flex' : 'hidden'}`} role="tablist" aria-label="Menu or order">
        {(['menu', 'order'] as const).map((p) => (
          <button key={p} role="tab" aria-selected={pane === p} onClick={() => setPane(p)} className={`flex-1 py-3 text-sm font-bold short:py-2 ${pane === p ? 'border-b-2 border-primary text-primary' : 'text-muted-foreground'}`}>
            {p === 'menu' ? 'Menu' : `Order${order.items.length ? ` · ${order.items.filter((i) => i.status !== 'cancelled').length}` : ''}${held.length ? ` (${held.length} to send)` : ''}`}
          </button>
        ))}
      </div>
      <div className="flex min-h-0 flex-1">
        <nav className={`w-44 shrink-0 overflow-y-auto border-r border-border bg-card p-2 ${compact ? 'hidden' : 'hidden lg:block'}`} aria-label="Categories">
          {menu.categories.map((c) => (
            <button
              key={c.id}
              className={`mb-1 block w-full rounded-lg px-3 py-2.5 text-left text-sm font-semibold ${!query && c.id === activeCategory ? 'bg-primary-strong text-primary-foreground' : 'hover:bg-secondary'}`}
              onClick={() => {
                setCategoryId(c.id);
                setQuery('');
              }}
            >
              {c.name}
            </button>
          ))}
        </nav>

        <main className={`min-w-0 flex-1 flex-col ${compact && pane === 'order' ? 'hidden' : 'flex'}`}>
          {/* phones and tablets in portrait: the categories as a row of chips */}
          <div className={`flex shrink-0 gap-2 overflow-x-auto border-b border-border px-3 py-2 short:py-1.5 ${compact ? '' : 'lg:hidden'}`} aria-label="Categories (row)">
            {menu.categories.map((c) => (
              <button
                key={c.id}
                className={`shrink-0 whitespace-nowrap rounded-full border px-4 py-2 text-sm font-semibold short:py-1.5 ${!query && c.id === activeCategory ? 'border-primary-strong bg-primary-strong text-primary-foreground' : 'border-border bg-card'}`}
                onClick={() => {
                  setCategoryId(c.id);
                  setQuery('');
                }}
              >
                {c.name}
              </button>
            ))}
          </div>
          <form
            className="flex items-center gap-2 border-b border-border px-3 py-2 short:py-1.5 lg:gap-3 lg:px-4 lg:py-3"
            onSubmit={(e) => {
              e.preventDefault();
            }}
          >
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <input
                ref={searchBox}
                className="input h-11 pl-10 text-base short:h-9"
                placeholder={compact ? 'Code or name, e.g. pt2' : 'Short code or name — e.g. pt2 then Enter (Shift+Enter for options)'}
                aria-label="Add item"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    submitSearch(e.shiftKey);
                  }
                }}
              />
            </div>
            <MenuViewSwitch view={menuView} onChange={setMenuView} iconsOnly={compact && width < 480} />
          </form>
          <div
            // auto-rows-max: rows keep their tiles' full height and the list scrolls. Without it a photo tile
            // (overflow-hidden, so its minimum height is 0) is squeezed to fit the screen and its name is cut off.
            className={`grid min-h-0 flex-1 auto-rows-max content-start gap-2 overflow-y-auto p-3 lg:p-4 ${menuView === 'photos' ? '[grid-template-columns:repeat(auto-fill,minmax(150px,1fr))] lg:[grid-template-columns:repeat(auto-fill,minmax(180px,1fr))]' : '[grid-template-columns:repeat(auto-fill,minmax(150px,1fr))] lg:[grid-template-columns:repeat(auto-fill,minmax(170px,1fr))]'}`}
            aria-label="Items"
          >
            {items.map((it) => (
              <MenuItemTile key={it.id} item={it} view={menuView} onChoose={() => choose(it, 1, true)} onToggleSoldOut={() => toggleSoldOut(it)} canMarkSoldOut={can('menu.stock', true)} offTime={offTime(it)} notFor={counterType && !sellsFor(it, counterType) ? counterType : null} />
            ))}
            {items.length === 0 ? <p className="text-sm text-muted-foreground">No matching items.</p> : null}
          </div>
        </main>

        <div className={`min-h-0 flex-col ${compact ? `w-full ${pane === 'menu' ? 'hidden' : 'flex'}` : 'flex w-[340px] shrink-0 lg:w-[380px]'}`}>
          <Cart
            order={order}
            selectedId={selected?.id ?? null}
            busy={pending > 0}
            onSelect={setSelectedId}
            onQty={changeQty}
            onRemove={remove}
            onChangeSent={order.state === 'open' || order.state === 'billed' ? setChanging : undefined}
            onReprintKot={reprintKot}
          />
          <div className={`grid w-full grid-cols-3 gap-2 border-t border-border bg-card p-3 ${compact ? '' : 'border-l'}`}>
            {/* Settings › Kitchen › "Kitchen display (KDS)": on, new items go to the screens; off (default), Order prints the KOT */}
            <button className="action-btn action-order" onClick={fire} data-testid="send-kitchen" title={kdsOn ? 'Send the new items to the kitchen (F8)' : 'Place the order (F8)'}>
              <span className="flex items-center gap-1.5">
                {kdsOn ? <Flame className="h-5 w-5" /> : <HandPlatter className="h-5 w-5" />} {kdsOn ? 'Kitchen' : 'Order'}
              </span>
              {held.length ? (
                <span className="absolute -right-1.5 -top-1.5 flex h-6 min-w-6 items-center justify-center rounded-full bg-card px-1.5 text-xs font-bold text-primary shadow ring-2 ring-primary" aria-label={`${held.length} new`}>
                  {held.length}
                </span>
              ) : null}
            </button>
            <button className="action-btn action-bill" onClick={openBill} title={printedBill ? 'Print the bill again (F9)' : 'Print the bill (F9)'}>
              <span className="flex items-center gap-1.5">
                <Printer className="h-5 w-5" /> Bill
              </span>
            </button>
            <button className="action-btn action-settle" onClick={openSettle} title="Take the payment (F10)">
              <span className="flex items-center gap-1.5">
                <CreditCard className="h-5 w-5" /> Pay
              </span>
            </button>
          </div>
        </div>
      </div>

      {toast ? (
        <div role={toast.kind === 'error' ? 'alert' : 'status'} className={`fixed bottom-24 left-1/2 -translate-x-1/2 rounded-full px-5 py-2.5 text-sm font-semibold shadow-lg ${toast.kind === 'error' ? 'bg-danger text-white' : 'bg-foreground text-background'}`}>
          {toast.text}
        </div>
      ) : null}

      {dialog === 'bill' && configQuery.data ? (
        <PrintBillDialog
          order={order}
          config={configQuery.data}
          session={session}
          onClose={closeDialog}
          onDone={(billNo, warning) => {
            setDialog(null);
            setToast(warning ? { kind: 'error', text: `${billNo} saved. ${warning}` } : { kind: 'ok', text: `Bill ${billNo} printed. Tap Pay to take the payment.` });
          }}
        />
      ) : null}
      {splitting ? <SplitDialog order={order} onClose={() => setSplitting(false)} run={run} /> : null}
      {tableAction ? <TableActionsDialog action={tableAction} order={order} onClose={() => setTableAction(null)} run={run} /> : null}
      {releasing ? <ReleaseTableDialog order={order} onClose={() => setReleasing(false)} run={run} onDone={onBack} /> : null}
      {changing ? <FiredItemDialog item={changing} onClose={() => setChanging(null)} run={run} /> : null}
      {dialog === 'settle' && printedBill ? (
        <SettleDialog
          billNo={`${printedBill.billNoText ?? 'bill'}${parts.length > 1 ? ` (part ${parts.indexOf(printedBill) + 1} of ${parts.length})` : ''}`}
          totalPaise={printedBill.totalPaise}
          settle={async (tenders) => (await session.run<{ changePaise: number }>('Settle', { billId: printedBill.id, tenders })).result.changePaise}
          onClose={closeDialog}
          onDone={(change) => {
            setDialog(null);
            setSettledChange(change);
          }}
          others={tenderOptions.map((o) => ({
            key: `${o.addonId}:${o.id}`,
            label: o.label,
            onPick: () => {
              setDialog(null);
              setAddonPay({ addonId: o.addonId, optionId: o.id });
            },
          }))}
        />
      ) : null}
      {addonPay && printedBill && addonReg(addonPay.addonId) ? (
        <AddonTenderView
          id={addonPay.addonId}
          reg={addonReg(addonPay.addonId)!}
          optionId={addonPay.optionId}
          bill={{ id: printedBill.id, orderId: order.id, billNo: printedBill.billNoText ?? 'bill', totalPaise: printedBill.totalPaise }}
          nav={{ openOrder: () => undefined, back: onBack }}
          onClose={() => {
            setAddonPay(null);
          }}
          onPaid={() => {
            setAddonPay(null);
            void queryClient.invalidateQueries({ queryKey: ['order', orderId] });
            setSettledChange(0);
          }}
        />
      ) : null}
      {settledChange !== null ? (
        <Modal title={unpaidParts > 0 ? 'Part paid' : 'Bill paid'} onClose={unpaidParts > 0 ? () => setSettledChange(null) : onBack}>
          <div className="text-center">
            {settledChange > 0 ? (
              <>
                <p className="text-sm text-muted-foreground">Change to return</p>
                <p className="my-2 text-4xl font-bold tabular-nums" data-testid="change-due">{formatINR(settledChange)}</p>
              </>
            ) : (
              <p className="my-2 text-lg font-semibold">{unpaidParts > 0 ? 'Paid in full.' : counter ? `Paid in full. ${tableTitle} is closed.` : 'Paid in full. The table is free.'}</p>
            )}
            {unpaidParts > 0 ? (
              <>
                <p className="text-sm text-muted-foreground">
                  {unpaidParts} more part{unpaidParts === 1 ? '' : 's'} to pay.
                </p>
                <button
                  data-autofocus
                  className="btn btn-primary mt-4 w-full"
                  onClick={() => {
                    setSettledChange(null);
                    setDialog('settle');
                  }}
                >
                  Pay next part
                </button>
              </>
            ) : (
              <button data-autofocus className="btn btn-primary mt-4 w-full" onClick={onBack}>
                Back to floor
              </button>
            )}
          </div>
        </Modal>
      ) : null}
      {sheet?.item.combo ? (
        <ComboSheet
          item={sheet.item}
          initialQty={sheet.qty}
          onClose={() => {
            setSheet(null);
            searchBox.current?.focus();
          }}
          onAdd={(r) => {
            addLine(sheet.item, r);
            setSheet(null);
            searchBox.current?.focus();
          }}
        />
      ) : sheet ? (
        <ModifierSheet
          menu={menu}
          item={sheet.item}
          initialQty={sheet.qty}
          onClose={() => {
            setSheet(null);
            searchBox.current?.focus();
          }}
          onAdd={(r) => {
            addLine(sheet.item, r);
            setSheet(null);
            searchBox.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}
