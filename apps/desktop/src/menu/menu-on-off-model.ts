import { MENU_CHANNELS, type MenuChannel, type MenuItem, type MenuSnapshot, type OnlineSettings } from '@dinepos/shared';

/** The POS, then the online channels switched on in Settings › Online orders (website, app, Swiggy, Zomato). */
export function menuOnOffChannels(online: Pick<OnlineSettings, 'channels'> | undefined): MenuChannel[] {
  return MENU_CHANNELS.filter((c) => c === 'pos' || online?.channels[c]);
}

/** The dishes to show: by name or short code, by category, or only those switched off somewhere. */
export function menuOnOffRows(menu: MenuSnapshot, f: { q: string; category: string | null; onlyOff: boolean }): Array<{ item: MenuItem; category: string | null }> {
  const cats = new Map(menu.categories.map((c) => [c.id, c.name]));
  const q = f.q.trim().toLowerCase();
  return menu.items
    .filter((i) => !f.category || i.categoryId === f.category)
    .filter((i) => !q || i.name.toLowerCase().includes(q) || (i.shortCode ?? '').toLowerCase() === q)
    .filter((i) => !f.onlyOff || !i.available || (i.offChannels ?? []).length > 0 || (i.offOrderTypes ?? []).length > 0)
    .map((item) => ({ item, category: cats.get(item.categoryId) ?? null }));
}
