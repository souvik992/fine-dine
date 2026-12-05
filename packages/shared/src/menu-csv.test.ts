import { describe, expect, it } from 'vitest';
import {
  importMenuSchema,
  isAddonSheet,
  matchMenuImport,
  menuReadiness,
  MENU_ADDON_CSV_TEMPLATE,
  MENU_CSV_TEMPLATE,
  parseAddonRows,
  parseCsv,
  parseMenuCsv,
} from './menu-csv.js';

describe('menu CSV upload', () => {
  it('reads quoted fields, doubled quotes, CRLF and an Excel BOM', () => {
    expect(parseCsv(String.fromCharCode(0xfeff) + 'a,"b, c","say ""hi"""\r\n\r\n1,2,3')).toEqual([
      ['a', 'b, c', 'say "hi"'],
      ['1', '2', '3'],
    ]);
  });

  it('the templates parse cleanly and match the command schema', () => {
    const r = parseMenuCsv(MENU_CSV_TEMPLATE);
    expect(r.errors).toEqual([]);
    expect(r.ignored).toEqual([]);
    expect(r.items.map((i) => i.name)).toEqual(['Paneer Tikka', 'Chicken 65', 'Butter Chicken', 'Egg Curry', 'Fresh Lime Soda']);
    expect(r.items[2]).toMatchObject({ pricePaise: null, foodType: 'non-veg', sizes: [{ name: 'Half', pricePaise: 30_000 }, { name: 'Full', pricePaise: 52_000 }] });
    expect(r.items[3]).toMatchObject({ foodType: 'egg', description: 'Two boiled eggs in an onion and tomato gravy.' });
    const g = parseAddonRows(parseCsv(MENU_ADDON_CSV_TEMPLATE));
    expect(g.errors).toEqual([]);
    expect(g.groups.map((x) => [x.name, x.minSelect, x.maxSelect, x.addons.length])).toEqual([['Spice level', 1, 1, 3], ['Extras', 0, 3, 2]]);
    const strip = <T extends { row: number }>({ row: _row, ...x }: T) => x;
    expect(importMenuSchema.safeParse({ importId: '01JX0000000000000000000001', items: r.items.map(strip), addonGroups: g.groups.map(strip) }).success).toBe(true);
  });

  it('columns in any order; blank gst, food type and code are "not given"', () => {
    const r = parseMenuCsv('Price,Name,Category\n"₹ 1,250.50",Thali,Mains\n');
    expect(r.errors).toEqual([]);
    expect(r.items[0]).toMatchObject({ name: 'Thali', pricePaise: 125_050, taxRateBp: null, foodType: null, shortCode: null, sizes: [], addonGroups: [] });
  });

  it("reads another POS's export: other column names, one line per size, egg and percent cells", () => {
    const r = parseMenuCsv(
      [
        'Item Name,Category Name,Variation,Price (Rs),GST %,Veg/Non-Veg,Item Code,HSN/SAC,Item Description,Online Display Name',
        'Chicken Biryani,Biryani,Half,260,0.05,Non Veg,CB,996331,Dum biryani with chicken,x',
        'Chicken Biryani,Biryani,Full,420,,,,,,',
        'Egg Roll,Rolls,,120,5%,Eggetarian,ER,,,',
      ].join('\n'),
    );
    expect(r.errors).toEqual([]);
    expect(r.columns).toMatchObject({ name: 'Item Name', category: 'Category Name', size: 'Variation', price: 'Price (Rs)', foodType: 'Veg/Non-Veg', code: 'Item Code' });
    expect(r.ignored).toEqual(['Online Display Name']);
    expect(r.items).toMatchObject([
      { name: 'Chicken Biryani', pricePaise: null, taxRateBp: 500, foodType: 'non-veg', shortCode: 'CB', hsnSac: '996331', sizes: [{ name: 'Half', pricePaise: 26_000 }, { name: 'Full', pricePaise: 42_000 }] },
      { name: 'Egg Roll', pricePaise: 12_000, taxRateBp: 500, foodType: 'egg' },
    ]);
  });

  it('lists every bad line with its line number and keeps the good ones', () => {
    const r = parseMenuCsv(
      [
        'name,category,price,gst,code,veg,hsn,sizes',
        'A,X,abc',
        'B,X,10,7',
        'C,X,10,5,TOOLONGCODE',
        'D,X,10,5,,maybe',
        'a,X,10',
        'E,,10',
        'F,X,10,18,,,12',
        'H,X,,5,,,,Half',
        'I,X,,5,,,,Half:10|half:20',
        'G,X,10,12%,g1,nv,996331',
      ].join('\n'),
    );
    expect(r.errors.map((e) => e.row)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(r.items).toMatchObject([{ name: 'G', taxRateBp: 1200, shortCode: 'G1', foodType: 'non-veg', hsnSac: '996331' }]);
  });

  it('refuses a file without the required columns or without rows', () => {
    expect(parseMenuCsv('name,price\nA,1').errors[0]?.message).toContain('"category"');
    expect(parseMenuCsv('name,category,price\n').errors).toHaveLength(1);
  });

  it('tells an add-on groups sheet from a dishes sheet, and checks min, max and repeats', () => {
    expect(isAddonSheet(['Add-on Group', 'Option', 'Price'])).toBe(true);
    expect(isAddonSheet(['Item Name', 'Category', 'Price'])).toBe(false);
    const g = parseAddonRows(parseCsv(['group,option,price,min,max', 'Dips,Mayo,20,2,1', 'Dips,mayo,10', 'Sauce,Red,x', 'Cheese,Extra,0,3,5'].join('\n')));
    expect(g.errors.map((e) => e.row)).toEqual([2, 3, 4, 5]);
  });
});

describe('matching an import with the menu', () => {
  const existing = {
    items: [
      { id: 'pt', name: 'Paneer Tikka', shortCode: 'PT', active: true, combo: false },
      { id: 'old', name: 'Old Dish', shortCode: 'OD', active: false, combo: false },
      { id: 'lc', name: 'Lunch Combo', shortCode: null, active: true, combo: true },
    ],
    addonGroupNames: ['Spice level'],
  };
  const it0 = (name: string, x: Record<string, unknown> = {}) => ({ name, shortCode: null, sizes: [], addonGroups: [], ...x });

  it('finds the dish by code, else by name; new names are new dishes', () => {
    const m = matchMenuImport({ items: [it0('Paneer Tikka Angara', { shortCode: 'PT' }), it0('paneer tikka'), it0('Nihari', { addonGroups: ['SPICE LEVEL', 'Dips'] })], addonGroups: [{ name: 'dips' }] }, existing);
    expect(m.matches).toEqual(['pt', 'pt', null]);
    expect(m.problems).toEqual([{ item: 2, message: 'Two lines update Paneer Tikka.' }]);
  });

  it('refuses a removed dish code, a code of another dish, sizes on a combo and unknown groups', () => {
    const m = matchMenuImport({ items: [it0('X', { shortCode: 'OD' }), it0('Lunch Combo', { shortCode: 'PT' }), it0('lunch combo', { sizes: [{ name: 'Half', pricePaise: 1 }] }), it0('Y', { addonGroups: ['Dips'] })], addonGroups: [] }, existing);
    expect([...new Set(m.problems.map((p) => p.item))]).toEqual([1, 2, 3, 4]);
  });
});

describe('Swiggy and Zomato readiness', () => {
  const d = (name: string, row: number, x: Record<string, unknown> = {}) => ({ name, row, description: 'Nice.', foodType: 'veg' as const, sizes: [], addonGroups: [], ...x });

  it('warns about thalis without a description, unnamed meat, offer words, too many groups and Zomato number clashes', () => {
    const w = menuReadiness(
      [d('Veg Thali', 2, { description: null }), d('Special Curry', 3, { foodType: 'non-veg' }), d('Free Papad', 4), d('Dosa', 5, { addonGroups: ['a', 'b', 'c', 'd', 'e'] }), d('Chicken 65', 6, { foodType: 'non-veg' })],
      [{ name: 'Chicken 95', description: 'Spicy chicken', foodType: 'non-veg', sizes: 0 }],
    );
    expect(w.filter((x) => x.row > 0).map((x) => x.row)).toEqual([2, 3, 4, 5, 6]);
    expect(w.find((x) => x.row === 6)?.message).toContain('Chicken 65 / Chicken 95');
    expect(w.find((x) => x.row === 0)?.message).toBe('1 dish has no description. Swiggy and Zomato ask for one, with nutrition information.');
  });

  it('counts each size as a dish against Swiggy’s 400, and notes egg dishes', () => {
    const many = Array.from({ length: 201 }, (_, i) => d(`Dish ${String.fromCharCode(65 + (i % 26))}${i}`, i + 2, { sizes: [{ name: 'Half', pricePaise: 1 }, { name: 'Full', pricePaise: 2 }] }));
    const w = menuReadiness([...many, d('Egg Roll', 300, { foodType: 'egg' })], []);
    expect(w.some((x) => x.message.includes('403 dishes and sizes'))).toBe(true);
    expect(w.some((x) => x.message.startsWith('1 egg dish'))).toBe(true);
  });
});
