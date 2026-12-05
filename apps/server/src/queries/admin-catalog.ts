// Everything the Settings screens edit, as stored (inactive items included). Needs the `admin` right.
import type { CounterOrderType, MenuComboGroup, MenuTimes, OrderTypeSetting } from '@dinepos/shared';
import { orderTypeSettingsByItem } from '../commands/order-type-menu-support.js';
import { timesByRef } from '../commands/menu-times-support.js';
import { combosByItem } from '../commands/combo-support.js';
import type { Db } from '../db/connection.js';

export interface AdminCatalog {
  areas: Array<{ id: string; name: string; sort: number; priceListId: string | null; taxProfileId: string | null }>;
  tables: Array<{ id: string; areaId: string; label: string; seats: number | null; layoutX: number | null; layoutY: number | null; status: 'active' | 'reserved' | 'blocked'; occupied: boolean }>;
  printers: Array<{
    id: string;
    name: string;
    transport: 'tcp' | 'usb' | 'usbdirect' | 'serial' | 'fake';
    host: string | null;
    port: number;
    windowsName: string | null;
    /** usbdirect: vendor:product[:serial]; serial: COM5[:baud]. */
    device: string | null;
    widthMm: 58 | 80;
    bitmapText: boolean;
    copies: number;
    cutter: boolean;
    backupPrinterId: string | null;
    role: 'kot' | 'bill' | 'both';
    profile: 'generic' | 'slow_buffer';
    active: boolean;
    drawer: boolean;
  }>;
  stations: Array<{ id: string; name: string; hasKds: boolean; printerIds: string[] }>;
  /** `times`: menu timings, null = all day. */
  categories: Array<{ id: string; name: string; parentId: string | null; stationId: string | null; sort: number; times: MenuTimes }>;
  addonGroups: Array<{ id: string; name: string; minSelect: number; maxSelect: number; addons: Array<{ id: string; name: string; pricePaise: number; description: string | null }> }>;
  items: Array<{
    id: string;
    categoryId: string;
    name: string;
    shortCode: string | null;
    veg: boolean;
    /** Egg dish (veg is false). */
    egg: boolean;
    description: string | null;
    basePricePaise: number;
    taxRateBp: number;
    hsnSac: string | null;
    stationId: string | null;
    available: boolean;
    active: boolean;
    sort: number;
    variants: Array<{ id: string; name: string; pricePaise: number; sort: number }>;
    addonGroupIds: string[];
    /** The dish's photo name, or null. */
    image: string | null;
    /** Menu timings, null = all day (its categories' apply too). */
    times: MenuTimes;
    /** A combo's groups, null for an ordinary dish. */
    combo: MenuComboGroup[] | null;
    /** Takeaway and delivery at the POS: sold or not, own prices (null: the dine-in price). */
    orderTypes: Record<CounterOrderType, OrderTypeSetting>;
  }>;
}

const group = <T, K extends string>(rows: T[], key: (r: T) => K) => {
  const m = new Map<K, T[]>();
  for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
  return m;
};

export function getAdminCatalog(db: Db): AdminCatalog {
  const catTimes = timesByRef(db, 'category');
  const itemTimes = timesByRef(db, 'item');
  const combos = combosByItem(db);
  const orderTypes = orderTypeSettingsByItem(db);
  const links = group(db.prepare('SELECT station_id, printer_id FROM station_printer ORDER BY printer_id').all() as Array<{ station_id: string; printer_id: string }>, (r) => r.station_id);
  const addons = group(
    db.prepare('SELECT id, group_id, name, price_paise, description FROM addon ORDER BY rowid').all() as Array<{ id: string; group_id: string; name: string; price_paise: number; description: string | null }>,
    (r) => r.group_id,
  );
  const variants = group(
    db.prepare('SELECT id, item_id, name, price_paise, sort FROM variant ORDER BY sort, rowid').all() as Array<{ id: string; item_id: string; name: string; price_paise: number; sort: number | null }>,
    (r) => r.item_id,
  );
  const itemGroups = group(db.prepare('SELECT item_id, group_id FROM item_addon_group ORDER BY rowid').all() as Array<{ item_id: string; group_id: string }>, (r) => r.item_id);

  return {
    areas: (db.prepare('SELECT * FROM area ORDER BY sort, name COLLATE NOCASE').all() as Array<{ id: string; name: string; sort: number | null; price_list_id: string | null; tax_profile_id: string | null }>).map(
      (a) => ({ id: a.id, name: a.name, sort: a.sort ?? 0, priceListId: a.price_list_id, taxProfileId: a.tax_profile_id }),
    ),
    tables: (
      db.prepare('SELECT * FROM dining_table ORDER BY label COLLATE NOCASE').all() as Array<{
        id: string;
        area_id: string;
        label: string;
        seats: number | null;
        layout_x: number | null;
        layout_y: number | null;
        status: 'active' | 'reserved' | 'blocked';
        open_order_id: string | null;
      }>
    ).map((t) => ({ id: t.id, areaId: t.area_id, label: t.label, seats: t.seats, layoutX: t.layout_x, layoutY: t.layout_y, status: t.status, occupied: t.open_order_id !== null })),
    printers: (
      db.prepare('SELECT * FROM printer ORDER BY name COLLATE NOCASE').all() as Array<{
        id: string;
        name: string;
        transport: 'tcp' | 'usb' | 'usbdirect' | 'serial' | 'fake';
        host: string | null;
        port: number | null;
        windows_name: string | null;
        device: string | null;
        width_mm: number;
        bitmap_text: number;
        copies: number;
        cutter: number;
        backup_printer_id: string | null;
        role: 'kot' | 'bill' | 'both';
        profile: 'generic' | 'slow_buffer';
        active: number;
        drawer: number;
      }>
    ).map((p) => ({
      id: p.id,
      name: p.name,
      transport: p.transport,
      host: p.host,
      port: p.port ?? 9100,
      windowsName: p.windows_name,
      device: p.device,
      widthMm: p.width_mm === 58 ? 58 : 80,
      bitmapText: p.bitmap_text === 1,
      copies: p.copies,
      cutter: p.cutter === 1,
      backupPrinterId: p.backup_printer_id,
      role: p.role,
      profile: p.profile,
      active: p.active === 1,
      drawer: p.drawer === 1,
    })),
    stations: (db.prepare('SELECT id, name, has_kds FROM station ORDER BY name COLLATE NOCASE').all() as Array<{ id: string; name: string; has_kds: number }>).map((s) => ({
      id: s.id,
      name: s.name,
      hasKds: s.has_kds === 1,
      printerIds: (links.get(s.id) ?? []).map((l) => l.printer_id),
    })),
    categories: (db.prepare('SELECT * FROM category ORDER BY sort, name COLLATE NOCASE').all() as Array<{ id: string; name: string; parent_id: string | null; station_id: string | null; sort: number | null }>).map(
      (c) => ({ id: c.id, name: c.name, parentId: c.parent_id, stationId: c.station_id, sort: c.sort ?? 0, times: catTimes.get(c.id) ?? null }),
    ),
    addonGroups: (db.prepare('SELECT * FROM addon_group ORDER BY name COLLATE NOCASE').all() as Array<{ id: string; name: string; min_select: number | null; max_select: number | null }>).map(
      (g) => ({
        id: g.id,
        name: g.name,
        minSelect: g.min_select ?? 0,
        maxSelect: g.max_select ?? 1,
        addons: (addons.get(g.id) ?? []).map((a) => ({ id: a.id, name: a.name, pricePaise: a.price_paise, description: a.description })),
      }),
    ),
    items: (
      db.prepare('SELECT m.*, mi.image_name FROM menu_item m LEFT JOIN menu_item_image mi ON mi.item_id = m.id ORDER BY m.sort, m.name COLLATE NOCASE').all() as Array<{
        image_name: string | null;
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
        active: number;
        sort: number | null;
      }>
    ).map((i) => ({
      id: i.id,
      categoryId: i.category_id,
      name: i.name,
      shortCode: i.short_code,
      veg: i.veg === 1,
      egg: i.veg !== 1 && i.egg === 1,
      description: i.description,
      basePricePaise: i.base_price_paise,
      taxRateBp: i.tax_rate_bp,
      hsnSac: i.hsn_sac,
      stationId: i.station_id,
      available: i.available === 1,
      times: itemTimes.get(i.id) ?? null,
      combo: combos.get(i.id) ?? null,
      orderTypes: orderTypes.get(i.id) ?? { takeaway: { sold: true, prices: null }, delivery: { sold: true, prices: null } },
      active: i.active === 1,
      sort: i.sort ?? 0,
      variants: (variants.get(i.id) ?? []).map((v) => ({ id: v.id, name: v.name, pricePaise: v.price_paise, sort: v.sort ?? 0 })),
      addonGroupIds: (itemGroups.get(i.id) ?? []).map((l) => l.group_id),
      image: i.image_name,
    })),
  };
}
