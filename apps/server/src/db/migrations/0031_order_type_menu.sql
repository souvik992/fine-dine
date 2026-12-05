-- 0031_order_type_menu.sql — Takeaway and delivery at the POS per dish (product owner, 2026-12-06). New table and rows only.
-- A row in menu_item_order_type_off: the dish is switched off for that counter order type (takeaway or delivery); no
-- row: it sells there. Dine-in and online orders are not affected. Rows are removed when it goes back on (history in
-- audit_event: menu_item.order_type_off / menu_item.order_type_on).
CREATE TABLE menu_item_order_type_off (
  item_id    TEXT NOT NULL REFERENCES menu_item(id),
  order_type TEXT NOT NULL CHECK (order_type IN ('takeaway', 'delivery')),
  off_at     TEXT NOT NULL,
  off_by     TEXT,
  PRIMARY KEY (item_id, order_type)
) WITHOUT ROWID;

-- Built-in price lists for takeaway and delivery orders (ids fixed in packages/shared/src/order-type-menu.ts). An entry
-- is the dish's own price there; no entry: the dine-in price.
INSERT OR IGNORE INTO price_list (id, name) VALUES ('01JPR1CE0TAKEAWAY000000000', 'Takeaway'), ('01JPR1CE0DE1VERY0000000000', 'Delivery');
