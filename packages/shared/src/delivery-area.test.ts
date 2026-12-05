import { describe, expect, it } from 'vitest';
import { deliveryChargesFor, insideArea, parsePincodes } from './delivery-area.js';
import { DEFAULT_SERVICEABILITY, serviceabilitySchema } from './online.js';

const square = [
  { lat: 13.01, lng: 77.635 },
  { lat: 13.01, lng: 77.657 },
  { lat: 13.04, lng: 77.657 },
  { lat: 13.04, lng: 77.635 },
];
const charges = { deliveryFee: 3_000, minOrder: 10_000, freeDeliveryAbove: null, etaMinutes: 30 };

describe('delivery areas', () => {
  it('a point is inside a drawn area (edges and corners count) or outside it; a concave area’s notch is outside', () => {
    expect(insideArea({ lat: 13.03, lng: 77.646 }, square)).toBe(true);
    expect(insideArea({ lat: 13.2, lng: 77.646 }, square)).toBe(false);
    expect(insideArea({ lat: 13.01, lng: 77.64 }, square)).toBe(true);
    expect(insideArea({ lat: 13.04, lng: 77.657 }, square)).toBe(true);
    expect(insideArea({ lat: 13.03, lng: 77.646 }, square.slice(0, 2))).toBe(false);
    const l = [{ lat: 0, lng: 0 }, { lat: 0, lng: 2 }, { lat: 1, lng: 2 }, { lat: 1, lng: 1 }, { lat: 2, lng: 1 }, { lat: 2, lng: 0 }];
    expect(insideArea({ lat: 0.5, lng: 1.5 }, l)).toBe(true);
    expect(insideArea({ lat: 1.5, lng: 1.5 }, l)).toBe(false);
  });

  it('charges come from the mode in force: a distance band, the first map area holding the point, or the PIN code list', () => {
    const s = {
      ...DEFAULT_SERVICEABILITY,
      areas: [{ name: 'Kalyan Nagar', points: square, ...charges }, { name: 'Wide', points: square.map((p) => ({ lat: p.lat + (p.lat > 13.02 ? 1 : -1), lng: p.lng })), ...charges, deliveryFee: 6_000 }],
      pincodeAreas: [{ name: 'East', pincodes: ['560043'], ...charges, deliveryFee: 2_500 }],
    };
    const to = { distanceKm: 2, location: { lat: 13.03, lng: 77.646 }, pincode: '560043' };
    expect(deliveryChargesFor(s, to)).toMatchObject({ name: 'Up to 3 km', deliveryFee: 2_000 });
    expect(deliveryChargesFor({ ...s, mode: 'areas' }, to)).toMatchObject({ name: 'Kalyan Nagar', deliveryFee: 3_000 });
    expect(deliveryChargesFor({ ...s, mode: 'areas' }, { ...to, location: { lat: 13.5, lng: 77.646 } })).toMatchObject({ name: 'Wide', deliveryFee: 6_000 });
    expect(deliveryChargesFor({ ...s, mode: 'areas' }, { ...to, location: null })).toBeNull();
    expect(deliveryChargesFor({ ...s, mode: 'pincodes' }, to)).toMatchObject({ name: 'East', deliveryFee: 2_500 });
    expect(deliveryChargesFor({ ...s, mode: 'pincodes' }, { ...to, pincode: ' 560043 ' })).toMatchObject({ name: 'East' });
    expect(deliveryChargesFor({ ...s, mode: 'pincodes' }, { ...to, pincode: '110001' })).toBeNull();
    expect(deliveryChargesFor({ ...s, mode: 'pincodes' }, { ...to, pincode: null })).toBeNull();
    expect(deliveryChargesFor(s, { ...to, distanceKm: 9 })).toBeNull();
  });

  it('PIN codes are typed with commas, spaces or new lines; repeats are dropped and anything else is reported', () => {
    expect(parsePincodes('560043, 560016\n560017 560043;12345 abc')).toEqual({ pincodes: ['560043', '560016', '560017'], invalid: ['12345', 'abc'] });
    expect(parsePincodes('  ')).toEqual({ pincodes: [], invalid: [] });
  });

  it('the settings check areas: a name, 3 or more points in India, 6-digit PIN codes listed once', () => {
    const ok = serviceabilitySchema.safeParse({ ...DEFAULT_SERVICEABILITY, mode: 'areas', areas: [{ name: ' Home ', points: square, ...charges }] });
    expect(ok.success && ok.data.areas[0]!.name).toBe('Home');
    const bad = (over: object) => serviceabilitySchema.safeParse({ ...DEFAULT_SERVICEABILITY, ...over }).success;
    expect(bad({ areas: [{ name: '', points: square, ...charges }] })).toBe(false);
    expect(bad({ areas: [{ name: 'A', points: square.slice(0, 2), ...charges }] })).toBe(false);
    expect(bad({ areas: [{ name: 'A', points: [...square.slice(0, 2), { lat: 51.5, lng: 0 }], ...charges }] })).toBe(false);
    expect(bad({ pincodeAreas: [{ name: 'A', pincodes: ['56004'], ...charges }] })).toBe(false);
    expect(bad({ pincodeAreas: [{ name: 'A', pincodes: ['560043', '560043'], ...charges }] })).toBe(false);
    expect(bad({ mode: 'roads' })).toBe(false);
  });
});
