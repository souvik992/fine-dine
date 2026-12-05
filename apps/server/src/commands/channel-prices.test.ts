// A dish's own prices per online channel from the dish editor (UpsertMenuItem `channelPrices` → online.menuSync).
import { channelPrice, onlineItemKey } from '@dinepos/shared';
import { describe, expect, it } from 'vitest';
import { getConfig } from '../core/outlet-config.js';
import { publishedMenu } from '../online/menu.js';
import { getAdminCatalog } from '../queries/admin-catalog.js';
import { denyAll, useHarness, type Harness } from '../testing/command-harness.js';
import { S, seedOutlet } from '../testing/order-fixture.js';

function payloadOf(h: Harness, itemId: string) {
  const i = getAdminCatalog(h.db).items.find((x) => x.id === itemId)!;
  return { id: i.id, categoryId: i.categoryId, name: i.name, shortCode: i.shortCode, veg: i.veg, basePricePaise: i.basePricePaise, taxRateBp: i.taxRateBp, hsnSac: i.hsnSac, stationId: i.stationId, available: i.available, active: i.active, sort: i.sort, variants: i.variants, addonGroupIds: i.addonGroupIds };
}
const save = (h: Harness, itemId: string, channelPrices: unknown, opts: Parameters<Harness['run']>[2] = {}) => h.run('UpsertMenuItem', { ...payloadOf(h, itemId), channelPrices }, opts);
const sync = (h: Harness) => getConfig(h.db)['online.menuSync'];
const posPrice = (h: Harness, itemId: string) => getAdminCatalog(h.db).items.find((i) => i.id === itemId)!.basePricePaise;

describe('channel prices from the dish editor', () => {
  const h = useHarness();

  it('an own price on a channel priced like the POS makes it "different prices" with no percentage; other dishes keep the POS price', () => {
    seedOutlet(h);
    expect(sync(h).website.pricing).toBe('same');
    save(h, S.dalMakhani, { website: [{ variantId: null, pricePaise: 32_000 }] });
    const w = sync(h).website;
    expect(w).toMatchObject({ pricing: 'custom', markupBp: 0, prices: { [S.dalMakhani]: 32_000 } });
    expect(channelPrice(S.dalMakhani, posPrice(h, S.dalMakhani), w)).toBe(32_000);
    expect(channelPrice(S.butterNaan, posPrice(h, S.butterNaan), w)).toBe(posPrice(h, S.butterNaan));
    expect(sync(h).app.pricing).toBe('same'); // channels left out: unchanged
    expect(h.count('audit_event', "action = 'config.set' AND entity_id = 'online.menuSync'")).toBe(1);
  });

  it('the hub menu carries the price for that channel', () => {
    seedOutlet(h);
    h.run('SetConfig', { values: { 'online.settings': { ...getConfig(h.db)['online.settings'], channels: { app: true, website: true, swiggy: false, zomato: false, ownly: false } } } });
    save(h, S.dalMakhani, { website: [{ variantId: null, pricePaise: 32_000 }], app: [{ variantId: null, pricePaise: 30_000 }] });
    const cfg = getConfig(h.db);
    const item = publishedMenu(h.db, cfg['online.settings'], cfg).body.items.find((i) => i.id === S.dalMakhani)!;
    expect(item.prices).toEqual({ website: 32_000, app: 30_000 });
  });

  it('per size; null takes the dish back to the channel default; other dishes’ prices and the percentage are kept', () => {
    seedOutlet(h);
    h.run('SetConfig', { values: { 'online.menuSync': { ...sync(h), swiggy: { mode: 'all', items: [], pricing: 'custom', markupBp: 1500, prices: { [S.butterNaan]: 9000 } } } } });
    save(h, S.tandooriChicken, { swiggy: [{ variantId: S.tcHalf, pricePaise: 37_000 }] });
    expect(sync(h).swiggy).toMatchObject({ markupBp: 1500, prices: { [S.butterNaan]: 9000, [onlineItemKey(S.tandooriChicken, S.tcHalf)]: 37_000 } });
    save(h, S.tandooriChicken, { swiggy: null });
    expect(sync(h).swiggy).toMatchObject({ pricing: 'custom', markupBp: 1500, prices: { [S.butterNaan]: 9000 } });
    expect(Object.keys(sync(h).swiggy.prices)).toHaveLength(1);
  });

  it('no change: nothing written', () => {
    seedOutlet(h);
    save(h, S.dalMakhani, { website: null, app: null });
    expect(sync(h).website.pricing).toBe('same');
    expect(h.count('audit_event', "entity_id = 'online.menuSync'")).toBe(0);
  });

  it('VALIDATION: a dish price when it has sizes, another dish’s size, over ₹10,000; FORBIDDEN without admin', () => {
    seedOutlet(h);
    h.fail('UpsertMenuItem', { ...payloadOf(h, S.tandooriChicken), channelPrices: { website: [{ variantId: null, pricePaise: 1 }] } }, 'VALIDATION');
    h.fail('UpsertMenuItem', { ...payloadOf(h, S.dalMakhani), channelPrices: { website: [{ variantId: S.tcHalf, pricePaise: 1 }] } }, 'VALIDATION');
    h.fail('UpsertMenuItem', { ...payloadOf(h, S.dalMakhani), channelPrices: { website: [{ variantId: null, pricePaise: 10_000_01 }] } }, 'VALIDATION');
    h.fail('UpsertMenuItem', { ...payloadOf(h, S.dalMakhani), channelPrices: { website: [{ variantId: null, pricePaise: 1 }] } }, 'FORBIDDEN', { rights: denyAll });
  });
});
