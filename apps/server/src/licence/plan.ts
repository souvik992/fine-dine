// The Free plan (PosiNext Cloud, 2026-11-29, like Zoho POS's Free): a key with the feature `plan:free`. It bills on one
// PC with tables, the menu, kitchen tickets, stock, reports, payments, GST and online orders (Swiggy, Zomato); the
// captain app and the kitchen display need seats it does not have (pair-device.ts). It leaves out what the paid plans
// add. What the outlet set up before (a trial, a paid plan) keeps working; Free only stops adding or changing it.
import { PosError } from '../core/errors.js';
import type { Db } from '../db/connection.js';
import { managersAfter } from '../commands/upsert-user.js';
import { parseKey } from './licence.js';

export const FREE_FEATURE = 'plan:free';
export type Plan = 'free' | 'full';

/** What the Free plan leaves out, as the owner reads it in the refusal. */
export const PAID_FEATURES = {
  whatsapp: 'Bills on WhatsApp',
  tableqr: 'Table QR (guests order from a QR code)',
  addons: 'Add-ons',
  purchases: 'Purchases',
  recipes: 'Recipes (stock used per dish)',
  stations: 'More than one kitchen station',
  managers: 'More than one person who manages staff',
} as const;
export type PaidFeature = keyof typeof PAID_FEATURES;

export const planOf = (features: unknown): Plan => (Array.isArray(features) && features.includes(FREE_FEATURE) ? 'free' : 'full');

export function planRequired(feature: PaidFeature): PosError {
  return new PosError('LICENSE', `${PAID_FEATURES[feature]} is not in the Free plan. Choose a plan in your DinePOS account (portal.posinext.com) to use it.`, { plan: 'free', feature });
}

/**
 * The plan of the stored key, read without checking its signature: only for switching something off (the bill's
 * WhatsApp QR, add-on pages), never for allowing anything. A key whose features were changed fails its signature,
 * and then no business day opens at all.
 */
export function storedPlan(db: Db): Plan {
  const raw = (db.prepare('SELECT licence_key FROM licence WHERE id = 1').get() as { licence_key: string | null } | undefined)?.licence_key;
  const k = raw ? parseKey(raw) : null;
  return k ? planOf(k.payload.features) : 'full';
}

/** A command the Free plan does not allow, as a refusal; null when it may run. Checked before the command applies. */
export function planRefusal(db: Db, type: string, payload: unknown): PosError | null {
  const p = (payload ?? {}) as Record<string, unknown>;
  switch (type) {
    case 'RecordPurchase': return planRequired('purchases');
    case 'SetRecipe': case 'ImportRecipes': return planRequired('recipes');
    case 'UpsertStation': {
      const exists = db.prepare('SELECT 1 FROM station WHERE id = ?').get(p.id);
      const n = (db.prepare('SELECT count(*) AS n FROM station').get() as { n: number }).n;
      return !exists && n >= 1 ? planRequired('stations') : null;
    }
    case 'UpsertUser': {
      if (typeof p.id !== 'string' || typeof p.roleId !== 'string') return null; // the command's own checks answer
      const before = db.prepare('SELECT role_id, active FROM app_user WHERE id = ?').get(p.id) as { role_id: string; active: number } | undefined;
      const now = managersAfter(db, { id: p.id, roleId: before?.role_id ?? '', active: before?.active === 1 });
      const after = managersAfter(db, { id: p.id, roleId: p.roleId, active: p.active !== false });
      return after > 1 && after > now ? planRequired('managers') : null;
    }
    default: return null;
  }
}
