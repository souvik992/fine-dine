import { newId, type MenuSnapshot } from '@dinepos/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { getMenu } from '../queries/menu.js';
import { denyAll, useHarness } from '../testing/command-harness.js';
import { S, seedOutlet } from '../testing/order-fixture.js';

describe('ImportMenu', () => {
  const h = useHarness();
  beforeEach(() => seedOutlet(h));
  const row = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    category: 'Chef Specials',
    pricePaise: 45_000,
    taxRateBp: 500,
    shortCode: null,
    foodType: 'veg',
    hsnSac: null,
    ...extra,
  });
  const item = (where: string) => h.db.prepare(`SELECT * FROM menu_item WHERE ${where}`).get() as Record<string, unknown>;
  const menuItem = (id: string) => (getMenu(h.db) as MenuSnapshot).items.find((i) => i.id === id)!;

  it('adds every dish, creates missing categories once and reuses existing ones (ignoring case and spaces)', () => {
    const res = h.run('ImportMenu', { importId: newId(), items: [row('Galouti Kebab', { foodType: 'non-veg', shortCode: 'gk' }), row('Rose Kulfi', { category: '  mocktails ' }), row('Nihari')] });
    expect(res.result).toEqual({ imported: 3, updated: 0, addonGroupsSaved: 0, categoriesCreated: 1 });
    expect(item("name = 'Rose Kulfi'").category_id).toBe(S.mocktails);
    expect(item("name = 'Galouti Kebab'")).toMatchObject({ short_code: 'GK', veg: 0, egg: 0 });
  });

  it('adds sizes (dish price = the lowest), egg, description and add-on groups by name', () => {
    h.run('ImportMenu', {
      importId: newId(),
      items: [
        row('Egg Bhurji', { foodType: 'egg', description: 'Scrambled eggs with onion and chilli.', addonGroups: ['spice LEVEL'] }),
        row('Mutton Biryani', { pricePaise: null, foodType: 'non-veg', sizes: [{ name: 'Half', pricePaise: 26_000 }, { name: 'Full', pricePaise: 42_000 }] }),
      ],
    });
    const egg = item("name = 'Egg Bhurji'");
    expect(egg).toMatchObject({ veg: 0, egg: 1, description: 'Scrambled eggs with onion and chilli.' });
    expect(menuItem(egg.id as string)).toMatchObject({ veg: false, egg: true, description: 'Scrambled eggs with onion and chilli.', });
    expect(menuItem(egg.id as string).addonGroupIds).toHaveLength(1);
    const biryani = item("name = 'Mutton Biryani'");
    expect(biryani.base_price_paise).toBe(26_000);
    expect(menuItem(biryani.id as string).variants.map((v) => [v.name, v.pricePaise])).toEqual([['Half', 26_000], ['Full', 42_000]]);
  });

  it('updates a dish found by code, else by name; blank cells keep what it has; sizes are added or repriced, never removed', () => {
    const res = h.run('ImportMenu', {
      importId: newId(),
      items: [
        row('Paneer Tikka Angara', { shortCode: 'PT', category: 'Starters', pricePaise: 34_000, taxRateBp: null, foodType: null, description: 'Smoky paneer.' }),
        row('tandoori chicken', { category: 'Starters', pricePaise: null, taxRateBp: null, foodType: null, sizes: [{ name: 'HALF', pricePaise: 33_000 }, { name: 'Quarter', pricePaise: 18_000 }] }),
      ],
    });
    expect(res.result).toMatchObject({ imported: 0, updated: 2, categoriesCreated: 0 });
    expect(item(`id = '${S.paneerTikka}'`)).toMatchObject({ name: 'Paneer Tikka Angara', base_price_paise: 34_000, tax_rate_bp: 500, veg: 1, description: 'Smoky paneer.' });
    expect(menuItem(S.paneerTikka).addonGroupIds).toHaveLength(1); // no add-on groups given: links kept
    const tc = menuItem(S.tandooriChicken);
    expect(tc.variants.map((v) => [v.name, v.pricePaise])).toEqual([['HALF', 33_000], ['Full', 58_000], ['Quarter', 18_000]]);
    expect(tc.variants.find((v) => v.name === 'HALF')!.id).toBe(S.tcHalf); // same size, same id: old bills keep it
    expect(item(`id = '${S.tandooriChicken}'`).base_price_paise).toBe(18_000);
  });

  it('saves add-on groups: new ones added, existing found by name with options repriced or added, none deleted', () => {
    const res = h.run('ImportMenu', {
      importId: newId(),
      items: [row('Masala Fries', { addonGroups: ['Dips'] })],
      addonGroups: [
        { name: 'Dips', minSelect: 0, maxSelect: 2, addons: [{ name: 'Mint mayo', pricePaise: 3000, description: 'House-made' }] },
        { name: 'spice level', minSelect: 1, maxSelect: 1, addons: [{ name: 'Mild', pricePaise: 0, description: 'Little chilli' }, { name: 'Ghost', pricePaise: 2000 }] },
      ],
    });
    expect(res.result).toMatchObject({ imported: 1, addonGroupsSaved: 2 });
    const menu = getMenu(h.db) as MenuSnapshot;
    const spice = menu.addonGroups.find((g) => g.name === 'spice level')!;
    expect(spice.addons.find((a) => a.id === S.mild)).toMatchObject({ name: 'Mild', description: 'Little chilli' });
    expect(spice.addons.map((a) => a.name)).toContain('Hot');
    expect(spice.addons.map((a) => a.name)).toContain('Ghost');
    const dips = menu.addonGroups.find((g) => g.name === 'Dips')!;
    expect(dips.addons.map(({ id: _id, ...a }) => a)).toEqual([{ name: 'Mint mayo', pricePaise: 3000, description: 'House-made' }]);
    expect(menu.items.find((i) => i.name === 'Masala Fries')!.addonGroupIds).toEqual([dips.id]);
  });

  it('imports nothing when any line clashes: repeated names, a code of another dish, an unknown add-on group, sizes on a combo', () => {
    const before = h.count('menu_item');
    const groups = h.count('addon_group');
    const err = h.fail(
      'ImportMenu',
      {
        importId: newId(),
        items: [row('Nihari'), row('nihari'), row('Dal Makhani', { shortCode: 'PT' }), row('Kulcha', { addonGroups: ['Sauces'] })],
        addonGroups: [{ name: 'Dips', minSelect: 0, maxSelect: 1, addons: [{ name: 'Mayo', pricePaise: 0 }] }],
      },
      'VALIDATION',
    );
    expect((err.details as { problems: Array<{ item: number }> }).problems.map((p) => p.item)).toEqual([2, 3, 4]);
    expect(h.count('menu_item')).toBe(before);
    expect(h.count('addon_group')).toBe(groups);
  });

  it('VALIDATION for a dish with neither price nor sizes, or nothing to import', () => {
    h.fail('ImportMenu', { importId: newId(), items: [row('Nihari', { pricePaise: null })] }, 'VALIDATION');
    h.fail('ImportMenu', { importId: newId(), items: [] }, 'VALIDATION');
  });

  it('still takes the older desktop payload (veg instead of foodType)', () => {
    h.run('ImportMenu', { importId: newId(), items: [{ name: 'Keema Pav', category: 'Mains', pricePaise: 22_000, taxRateBp: 500, shortCode: null, veg: false, hsnSac: null }] });
    expect(item("name = 'Keema Pav'")).toMatchObject({ veg: 0, egg: 0 });
  });

  it('FORBIDDEN without admin, and writes nothing', () => {
    const before = h.count('menu_item');
    h.fail('ImportMenu', { importId: newId(), items: [row('Nihari')] }, 'FORBIDDEN', { rights: denyAll });
    expect(h.count('menu_item')).toBe(before);
  });

  it('DUPLICATE replay adds the dishes once', () => {
    const commandId = newId();
    const p = { importId: newId(), items: [row('Nihari')] };
    const first = h.run('ImportMenu', p, { commandId });
    expect(h.run('ImportMenu', p, { commandId })).toEqual({ ...first, duplicate: true });
    expect(h.count('menu_item', "name = 'Nihari'")).toBe(1);
  });
});
