// Loyalty points (product owner 2026-12-05). Set up in Settings › Coupons › Loyalty points. A guest is their mobile
// number (customers.ts phoneDigits). Points are earned when a bill is settled, on the bill total paid (not complimentary
// amounts; not online orders). Redeemed in the bill dialog's Points tab: they become the bill discount, an amount taken
// off before GST, exactly like a coupon (docs/08), and cannot be combined with a coupon or a manual discount.
// A bill that is voided gives its redeemed points back and takes its earned points away.
import { z } from 'zod';

export const loyaltySettingsSchema = z
  .object({
    enabled: z.boolean(),
    /** Points earned for each full ₹100 of the bill total paid (0 = guests only redeem what they have). */
    earnPointsPer100: z.number().int().min(0).max(1_000),
    /** What one point takes off a bill, in paise (100 = ₹1). */
    pointValuePaise: z.number().int().min(1).max(10_000),
    /** The fewest points a guest can redeem on one bill. */
    minRedeemPoints: z.number().int().min(1).max(1_000_000),
    /** Points can take off at most this share of the bill subtotal, in basis points (5000 = 50%). */
    maxRedeemBp: z.number().int().min(1).max(10_000),
  })
  .strict();
export type LoyaltySettings = z.infer<typeof loyaltySettingsSchema>;

/** Off until the owner switches it on: 1 point per ₹100, 1 point = ₹1 (1% back), at least 50 points, up to half the bill. */
export const DEFAULT_LOYALTY_SETTINGS: LoyaltySettings = { enabled: false, earnPointsPer100: 1, pointValuePaise: 100, minRedeemPoints: 50, maxRedeemBp: 5_000 };

/** A guest's points (GET /v1/loyalty/:phone). */
export interface LoyaltyAccount {
  enabled: boolean;
  /** The mobile's digits (customers.ts phoneDigits). */
  phone: string;
  balance: number;
  settings: LoyaltySettings;
}

/** Points earned on this amount paid: the earn rate for each full ₹100. */
export const pointsEarned = (paidPaise: number, s: LoyaltySettings): number => (paidPaise > 0 ? Math.floor(paidPaise / 10_000) * s.earnPointsPer100 : 0);

/** What these points take off a bill, in paise. */
export const pointsValuePaise = (points: number, s: LoyaltySettings): number => points * s.pointValuePaise;

/** The most points this guest can use on a bill with this subtotal (before any discount). */
export function maxRedeemablePoints(balance: number, subtotalPaise: number, s: LoyaltySettings): number {
  const capPaise = Math.floor((subtotalPaise * s.maxRedeemBp) / 10_000);
  return Math.max(0, Math.min(balance, Math.floor(capPaise / s.pointValuePaise)));
}

/** Why these points cannot go on a bill with this subtotal, or null when they can. */
export function loyaltyProblem(points: number, balance: number, subtotalPaise: number, s: LoyaltySettings): string | null {
  if (!s.enabled) return 'Loyalty points are switched off (Settings › Coupons › Loyalty points).';
  if (points > balance) return `The guest has ${balance} point${balance === 1 ? '' : 's'}.`;
  if (points < s.minRedeemPoints) return `Redeem at least ${s.minRedeemPoints} points.`;
  const max = maxRedeemablePoints(balance, subtotalPaise, s);
  if (points > max) return `At most ${max} points on this bill (up to ${s.maxRedeemBp / 100}% of the subtotal).`;
  return null;
}

/** The discount reason printed on the bill. */
export const loyaltyReason = (points: number): string => `Loyalty points (${points} pts)`;
