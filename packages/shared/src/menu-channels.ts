// Where a dish is sold, for switching it on or off per channel ("menu on/off"): the POS itself (dine-in, takeaway,
// captain) and each online channel. A dish switched off on a channel stays on the menu everywhere else; the master
// switch (`MenuItem.available`, "sold out") still turns it off everywhere.
export const MENU_CHANNELS = ['pos', 'website', 'app', 'swiggy', 'zomato', 'ownly'] as const;
export type MenuChannel = (typeof MENU_CHANNELS)[number];

export const MENU_CHANNEL_NAME: Record<MenuChannel, string> = { pos: 'POS', website: 'Website', app: 'App', swiggy: 'Swiggy', zomato: 'Zomato', ownly: 'Ownly' };

/** Can the dish be sold on this channel right now (not sold out, and not switched off there)? */
export const sellsOn = (item: { available: boolean; offChannels?: readonly MenuChannel[] }, channel: MenuChannel): boolean =>
  item.available && !(item.offChannels ?? []).includes(channel);
