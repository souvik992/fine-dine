// Website and app: takeaway (pickup) and delivery per dish from the dish editor (UpsertMenuItem `channelFulfilment`
// → online.menuSync[channel].fulfilment), as Menu sync and the hub menu read them.
import { fulfilmentOffered, fulfilmentPrice, newId, onlineItemKey } from '@dinepos/shared';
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
const save = (h: Harness, itemId: string, channelFulfilment: unknown, opts: Parameters<Harness['run']>[2] = {}) => h.run('UpsertMenuItem', { ...payloadOf(h, itemId), channelFulfilment }, opts);
const sync = (h: Harness) => getConfig(h.db)['online.menuSync'];
const audits = (h: Harness) => h.count('audit_event', "action = 'config.set' AND entity_id = 'online.menuSync'");

describe('takeaway and delivery on the website and app from the dish editor', () => {
  const h = useHarness();

  it('switches a dish off for delivery on the website only; every size together; on again', () => {
    seedOutlet(h);
    save(h, S.tandooriChicken, { website: { DELIVERY: { sold: false } } });
    const half = onlineItemKey(S.tandooriChicken, S.tcHalf);
    expect(fulfilmentOffered(sync(h).website, half, 'DELIVERY')).toBe(false);
    expect(fulfilmentOffered(sync(h).website, half, 'PICKUP')).toBe(true);
    expect(fulfilmentOffered(sync(h).app, half, 'DELIVERY')).toBe(true);
    expect(sync(h).website.fulfilment!.deliveryOff.filter((k) => k.startsWith(S.tandooriChicken))).toHaveLength(2);
    save(h, S.tandooriChicken, { website: { DELIVERY: { sold: true } } });
    expect(sync(h).website.fulfilment!.deliveryOff).toEqual([]);
    expect(audits(h)).toBe(2);
  });

  it('own takeaway and delivery prices: "same" becomes "different" for this dish only; the hub menu carries them', () => {
    seedOutlet(h);
    h.run('SetConfig', { values: { 'online.settings': { ...getConfig(h.db)['online.settings'], channels: { app: true, website: true, swiggy: false, zomato: false, ownly: false } } } });
    // an old, unused pickup price for another dish while the pricing is "same"
    h.run('SetConfig', { values: { 'online.menuSync': { ...sync(h), website: { ...sync(h).website, fulfilment: { pickupOff: [], deliveryOff: [], pricing: 'same', pickupPrices: { [S.butterNaan]: 1 }, deliveryPrices: {} } } } } });
    save(h, S.dalMakhani, { website: { PICKUP: { prices: [{ variantId: null, pricePaise: 26_000 }] }, DELIVERY: { prices: [{ variantId: null, pricePaise: 31_000 }] } } });
    const w = sync(h).website;
    expect(w.fulfilment).toMatchObject({ pricing: 'custom', pickupPrices: { [S.dalMakhani]: 26_000 }, deliveryPrices: { [S.dalMakhani]: 31_000 } });
    expect(fulfilmentPrice(S.butterNaan, 6_000, w, 'PICKUP')).toBe(6_000); // the unused price did not come alive
    const cfg = getConfig(h.db);
    const item = publishedMenu(h.db, cfg['online.settings'], cfg).body.items.find((i) => i.id === S.dalMakhani)!;
    expect(item.fulfilmentPrices).toEqual({ website: { PICKUP: 26_000, DELIVERY: 31_000 } });
  });

  it('null prices take the dish back to the channel price; other dishes keep theirs; per size', () => {
    seedOutlet(h);
    const half = onlineItemKey(S.tandooriChicken, S.tcHalf);
    h.run('SetConfig', { values: { 'online.menuSync': { ...sync(h), app: { ...sync(h).app, fulfilment: { pickupOff: [], deliveryOff: [], pricing: 'custom', pickupPrices: { [S.butterNaan]: 9_000 }, deliveryPrices: {} } } } } });
    save(h, S.tandooriChicken, { app: { PICKUP: { prices: [{ variantId: S.tcHalf, pricePaise: 33_000 }] } } });
    expect(sync(h).app.fulfilment!.pickupPrices).toEqual({ [S.butterNaan]: 9_000, [half]: 33_000 });
    save(h, S.tandooriChicken, { app: { PICKUP: { prices: null } } });
    expect(sync(h).app.fulfilment!.pickupPrices).toEqual({ [S.butterNaan]: 9_000 });
  });

  it('no change: nothing written (idempotent replay too)', () => {
    seedOutlet(h);
    save(h, S.dalMakhani, { website: { PICKUP: { sold: true, prices: null } } });
    expect(audits(h)).toBe(0);
    const cmd = { commandId: newId() };
    save(h, S.dalMakhani, { app: { DELIVERY: { sold: false } } }, cmd);
    save(h, S.dalMakhani, { app: { DELIVERY: { sold: false } } }, cmd);
    expect(audits(h)).toBe(1);
  });

  it('VALIDATION: a dish price when it has sizes, another dish’s size, a channel that has no takeaway; FORBIDDEN without admin', () => {
    seedOutlet(h);
    h.fail('UpsertMenuItem', { ...payloadOf(h, S.tandooriChicken), channelFulfilment: { website: { PICKUP: { prices: [{ variantId: null, pricePaise: 1 }] } } } }, 'VALIDATION');
    h.fail('UpsertMenuItem', { ...payloadOf(h, S.dalMakhani), channelFulfilment: { website: { PICKUP: { prices: [{ variantId: S.tcHalf, pricePaise: 1 }] } } } }, 'VALIDATION');
    h.fail('UpsertMenuItem', { ...payloadOf(h, S.dalMakhani), channelFulfilment: { swiggy: { PICKUP: { sold: false } } } }, 'VALIDATION');
    h.fail('UpsertMenuItem', { ...payloadOf(h, S.dalMakhani), channelFulfilment: { website: { DELIVERY: { sold: false } } } }, 'FORBIDDEN', { rights: denyAll });
  });
});
