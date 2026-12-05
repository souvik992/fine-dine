// Takeaway and delivery at the POS (migration 0031): per dish, whether it is sold for each counter order type (a switch,
// `menu_item_order_type_off`) and its price there: the dine-in price, or its own price in that order type's built-in
// price list. Dine-in (tables, captain) is unaffected. Online orders (website, app, platforms) are priced by the hub.

export const COUNTER_ORDER_TYPES = ['takeaway', 'delivery'] as const;
export type CounterOrderType = (typeof COUNTER_ORDER_TYPES)[number];

export const COUNTER_ORDER_TYPE_NAME: Record<CounterOrderType, string> = { takeaway: 'Takeaway', delivery: 'Delivery' };

/** The built-in price lists (created by migration 0031): an entry is the dish's own takeaway / delivery price. */
export const ORDER_TYPE_PRICE_LIST_ID: Record<CounterOrderType, string> = {
  takeaway: '01JPR1CE0TAKEAWAY000000000',
  delivery: '01JPR1CE0DE1VERY0000000000',
};

export const isCounterOrderType = (t: string | null | undefined): t is CounterOrderType => t === 'takeaway' || t === 'delivery';

/** Is the dish sold for this counter order type (not switched off for it)? Dine-in and online: always. */
export const sellsFor = (item: { offOrderTypes?: readonly CounterOrderType[] }, orderType: string | null | undefined): boolean =>
  !isCounterOrderType(orderType) || !(item.offOrderTypes ?? []).includes(orderType);

/** A dish's takeaway or delivery setting: sold or not, and its own prices (null: the dine-in price). */
export interface OrderTypeSetting {
  sold: boolean;
  /** Per size (variantId) or for the dish (variantId null). null: same as dine-in. */
  prices: Array<{ variantId: string | null; pricePaise: number }> | null;
}
