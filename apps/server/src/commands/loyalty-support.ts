import { phoneDigits } from '@dinepos/shared';
import type { Db } from '../db/connection.js';

/**
 * A guest's points: earned minus redeemed over bills that are not void (migration 0028). `exceptBillId` leaves out that
 * bill's own redeemed points (printing a bill again replaces them).
 */
export function loyaltyBalance(db: Db, phone: string, exceptBillId: string | null = null): number {
  return db
    .prepare(
      `SELECT COALESCE(SUM(CASE lp.kind WHEN 'earn' THEN lp.points ELSE -lp.points END), 0)
       FROM loyalty_points lp JOIN bill b ON b.id = lp.bill_id
       WHERE lp.phone = ? AND b.state <> 'void' AND NOT (lp.kind = 'redeem' AND lp.bill_id IS ?)`,
    )
    .pluck()
    .get(phone, exceptBillId) as number;
}

/** Every guest's balance by mobile digits (Settings › Customers). */
export function loyaltyBalances(db: Db): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT lp.phone, SUM(CASE lp.kind WHEN 'earn' THEN lp.points ELSE -lp.points END) AS balance
       FROM loyalty_points lp JOIN bill b ON b.id = lp.bill_id WHERE b.state <> 'void' GROUP BY lp.phone`,
    )
    .all() as Array<{ phone: string; balance: number }>;
  return new Map(rows.map((r) => [r.phone, r.balance]));
}

/** The mobile digits of an order's guest, or null. */
export function orderGuestPhone(db: Db, orderId: string): string | null {
  return phoneDigits(db.prepare('SELECT customer_phone FROM "order" WHERE id = ?').pluck().get(orderId) as string | null);
}

/** Replaces a bill's earned or redeemed points (none when points is 0). */
export function setBillPoints(db: Db, billId: string, kind: 'earn' | 'redeem', phone: string | null, points: number, valuePaise: number, at: string): void {
  db.prepare('DELETE FROM loyalty_points WHERE bill_id = ? AND kind = ?').run(billId, kind);
  if (phone && points > 0) {
    db.prepare('INSERT INTO loyalty_points (bill_id, kind, phone, points, value_paise, at) VALUES (?, ?, ?, ?, ?, ?)').run(billId, kind, phone, points, valuePaise, at);
  }
}
