// Website and app: pickup and delivery per dish or size in menu sync (`online.menuSync[channel].fulfilment`).
import { DEFAULT_MENU_SYNC, DEFAULT_ONLINE_SETTINGS, fulfilmentPrice, menuSyncSchema, newId, type ChannelSync, type HubOrder, type OnlineSettings } from '@dinepos/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { getConfig } from '../core/outlet-config.js';
import { seedId } from '../seed/dev-seed.js';
import { TEST_NOW, useHarness } from '../testing/command-harness.js';
import { S, seedOutlet } from '../testing/order-fixture.js';
import { onlineItemId, priceOnlineOrder, publishedMenu } from './menu.js';

const BC = seedId('item:BC');
const BC_FULL = seedId('variant:BC:Full');
const BC_FULL_ID = onlineItemId(BC, BC_FULL);

const channel = (over: Partial<ChannelSync> = {}): ChannelSync => ({ mode: 'all', items: [], pricing: 'same', markupBp: 0, prices: {}, ...over });

describe('pickup and delivery in menu sync (website, app)', () => {
  const h = useHarness();
  const settings: OnlineSettings = { ...DEFAULT_ONLINE_SETTINGS, enabled: true, feeTaxBp: 1800, channels: { app: true, website: true, swiggy: true, zomato: false, ownly: false }, fulfilment: { pickup: true, delivery: true } };
  beforeEach(() => {
    seedOutlet(h);
    h.run('SetConfig', { values: { 'online.settings': settings } });
  });
  const setSync = (website: ChannelSync, swiggy = channel()) => h.run('SetConfig', { values: { 'online.menuSync': { ...getConfig(h.db)['online.menuSync'], website, swiggy } } });
  const published = (id: string) => {
    const cfg = getConfig(h.db);
    return publishedMenu(h.db, cfg['online.settings'], cfg).body.items.find((i) => i.id === id)!;
  };

  it('settings saved before (no fulfilment) still load; nothing extra is published', () => {
    expect(menuSyncSchema.parse(DEFAULT_MENU_SYNC).website.fulfilment).toBeUndefined();
    const dal = published(S.dalMakhani);
    expect(dal.notFor).toBeUndefined();
    expect(dal.fulfilmentPrices).toBeUndefined();
  });

  it('off for delivery and own pickup / delivery prices are published per channel and size', () => {
    setSync(channel({ fulfilment: { pickupOff: [], deliveryOff: [S.dalMakhani], pricing: 'custom', pickupPrices: { [BC_FULL_ID]: 49_000 }, deliveryPrices: { [BC_FULL_ID]: 56_000 } } }));
    expect(published(S.dalMakhani).notFor).toEqual({ website: ['DELIVERY'] });
    expect(published(BC_FULL_ID).fulfilmentPrices).toEqual({ website: { PICKUP: 49_000, DELIVERY: 56_000 } });
    expect(published(S.butterNaan).notFor).toBeUndefined();
  });

  it('pricing "same": own pickup / delivery prices are kept but not used', () => {
    setSync(channel({ fulfilment: { pickupOff: [], deliveryOff: [], pricing: 'same', pickupPrices: { [S.dalMakhani]: 1 }, deliveryPrices: {} } }));
    expect(published(S.dalMakhani).fulfilmentPrices).toBeUndefined();
    const s = getConfig(h.db)['online.menuSync'].website;
    expect(fulfilmentPrice(S.dalMakhani, 28_000, s, 'PICKUP')).toBe(28_000);
  });

  it('an own price wins over the channel price; a missing one falls back to it (and its percentage)', () => {
    const s = channel({ pricing: 'custom', markupBp: 1000, prices: { [S.dalMakhani]: 30_000 }, fulfilment: { pickupOff: [], deliveryOff: [], pricing: 'custom', pickupPrices: {}, deliveryPrices: { [S.dalMakhani]: 33_000 } } });
    expect(fulfilmentPrice(S.dalMakhani, 28_000, s, 'DELIVERY')).toBe(33_000);
    expect(fulfilmentPrice(S.dalMakhani, 28_000, s, 'PICKUP')).toBe(30_000);
    expect(fulfilmentPrice(S.butterNaan, 6_000, s, 'PICKUP')).toBe(6_600);
  });

  it('accepting a website order prices its lines at the pickup or delivery price', () => {
    setSync(channel({ fulfilment: { pickupOff: [], deliveryOff: [], pricing: 'custom', pickupPrices: { [BC_FULL_ID]: 49_000 }, deliveryPrices: { [BC_FULL_ID]: 56_000 } } }));
    const order = (fulfilment: HubOrder['fulfilment']): HubOrder => ({
      id: `ord_${newId()}`, number: 'W-1', storeId: 'st_1', channel: 'website', state: 'SENT_TO_STORE', fulfilment, payment: 'ONLINE', paid: true,
      customer: { name: 'Priya', mobile: '9830012345', verified: true }, address: null,
      lines: [{ itemId: BC_FULL_ID, name: 'Butter Chicken (Full)', qtyMilli: 1000, unitPrice: 0, modifiers: [], note: null, lineTotal: 0 }],
      note: null, itemsTotal: 0, deliveryFee: 0, packagingFee: 0, total: 0, distanceKm: 1, location: null, prepMinutes: null, etaAt: null, menuVersion: 1,
      placedAt: TEST_NOW().getTime(), acceptBy: null, rider: null, posBillNo: null, rejectReason: null, reasonText: null,
    });
    const cfg = getConfig(h.db);
    expect(priceOnlineOrder(h.db, order('PICKUP'), cfg['online.settings'], cfg).lines[0]!.unitPricePaise).toBe(49_000);
    expect(priceOnlineOrder(h.db, order('DELIVERY'), cfg['online.settings'], cfg).lines[0]!.unitPricePaise).toBe(56_000);
    // Swiggy always delivers: its own settings, no pickup / delivery prices
    expect(priceOnlineOrder(h.db, { ...order('DELIVERY'), channel: 'swiggy' }, cfg['online.settings'], cfg).lines[0]!.unitPricePaise).toBe(52_000);
  });

  it('SetConfig refuses a pickup / delivery price over ₹10,000', () => {
    h.fail('SetConfig', { values: { 'online.menuSync': { ...getConfig(h.db)['online.menuSync'], website: channel({ fulfilment: { pickupOff: [], deliveryOff: [], pricing: 'custom', pickupPrices: { x: 10_000_01 }, deliveryPrices: {} } }) } } }, 'VALIDATION');
  });
});
