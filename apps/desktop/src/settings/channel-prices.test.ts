// Dish editor › Prices by channel: what it loads from Menu sync and what UpsertMenuItem gets back.
import { DEFAULT_MENU_SYNC, type MenuSync } from '@dinepos/shared';
import { describe, expect, it } from 'vitest';
import { fromChannelDraft, toChannelDraft } from './ChannelPrices.js';

const DISH = '01JQDISH000000000000000000';
const sync: MenuSync = {
  ...DEFAULT_MENU_SYNC,
  website: { ...DEFAULT_MENU_SYNC.website, fulfilment: { pickupOff: [], deliveryOff: [DISH], pricing: 'custom', pickupPrices: { [DISH]: 25_000 }, deliveryPrices: {} } },
};

describe('channel prices draft', () => {
  it('loads takeaway / delivery for the website and app; sends only a changed switch', () => {
    const d = toChannelDraft(sync, DISH);
    expect(d.website!.ways!.DELIVERY).toMatchObject({ sold: false, soldStart: false, own: false });
    expect(d.website!.ways!.PICKUP).toMatchObject({ sold: true, own: true, prices: { '': '250.00' } });
    expect(d.swiggy!.ways).toBeUndefined();
    const out = fromChannelDraft(d, [], ['website', 'swiggy']);
    expect(out).toEqual({
      channelPrices: { swiggy: null },
      channelFulfilment: { website: { PICKUP: { prices: [{ variantId: null, pricePaise: 25_000 }] }, DELIVERY: { prices: null } } },
    });
    d.website!.ways!.DELIVERY.sold = true;
    expect(fromChannelDraft(d, [], ['website'])).toMatchObject({ channelFulfilment: { website: { DELIVERY: { sold: true, prices: null } } } });
  });

  it('an own price with nothing typed is a problem', () => {
    const d = toChannelDraft(DEFAULT_MENU_SYNC, null);
    d.app!.ways!.DELIVERY.own = true;
    expect(fromChannelDraft(d, [], ['app'])).toEqual({ problem: 'Type the App delivery price, or choose its default price.' });
  });
});
