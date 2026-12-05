// What DinePOS publishes to the order hub (PUT /v1/pos/menu, contract `PublishedMenu`) and how it prices an online
// order itself before accepting (P4-06). Pure apart from reading the menu and settings.
import { createHash } from 'node:crypto';
import { calculateBill, channelLists, deliveryChargesFor, channelPrice, FULFILMENT_CHANNELS, FULFILMENTS, fulfilmentOffered, fulfilmentPrice, ownFulfilmentPrice, type FulfilmentChannel, type FulfilmentMode, isPlatformOrder, ONLINE_COMBO_GROUP, ONLINE_COMBO_OPTION, pickCombo, SALES_CHANNELS, type HubOrder, type MenuSnapshot, type MenuSync, type OnlineSettings, type OutletConfig, type SalesChannel, type Serviceability } from '@dinepos/shared';
import { PosError } from '../core/errors.js';
import type { Db } from '../db/connection.js';
import { getMenu } from '../queries/menu.js';

/** A dish with sizes is published once per size: "<itemId>:<variantId>" (product owner, 2026-11-03). */
export const onlineItemId = (itemId: string, variantId: string | null) => (variantId ? `${itemId}:${variantId}` : itemId);
export function parseOnlineItemId(id: string): { itemId: string; variantId: string | null } {
  const [itemId, variantId] = id.split(':');
  return { itemId: itemId!, variantId: variantId ?? null };
}

export interface PublishedMenuBody {
  storeName: string;
  categories: Array<{ id: string; name: string; sort: number }>;
  items: Array<{
    id: string;
    categoryId: string | null;
    name: string;
    /** For guests (contract `MenuItem.description`); Swiggy wants it on thalis and combos, and the meat named. */
    description?: string;
    price: number;
    unit: string;
    isVeg: boolean;
    rateBp: number;
    cessBp: number;
    priceIncludesTax: boolean;
    modifierGroupIds: string[];
    available: boolean;
    channels: SalesChannel[];
    /** The dish's photo ("<sha256>.webp"), served by the hub once the connector uploaded it. */
    image: string | null;
    /** Menu on/off: channels the dish is switched off on (shown sold out there), the rest still sell it (contract `MenuItem.soldOutOn`). */
    soldOutOn?: SalesChannel[];
    /** Menu sync: a channel's own price for it when that channel does not sell at the POS price (contract `MenuItem.prices`). */
    prices?: Partial<Record<SalesChannel, number>>;
    /** Website and app: ways of ordering it is not offered for there (contract `MenuItem.notFor`). Absent: both. */
    notFor?: Partial<Record<FulfilmentChannel, FulfilmentMode[]>>;
    /** Website and app: its own pickup / delivery price there (contract `MenuItem.fulfilmentPrices`); else `prices`. */
    fulfilmentPrices?: Partial<Record<FulfilmentChannel, Partial<Record<FulfilmentMode, number>>>>;
  }>;
  modifierGroups: Array<{ id: string; name: string; minSelect: number; maxSelect: number; modifiers: Array<{ id: string; name: string; price: number }> }>;
  roundToRupee: boolean;
  feeTax: { rateBp: number; cessBp: number; priceIncludesTax: boolean } | null;
  options: {
    acceptMode: 'manual' | 'auto';
    acceptTimeoutMin: number;
    channels: Omit<OnlineSettings['channels'], 'ownly'> & { ownly?: boolean };
    ownlyPrepMinutes?: number;
    fulfilment: { pickup: boolean; delivery: boolean };
    payments: { online: boolean; cod: boolean };
  };
  serviceability: Omit<Serviceability, 'hours'> & { hours: Record<'0' | '1' | '2' | '3' | '4' | '5' | '6', Array<{ open: string; close: string }>> };
}

/** The base menu (no area price list: online orders have no table) as the hub wants it, and its hash. */
export function publishedMenu(db: Db, settings: OnlineSettings, cfg: OutletConfig): { body: PublishedMenuBody; hash: string } {
  const menu = getMenu(db) as MenuSnapshot;
  const sync = cfg['online.menuSync'];
  const { ownly, ...existingChannels } = settings.channels;
  // each dish is sold on the channels switched on that list it (menu sync; Swiggy / Zomato too, P6-06: the hub sends this
  // menu to UrbanPiper, so platform orders come back with these ids), at each channel's own price
  const on = SALES_CHANNELS.filter((c) => settings.channels[c]);
  const items: PublishedMenuBody['items'] = [];
  for (const i of menu.items) {
    const channels = on.filter((c) => channelLists(sync[c], i.id));
    // menu on/off: off on a channel = sold out there only (the dish stays listed, so the platforms keep it)
    const soldOutOn = channels.filter((c) => (i.offChannels ?? []).includes(c));
    const comboGroupIds = (i.combo ?? []).filter((g) => !g.fixed).map((g) => `${ONLINE_COMBO_GROUP}${g.id}`);
    const base = { categoryId: i.categoryId, ...(i.description ? { description: i.description } : {}), unit: 'nos', isVeg: i.veg, rateBp: i.taxRateBp, cessBp: 0, priceIncludesTax: false, modifierGroupIds: [...i.addonGroupIds, ...comboGroupIds], available: i.available, channels, image: i.image ?? null, ...(soldOutOn.length ? { soldOutOn } : {}) };
    const sized = i.variants.length === 0 ? [{ id: i.id, name: i.name, price: i.pricePaise }] : i.variants.map((v) => ({ id: onlineItemId(i.id, v.id), name: `${i.name} (${v.name})`, price: v.pricePaise }));
    for (const s of sized) {
      const prices = channelPrices(sync, channels, s.id, s.price);
      const ways = fulfilmentOf(sync, channels, s.id);
      items.push({ ...base, ...s, ...(prices ? { prices } : {}), ...ways });
    }
  }
  const body: PublishedMenuBody = {
    storeName: cfg['outlet.name'],
    categories: menu.categories.map((c, i) => ({ id: c.id, name: c.name, sort: i })),
    items,
    modifierGroups: [
      ...menu.addonGroups.map((g) => ({ id: g.id, name: g.name, minSelect: g.minSelect, maxSelect: g.maxSelect, modifiers: g.addons.map((a) => ({ id: a.id, name: a.name, price: a.pricePaise })) })),
      // combos (2026-12-01): each choice group is an option group of the combo; an option is a dish at its extra price
      ...menu.items.flatMap((i) =>
        (i.combo ?? [])
          .filter((g) => !g.fixed)
          .map((g) => ({
            id: `${ONLINE_COMBO_GROUP}${g.id}`,
            name: g.name,
            minSelect: g.minSelect,
            maxSelect: g.maxSelect,
            modifiers: g.options.map((o) => ({ id: `${ONLINE_COMBO_OPTION}${o.id}`, name: o.qty > 1 ? `${o.qty} x ${o.name}` : o.name, price: o.extraPaise })),
          })),
      ),
    ],
    roundToRupee: cfg['bill.roundOffStep'] === 100,
    feeTax: settings.feeTaxBp === null ? null : { rateBp: settings.feeTaxBp, cessBp: 0, priceIncludesTax: false },
    options: {
      acceptMode: settings.acceptMode,
      acceptTimeoutMin: settings.acceptTimeoutMin,
      channels: { ...existingChannels, ...(ownly ? { ownly } : {}) },
      ...(ownly ? { ownlyPrepMinutes: settings.prepMinutes } : {}),
      fulfilment: settings.fulfilment,
      payments: settings.payments,
    },
    serviceability: { ...settings.serviceability, hours: Object.fromEntries(Object.entries(settings.serviceability.hours).map(([d, s]) => [d, s])) as PublishedMenuBody['serviceability']['hours'] },
  };
  return { body, hash: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
}

/** The channels that sell this dish (or size) at their own price, and that price; undefined when all use the POS price. */
/** Website and app: pickup / delivery not offered, and own pickup / delivery prices (menu sync `fulfilment`). */
function fulfilmentOf(sync: MenuSync, channels: readonly SalesChannel[], id: string): Pick<PublishedMenuBody['items'][number], 'notFor' | 'fulfilmentPrices'> {
  const notFor: Partial<Record<FulfilmentChannel, FulfilmentMode[]>> = {};
  const fulfilmentPrices: Partial<Record<FulfilmentChannel, Partial<Record<FulfilmentMode, number>>>> = {};
  for (const c of FULFILMENT_CHANNELS) {
    if (!channels.includes(c)) continue;
    const off = FULFILMENTS.filter((m) => !fulfilmentOffered(sync[c], id, m));
    if (off.length) notFor[c] = off;
    const own = Object.fromEntries(FULFILMENTS.flatMap((m) => {
      const p = ownFulfilmentPrice(sync[c], id, m);
      return p === undefined ? [] : [[m, p]];
    }));
    if (Object.keys(own).length) fulfilmentPrices[c] = own;
  }
  return { ...(Object.keys(notFor).length ? { notFor } : {}), ...(Object.keys(fulfilmentPrices).length ? { fulfilmentPrices } : {}) };
}

function channelPrices(sync: MenuSync, channels: readonly SalesChannel[], id: string, posPrice: number): Partial<Record<SalesChannel, number>> | undefined {
  const out: Partial<Record<SalesChannel, number>> = {};
  for (const c of channels) {
    const p = channelPrice(id, posPrice, sync[c]);
    if (p !== posPrice) out[c] = p;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Delivery and packaging charges for an order. Website / app: from this store's own settings (contract `quote`, by the
 * hub's distance, or the map area / PIN code list the address is in). Swiggy / Zomato (P6-06): the platform's own charges as the hub sent them; there is no distance (the
 * platform's rider delivers, or it already checked the address), so no band is looked up.
 */
export function feesFor(order: Pick<HubOrder, 'channel' | 'fulfilment' | 'distanceKm' | 'deliveryFee' | 'packagingFee'> & Partial<Pick<HubOrder, 'location' | 'address'>>, itemsTotal: number, s: Serviceability): { deliveryFee: number; packagingFee: number; problem: string | null } {
  if (isPlatformOrder(order)) return { deliveryFee: order.deliveryFee, packagingFee: order.packagingFee, problem: null };
  if (order.fulfilment === 'PICKUP') return { deliveryFee: 0, packagingFee: s.packagingFee, problem: null };
  // by the store's delivery mode: the distance band, the map area holding the delivery point, or the address's PIN code list
  const zone = deliveryChargesFor(s, { distanceKm: order.distanceKm, location: order.location ?? null, pincode: order.address?.pincode ?? null });
  if (!zone) return { deliveryFee: 0, packagingFee: s.packagingFee, problem: 'The delivery address is outside the delivery area now.' };
  const free = zone.freeDeliveryAbove !== null && itemsTotal >= zone.freeDeliveryAbove;
  return { deliveryFee: free ? 0 : zone.deliveryFee, packagingFee: s.packagingFee, problem: null };
}

export interface PricedLine {
  itemId: string;
  variantId: string | null;
  name: string;
  qty: number;
  unitPricePaise: number;
  taxRateBp: number;
  addons: Array<{ addonId: string; name: string; qty: number; pricePaise: number }>;
  note: string | null;
  /** A combo: the options chosen online (its fixed dishes come by themselves). Its extras are in unitPricePaise. */
  combo: string[];
}

/**
 * The order priced from DinePOS's own menu (the bill is the legal record; the hub's total is what the customer was
 * shown). Fee lines carry the outlet's fee GST. `differs` = the DinePOS total is not the customer's.
 */
export function priceOnlineOrder(db: Db, order: HubOrder, settings: OnlineSettings, cfg: OutletConfig): { lines: PricedLine[]; fees: Array<{ kind: 'delivery' | 'packaging'; name: string; pricePaise: number; taxRateBp: number }>; totalPaise: number; differs: boolean; problem: string | null } {
  const menu = getMenu(db) as MenuSnapshot;
  const byId = new Map(menu.items.map((i) => [i.id, i]));
  const addonById = new Map(menu.addonGroups.flatMap((g) => g.addons).map((a) => [a.id, a]));
  const lines: PricedLine[] = [];
  for (const l of order.lines) {
    const { itemId, variantId } = parseOnlineItemId(l.itemId);
    const item = byId.get(itemId);
    const variant = variantId ? item?.variants.find((v) => v.id === variantId) : undefined;
    if (!item || (variantId && !variant)) throw new PosError('INVALID_STATE', `${l.name} is no longer on the menu. Reject the order, or ask the guest.`, { itemId: l.itemId });
    if (l.qtyMilli % 1000 !== 0) throw new PosError('INVALID_STATE', `${l.name}: part quantities are not sold here.`, { itemId: l.itemId });
    const combo = l.modifiers.filter((m) => m.id.startsWith(ONLINE_COMBO_OPTION)).map((m) => m.id.slice(ONLINE_COMBO_OPTION.length));
    let comboExtra = 0;
    if (item.combo || combo.length) {
      const pick = item.combo ? pickCombo(item.combo, combo) : { problem: `${l.name} is no longer a combo.` };
      if ('problem' in pick) throw new PosError('INVALID_STATE', `${l.name}: ${pick.problem} The combo changed since the order was placed. Reject the order, or ask the guest.`, { itemId: l.itemId });
      comboExtra = pick.extraPaise;
    }
    const addons = l.modifiers.filter((m) => !m.id.startsWith(ONLINE_COMBO_OPTION)).map((m) => {
      const a = addonById.get(m.id);
      if (!a) throw new PosError('INVALID_STATE', `The option ${m.name} for ${l.name} is no longer on the menu.`, { addonId: m.id });
      return { addonId: a.id, name: a.name, qty: 1, pricePaise: a.pricePaise };
    });
    // the channel's price (menu sync), as the customer was charged: the bill matches what they pay. Website and app:
    // the pickup / delivery price when the dish has its own there
    const sync = cfg['online.menuSync'][order.channel];
    const pos = variant?.pricePaise ?? item.pricePaise;
    const unitPricePaise = order.channel === 'website' || order.channel === 'app' ? fulfilmentPrice(l.itemId, pos, sync, order.fulfilment) : channelPrice(l.itemId, pos, sync);
    lines.push({ itemId, variantId, name: variant ? `${item.name} (${variant.name})` : item.name, qty: l.qtyMilli / 1000, unitPricePaise: unitPricePaise + comboExtra, taxRateBp: item.taxRateBp, addons, note: l.note, combo });
  }
  const itemsCalc = calculateBill(
    lines.map((l, i) => ({ id: String(i), qty: l.qty, unitPricePaise: l.unitPricePaise, taxRateBp: l.taxRateBp, addons: l.addons })),
    { pricingMode: 'exclusive', roundOffStep: 0 },
  );
  const { deliveryFee, packagingFee, problem } = feesFor(order, itemsCalc.total, settings.serviceability);
  const fees: Array<{ kind: 'delivery' | 'packaging'; name: string; pricePaise: number; taxRateBp: number }> = [];
  if ((deliveryFee > 0 || packagingFee > 0) && settings.feeTaxBp === null) throw new PosError('INVALID_STATE', 'Set the GST rate for delivery and packaging charges in Settings › Online orders first.');
  if (deliveryFee > 0) fees.push({ kind: 'delivery', name: 'Delivery charge', pricePaise: deliveryFee, taxRateBp: settings.feeTaxBp! });
  if (packagingFee > 0) fees.push({ kind: 'packaging', name: 'Packaging charge', pricePaise: packagingFee, taxRateBp: settings.feeTaxBp! });
  const all = calculateBill(
    [
      ...lines.map((l, i) => ({ id: String(i), qty: l.qty, unitPricePaise: l.unitPricePaise, taxRateBp: l.taxRateBp, addons: l.addons })),
      ...fees.map((f) => ({ id: f.kind, qty: 1, unitPricePaise: f.pricePaise, taxRateBp: f.taxRateBp, addons: [] })),
    ],
    { pricingMode: 'exclusive', roundOffStep: cfg['bill.roundOffStep'], roundOffTie: cfg['bill.roundOffTie'] },
  );
  return { lines, fees, totalPaise: all.total, differs: all.total !== order.total, problem };
}
