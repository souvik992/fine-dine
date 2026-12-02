import type { MenuSnapshot } from '@dinepos/shared';
import { describe, expect, it } from 'vitest';
import { menuOnOffChannels, menuOnOffRows } from './menu-on-off-model.js';

const item = (id: string, name: string, extra: Partial<MenuSnapshot['items'][number]> = {}) => ({ id, categoryId: 'c1', name, veg: true, pricePaise: 10_000, taxRateBp: 500, available: true, sort: 0, variants: [], addonGroupIds: [], ...extra });
const menu: MenuSnapshot = {
  menuVersion: 1,
  stations: [],
  categories: [{ id: 'c1', name: 'Mains', sort: 0 }, { id: 'c2', name: 'Breads', sort: 1 }],
  addonGroups: [],
  items: [item('a', 'Dal Makhani', { shortCode: 'dm' }), item('b', 'Butter Naan', { categoryId: 'c2', offChannels: ['swiggy'] }), item('c', 'Paneer Tikka', { available: false })],
};

describe('menu on/off', () => {
  it('shows the POS and the online channels switched on, in a fixed order', () => {
    expect(menuOnOffChannels(undefined)).toEqual(['pos']);
    expect(menuOnOffChannels({ channels: { app: true, website: true, swiggy: false, zomato: true, ownly: true } })).toEqual(['pos', 'website', 'app', 'zomato', 'ownly']);
  });

  it('filters by name or short code, category, and dishes switched off somewhere', () => {
    expect(menuOnOffRows(menu, { q: 'naan', category: null, onlyOff: false }).map((r) => r.item.id)).toEqual(['b']);
    expect(menuOnOffRows(menu, { q: 'dm', category: null, onlyOff: false }).map((r) => r.item.id)).toEqual(['a']);
    expect(menuOnOffRows(menu, { q: '', category: 'c1', onlyOff: false }).map((r) => [r.item.id, r.category])).toEqual([['a', 'Mains'], ['c', 'Mains']]);
    expect(menuOnOffRows(menu, { q: '', category: null, onlyOff: true }).map((r) => r.item.id)).toEqual(['b', 'c']);
  });
});
