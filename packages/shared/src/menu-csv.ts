// Menu bulk upload (from TiffinPOS; sizes, add-on groups, descriptions and other POS exports 2026-12-05): a CSV or
// Excel sheet is checked row by row here, shown as a preview with the platforms' rules, and sent as one ImportMenu
// command (all rows or none). Dishes already on the menu (same code, else same name) are updated, others added.
// Pure: the server matches again against the database with matchMenuImport.
import { z } from 'zod';
import { parseRupees } from './money.js';
import { ulidSchema } from './schemas/envelope.js';

/** Offered as "Download template". Columns are matched by header name, in any order (other names: MENU_COLUMNS). */
export const MENU_CSV_TEMPLATE =
  [
    'name,category,price,gst,code,food_type,hsn,description,sizes,addon_groups',
    'Paneer Tikka,Starters,320,5,PT,veg,,"Cottage cheese marinated in spiced yoghurt, char-grilled. Serves 1.",,',
    'Chicken 65,Starters,340,5,C65,non-veg,,"Fried chicken bites with curry leaves and red chilli. Serves 1.",,',
    'Butter Chicken,Mains,,5,BC,non-veg,,"Tandoori chicken in a tomato and butter gravy.",Half:300|Full:520,',
    'Egg Curry,Mains,220,5,EC,egg,,"Two boiled eggs in an onion and tomato gravy.",,',
    'Fresh Lime Soda,Beverages,,5,FLS,veg,,,Sweet:120|Salted:120,',
  ].join('\r\n') + '\r\n';

/** The add-on groups file: one line per option; the group's min and max may be on its first line only. */
export const MENU_ADDON_CSV_TEMPLATE =
  [
    'group,min,max,option,price,description',
    'Spice level,1,1,Mild,0,Little chilli',
    'Spice level,1,1,Medium,0,',
    'Spice level,1,1,Hot,0,Green chilli and black pepper',
    'Extras,0,3,Extra cheese,40,',
    'Extras,0,3,Extra butter,30,',
  ].join('\r\n') + '\r\n';

export const MENU_CSV_MAX_ROWS = 1000;

/** GST rates a restaurant item can carry (basis points). */
export const ITEM_GST_RATES_BP = [0, 500, 1200, 1800, 2800] as const;

export const FOOD_TYPES = ['veg', 'egg', 'non-veg'] as const;
export type FoodType = (typeof FOOD_TYPES)[number];

const text80 = z.string().trim().min(1).max(80);
const paise = z.number().int().min(0).max(100_000_000_000);

export const importMenuItemSchema = z
  .object({
    name: text80,
    category: text80,
    /** null: set by the sizes (the lowest), or unchanged on a dish already on the menu that has sizes. */
    pricePaise: paise.nullable(),
    /** null: not given (5% for a new dish, unchanged otherwise). */
    taxRateBp: z.number().int().min(0).max(2800).nullable(),
    /** null: not given (none for a new dish, unchanged otherwise); same for foodType, hsnSac and description. */
    shortCode: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9]{1,8}$/)
      .transform((s) => s.toUpperCase())
      .nullable(),
    foodType: z.enum(FOOD_TYPES).nullable().default(null),
    /** Desktops before 2026-12-05 send this instead of foodType. */
    veg: z.boolean().optional(),
    hsnSac: z.string().trim().regex(/^\d{4,8}$/).nullable(),
    description: z.string().trim().max(500).nullable().default(null),
    /** Sizes (Half / Full): added, or their price updated, by name; sizes not listed are kept. */
    sizes: z.array(z.object({ name: text80, pricePaise: paise }).strict()).max(20).default([]),
    /** Add-on groups by name (on the menu or in this import); replaces the dish's groups. Empty: unchanged. */
    addonGroups: z.array(text80).max(10).default([]),
  })
  .strict()
  .transform(({ veg, ...i }) => ({ ...i, foodType: i.foodType ?? (veg === undefined ? null : veg ? 'veg' : 'non-veg') }))
  .refine((i) => i.pricePaise !== null || i.sizes.length > 0, { message: 'A price or sizes are needed', path: ['pricePaise'] });

export const importAddonGroupSchema = z
  .object({
    name: text80,
    minSelect: z.number().int().min(0).max(20),
    maxSelect: z.number().int().min(1).max(20),
    /** Added, or updated, by name; options not listed are kept. */
    addons: z
      .array(z.object({ name: text80, pricePaise: paise, description: z.string().trim().max(200).nullable().default(null) }).strict())
      .min(1)
      .max(50),
  })
  .strict()
  .refine((g) => g.minSelect <= g.maxSelect, { message: 'min cannot exceed max', path: ['minSelect'] });

export const importMenuSchema = z
  .object({
    /** Client-made id of the import, so a retried upload cannot add the items twice. */
    importId: ulidSchema,
    items: z.array(importMenuItemSchema).max(MENU_CSV_MAX_ROWS).default([]),
    addonGroups: z.array(importAddonGroupSchema).max(100).default([]),
  })
  .strict()
  .refine((p) => p.items.length + p.addonGroups.length > 0, { message: 'Nothing to import', path: ['items'] });

export type ImportMenuItem = z.output<typeof importMenuItemSchema>;
export type ImportMenuItemInput = z.input<typeof importMenuItemSchema>;
export type ImportAddonGroup = z.output<typeof importAddonGroupSchema>;
export type ImportMenuPayload = z.input<typeof importMenuSchema>;

export interface MenuCsvProblem {
  /** 1-based line in the file (the header is line 1). */
  row: number;
  message: string;
}

export interface MenuCsvResult {
  items: Array<ImportMenuItem & { row: number }>;
  errors: MenuCsvProblem[];
  /** Which header of the file was read as which field, and headers that were not used. */
  columns: Partial<Record<MenuField, string>>;
  ignored: string[];
}

export interface AddonCsvResult {
  groups: Array<ImportAddonGroup & { row: number }>;
  errors: MenuCsvProblem[];
  columns: Partial<Record<AddonField, string>>;
  ignored: string[];
}

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF, a UTF-8 BOM (Excel "CSV UTF-8"). Blank lines are skipped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // Excel "CSV UTF-8" starts with a BOM
  const endRow = () => {
    row.push(cur);
    cur = '';
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    row = [];
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch !== '"') cur += ch;
      else if (src[i + 1] === '"') {
        cur += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRow();
    } else cur += ch;
  }
  endRow();
  return rows;
}

/** "5", "5%", "12.0" → basis points, only for the GST slabs a restaurant item uses. */
function parseGst(raw: string): number | null {
  const t = raw.trim();
  // a spreadsheet's percent cell arrives as a fraction: 0.05 is 5%
  const frac = /^0?\.\d{1,4}$/.exec(t) ? Math.round(Number(t) * 10000) : null;
  const m = /^(\d{1,2})(?:\.0{1,2})?\s*%?$/.exec(t);
  if (frac === null && !m) return null;
  const bp = frac ?? Number(m![1]) * 100;
  return (ITEM_GST_RATES_BP as readonly number[]).includes(bp) ? bp : null;
}

/** Category names compare without capitals or extra spaces: "  hot   DRINKS " is "Hot Drinks". */
export const categoryKey = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();


/**
 * Header names other POS systems and spreadsheets use, compared without capitals, spaces or signs ("Item Name",
 * "Price (₹)", "Veg/Non-Veg", "HSN/SAC" all match). The first matching column is used.
 */
export const MENU_COLUMNS = {
  name: ['name', 'itemname', 'item', 'dishname', 'dish', 'title', 'productname', 'itemtitle'],
  category: ['category', 'categoryname', 'menucategory', 'itemcategory', 'maincategory'],
  price: ['price', 'itemprice', 'rate', 'mrp', 'baseprice', 'saleprice', 'sellingprice', 'pricers', 'priceinr', 'dineinprice'],
  gst: ['gst', 'gstrate', 'gstpercent', 'gstpercentage', 'tax', 'taxrate', 'taxpercent', 'taxpercentage'],
  code: ['code', 'shortcode', 'itemcode', 'sku', 'shortname'],
  foodType: ['foodtype', 'veg', 'vegnonveg', 'type', 'dietary', 'isveg', 'foodcategory', 'dietarytype'],
  hsn: ['hsn', 'hsncode', 'sac', 'hsnsac', 'saccode', 'hsnsaccode'],
  description: ['description', 'itemdescription', 'desc', 'details', 'itemdetails'],
  /** All sizes in one cell: "Half:300|Full:520". */
  sizes: ['sizes', 'options', 'variants', 'variations', 'sizeoptions'],
  /** One line per size (repeat the dish's name; the price column is that size's price). */
  size: ['size', 'variation', 'variant', 'variationname', 'variantname', 'sizename'],
  addonGroups: ['addongroups', 'addongroup', 'addongroupname', 'addongroupnames', 'modifiergroups', 'modifiergroup'],
} as const;
export type MenuField = keyof typeof MENU_COLUMNS;

export const ADDON_COLUMNS = {
  group: ['group', 'groupname', 'addongroup', 'addongroupname', 'modifiergroup', 'modifiergroupname', 'addoncategory'],
  option: ['option', 'optionname', 'addon', 'addonname', 'addonitem', 'modifier', 'modifiername', 'name', 'item', 'itemname'],
  price: ['price', 'optionprice', 'addonprice', 'rate', 'extraprice'],
  min: ['min', 'minselect', 'minimum', 'minchoices', 'minselection'],
  max: ['max', 'maxselect', 'maximum', 'maxchoices', 'maxselection'],
  description: ['description', 'desc', 'details', 'optiondescription'],
} as const;
export type AddonField = keyof typeof ADDON_COLUMNS;

const headerKey = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

function mapColumns<F extends string>(header: string[], aliases: Record<F, readonly string[]>) {
  const keys = header.map(headerKey);
  const index = {} as Partial<Record<F, number>>;
  const columns = {} as Partial<Record<F, string>>;
  for (const f of Object.keys(aliases) as F[]) {
    const i = keys.findIndex((k, j) => k !== '' && aliases[f].includes(k) && !Object.values(index).includes(j));
    if (i >= 0) {
      index[f] = i;
      columns[f] = header[i]!.trim();
    }
  }
  const used = new Set(Object.values(index) as number[]);
  const ignored = header.map((h, i) => (used.has(i) || !h.trim() ? null : h.trim())).filter((h): h is string => h !== null);
  return { index, columns, ignored };
}

/** Is this sheet an add-on groups list (group and option columns, no category)? */
export function isAddonSheet(header: string[]): boolean {
  const keys = header.map(headerKey);
  const has = (list: readonly string[]) => keys.some((k) => list.includes(k));
  return has(ADDON_COLUMNS.group) && !has(MENU_COLUMNS.category);
}

const VEG = new Set(['veg', 'v', 'yes', 'y', '1', 'true', 'vegetarian', 'jain', 'pureveg', 'green']);
const EGG = new Set(['egg', 'eggetarian', 'eggitarian', 'e', 'containsegg', 'eggdish', '3']);
const NON_VEG = new Set(['nonveg', 'nv', 'no', 'n', '0', 'false', 'nonvegetarian', 'red', '2']);

function parseFoodType(raw: string): FoodType | null | 'bad' {
  const k = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!k) return null;
  return VEG.has(k) ? 'veg' : EGG.has(k) ? 'egg' : NON_VEG.has(k) ? 'non-veg' : 'bad';
}

const price = (raw: string) => parseRupees(raw.replace(/^(₹|rs\.?|inr)\s*/i, ''));

/** "Half:300|Full:520" (also ";" between sizes, "=" for ":"). */
function parseSizes(raw: string): Array<{ name: string; pricePaise: number }> | string {
  const out: Array<{ name: string; pricePaise: number }> = [];
  for (const part of raw.split(/[|;]/).map((x) => x.trim()).filter(Boolean)) {
    const m = /^(.+?)\s*[:=]\s*(.+)$/.exec(part);
    if (!m) return `Size "${part}" needs a price, like Half:300.`;
    try {
      out.push({ name: m[1]!.replace(/\s+/g, ' '), pricePaise: price(m[2]!) });
    } catch {
      return `Size "${part}": "${m[2]}" is not an amount in rupees.`;
    }
  }
  return out;
}

/** Checks every row of an items sheet (header first); rows with problems are listed in `errors` and left out of `items`. */
export function parseMenuRows(rows: string[][]): MenuCsvResult {
  const errors: MenuCsvProblem[] = [];
  const items: MenuCsvResult['items'] = [];
  const empty = (columns: MenuCsvResult['columns'] = {}, ignored: string[] = []) => ({ items, errors, columns, ignored });
  if (rows.length < 2) return { ...empty(), errors: [{ row: 1, message: 'The file has no items. Use the template: a header line, then one item per line.' }] };
  if (rows.length - 1 > MENU_CSV_MAX_ROWS) return { ...empty(), errors: [{ row: 1, message: `At most ${MENU_CSV_MAX_ROWS} lines per file. Split it into smaller files.` }] };
  const { index, columns, ignored } = mapColumns(rows[0]!, MENU_COLUMNS);
  if (index.name === undefined) errors.push({ row: 1, message: 'The "name" column is missing (or "Item name").' });
  if (index.category === undefined) errors.push({ row: 1, message: 'The "category" column is missing.' });
  if (index.price === undefined && index.sizes === undefined) errors.push({ row: 1, message: 'The "price" column is missing.' });
  if (errors.length) return empty(columns, ignored);

  const byName = new Map<string, MenuCsvResult['items'][number]>();
  const seenNames = new Set<string>(); // lines with problems too, so a repeat is still caught
  const codes = new Set<string>();
  rows.slice(1).forEach((r, i) => {
    const row = i + 2;
    const v = (f: MenuField) => (index[f] !== undefined ? String(r[index[f]] ?? '').trim() : '');
    const fail = (message: string) => errors.push({ row, message });
    const name = v('name').replace(/\s+/g, ' ');
    if (!name) return fail('The name is empty.');
    if (name.length > 80) return fail('The name is longer than 80 characters.');
    const sizeName = v('size').replace(/\s+/g, ' ');
    const seen = byName.get(name.toLowerCase());
    // one line per size: a later line of the same dish adds its size
    if (seen && sizeName && seen.sizes.length) {
      if (seen.sizes.some((s) => s.name.toLowerCase() === sizeName.toLowerCase())) return fail(`Size ${sizeName} of "${name}" appears twice.`);
      try {
        seen.sizes.push({ name: sizeName, pricePaise: price(v('price')) });
      } catch {
        return fail(`Price "${v('price')}" of size ${sizeName} is not an amount in rupees.`);
      }
      return;
    }
    if (seen || seenNames.has(name.toLowerCase())) return fail(`"${name}" appears twice in the file.`);
    seenNames.add(name.toLowerCase());
    const category = v('category').replace(/\s+/g, ' ');
    if (!category) return fail('The category is empty.');
    if (category.length > 80) return fail('The category is longer than 80 characters.');

    let sizes: Array<{ name: string; pricePaise: number }> = [];
    if (v('sizes')) {
      const s = parseSizes(v('sizes'));
      if (typeof s === 'string') return fail(s);
      sizes = s;
    }
    let pricePaise: number | null = null;
    if (sizeName) {
      try {
        sizes.push({ name: sizeName, pricePaise: price(v('price')) });
      } catch {
        return fail(`Price "${v('price')}" of size ${sizeName} is not an amount in rupees.`);
      }
    } else if (!sizes.length) {
      if (!v('price')) return fail('The price is empty.');
      try {
        pricePaise = price(v('price'));
      } catch {
        return fail(`Price "${v('price')}" is not an amount in rupees, like 250 or 249.50.`);
      }
    }
    const names = sizes.map((s) => s.name.toLowerCase());
    if (new Set(names).size !== names.length) return fail('A size is listed twice.');
    if (sizes.length > 20) return fail('At most 20 sizes per dish.');
    if (sizes.some((s) => s.name.length > 80)) return fail('A size name is longer than 80 characters.');

    const gstRaw = v('gst');
    const taxRateBp = gstRaw ? parseGst(gstRaw) : null;
    if (gstRaw && taxRateBp === null) return fail(`GST "${gstRaw}" must be 0, 5, 12, 18 or 28.`);
    const code = v('code').toUpperCase();
    if (code && !/^[A-Z0-9]{1,8}$/.test(code)) return fail(`Code "${v('code')}" must be letters and digits, up to 8.`);
    if (code && codes.has(code)) return fail(`Code ${code} appears twice in the file.`);
    const foodType = parseFoodType(v('foodType'));
    if (foodType === 'bad') return fail(`Food type "${v('foodType')}" is not understood. Use veg, egg or non-veg.`);
    const hsn = v('hsn');
    if (hsn && !/^\d{4,8}$/.test(hsn)) return fail(`HSN/SAC "${hsn}" must be 4 to 8 digits.`);
    const description = v('description').replace(/\s+/g, ' ');
    if (description.length > 500) return fail('The description is longer than 500 characters.');
    const addonGroups = [...new Map(v('addonGroups').split(/[|;,]/).map((g) => g.trim().replace(/\s+/g, ' ')).filter(Boolean).map((g) => [g.toLowerCase(), g])).values()];
    if (addonGroups.length > 10) return fail('At most 10 add-on groups per dish.');
    if (code) codes.add(code);
    const item = { row, name, category, pricePaise, taxRateBp, shortCode: code || null, foodType, hsnSac: hsn || null, description: description || null, sizes, addonGroups };
    byName.set(name.toLowerCase(), item);
    items.push(item);
  });
  // a dish given on one line per size has no price of its own
  for (const it of items) if (it.sizes.length) it.pricePaise = null;
  return { items, errors: errors.sort((a, b) => a.row - b.row), columns, ignored };
}

export const parseMenuCsv = (text: string): MenuCsvResult => parseMenuRows(parseCsv(text));

/** Checks an add-on groups sheet: one line per option, lines of the same group together make the group. */
export function parseAddonRows(rows: string[][]): AddonCsvResult {
  const errors: MenuCsvProblem[] = [];
  const groups: AddonCsvResult['groups'] = [];
  if (rows.length < 2) return { groups, errors: [{ row: 1, message: 'The add-on groups file has no lines.' }], columns: {}, ignored: [] };
  if (rows.length - 1 > MENU_CSV_MAX_ROWS) return { groups, errors: [{ row: 1, message: `At most ${MENU_CSV_MAX_ROWS} lines per file.` }], columns: {}, ignored: [] };
  const { index, columns, ignored } = mapColumns(rows[0]!, ADDON_COLUMNS);
  if (index.group === undefined) errors.push({ row: 1, message: 'The "group" column is missing.' });
  if (index.option === undefined) errors.push({ row: 1, message: 'The "option" column is missing.' });
  if (errors.length) return { groups, errors, columns, ignored };
  const limits = new Map<string, { min: number | null; max: number | null }>();
  const byName = new Map<string, AddonCsvResult['groups'][number]>();
  rows.slice(1).forEach((r, i) => {
    const row = i + 2;
    const v = (f: AddonField) => (index[f] !== undefined ? String(r[index[f]] ?? '').trim() : '');
    const fail = (message: string) => errors.push({ row, message });
    const groupName = v('group').replace(/\s+/g, ' ');
    const option = v('option').replace(/\s+/g, ' ');
    if (!groupName) return fail('The group is empty.');
    if (!option) return fail('The option is empty.');
    if (groupName.length > 80 || option.length > 80) return fail('Names are at most 80 characters.');
    let pricePaise = 0;
    if (v('price')) {
      try {
        pricePaise = price(v('price'));
      } catch {
        return fail(`Price "${v('price')}" is not an amount in rupees.`);
      }
    }
    const num = (f: 'min' | 'max') => {
      const t = v(f);
      if (!t) return null;
      return /^\d{1,2}$/.test(t) ? Number(t) : NaN;
    };
    const min = num('min');
    const max = num('max');
    if (Number.isNaN(min) || Number.isNaN(max)) return fail('Min and max are whole numbers, like 0 or 1.');
    const description = v('description').replace(/\s+/g, ' ');
    if (description.length > 200) return fail('The description is longer than 200 characters.');
    const key = groupName.toLowerCase();
    let g = byName.get(key);
    if (!g) {
      g = { row, name: groupName, minSelect: 0, maxSelect: 1, addons: [] };
      byName.set(key, g);
      groups.push(g);
      limits.set(key, { min: null, max: null });
    }
    const l = limits.get(key)!;
    l.min ??= min;
    l.max ??= max;
    if (g.addons.some((a) => a.name.toLowerCase() === option.toLowerCase())) return fail(`${option} appears twice in ${groupName}.`);
    if (g.addons.length >= 50) return fail(`At most 50 options in ${groupName}.`);
    g.addons.push({ name: option, pricePaise, description: description || null });
  });
  for (const g of groups) {
    const l = limits.get(g.name.toLowerCase())!;
    g.minSelect = l.min ?? 0;
    g.maxSelect = l.max ?? Math.max(1, g.minSelect);
    if (g.maxSelect < 1 || g.maxSelect > 20 || g.minSelect > 20) errors.push({ row: g.row, message: `${g.name}: max must be 1 to 20.` });
    else if (g.minSelect > g.maxSelect) errors.push({ row: g.row, message: `${g.name}: min (${g.minSelect}) is more than max (${g.maxSelect}).` });
    else if (g.minSelect > g.addons.length) errors.push({ row: g.row, message: `${g.name}: min ${g.minSelect} but only ${g.addons.length} option(s).` });
  }
  return { groups, errors: errors.sort((a, b) => a.row - b.row), columns, ignored };
}

/** What is on the menu, for matching an import (server: from the database; desktop: from the catalog). */
export interface MenuImportExisting {
  items: Array<{ id: string; name: string; shortCode: string | null; active: boolean; combo: boolean }>;
  addonGroupNames: string[];
}

/**
 * Which dish each imported line updates (null: a new dish) and what stops the import. A dish is found by its code,
 * else by its name among dishes on the menu.
 */
export function matchMenuImport(
  p: { items: Array<Pick<ImportMenuItem, 'name' | 'shortCode' | 'sizes' | 'addonGroups'>>; addonGroups: Array<Pick<ImportAddonGroup, 'name'>> },
  ex: MenuImportExisting,
): { matches: Array<string | null>; problems: Array<{ item: number; message: string }> } {
  const problems: Array<{ item: number; message: string }> = [];
  const byCode = new Map(ex.items.filter((i) => i.shortCode).map((i) => [i.shortCode!, i]));
  const byName = new Map(ex.items.filter((i) => i.active).map((i) => [i.name.toLowerCase(), i]));
  const groupNames = new Set([...ex.addonGroupNames, ...p.addonGroups.map((g) => g.name)].map((n) => n.toLowerCase()));
  const names = new Set<string>();
  const codes = new Set<string>();
  const taken = new Set<string>();
  const matches = p.items.map((it, i) => {
    const item = i + 1;
    const fail = (message: string) => problems.push({ item, message });
    if (names.has(it.name.toLowerCase())) fail(`"${it.name}" appears twice.`);
    names.add(it.name.toLowerCase());
    if (it.shortCode) {
      if (codes.has(it.shortCode)) fail(`Code ${it.shortCode} appears twice.`);
      codes.add(it.shortCode);
    }
    const c = it.shortCode ? byCode.get(it.shortCode) : undefined;
    const n = byName.get(it.name.toLowerCase());
    if (c && !c.active) fail(`Code ${it.shortCode} belongs to ${c.name}, which was removed from the menu. Use another code.`);
    else if (c && n && c.id !== n.id) fail(`Code ${it.shortCode} is used by ${c.name}, and "${it.name}" is another dish on the menu.`);
    const match = c?.active ? c : (n ?? null);
    if (match && taken.has(match.id)) fail(`Two lines update ${match.name}.`);
    if (match) taken.add(match.id);
    if (match?.combo && (it.sizes.length || it.addonGroups.length)) fail(`${match.name} is a combo: it cannot have sizes or add-on groups.`);
    for (const g of it.addonGroups) if (!groupNames.has(g.toLowerCase())) fail(`There is no add-on group "${g}". Add it in the Add-on groups tab, or in an add-on groups file.`);
    return match?.id ?? null;
  });
  return { matches, problems };
}

const MEAT = /\b(chicken|mutton|lamb|goat|fish|prawns?|shrimps?|crab|egg|eggs|beef|pork|keema|meat|seafood|squid|duck|turkey|bacon|ham|salami|sausage|tuna|basa|pomfret|surmai|rawas)\b/i;
const PROMO = /\b(off|free|offer|sale|discount|bogo|deal)\b/i;
const ALCOHOL = /\b(beer|rum|whisky|whiskey|vodka|wine|gin|tequila|brandy|cigarettes?|hookah|tobacco)\b/i;
const NEEDS_DESCRIPTION = /\b(meals?|platters?|combos?|box(es)?|thalis?)\b/i;

/**
 * Swiggy and Zomato rules (as the hub checks them when it sends the menu), shown in the preview so they can be fixed
 * before going live. Warnings only: the POS sells these dishes either way.
 */
export function menuReadiness(
  items: Array<Pick<ImportMenuItem, 'name' | 'description' | 'foodType' | 'sizes' | 'addonGroups'> & { row: number }>,
  existing: Array<{ name: string; description: string | null; foodType: FoodType; sizes: number }>,
): MenuCsvProblem[] {
  const out: MenuCsvProblem[] = [];
  const known = new Map(existing.map((e) => [e.name.toLowerCase(), e]));
  const inFile = new Set(items.map((i) => i.name.toLowerCase()));
  for (const it of items) {
    const was = known.get(it.name.toLowerCase());
    const description = it.description ?? was?.description ?? '';
    const food = it.foodType ?? was?.foodType ?? 'veg';
    if (!description && NEEDS_DESCRIPTION.test(it.name)) out.push({ row: it.row, message: `${it.name}: Swiggy needs a description for meals, platters, combos, boxes and thalis.` });
    if (food !== 'veg' && !MEAT.test(`${it.name} ${description}`)) out.push({ row: it.row, message: `${it.name}: name the meat in the name or description (Swiggy).` });
    if (PROMO.test(it.name) || ALCOHOL.test(it.name)) out.push({ row: it.row, message: `${it.name}: offer words (off, free, sale) and alcohol or tobacco names are not allowed in names on Swiggy and Zomato.` });
    if (it.addonGroups.length > 4) out.push({ row: it.row, message: `${it.name}: Swiggy takes at most 4 add-on groups per dish.` });
  }
  // Zomato ignores numbers in names: "Chicken 65" and "Chicken 95" clash
  const all = [...items.map((i) => ({ name: i.name, row: i.row })), ...existing.filter((e) => !inFile.has(e.name.toLowerCase())).map((e) => ({ name: e.name, row: null }))];
  const byKey = new Map<string, typeof all>();
  for (const a of all) {
    const k = a.name.replace(/\d+/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
    byKey.set(k, [...(byKey.get(k) ?? []), a]);
  }
  for (const list of byKey.values()) {
    const row = list.find((a) => a.row !== null)?.row;
    if (list.length > 1 && row) out.push({ row, message: `Zomato ignores numbers in names, so ${list.map((a) => a.name).join(' / ')} clash and stop the menu. Rename one.` });
  }
  const eggs = items.filter((i) => (i.foodType ?? known.get(i.name.toLowerCase())?.foodType) === 'egg').length;
  if (eggs) out.push({ row: 0, message: `${eggs} egg dish${eggs === 1 ? '' : 'es'}: Swiggy has no egg type and shows ${eggs === 1 ? 'it' : 'them'} as non-veg.` });
  const noDescription = items.filter((i) => !(i.description ?? known.get(i.name.toLowerCase())?.description)).length;
  if (noDescription) out.push({ row: 0, message: `${noDescription === 1 ? '1 dish has' : `${noDescription} dishes have`} no description. Swiggy and Zomato ask for one, with nutrition information.` });
  // each size is its own dish on Swiggy and Zomato
  const listed = items.reduce((n, i) => n + Math.max(1, i.sizes.length || (known.get(i.name.toLowerCase())?.sizes ?? 0)), 0) + existing.filter((e) => !inFile.has(e.name.toLowerCase())).reduce((n, e) => n + Math.max(1, e.sizes), 0);
  if (listed > 400) out.push({ row: 0, message: `The menu would list ${listed} dishes and sizes on Swiggy, which takes up to 400 per store. Leave some off Swiggy in Settings › Online orders › Menu sync.` });
  return out.sort((a, b) => a.row - b.row);
}
