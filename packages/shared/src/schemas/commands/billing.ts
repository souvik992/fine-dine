// Payload schemas for PrintBill, Settle, DayEnd and SetConfig (docs/03-command-api.md).
import { couponCodeSchema } from '../../coupons.js';
import { loyaltySettingsSchema } from '../../loyalty.js';
import { menuSyncSchema, onlineSettingsSchema } from '../../online.js';
import { z } from 'zod';
import { gstinProblem } from '../../gstin.js';
import { BILL_NUMBER_STYLES, BILL_PREFIX_RE } from '../../numbering.js';
import { billDisplaySchema, billLogoSchema } from '../../bill-display.js';
import { kotDisplaySchema, printDesignSchema } from '../../print-design.js';
import { ulidSchema } from '../envelope.js';
import { tendersSchema } from './tenders.js';

const paise = z.number().int().min(0).max(100_000_000_000);
const text = (max: number) => z.string().trim().min(1).max(max);
const gstin = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .superRefine((g, ctx) => {
    const problem = gstinProblem(g);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });

export const printBillSchema = z
  .object({
    /** pct: value in basis points (1000 = 10%); amount: value in paise. A reason is required when value > 0. */
    discount: z
      .object({ kind: z.enum(['pct', 'amount']), value: z.number().int().min(0), reason: text(80).nullable().default(null) })
      .strict()
      .refine((d) => d.kind !== 'pct' || d.value <= 10_000, { message: 'percent discount cannot exceed 100%', path: ['value'] })
      .refine((d) => d.value === 0 || d.reason !== null, { message: 'a discount needs a reason', path: ['reason'] })
      .nullable()
      .default(null),
    /** Off unless the guest accepts it (CCPA guidance); rateBp falls back to the outlet setting. */
    serviceCharge: z
      .object({ enabled: z.boolean(), rateBp: z.number().int().min(0).max(2_000).optional() })
      .strict()
      .nullable()
      .default(null),
    customer: z
      .object({
        name: text(60).nullable().default(null),
        phone: z.string().trim().regex(/^\+?[0-9 -]{6,16}$/, 'not a phone number').nullable().default(null),
        gstin: gstin.nullable().default(null),
      })
      .strict()
      .nullable()
      .default(null),
    /** A coupon code (Settings › Coupons / Offers): becomes the bill discount, so `discount` must be empty. */
    coupon: couponCodeSchema.nullable().default(null),
    /**
     * Loyalty points to redeem (Settings › Coupons › Loyalty points) from the guest's mobile (customer.phone, else the
     * order's): their value becomes the bill discount, so `discount` and `coupon` must be empty.
     */
    loyaltyPoints: z.number().int().min(1).max(10_000_000).nullable().default(null),
  })
  .strict()
  .refine((p) => !p.coupon || !p.discount || p.discount.value === 0, { message: 'a coupon replaces the discount: give one or the other', path: ['coupon'] })
  .refine((p) => !p.loyaltyPoints || (!p.coupon && (!p.discount || p.discount.value === 0)), {
    message: 'loyalty points replace the discount and the coupon: give only one',
    path: ['loyaltyPoints'],
  });

export { TENDER_MODES, tendersSchema, type PaymentMode, type TenderMode } from './tenders.js';

export const settleSchema = z
  .object({
    billId: ulidSchema,
    tenders: tendersSchema,
  })
  .strict()
  .refine((s) => s.tenders.every((t) => t.mode !== 'complimentary' || t.ref !== null), {
    message: 'a complimentary bill needs a reason in ref',
    path: ['tenders'],
  });

/** SplitBill (docs/03, docs/08 "Split bills"): on a printed bill; each part becomes its own numbered bill. */
export const splitBillSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('equal'), parts: z.number().int().min(2).max(20) }).strict(),
  z.object({ mode: z.literal('proportion'), parts: z.array(z.object({ weight: z.number().int().min(1).max(100) }).strict()).min(2).max(20) }).strict(),
  z
    .object({
      mode: z.literal('items'),
      /** Every billed line's whole quantity must be assigned; a line may be shared (2 naan here, 1 there). */
      parts: z
        .array(z.object({ items: z.array(z.object({ orderItemId: ulidSchema, qty: z.number().int().min(1).max(999) }).strict()).min(1).max(200) }).strict())
        .min(2)
        .max(20),
    })
    .strict(),
]);

// ---- void and cash (P2-06) ----

const cashReason = text(120);
/** Cancels a printed or settled bill of the current business date; payments are reversed, the number is kept. */
export const voidBillSchema = z.object({ billId: ulidSchema, reason: cashReason }).strict();
/** Cash put into / taken out of the drawer (float, petty expenses); recorded for the day-end count. */
export const payInSchema = z.object({ amountPaise: z.number().int().min(1).max(1_000_000_000), reason: cashReason }).strict();
export const payOutSchema = payInSchema;
export const openDrawerSchema = z.object({ reason: cashReason }).strict();

/** `print` false: the sales report (Z-report) is kept but not printed; PrintZReport prints it later. */
export const dayEndSchema = z.object({ cashCountedPaise: paise, print: z.boolean().optional() }).strict();
/** Start of the business date: the cash in hand (counted toward the cash expected at day end). */
export const startDaySchema = z.object({ openingCashPaise: paise }).strict();
/**
 * Prints a sales report (Z-report): the stored one of a closed business date (`businessDate`), or the open day's figures
 * so far with the cash counted (`cashCountedPaise`; Day end › Sales report › Print, before closing).
 */
/** Reports › Daily sales report: print it for these business dates on the bill printer. */
export const printSalesReportSchema = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .strict()
  .refine((p) => p.from <= p.to, { message: 'from must not be after to', path: ['to'] });

export const printZReportSchema = z
  .object({ businessDate: z.iso.date().optional(), cashCountedPaise: paise.optional() })
  .strict()
  .refine((p) => (p.businessDate === undefined) !== (p.cashCountedPaise === undefined), 'Send the closed date, or the cash counted for today.');

/** Outlet settings stored in the `config` table (one JSON value per key). */
export const configSchemas = {
  'outlet.name': text(60),
  'outlet.addressLines': z.array(text(48)).max(4),
  'outlet.gstin': gstin.nullable(),
  'outlet.fssai': z.string().trim().regex(/^\d{14}$/, 'FSSAI licence numbers have 14 digits').nullable(),
  'outlet.phone': z.string().trim().max(32).nullable(),
  'bill.prefix': z.string().trim().regex(BILL_PREFIX_RE, '1 to 3 capital letters or digits'),
  /** How bill numbers are written: a preset style and the counter's digits (with the prefix, at most 16 characters). */
  'bill.numberFormat': z.object({ style: z.enum(BILL_NUMBER_STYLES), digits: z.number().int().min(4).max(8) }).strict(),
  'bill.footerLines': z.array(text(48)).max(3),
  'bill.roundOffStep': z.union([z.literal(0), z.literal(50), z.literal(100)]),
  'bill.roundOffTie': z.enum(['up', 'down']),
  'bill.serviceChargeBp': z.number().int().min(0).max(2_000),
  'bill.upiVpa': z.string().trim().regex(/^[\w.-]{2,64}@[\w.-]{2,64}$/, 'not a UPI id').nullable(),
  'bill.upiPayeeName': z.string().trim().max(40).nullable(),
  'bill.printerId': ulidSchema.nullable(),
  'bill.display': billDisplaySchema,
  'bill.logo': billLogoSchema.nullable(),
  /** An uploaded bill design (.tiffinreceipt, as quickPOS); null prints the standard bill. */
  'bill.design': printDesignSchema.nullable(),
  /** The standard KOT's options (Settings › Kitchen › KOT design). */
  'kot.display': kotDisplaySchema,
  /** An uploaded KOT design (.tiffinkot, as quickPOS); null prints the standard KOT with kot.display. */
  'kot.design': printDesignSchema.nullable(),
  'kot.default_station_id': ulidSchema.nullable(),
  /** P4-02: a kitchen ticket turns amber, then red, after this many minutes without being bumped. */
  'kds.amberMin': z.number().int().min(1).max(120),
  'kds.redMin': z.number().int().min(2).max(240),
  /** The outlet uses kitchen screens: the order screen says "Kitchen" (else "Print KOT"). Stations still say which have a screen. */
  'kds.enabled': z.boolean(),
  /** Touch POS machines: an on-screen number pad and keyboard for every box (Settings › Outlet & bills). This terminal can override it. */
  'pos.touchKeyboard': z.boolean(),
  /**
   * Stock › Materials: a dish turns off on every channel while a material in its recipe is at zero or below, and comes
   * back on by itself when stock is added (menu_item_stock_out, migration 0030). Off: stock never touches the menu.
   */
  'stock.autoSoldOut': z.boolean(),
  /** With kitchen screens on: also print paper KOTs at stations that have a screen (stations without one always print). */
  'kds.printPaper': z.boolean(),
  /** P4-04: a booking holds its tables from this many minutes before its time… */
  'reservation.holdMin': z.number().int().min(0).max(240),
  /** …until this many minutes after it (a no-show then stops blocking the table). */
  'reservation.graceMin': z.number().int().min(0).max(120),
  /** P4-06: online orders through the order hub (the hub link and its device key are not here). */
  'online.settings': onlineSettingsSchema,
  /** Menu sync per channel (Settings › Online orders › a channel's Menu sync): which dishes each lists, at what price. */
  'online.menuSync': menuSyncSchema,
  /** P2-08: a second folder for backup copies (USB drive, another disk), an absolute path; null = none. */
  'backup.copyDir': z
    .string()
    .trim()
    .max(260)
    .regex(/^([A-Za-z]:[\\/]|\\\\|\/)/, 'use a full folder path, like E:\\ or D:\\Backups')
    .nullable(),
  /**
   * P6-02: terminals, captain phones and kitchen screens may reach this outlet through DinePOS Cloud
   * (https://<store>.<cloud>), tunnelled to this PC. Needs the outlet connected to the cloud.
   */
  'cloud.remoteDevices': z.boolean(),
  /** Loyalty points (Settings › Coupons › Loyalty points): earning and redeeming rules. */
  'loyalty.settings': loyaltySettingsSchema,
} as const;

export type ConfigKey = keyof typeof configSchemas;
export type OutletConfig = { [K in ConfigKey]: z.infer<(typeof configSchemas)[K]> };

export const setConfigSchema = z
  .object({ values: z.object(configSchemas).partial().strict() })
  .strict()
  .refine((p) => Object.keys(p.values).length > 0, { message: 'nothing to change' });

export type PrintBillPayload = z.infer<typeof printBillSchema>;
export type SettlePayload = z.infer<typeof settleSchema>;
export type DayEndPayload = z.infer<typeof dayEndSchema>;
export type StartDayPayload = z.infer<typeof startDaySchema>;
export type SplitBillPayload = z.infer<typeof splitBillSchema>;
export type SetConfigPayload = z.infer<typeof setConfigSchema>;
