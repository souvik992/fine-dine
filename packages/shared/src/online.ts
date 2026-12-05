// Online orders through the order hub (P4-06). The hub's contract v1 lives in pos-backend/contract; these are the
// parts DinePOS uses, copied as they are there (field names, states, paise, ms since epoch). Never rename: v1 only adds.
import { z } from 'zod';
import { mulDivRound } from './money.js';
import { tendersSchema } from './schemas/commands/tenders.js';

export const PLATFORM_CHANNELS = ['swiggy', 'zomato', 'ownly'] as const;
export type PlatformChannel = (typeof PLATFORM_CHANNELS)[number];
export const SALES_CHANNELS = ['app', 'website', ...PLATFORM_CHANNELS] as const;
export type SalesChannel = (typeof SALES_CHANNELS)[number];

export const HUB_ORDER_STATES = [
  'PLACED', 'PAYMENT_PENDING', 'PAYMENT_FAILED', 'SENT_TO_STORE', 'RECEIVED',
  'ACCEPTED', 'REJECTED', 'AUTO_REJECTED', 'PREPARING', 'READY',
  'OUT_FOR_DELIVERY', 'DELIVERED', 'PICKED_UP', 'CANCELLED',
] as const;
export type HubOrderState = (typeof HUB_ORDER_STATES)[number];
export const HUB_TERMINAL: readonly HubOrderState[] = ['REJECTED', 'AUTO_REJECTED', 'CANCELLED', 'DELIVERED', 'PICKED_UP'];

export const REJECT_REASONS = ['ITEM_UNAVAILABLE', 'TOO_BUSY', 'CLOSING', 'OUT_OF_DELIVERY_AREA', 'OTHER'] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

export interface HubOrderLine {
  itemId: string;
  name: string;
  qtyMilli: number;
  unitPrice: number;
  modifiers: Array<{ id: string; name: string; price: number }>;
  note: string | null;
  lineTotal: number;
}

/** A Swiggy / Zomato order's own details, as the hub sends them (contract `ExternalOrder`, P6-06). Paise. */
export interface HubExternalOrder {
  platform: PlatformChannel;
  /** The platform's own order number (what its rider and the customer quote). */
  orderId: string;
  /** Who delivers: the platform's riders, or the store's own (self-delivery). */
  deliveredBy: 'platform' | 'store';
  /** The OTP the platform's rider gives at pickup, when the platform sends one. */
  otp: string | null;
  /** What the platform charged the customer, with its own discounts and charges. */
  platformTotal: number;
  charges: Array<{ title: string; amount: number }>;
  discounts: Array<{ title: string; amount: number; byStore: boolean }>;
  /** Things the store should know before accepting (an item not on the menu, cash the rider collects, ...). */
  notes: string[];
  riderStatus?: string | null;
  prepTime?: { min: number; max: number; suggested: number };
}

/** An order as the hub sends it (contract `Order`). */
export interface HubOrder {
  id: string;
  number: string;
  storeId: string;
  channel: SalesChannel;
  state: HubOrderState;
  fulfilment: 'PICKUP' | 'DELIVERY';
  payment: 'ONLINE' | 'COD';
  paid: boolean;
  customer: { name: string | null; mobile: string; verified: boolean };
  address: { line1: string; line2: string | null; landmark: string | null; city: string; pincode: string } | null;
  lines: HubOrderLine[];
  note: string | null;
  itemsTotal: number;
  deliveryFee: number;
  packagingFee: number;
  total: number;
  distanceKm: number | null;
  location: { lat: number; lng: number } | null;
  prepMinutes: number | null;
  etaAt: number | null;
  menuVersion: number;
  placedAt: number;
  acceptBy: number | null;
  rider: { name: string; phone: string | null } | null;
  posBillNo: string | null;
  rejectReason: RejectReason | null;
  reasonText: string | null;
  /** Swiggy / Zomato orders only (P6-06). */
  external?: HubExternalOrder | null;
}

/** A Swiggy / Zomato order (the platform arranges the customer, the price shown and usually the delivery). */
export const isPlatformOrder = (o: Pick<HubOrder, 'channel'>): o is { channel: PlatformChannel } => PLATFORM_CHANNELS.some((c) => c === o.channel);

/**
 * Is the money collected at the door (cash on delivery or at pickup, settled when the order is finished)? Website/app
 * cash orders, and Swiggy/Zomato cash orders the store's own rider delivers. Every other Swiggy/Zomato order is paid by
 * the platform later: settled as `other` when accepted (product owner, 2026-11-07).
 */
export const cashAtDoor = (o: Pick<HubOrder, 'channel' | 'payment' | 'external'>): boolean =>
  o.payment === 'COD' && (!isPlatformOrder(o) || o.external?.deliveredBy === 'store');

/** Events down the POS's stream (contract `PosEvent`; rider/notice events are for Swiggy/Zomato and are ignored). */
export type HubEvent =
  | { seq: number; type: 'order.created'; at: number; order: HubOrder }
  | { seq: number; type: 'order.cancelled'; at: number; orderId: string; by: 'customer' | 'aggregator'; reasonText: string | null }
  | { seq: number; type: 'order.auto_rejected'; at: number; orderId: string }
  | { seq: number; type: 'order.updated'; at: number; orderId: string; state: HubOrderState; by: 'pos' | 'aggregator' }
  | { seq: number; type: 'order.rider'; at: number; orderId: string; rider: HubOrder['rider']; riderStatus?: string | null }
  | { seq: number; type: 'order.notice'; at: number; orderId: string };

// ---------------------------------------------------------------- settings

const paise = z.number().int().min(0).max(10_000_00);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'a time like 10:00');
const slots = z.array(z.object({ open: time, close: time }).strict()).max(2);

const areaCharges = { deliveryFee: paise, minOrder: paise, freeDeliveryAbove: paise.nullable(), etaMinutes: z.number().int().min(5).max(240) };
const areaName = z.string().trim().min(1, 'give the area a name').max(60);
const indiaPoint = z.object({ lat: z.number().min(6).max(38), lng: z.number().min(68).max(98) }).strict();
/** A delivery area drawn on the map: its corners in order; the last joins back to the first. */
export const mapAreaSchema = z.object({ name: areaName, points: z.array(indiaPoint).min(3).max(60), ...areaCharges }).strict();
export type MapArea = z.infer<typeof mapAreaSchema>;
/** A delivery area as postal PIN codes. */
export const pincodeAreaSchema = z
  .object({ name: areaName, pincodes: z.array(z.string().regex(/^[1-9]\d{5}$/, 'PIN codes are 6 digits, like 560037')).min(1).max(300), ...areaCharges })
  .strict()
  .refine((a) => new Set(a.pincodes).size === a.pincodes.length, { message: 'a PIN code is listed twice', path: ['pincodes'] });
export type PincodeArea = z.infer<typeof pincodeAreaSchema>;
/** How the store decides where it delivers: road distance bands, areas drawn on the map, or PIN codes. */
export const DELIVERY_MODES = ['km', 'areas', 'pincodes'] as const;
export type DeliveryMode = (typeof DELIVERY_MODES)[number];

/** Where the store delivers, what it charges and when it is open (contract `ServiceabilityConfig`; the hub checks it too). */
export const serviceabilitySchema = z
  .object({
    location: z.object({ lat: z.number().min(6).max(38), lng: z.number().min(68).max(98), label: z.string().max(200) }).strict().nullable(),
    zones: z
      .array(
        z
          .object({ upToKm: z.number().positive().max(25), deliveryFee: paise, minOrder: paise, freeDeliveryAbove: paise.nullable(), etaMinutes: z.number().int().min(5).max(240) })
          .strict(),
      )
      .max(6),
    packagingFee: z.number().int().min(0).max(500_00),
    pickup: z.object({ minOrder: paise, etaMinutes: z.number().int().min(5).max(240) }).strict(),
    hours: z.object({ 0: slots, 1: slots, 2: slots, 3: slots, 4: slots, 5: slots, 6: slots }).strict(),
    roadFactor: z.number().min(1).max(2).default(1.3),
    /** Which list decides delivery; settings saved before modes existed are distance bands. The other lists are kept. */
    mode: z.enum(DELIVERY_MODES).default('km'),
    /** By map area: the first area (in this order) holding the delivery point applies. */
    areas: z.array(mapAreaSchema).max(20).default([]),
    /** By PIN code: the first list holding the address's PIN code applies. */
    pincodeAreas: z.array(pincodeAreaSchema).max(20).default([]),
  })
  .strict()
  .refine((s) => s.zones.every((z, i) => i === 0 || z.upToKm > s.zones[i - 1]!.upToKm), { message: 'distance bands must go up', path: ['zones'] });
export type Serviceability = z.infer<typeof serviceabilitySchema>;

const everyDay = (open: string, close: string) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ open, close }]])) as Serviceability['hours'];
export const DEFAULT_SERVICEABILITY: Serviceability = {
  location: null,
  // one band to start with (Add a band for more)
  zones: [{ upToKm: 3, deliveryFee: 2000, minOrder: 10000, freeDeliveryAbove: 50000, etaMinutes: 35 }],
  packagingFee: 0,
  pickup: { minOrder: 0, etaMinutes: 25 },
  hours: everyDay('12:00', '23:00'),
  roadFactor: 1.3,
  mode: 'km',
  areas: [],
  pincodeAreas: [],
};

// ---------------------------------------------------------------- menu sync per channel (quickPOS ODS)

/** How a guest gets the order on the website or app: the hub's `Fulfilment`. */
export const FULFILMENTS = ['PICKUP', 'DELIVERY'] as const;
export type FulfilmentMode = (typeof FULFILMENTS)[number];
/** The channels whose guests choose pickup or delivery (Swiggy, Zomato and Ownly always deliver). */
export const FULFILMENT_CHANNELS = ['website', 'app'] as const;
export type FulfilmentChannel = (typeof FULFILMENT_CHANNELS)[number];

/** Largest own price menu sync keeps (₹10,000), so a saved menu sync always passes its schema. */
export const MAX_CHANNEL_PRICE_PAISE = 10_000_00;

const onlineIdSchema = z.string().min(1).max(120);
const ownPricesSchema = z.record(onlineIdSchema, z.number().int().min(0).max(MAX_CHANNEL_PRICE_PAISE));
export const fulfilmentSyncSchema = z
  .object({
    pickupOff: z.array(onlineIdSchema).max(4000),
    deliveryOff: z.array(onlineIdSchema).max(4000),
    pricing: z.enum(['same', 'custom']),
    pickupPrices: ownPricesSchema,
    deliveryPrices: ownPricesSchema,
  })
  .strict();
export type FulfilmentSync = z.infer<typeof fulfilmentSyncSchema>;

/**
 * One channel's menu: which dishes it lists (all / all except / only; menu item ids, every size of a dish together)
 * and its prices — the POS price, or the POS price changed by a percentage (to the nearest rupee) with prices set per
 * dish or size (online item ids, "<itemId>" or "<itemId>:<variantId>"). An online bill for that channel uses these prices.
 */
export const channelSyncSchema = z
  .object({
    mode: z.enum(['all', 'exclude', 'include']),
    items: z.array(z.string().min(1).max(60)).max(2000),
    pricing: z.enum(['same', 'custom']),
    /** -50% … +100%, in basis points (1500 = +15%). */
    markupBp: z.number().int().min(-5000).max(10_000),
    prices: z.record(z.string().min(1).max(120), z.number().int().min(0).max(MAX_CHANNEL_PRICE_PAISE)),
    /**
     * Website and app: pickup and delivery per dish or size (online item ids). Off lists switch it off for that way of
     * ordering; with pricing `custom`, own pickup / delivery prices (a missing one: the channel price). Absent: both
     * offered at the channel price.
     */
    fulfilment: fulfilmentSyncSchema.optional(),
  })
  .strict();
export type ChannelSync = z.infer<typeof channelSyncSchema>;
const everything: ChannelSync = { mode: 'all', items: [], pricing: 'same', markupBp: 0, prices: {} };
export const menuSyncSchema = z.object({ app: channelSyncSchema, website: channelSyncSchema, swiggy: channelSyncSchema, zomato: channelSyncSchema, ownly: channelSyncSchema.default(everything) }).strict();
export type MenuSync = z.infer<typeof menuSyncSchema>;
export const DEFAULT_MENU_SYNC: MenuSync = { app: everything, website: everything, swiggy: everything, zomato: everything, ownly: everything };

/** The online item id of a dish or one of its sizes, as menu sync prices and the hub use it. */
export const onlineItemKey = (itemId: string, variantId: string | null): string => (variantId ? `${itemId}:${variantId}` : itemId);

/** A dish's own prices on a channel (per size, or for the dish), as the dish editor shows them. Empty: none. */
export function ownChannelPrices(s: Pick<ChannelSync, 'pricing' | 'prices'>, itemId: string): Array<{ variantId: string | null; pricePaise: number }> {
  if (s.pricing !== 'custom') return [];
  return Object.entries(s.prices)
    .filter(([k]) => k === itemId || k.startsWith(`${itemId}:`))
    .map(([k, pricePaise]) => ({ variantId: k === itemId ? null : k.slice(itemId.length + 1), pricePaise }))
    .sort((a, b) => (a.variantId ?? '').localeCompare(b.variantId ?? ''));
}

/** Is the dish or size offered for pickup / delivery on this channel (website and app; others always)? */
export const fulfilmentOffered = (s: Pick<ChannelSync, 'fulfilment'>, onlineId: string, mode: FulfilmentMode): boolean =>
  !(mode === 'PICKUP' ? s.fulfilment?.pickupOff : s.fulfilment?.deliveryOff)?.includes(onlineId);

/** Its own pickup / delivery price on this channel, if it has one (pricing `custom`). */
export function ownFulfilmentPrice(s: Pick<ChannelSync, 'fulfilment'>, onlineId: string, mode: FulfilmentMode): number | undefined {
  const f = s.fulfilment;
  if (!f || f.pricing !== 'custom') return undefined;
  return (mode === 'PICKUP' ? f.pickupPrices : f.deliveryPrices)[onlineId];
}

/** The price a guest pays for pickup or delivery: its own price there, else the channel price (channelPrice). */
export const fulfilmentPrice = (onlineId: string, posPricePaise: number, s: Pick<ChannelSync, 'pricing' | 'markupBp' | 'prices' | 'fulfilment'>, mode: FulfilmentMode): number =>
  ownFulfilmentPrice(s, onlineId, mode) ?? channelPrice(onlineId, posPricePaise, s);

/** Does this channel list the dish? */
export const channelLists = (s: ChannelSync, menuItemId: string): boolean => s.mode === 'all' || (s.mode === 'include' ? s.items.includes(menuItemId) : !s.items.includes(menuItemId));

/**
 * A dish's price on a channel (paise): exactly the hub's rule (contract `channelPrice`), so the customer's total and
 * the DinePOS bill agree. Own price first, else the POS price changed by the percentage and rounded to the rupee.
 */
export function channelPrice(onlineItemId: string, posPricePaise: number, s: Pick<ChannelSync, 'pricing' | 'markupBp' | 'prices'>): number {
  if (s.pricing !== 'custom') return posPricePaise;
  const own = s.prices[onlineItemId];
  if (own !== undefined && Number.isSafeInteger(own) && own >= 0) return own;
  if (!s.markupBp) return posPricePaise;
  const raised = mulDivRound(posPricePaise, 10_000 + s.markupBp, 10_000);
  return Math.max(0, raised + 50 - ((raised + 50) % 100)); // to the nearest rupee
}

/** Online-order settings (Settings › Online orders); stored in `config` like the other outlet settings. */
export const onlineSettingsSchema = z
  .object({
    enabled: z.boolean(),
    acceptMode: z.enum(['manual', 'auto']),
    acceptTimeoutMin: z.number().int().min(2).max(15),
    /** Where the outlet sells (Swiggy / Zomato through UrbanPiper on the hub, P6-06): all on unless switched off; settings saved before keep loading. */
    channels: z.object({ app: z.boolean(), website: z.boolean(), swiggy: z.boolean().default(true), zomato: z.boolean().default(true), ownly: z.boolean().default(false) }).strict(),
    fulfilment: z.object({ pickup: z.boolean(), delivery: z.boolean() }).strict(),
    payments: z.object({ online: z.boolean(), cod: z.boolean() }).strict(),
    /** GST on delivery and packaging charges (basis points); 0% (exempt) unless chosen. Null ("Not set"): no fees can be charged (the hub refuses them). */
    feeTaxBp: z.number().int().min(0).max(2800).nullable(),
    /** Kitchen time used when accepting without changing it. */
    prepMinutes: z.number().int().min(1).max(180),
    /** What prints when an order is accepted (by staff or automatically); the rest can be printed from the order card. */
    printOnAccept: z.object({ bill: z.boolean(), kot: z.boolean() }).strict().default({ bill: true, kot: true }),
    serviceability: serviceabilitySchema,
  })
  .strict();
export type OnlineSettings = z.infer<typeof onlineSettingsSchema>;

/** Online orders bar: stop or start selling on one channel (right menu.stock, like Menu on/off). */
export const setChannelSellingSchema = z.object({ channel: z.enum(SALES_CHANNELS), on: z.boolean() }).strict();
export type SetChannelSellingPayload = z.infer<typeof setChannelSellingSchema>;

export const DEFAULT_ONLINE_SETTINGS: OnlineSettings = {
  enabled: false,
  acceptMode: 'manual',
  acceptTimeoutMin: 5,
  channels: { app: true, website: true, swiggy: true, zomato: true, ownly: false },
  fulfilment: { pickup: true, delivery: false },
  payments: { online: true, cod: true },
  feeTaxBp: 0,
  prepMinutes: 20,
  printOnAccept: { bill: true, kot: true },
  serviceability: DEFAULT_SERVICEABILITY,
};

/** `GET /v1/online` for Settings and the Online orders screen. */
export interface OnlineStatus {
  paired: boolean;
  hubUrl: string | null;
  store: { slug: string; name: string } | null;
  connection: 'off' | 'not-paired' | 'connecting' | 'connected' | 'retrying';
  lastError: string | null;
  lastEventAt: string | null;
  /** Taking orders now (online on, paired, a business day open). */
  accepting: boolean;
  /** Why not, when not accepting: online orders switched off, or no business day open (online on). */
  notAcceptingReason?: 'online-off' | 'no-business-day' | null;
  pendingActions: number;
  menuVersion: number;
  ownly?: { enabled: boolean; menuPublished: boolean; menuPending: boolean; ordering: boolean | null };
}

// ---------------------------------------------------------------- Swiggy / Zomato set-up from the POS

/** The platforms the hub reaches through UrbanPiper (Ownly has its own link on the hub). */
export const URBANPIPER_PLATFORMS = ['swiggy', 'zomato'] as const;
export type UrbanPiperPlatform = (typeof URBANPIPER_PLATFORMS)[number];

/**
 * `GET /v1/online/platforms`: the outlet at Swiggy / Zomato as the hub keeps it (posinext-cloud `GET /v1/pos/urbanpiper`).
 * `available` false: the hub has no UrbanPiper account yet (only the POS provider can add it).
 */
export interface PlatformLinkView {
  available: boolean;
  set: boolean;
  city: string;
  address: string;
  phone: string;
  platforms: UrbanPiperPlatform[];
  enabled: boolean;
  swiggyId: string;
  zomatoId: string;
  packMode: 'none' | 'per_item' | 'percent';
  /** As typed: rupees per item, or a percentage. */
  packValue: string;
  menuSent: boolean;
  /** Calls to UrbanPiper still waiting to go. */
  pending: number;
  /** The newest activity first (sent, received, refused). `at`: ms since epoch. */
  log: Array<{ at: number; dir: 'in' | 'out'; kind: string; ok: boolean; text: string }>;
}

const platformId = z.string().trim().max(40).regex(/^[A-Za-z0-9_-]*$/, 'letters and digits only');
/** `POST /v1/online/platforms` (admin): the outlet's own details; the hub checks them again. */
export const platformLinkInputSchema = z
  .object({
    city: z.string().trim().min(1, 'Enter the city').max(60),
    address: z.string().trim().max(300),
    phone: z.string().trim().max(15),
    platforms: z.array(z.enum(URBANPIPER_PLATFORMS)).min(1, 'Choose Swiggy, Zomato or both').max(2),
    swiggyId: platformId,
    zomatoId: platformId,
    enabled: z.boolean(),
    packMode: z.enum(['none', 'per_item', 'percent']),
    packValue: z.string().trim().max(8),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.platforms.includes('swiggy') && !v.swiggyId) ctx.addIssue({ code: 'custom', path: ['swiggyId'], message: 'Enter your Swiggy restaurant ID' });
    if (v.platforms.includes('zomato') && !v.zomatoId) ctx.addIssue({ code: 'custom', path: ['zomatoId'], message: 'Enter your Zomato restaurant ID (Res ID)' });
  });
export type PlatformLinkInput = z.infer<typeof platformLinkInputSchema>;

/**
 * `GET /v1/online/ownly`: the outlet's Ownly link as the hub keeps it (posinext-cloud `GET /v1/pos/ownly`). Never the
 * keys. `ready` false: the hub is not set up for Ownly yet (only the POS provider can do that).
 */
export interface OwnlyLinkView {
  ready: boolean;
  linked: boolean;
  restaurantId: string;
  enabled: boolean;
  menuPublished: boolean;
  menuPending: boolean;
  /** Ownly's own on/off for the restaurant, when known. */
  ordering: boolean | null;
  lastError: string | null;
  pendingUpdates: number;
  failedUpdates: number;
  /** The addresses to give Ownly for orders, order status and rider updates. */
  webhooks: { order: string; status: string; rider: string } | null;
}

/** `POST /v1/online/ownly` (admin): the keys from Ownly. Keys left empty keep the saved ones (all are needed the first time). */
export const ownlyLinkInputSchema = z
  .object({
    restaurantId: z.string().trim().min(1, 'Enter the Ownly restaurant ID').max(100),
    apiKey: z.string().trim().max(512),
    inventoryAuth: z
      .string()
      .trim()
      .max(1024)
      .regex(/^(|Basic [A-Za-z0-9+/]+=*)$/i, 'The inventory authorization starts with "Basic " (as Ownly gave it)'),
    webhookKey: z.string().trim().max(512),
    enabled: z.boolean(),
  })
  .strict();
export type OwnlyLinkInput = z.infer<typeof ownlyLinkInputSchema>;

/** An online order as the terminals show it. */
export interface OnlineOrderView {
  id: string;
  number: string;
  state: HubOrderState;
  order: HubOrder;
  receivedAt: string;
  localOrderId: string | null;
  billId: string | null;
  billNo: string | null;
  posTotalPaise: number | null;
  prepMinutes: number | null;
  alert: string | null;
  /** Has the bill / every KOT of the accepted order printed (else the card offers Print bill / Print KOT)? */
  billPrinted: boolean;
  kotPrinted: boolean;
}

// ---------------------------------------------------------------- commands

const onlineOrderId = z.string().min(1).max(100);
const reasonText = z.string().trim().min(1).max(200);

/** Order card: print the bill or the KOTs of an accepted order that did not print yet (Print on accept off, or turned off since). */
export const printOnlineOrderSchema = z.object({ onlineOrderId, what: z.enum(['bill', 'kot']) }).strict();

/** Staff: accept = KOT + GST bill now (settled as Online when paid online), then the hub is told. */
export const acceptOnlineOrderSchema = z
  .object({ onlineOrderId, prepMinutes: z.number().int().min(1).max(180).optional(), acceptPriceChange: z.boolean().default(false) })
  .strict();
export const rejectOnlineOrderSchema = z.object({ onlineOrderId, reason: z.enum(REJECT_REASONS), reasonText: reasonText.nullable().default(null) }).strict();
/** Staff: move an accepted order on. Out for delivery needs the rider; delivered / picked up settles a cash-on-delivery bill in cash. */
export const advanceOnlineOrderSchema = z
  .object({
    onlineOrderId,
    to: z.enum(['PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED', 'PICKED_UP']),
    rider: z.object({ name: z.string().trim().min(1).max(60), phone: z.string().trim().max(20).nullable().default(null) }).strict().nullable().default(null),
    /** A cash-on-delivery order's payment, given with Delivered / Collected (cash, card, UPI, other; split allowed). Absent: all cash. */
    tenders: tendersSchema.nullable().default(null),
  })
  .strict();
/** Staff: cancel after accepting — the bill is voided (bill.void, with a manager PIN when the role needs one). */
export const cancelOnlineOrderSchema = z.object({ onlineOrderId, reason: reasonText }).strict();

// Internal (the server's hub connector; never accepted over /v1/commands).
export const applyHubEventSchema = z.object({ event: z.record(z.string(), z.unknown()) }).strict();
export const recordOnlinePublishSchema = z.object({ hash: z.string().length(64), version: z.number().int().min(1) }).strict();
export const recordHubActionSchema = z
  .object({ outboxId: z.number().int().min(1), outcome: z.enum(['done', 'failed', 'refused']), message: z.string().max(300).nullable().default(null), state: z.enum(HUB_ORDER_STATES).nullable().default(null) })
  .strict();
export const saveOnlineLinkSchema = z.object({ hubUrl: z.string().url().max(200), deviceKey: z.string().min(10).max(500), storeSlug: z.string().max(80), storeName: z.string().max(120) }).strict();
export const unlinkOnlineHubSchema = z.object({}).strict();
