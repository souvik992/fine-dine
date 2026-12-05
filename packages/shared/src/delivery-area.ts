// Which delivery area an address falls in (Settings › Online orders › Delivery: by distance, by map area or by PIN
// code). Pure; the same rules as the hub's contract (`contract/src/serviceability.ts`), so the POS and the hub agree.
import type { Serviceability } from './online.js';

export interface LatLngPoint {
  lat: number;
  lng: number;
}

/** Is the point inside the area (ray casting on lat / lng; areas are a few km, so the map's curve does not matter)? On an edge counts as inside. */
export function insideArea(p: LatLngPoint, points: readonly LatLngPoint[]): boolean {
  if (points.length < 3) return false;
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i]!;
    const b = points[j]!;
    const cross = (p.lng - a.lng) * (b.lat - a.lat) - (p.lat - a.lat) * (b.lng - a.lng);
    if (Math.abs(cross) < 1e-12 && p.lng >= Math.min(a.lng, b.lng) && p.lng <= Math.max(a.lng, b.lng) && p.lat >= Math.min(a.lat, b.lat) && p.lat <= Math.max(a.lat, b.lat)) return true;
    if (a.lat > p.lat !== b.lat > p.lat && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) inside = !inside;
  }
  return inside;
}

export interface DeliveryCharges {
  /** The area's name (map / PIN code areas), or "Up to N km" for a distance band. */
  name: string;
  deliveryFee: number;
  minOrder: number;
  freeDeliveryAbove: number | null;
  etaMinutes: number;
}

/**
 * The charges that apply to a delivery, by the store's delivery mode: the distance band for `distanceKm`, the first map
 * area holding `location`, or the first PIN code list holding `pincode`. Null: outside the delivery area (or the
 * address lacks what the mode needs).
 */
export function deliveryChargesFor(s: Pick<Serviceability, 'mode' | 'zones' | 'areas' | 'pincodeAreas'>, to: { distanceKm: number | null; location: LatLngPoint | null; pincode: string | null }): DeliveryCharges | null {
  if (s.mode === 'areas') {
    const loc = to.location;
    const a = loc ? s.areas.find((x) => insideArea(loc, x.points)) : undefined;
    return a ? { name: a.name, deliveryFee: a.deliveryFee, minOrder: a.minOrder, freeDeliveryAbove: a.freeDeliveryAbove, etaMinutes: a.etaMinutes } : null;
  }
  if (s.mode === 'pincodes') {
    const pin = to.pincode?.trim();
    const a = pin ? s.pincodeAreas.find((x) => x.pincodes.includes(pin)) : undefined;
    return a ? { name: a.name, deliveryFee: a.deliveryFee, minOrder: a.minOrder, freeDeliveryAbove: a.freeDeliveryAbove, etaMinutes: a.etaMinutes } : null;
  }
  const km = to.distanceKm;
  const z = km === null ? undefined : s.zones.find((x) => km <= x.upToKm);
  return z ? { name: `Up to ${z.upToKm} km`, deliveryFee: z.deliveryFee, minOrder: z.minOrder, freeDeliveryAbove: z.freeDeliveryAbove, etaMinutes: z.etaMinutes } : null;
}

/** "560043, 560016 560017" (commas, spaces or new lines) → the distinct PIN codes in order, and what was not one. */
export function parsePincodes(text: string): { pincodes: string[]; invalid: string[] } {
  const pincodes: string[] = [];
  const invalid: string[] = [];
  for (const t of text.split(/[\s,;]+/).filter(Boolean)) {
    if (!/^[1-9]\d{5}$/.test(t)) invalid.push(t);
    else if (!pincodes.includes(t)) pincodes.push(t);
  }
  return { pincodes, invalid };
}
