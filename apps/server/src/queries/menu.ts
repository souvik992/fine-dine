import { ORDER_TYPE_PRICE_LIST_ID, type CounterOrderType, type MenuAddonGroup, type MenuChannel, type MenuItem, type MenuSnapshot, type MenuUnchanged, type PricingMode } from '@dinepos/shared';
import { currentMenuVersion } from '../commands/admin-support.js';
import { timesByRef } from '../commands/menu-times-support.js';
import { combosByItem } from '../commands/combo-support.js';
import { stockOutNames } from '../commands/stock-out-support.js';
import { PosError } from '../core/errors.js';
import type { Db } from '../db/connection.js';

interface ItemRow {
  id: string;
  category_id: string;
  name: string;
  short_code: string | null;
  veg: number;
  egg: number;
  description: string | null;
  base_price_paise: number;
  tax_rate_bp: number;
  hsn_sac: string | null;
  station_id: string | null;
  available: number;
  sort: number | null;
}

const opt = <T>(v: T | null): T | undefined => (v === null ? undefined : v);

export interface MenuQuery {
  areaId?: string;
  /** A takeaway or delivery order: prices from that order type's price list (the dish's own price there). */
  orderType?: CounterOrderType;
  since?: number;
}

/**
 * Active menu for the device's area (the area's price list overrides base and variant prices), or for a takeaway or
 * delivery order (that order type's price list).
 * With `since` equal to the current menu version the answer is `{ unchanged: true }`.
 */
export function getMenu(db: Db, q: MenuQuery = {}): MenuSnapshot | MenuUnchanged {
  const menuVersion = currentMenuVersion(db);
  if (q.since !== undefined && q.since === menuVersion) return { menuVersion, unchanged: true };

  let priceListId: string | null = null;
  let pricingMode: PricingMode | undefined;
  if (q.areaId) {
    const area = db
      .prepare('SELECT a.price_list_id, tp.pricing_mode FROM area a LEFT JOIN tax_profile tp ON tp.id = a.tax_profile_id WHERE a.id = ?')
      .get(q.areaId) as { price_list_id: string | null; pricing_mode: PricingMode | null } | undefined;
    if (!area) throw new PosError('NOT_FOUND', 'Area not found.', { areaId: q.areaId });
    priceListId = area.price_list_id;
    pricingMode = area.pricing_mode ?? 'exclusive';
  } else if (q.orderType) priceListId = ORDER_TYPE_PRICE_LIST_ID[q.orderType];
  const overrides = new Map<string, number>();
  if (priceListId) {
    const rows = db
      .prepare('SELECT item_id, variant_id, price_paise FROM price_list_entry WHERE price_list_id = ?')
      .all(priceListId) as Array<{ item_id: string; variant_id: string | null; price_paise: number }>;
    for (const r of rows) overrides.set(`${r.item_id}:${r.variant_id ?? ''}`, r.price_paise);
  }
  const price = (itemId: string, variantId: string | null, base: number) => overrides.get(`${itemId}:${variantId ?? ''}`) ?? base;

  const stations = (db.prepare('SELECT id, name, has_kds FROM station ORDER BY name COLLATE NOCASE').all() as Array<{ id: string; name: string; has_kds: number }>).map(
    (s) => ({ id: s.id, name: s.name, hasKds: s.has_kds === 1 }),
  );

  const combos = combosByItem(db);
  const catTimes = timesByRef(db, 'category');
  const itemTimes = timesByRef(db, 'item');
  const categories = (
    db.prepare('SELECT id, name, parent_id, station_id, sort FROM category ORDER BY sort, name COLLATE NOCASE').all() as Array<{
      id: string;
      name: string;
      parent_id: string | null;
      station_id: string | null;
      sort: number | null;
    }>
  ).map((c) => {
    const times = catTimes.get(c.id);
    return { id: c.id, name: c.name, parentId: opt(c.parent_id), stationId: opt(c.station_id), sort: c.sort ?? 0, ...(times ? { times } : {}) };
  });

  // Addons keep the order the owner entered them in (Mild, Medium, Hot), not alphabetical.
  const addonsByGroup = new Map<string, MenuAddonGroup['addons']>();
  for (const a of db.prepare('SELECT id, group_id, name, price_paise, description FROM addon ORDER BY rowid').all() as Array<{
    id: string;
    group_id: string;
    name: string;
    price_paise: number;
    description: string | null;
  }>) {
    addonsByGroup.set(a.group_id, [...(addonsByGroup.get(a.group_id) ?? []), { id: a.id, name: a.name, pricePaise: a.price_paise, ...(a.description ? { description: a.description } : {}) }]);
  }
  const addonGroups: MenuAddonGroup[] = (
    db.prepare('SELECT id, name, min_select, max_select FROM addon_group ORDER BY name COLLATE NOCASE').all() as Array<{
      id: string;
      name: string;
      min_select: number | null;
      max_select: number | null;
    }>
  ).map((g) => ({ id: g.id, name: g.name, minSelect: g.min_select ?? 0, maxSelect: g.max_select ?? 1, addons: addonsByGroup.get(g.id) ?? [] }));

  const variantsByItem = new Map<string, MenuItem['variants']>();
  for (const v of db.prepare('SELECT id, item_id, name, price_paise, sort FROM variant ORDER BY sort, name COLLATE NOCASE').all() as Array<{
    id: string;
    item_id: string;
    name: string;
    price_paise: number;
    sort: number | null;
  }>) {
    variantsByItem.set(v.item_id, [
      ...(variantsByItem.get(v.item_id) ?? []),
      { id: v.id, name: v.name, pricePaise: price(v.item_id, v.id, v.price_paise), sort: v.sort ?? 0 },
    ]);
  }
  const groupsByItem = new Map<string, string[]>();
  for (const l of db.prepare('SELECT item_id, group_id FROM item_addon_group ORDER BY group_id').all() as Array<{ item_id: string; group_id: string }>) {
    groupsByItem.set(l.item_id, [...(groupsByItem.get(l.item_id) ?? []), l.group_id]);
  }

  const offByItem = new Map<string, MenuChannel[]>();
  for (const o of db.prepare('SELECT item_id, channel FROM menu_item_channel_off ORDER BY channel').all() as Array<{ item_id: string; channel: MenuChannel }>) {
    offByItem.set(o.item_id, [...(offByItem.get(o.item_id) ?? []), o.channel]);
  }

  const stockOut = stockOutNames(db);
  const offTypes = new Map<string, CounterOrderType[]>();
  for (const o of db.prepare('SELECT item_id, order_type FROM menu_item_order_type_off ORDER BY order_type DESC').all() as Array<{ item_id: string; order_type: CounterOrderType }>) {
    offTypes.set(o.item_id, [...(offTypes.get(o.item_id) ?? []), o.order_type]);
  }
  const items: MenuItem[] = (
    db.prepare('SELECT m.*, mi.image_name FROM menu_item m LEFT JOIN menu_item_image mi ON mi.item_id = m.id WHERE m.active = 1 ORDER BY m.sort, m.name COLLATE NOCASE').all() as Array<ItemRow & { image_name: string | null }>
  ).map((i) => ({
    id: i.id,
    categoryId: i.category_id,
    name: i.name,
    shortCode: opt(i.short_code),
    veg: i.veg === 1,
    ...(i.veg !== 1 && i.egg === 1 ? { egg: true } : {}),
    ...(i.description ? { description: i.description } : {}),
    pricePaise: price(i.id, null, i.base_price_paise),
    taxRateBp: i.tax_rate_bp,
    hsnSac: opt(i.hsn_sac),
    stationId: opt(i.station_id),
    available: i.available === 1 && !stockOut.has(i.id),
    ...(i.available === 1 && stockOut.has(i.id) ? { stockOut: stockOut.get(i.id)! } : {}),
    offChannels: offByItem.get(i.id) ?? [],
    ...(offTypes.has(i.id) ? { offOrderTypes: offTypes.get(i.id)! } : {}),
    ...(itemTimes.get(i.id) ? { times: itemTimes.get(i.id)! } : {}),
    ...(combos.has(i.id) ? { combo: combos.get(i.id)! } : {}),
    sort: i.sort ?? 0,
    variants: variantsByItem.get(i.id) ?? [],
    addonGroupIds: groupsByItem.get(i.id) ?? [],
    ...(i.image_name ? { image: i.image_name } : {}),
  }));

  return { menuVersion, ...(q.areaId ? { areaId: q.areaId, pricingMode } : {}), stations, categories, addonGroups, items };
}
